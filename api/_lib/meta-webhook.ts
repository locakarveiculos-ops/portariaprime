import {createHmac,timingSafeEqual} from 'node:crypto';
import {isUuid,json,safeEqual} from './http.js';
import {optionalEnv} from './env.js';
import {serviceClient} from './supabase.js';
import {metaResidentBot} from './meta-resident-bot.js';
import {logMetaChat,metaIncomingText} from './meta-chat.js';

/** Recibos, SAIR/autorização e autoatendimento do morador (só responde a quem escreveu; nunca inicia conversa). */
export async function metaCallback(req:Request):Promise<Response> {
  if(req.method==='GET') {
    const q=new URL(req.url).searchParams, token=optionalEnv('META_WHATSAPP_VERIFY_TOKEN'), challenge=q.get('hub.challenge');
    if(!token || q.get('hub.mode')!=='subscribe' || !safeEqual(token,q.get('hub.verify_token')||'') || !challenge || !/^\d{1,128}$/.test(challenge)) return json({error:'Verificação inválida'},403);
    return new Response(challenge,{headers:{'Content-Type':'text/plain','Cache-Control':'no-store'}});
  }
  const secret=optionalEnv('META_WHATSAPP_APP_SECRET'),sig=req.headers.get('x-hub-signature-256')||'';
  if(!secret || !/^sha256=[0-9a-f]{64}$/.test(sig)) return json({error:'Assinatura inválida'},401);
  const reader=req.body?.getReader(); if(!reader) return json({error:'Corpo ausente'},400);
  const chunks:Buffer[]=[];let size=0;
  for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>1024*1024){await reader.cancel();return json({error:'Corpo excessivo'},413)}chunks.push(Buffer.from(value))}
  const raw=Buffer.concat(chunks);if(!timingSafeEqual(createHmac('sha256',secret).update(raw).digest(),Buffer.from(sig.slice(7),'hex'))) return json({error:'Assinatura inválida'},401);
  let b;try{b=JSON.parse(raw.toString('utf8'))}catch{return json({error:'JSON inválido'},400)}
  if(b?.object!=='whatsapp_business_account') return json({ok:true});
  const svc=serviceClient();
  for(const e of b.entry||[]) for(const c of e.changes||[]){
    const v=c.value,phone=v?.metadata?.phone_number_id;
    if(c.field!=='messages'||typeof phone!=='string'||!/^\d{5,32}$/.test(phone)) continue;
    for(const s of v.statuses||[]){
      if(typeof s.id!=='string'||!s.id.startsWith('wamid.')||s.id.length>512||!['sent','failed','delivered','read'].includes(s.status))continue;
      const {error}=await svc.rpc('meta_package_receipt',{p_phone_id:phone,p_wamid:s.id,p_status:s.status,p_job:isUuid(s.biz_opaque_callback_data)?s.biz_opaque_callback_data:null});
      if(error)return json({error:'Persistência indisponível'},503);
      // Conversa no painel: ✓ enviada / ✓✓ entregue / lida (falha não pede reentrega).
      await svc.rpc('meta_chat_status',{p_phone_id:phone,p_wamid:s.id,p_status:s.status}).then(()=>{},()=>{});
      // Motivo da falha: só código e título (a mensagem detalhada pode trazer dados do destinatário).
      const e0=s.status==='failed'&&Array.isArray(s.errors)?s.errors[0]:null;
      if(e0&&Number.isSafeInteger(e0.code)&&e0.code>=0&&e0.code<=999999){
        const {error:fe}=await svc.rpc('meta_package_fail_reason',{p_phone_id:phone,p_wamid:s.id,p_code:e0.code,p_title:typeof e0.title==='string'?e0.title.slice(0,200):null});
        if(fe)return json({error:'Persistência indisponível'},503);
      }
    }
    const names=new Map<string,string>();
    for(const ct of v.contacts||[]) if(typeof ct?.wa_id==='string'&&typeof ct?.profile?.name==='string') names.set(ct.wa_id,ct.profile.name.slice(0,120));
    for(const m of v.messages||[]){
      if(!/^55\d{10,11}$/.test(m?.from||''))continue;
      // Toda mensagem recebida aparece em Conversas (inclusive SAIR e mensagens antigas reentregues).
      const shown=metaIncomingText(m), ts=Number(m.timestamp);
      await logMetaChat(svc,{phoneId:phone,id:m.id,phone:m.from,fromMe:false,at:Number.isFinite(ts)&&ts>0?new Date(ts*1000):undefined,text:shown.text,kind:shown.kind,name:names.get(m.from)});
      const command=m.type==='text'?String(m.text?.body||'').trim().toUpperCase():'';
      if(!['SAIR','STOP','AUTORIZO AVISOS DE CADASTRO E ENCOMENDAS'].includes(command)){
        // Falha do bot não pede reentrega à Meta (evita resposta repetida); o id da mensagem já impede duplicata.
        await metaResidentBot(svc,phone,m).catch(e=>console.error('[meta-bot]',(e as Error).message));
        continue;
      }
      if(command==='AUTORIZO AVISOS DE CADASTRO E ENCOMENDAS' && /^\d{10}$/.test(m.timestamp)) {
        const {error}=await svc.rpc('meta_notice_opt_in',{p_phone_id:phone,p_recipient:m.from,p_at:new Date(Number(m.timestamp)*1000).toISOString()});
        if(error)return json({error:'Persistência indisponível'},503);
        continue;
      }
      if(!['SAIR','STOP'].includes(command))continue;
      const {error}=await svc.rpc('meta_package_opt_out',{p_phone_id:phone,p_recipient:m.from});if(error)return json({error:'Persistência indisponível'},503);
    }
  }
  return json({ok:true});
}
