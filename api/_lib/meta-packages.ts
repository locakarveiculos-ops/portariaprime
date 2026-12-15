import type { SupabaseClient } from '@supabase/supabase-js';
import type { SendResult } from './channels.js';
import { optionalEnv } from './env.js';
import { logMetaChat, noticeLabel } from './meta-chat.js';

/** null = rota Evolution explicitamente escolhida pelo banco; nunca usar fallback após POST. */
export async function metaPackageJob(svc: SupabaseClient, job: {id:string; tenant_id:string; event:string; recipient:string}): Promise<SendResult | 'requeued' | null> {
  const args = { p_job: job.id };
  const { data: route, error } = await svc.rpc('meta_package_route', args);
  if (error || !route?.provider) throw new Error('Não foi possível determinar o provedor de WhatsApp.');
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
  if (slotError) throw new Error('Falha ao reservar horário de WhatsApp.');
  if (!slot) {
    const { error } = await svc.rpc('package_whatsapp_requeue',{p_job:job.id,p_instance:instance});
    if (error) throw new Error('Falha ao reagendar WhatsApp.');
    return 'requeued';
  }
  try {
    const {data: reserved,error: re} = await svc.rpc('meta_package_begin',args);
    if (re) throw new Error('Falha ao reservar aviso Meta.');
    if (reserved?.provider !== 'meta' || reserved.phone_id !== route.phone_id || reserved.template_name !== route.template_name) return {status:'disabled',error:'Aviso reservado anteriormente ou não autorizado.'};
    const {data: allowed,error: quotaError} = await svc.rpc('consume_whatsapp',{p_tenant:job.tenant_id});
    if (quotaError || !allowed || Date.now()-started>=15000) return {status:'failed',permanent:true,error:'Reserva Meta sem autorização de despacho.'};
    let response: Response;
    try {
      response = await fetch(`https://graph.facebook.com/${version}/${route.phone_id}/messages`, {method:'POST', redirect:'error', headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'}, body:JSON.stringify({messaging_product:'whatsapp',to,type:'template',template:{name:route.template_name,language:{code:'pt_BR'}},biz_opaque_callback_data:job.id}),signal:AbortSignal.timeout(15000)});
    } catch { return {status:'failed',permanent:true,error:'ambiguous: Meta sem confirmação; não reenviar automaticamente.'}; }
    const body = await response.json().catch(()=>null);
    if (!response.ok) return {status:'failed',permanent:true,error:`Meta HTTP ${response.status}${Number.isSafeInteger(body?.error?.code)?` (código ${body.error.code})`:''}`};
    const ref = body?.messages?.[0]?.id;
    if (typeof ref!=='string' || !ref.startsWith('wamid.') || ref.length>512) return {status:'failed',permanent:true,error:'ambiguous: Meta sem ID de mensagem.'};
    const {error: saveError} = await svc.rpc('meta_package_accept',{p_job:job.id,p_wamid:ref});
    if (saveError) return {status:'failed',ref,permanent:true,error:'ambiguous: recibo Meta pendente de conciliação.'};
    // Conversas do painel: o aviso aparece na conversa do morador (registro nunca altera o resultado do envio).
    await logMetaChat(svc,{phoneId:route.phone_id,id:ref,phone:to,fromMe:true,text:noticeLabel(route.template_name),kind:'notice'});
    return {status:'accepted',ref};
  } finally {
    const { error } = await svc.rpc('package_whatsapp_slot_finish',{p_instance:instance,p_token:slot});
    if(error) console.error('[Meta] não foi possível finalizar a reserva de horário');
  }
}
