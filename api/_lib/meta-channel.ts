/**
 * Canal oficial do WhatsApp (Meta Cloud API) por condomínio.
 *  - status: síndico com permissão de configurações (sem telefones de moradores).
 *  - connect / disconnect: só a plataforma. Confere o número na conta da Meta, cria os modelos que faltam,
 *    aponta os eventos da conta para o Portaria Prime e, com activate, grava o canal com os modelos já aprovados.
 * O token fica só no servidor. Nada aqui envia mensagem a morador.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { appUrl, env, optionalEnv } from './env.js';
import { HttpError } from './http.js';
import { rpcError } from './supabase.js';

export const META_EVENTS = ['package_received', 'package_reminder', 'package_picked_up', 'access_received', 'access_approved', 'access_rejected'] as const;
export type MetaEvent = typeof META_EVENTS[number];
export interface MetaTemplate { name: string; body: string; button: [label: string, url: string] }
const FOOTER = 'Sem atendimento humano. Para cancelar avisos, responda SAIR.';

/** Textos fixos (sem variáveis): os mesmos em todo condomínio, só mudam nome e endereço do portal. */
export function metaTemplates(tenantName: string, slug: string, app: string): Record<MetaEvent, MetaTemplate> {
  const name = tenantName.replace(/[{}*_~`\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  const base = `${app}/c/${encodeURIComponent(slug)}`;
  return {
    package_received: { name: 'portaria_prime_encomenda_recebida', button: ['Ver encomendas', `${base}/inicio`],
      body: `Uma encomenda da sua unidade já está disponível para retirada na portaria do ${name}. Abra o aplicativo, selecione a encomenda e apresente o QR Code na portaria.` },
    package_reminder: { name: 'portaria_prime_lembrete_retirada', button: ['Consultar pendências', `${base}/inicio`],
      body: `Ainda há uma encomenda da sua unidade aguardando retirada na portaria do ${name}. Consulte os detalhes e o QR Code no aplicativo.` },
    package_picked_up: { name: 'portaria_prime_retirada_confirmada', button: ['Consultar histórico', `${base}/historico`],
      body: `A portaria do ${name} registrou a retirada de uma encomenda da sua unidade. Consulte o comprovante no histórico do aplicativo. Se não reconhecer a retirada, avise a administração do condomínio.` },
    access_received: { name: 'portaria_prime_cadastro_recebido', button: ['Acompanhar pedido', `${base}/solicitar`],
      body: `Recebemos sua solicitação de acesso ao aplicativo do ${name}. A administração ainda precisa analisar o cadastro. Acompanhe o pedido pelo portal.` },
    access_approved: { name: 'portaria_prime_cadastro_aprovado', button: ['Acessar aplicativo', `${base}/inicio`],
      body: `A administração do ${name} aprovou seu cadastro. Entre no Portaria Prime com o e-mail e a senha que você cadastrou para consultar suas encomendas.` },
    access_rejected: { name: 'portaria_prime_cadastro_nao_aprovado', button: ['Abrir portal', base],
      body: `Sua solicitação de acesso ao aplicativo do ${name} não foi aprovada. Confira os dados no portal. Se precisar de ajuda, procure a administração do condomínio.` },
  };
}

async function graph(path: string, body?: unknown): Promise<any> {
  const token = optionalEnv('META_WHATSAPP_ACCESS_TOKEN'), version = optionalEnv('META_WHATSAPP_GRAPH_VERSION');
  if (!token || !/^v\d{1,2}\.\d+$/.test(version || '')) throw new HttpError(503, 'Credencial da Meta não configurada no servidor.');
  let r: Response;
  try {
    r = await fetch(`https://graph.facebook.com/${version}/${path}`, {
      method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch { throw new HttpError(502, 'A Meta não respondeu. Tente novamente em instantes.'); }
  const d: any = await r.json().catch(() => null);
  // Só o código numérico da Meta; a mensagem dela pode trazer identificadores.
  if (!r.ok) throw new HttpError(502, `A Meta recusou a operação (HTTP ${r.status}${Number.isSafeInteger(d?.error?.code) ? `, código ${d.error.code}` : ''}).`);
  return d;
}

const ID = /^\d{5,32}$/;

/** Situação de cada modelo esperado na conta: APPROVED só se o texto bater exatamente (senão DIVERGENT). Ausente = sem entrada. */
async function templateStatus(wabaId: string, defs: Record<MetaEvent, MetaTemplate>): Promise<Map<string, string>> {
  const listed = await graph(`${wabaId}/message_templates?fields=name,status,language,components,category&limit=200`);
  if (!Array.isArray(listed?.data) || listed.paging?.next) throw new HttpError(409, 'Lista incompleta de modelos. Confira a conta na Meta.');
  const status = new Map<string, string>();
  for (const t of listed.data) {
    if (t?.language !== 'pt_BR') continue;
    const expected = Object.values(defs).find(d => d.name === t.name);
    if (!expected) continue;
    const parts = Array.isArray(t.components) ? t.components : [];
    const buttons = parts.find((p: any) => p.type === 'BUTTONS')?.buttons;
    const matches = t.category === 'UTILITY' && parts.length === 3 && parts.find((p: any) => p.type === 'BODY')?.text === expected.body
      && parts.find((p: any) => p.type === 'FOOTER')?.text === FOOTER && buttons?.length === 1
      && buttons[0].type === 'URL' && buttons[0].url === expected.button[1] && buttons[0].text === expected.button[0];
    status.set(t.name, t.status === 'APPROVED' && !matches ? 'DIVERGENT' : String(t.status || ''));
  }
  return status;
}

const approvedMap = (defs: Record<MetaEvent, MetaTemplate>, status: Map<string, string>) =>
  Object.fromEntries(META_EVENTS.map((ev) => [ev, status.get(defs[ev].name) === 'APPROVED' ? defs[ev].name : null]));

/** Servidor (tick): liga cada aviso quando a Meta aprova o modelo e desliga se ele deixar de estar aprovado. */
export async function syncMetaTemplates(svc: SupabaseClient): Promise<{ channels: number; changed: number; errors: number }> {
  const out = { channels: 0, changed: 0, errors: 0 };
  const { data, error } = await svc.rpc('meta_channels_for_sync');
  if (error) throw new Error(error.message);
  for (const c of (data || []) as { tenant_id: string; waba_id: string; name: string; slug: string }[]) {
    out.channels++;
    try {
      const defs = metaTemplates(c.name, c.slug, appUrl());
      const { data: changed, error: se } = await svc.rpc('meta_channel_sync_templates', { p_tenant: c.tenant_id, p_templates: approvedMap(defs, await templateStatus(c.waba_id, defs)) });
      if (se) throw new Error(se.message);
      if (changed) out.changed++;
    } catch { out.errors++; }
  }
  return out;
}

export async function metaChannel(client: SupabaseClient, tenantId: string, action: string, body: any): Promise<unknown> {
  if (action === 'status') {
    const { data, error } = await client.rpc('meta_channel_status', { p_tenant: tenantId });
    if (error) rpcError(error);
    return data;
  }
  if (action !== 'connect' && action !== 'disconnect') throw new HttpError(404, 'Ação desconhecida.');

  // Autoriza ANTES de qualquer chamada à Meta; as RPCs conferem de novo (papel, MFA) e auditam.
  const { data: ctx, error: ce } = await client.rpc('platform_context');
  if (ce) rpcError(ce);
  if (!Array.isArray(ctx?.capabilities) || !ctx.capabilities.includes('modules_manage')) {
    throw new HttpError(403, 'Acesso restrito à administração da plataforma.');
  }
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < 5 || reason.length > 300) throw new HttpError(400, 'Informe a justificativa (5 a 300 caracteres).');

  if (action === 'disconnect') {
    const { data, error } = await client.rpc('platform_meta_channel_remove', { p_tenant: tenantId, p_reason: reason });
    if (error) rpcError(error);
    return data;
  }

  const phoneId = String(body?.phoneNumberId || '').trim(), wabaId = String(body?.wabaId || '').trim();
  // Padrão da plataforma: todo contato com WhatsApp ligado. "explicit" exige a mensagem de autorização. SAIR vale nos dois.
  const consentMode = body?.consentMode === 'explicit' ? 'explicit' : 'registered';
  if (!optionalEnv('META_WHATSAPP_APP_SECRET') || !optionalEnv('META_WHATSAPP_VERIFY_TOKEN')) throw new HttpError(503, 'Falta configurar o webhook no servidor.');
  if (!ID.test(phoneId) || !ID.test(wabaId)) throw new HttpError(400, 'Informe o ID do número e o ID da conta do WhatsApp (somente dígitos).');
  const { data: detail, error: de } = await client.rpc('platform_tenant_detail', { p_tenant: tenantId });
  if (de) rpcError(de);
  const tenant = detail?.tenant;
  if (!tenant?.name || !tenant?.slug) throw new HttpError(404, 'Condomínio não encontrado.');

  // 1. O número precisa estar registrado NESTA conta (evita ligar o condomínio à conta de outro).
  const numbers = await graph(`${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name&limit=100`);
  const phone = (Array.isArray(numbers?.data) ? numbers.data : []).find((n: any) => n?.id === phoneId);
  if (!phone) throw new HttpError(409, 'Este número não está registrado nesta conta do WhatsApp.');

  // 2. Modelos: cria só os que faltam; a Meta analisa cada um.
  const defs = metaTemplates(tenant.name, tenant.slug, appUrl());
  const status = await templateStatus(wabaId, defs);
  for (const d of Object.values(defs)) {
    if (status.has(d.name)) continue;
    await graph(`${wabaId}/message_templates`, { name: d.name, language: 'pt_BR', category: 'UTILITY', components: [
      { type: 'BODY', text: d.body }, { type: 'FOOTER', text: FOOTER },
      { type: 'BUTTONS', buttons: [{ type: 'URL', text: d.button[0], url: d.button[1] }] }] });
    status.set(d.name, 'PENDING');
  }

  // 3. Recibos e SAIR desta conta chegam ao Portaria Prime sem mexer no endereço padrão do aplicativo da Meta.
  // Ativar não espera aprovação: o autoatendimento já responde e cada aviso liga quando o modelo dele for aprovado.
  if (body?.activate === true) {
    const subscription = await graph(`${wabaId}/subscribed_apps`, { override_callback_uri: `${appUrl()}/api/webhooks/meta-whatsapp`, verify_token: env('META_WHATSAPP_VERIFY_TOKEN') });
    if (subscription?.success !== true) throw new HttpError(502, 'Assinatura de eventos não confirmada pela Meta.');
  }

  const templates = Object.fromEntries(META_EVENTS.map((ev) => [ev, { name: defs[ev].name, status: status.get(defs[ev].name) || 'PENDING' }]));
  const displayPhone = typeof phone.display_phone_number === 'string' ? phone.display_phone_number.slice(0, 32) : null;
  if (body?.activate !== true) return { prepared: true, active: false, displayPhone, templates };

  const approved = approvedMap(defs, status);
  const { data, error } = await client.rpc('platform_meta_channel_set', { p_tenant: tenantId, p_phone_id: phoneId, p_waba_id: wabaId,
    p_display_phone: displayPhone, p_templates: approved, p_consent_mode: consentMode, p_reason: reason });
  if (error) rpcError(error);
  return { prepared: true, active: true, displayPhone, templates, channel: data };
}
