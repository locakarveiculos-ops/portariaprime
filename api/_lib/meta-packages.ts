import type { SupabaseClient } from '@supabase/supabase-js';
import type { SendResult } from './channels.js';
import { optionalEnv } from './env.js';
import { logMetaChat, noticeLabel } from './meta-chat.js';
import { confirmed, consult, Inconclusive } from './notification-send.js';

/** null = rota Evolution explicitamente escolhida pelo banco; nunca usar fallback após POST. */
export async function metaPackageJob(svc: SupabaseClient, job: {id:string; tenant_id:string; event:string; recipient:string}): Promise<SendResult | 'requeued' | null> {
  const args = { p_job: job.id };
  // Sem resposta confiável não se decide a rota: nem envia, nem desliga o aviso.
  const route = await consult<any>('rota do WhatsApp', () => svc.rpc('meta_package_route', args), (d) => typeof d?.provider === 'string');
  if (route.provider === 'evolution') return null;
  // O banco decide evento, modelo aprovado, aceite e prazo; aqui só se despacha o que ele liberou.
  if (route.provider !== 'meta') return {status:'disabled',error:'Aviso não autorizado no canal Meta.'};
  const token = optionalEnv('META_WHATSAPP_ACCESS_TOKEN'), version = optionalEnv('META_WHATSAPP_GRAPH_VERSION');
  if (!token || !/^v\d{1,2}\.\d+$/.test(version || '')) return {status:'failed',error:'Credencial ou versão da Graph API não configurada.'};
  const to = job.recipient.replace(/^\+/, '');
  if (!/^55\d{10,11}$/.test(to) || !/^\d{5,32}$/.test(route.phone_id) || !/^[a-z0-9_]{1,512}$/.test(route.template_name)) return {status:'disabled',error:'Configuração de aviso Meta inválida.'};
  const instance = `meta-${route.phone_id}`;
  const started = Date.now();
  const { data: slot, error: slotError } = await svc.rpc('package_whatsapp_slot_begin',{p_instance:instance});
  if (slotError) throw new Inconclusive('consulta indisponível: ritmo de envio');
  if (!slot) {
    const { error } = await svc.rpc('package_whatsapp_requeue',{p_job:job.id,p_instance:instance});
    if (error) throw new Inconclusive('consulta indisponível: reagendamento');
    return 'requeued';
  }
  try {
    const {data: reserved,error: re} = await svc.rpc('meta_package_begin',args);
    // A reserva pode ter sido gravada sem a resposta chegar. Nada foi enviado: devolve, para a próxima rodada não ler como já despachado.
    if (re || !reserved?.provider) { await confirmed(() => svc.rpc('meta_package_release',args)); throw new Inconclusive('consulta indisponível: reserva do aviso Meta'); }
    if (reserved?.provider !== 'meta' || reserved.phone_id !== route.phone_id || reserved.template_name !== route.template_name) return {status:'disabled',error:'Aviso reservado anteriormente ou não autorizado.'};
    const {data: allowed,error: quotaError} = await svc.rpc('consume_whatsapp',{p_tenant:job.tenant_id});
    // Nada saiu ainda. Falha técnica ou demora devolvem a reserva e o aviso volta para a fila; franquia esgotada é decisão.
    if (quotaError || typeof allowed!=='boolean' || (allowed && Date.now()-started>=15000)) { await confirmed(() => svc.rpc('meta_package_release',args)); throw new Inconclusive('consulta indisponível: franquia ou tempo de reserva'); }
    if (!allowed) return {status:'failed',permanent:true,error:'Reserva Meta sem autorização de despacho.'};
    let response: Response;
    try {
      response = await fetch(`https://graph.facebook.com/${version}/${route.phone_id}/messages`, {method:'POST', redirect:'error', headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'}, body:JSON.stringify({messaging_product:'whatsapp',to,type:'template',template:{name:route.template_name,language:{code:'pt_BR'}},biz_opaque_callback_data:job.id}),signal:AbortSignal.timeout(15000)});
    } catch { return {status:'failed',permanent:true,error:'ambiguous: Meta sem confirmação; não reenviar automaticamente.'}; }
    const body = await response.json().catch(()=>null);
    if (!response.ok) return {status:'failed',permanent:true,error:`Meta HTTP ${response.status}${Number.isSafeInteger(body?.error?.code)?` (código ${body.error.code})`:''}`};
    const ref = body?.messages?.[0]?.id;
    if (typeof ref!=='string' || !ref.startsWith('wamid.') || ref.length>512) return {status:'failed',permanent:true,error:'ambiguous: Meta sem ID de mensagem.'};
    // A Meta aceitou: o resultado é aceite, mesmo que o recibo não grave agora. A conclusão do aviso também guarda o comprovante.
    await confirmed(() => svc.rpc('meta_package_accept',{p_job:job.id,p_wamid:ref}));
    // Conversas do painel: o aviso aparece na conversa do morador (registro nunca altera o resultado do envio).
    await logMetaChat(svc,{phoneId:route.phone_id,id:ref,phone:to,fromMe:true,text:noticeLabel(route.template_name),kind:'notice'});
    return {status:'accepted',ref};
  } finally {
    const { error } = await svc.rpc('package_whatsapp_slot_finish',{p_instance:instance,p_token:slot});
    if(error) console.error('[Meta] não foi possível finalizar a reserva de horário');
  }
}
