/**
 * Autoatendimento do morador pelo canal oficial (Meta Cloud API), com o mesmo motor da Evolution (resident-bot.ts):
 * celular do cadastro + e-mail + token de 6 dígitos; consultas e ações rodam COMO o morador (RPCs do app + RLS).
 * Só responde a mensagem do próprio morador, dentro da janela de 24h aberta por ele: mensagens de serviço, sem modelo.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import QRCode from 'qrcode';
import { appUrl, optionalEnv } from './env.js';
import { numberedCard, parseIncoming, type Card, type Incoming } from './whatsapp-card.js';
import { residentActive, residentReply, type BotSession, type MediaAction } from './resident-bot.js';
import { submitSignup } from './resident-bot-webhook.js';
import { cardText, logMetaChat } from './meta-chat.js';

const cut = (v: unknown, n: number) => String(v ?? '').slice(0, n);

/** Mensagem da Meta -> evento do motor. Clique em botão/lista só vale se for uma opção do último card (o motor confere). */
export function parseMetaIncoming(m: any, numbered: string[] = []): Incoming {
  if (m?.type === 'interactive') {
    const id = m.interactive?.button_reply?.id ?? m.interactive?.list_reply?.id;
    return typeof id === 'string' && id ? { kind: 'action', id: id.slice(0, 200) } : { kind: 'ignored' };
  }
  if (m?.type === 'button') {
    const id = m.button?.payload;
    return typeof id === 'string' && id.startsWith('rb:') ? { kind: 'action', id: id.slice(0, 200) } : { kind: 'ignored' };
  }
  if (m?.type === 'text') return parseIncoming({ conversation: String(m.text?.body ?? '') }, numbered);
  if (m?.type === 'image') return { kind: 'image', mimetype: m.image?.mime_type, caption: m.image?.caption };
  if (m?.type === 'document') return { kind: 'document', mimetype: m.document?.mime_type, caption: m.document?.caption, fileName: m.document?.filename };
  if (m?.type === 'audio') return { kind: 'audio', mimetype: m.audio?.mime_type };
  return { kind: 'ignored' };
}

/** Número do remetente como o cadastro guarda (55 + DDD + 9 dígitos). */
export function metaWho(from: unknown): string | null {
  let p = String(from ?? '').replace(/\D/g, '');
  if (/^55\d{2}[6-9]\d{7}$/.test(p)) p = `${p.slice(0, 4)}9${p.slice(4)}`;
  return /^55\d{10,11}$/.test(p) ? p : null;
}

/** Card do motor -> payload da Cloud API (botões até 3, lista até 10 linhas; texto puro se não couber). */
export function metaCardPayload(to: string, card: Card, title: string): Record<string, unknown> {
  const text = cut(card.text, 4096);
  const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to };
  const header = { type: 'text', text: cut(`🏢 ${title.replace(/[*_~`]/g, '').trim() || 'Portaria Prime'}`, 60) };
  const footer = { text: 'Portaria Prime · Atendimento automático' };
  if (text.length <= 1024 && card.buttons?.length) {
    const seen = new Set<string>();
    const buttons = card.buttons.filter((b) => !seen.has(b.id) && seen.add(b.id)).slice(0, 3)
      .map((b) => ({ type: 'reply', reply: { id: cut(b.id, 256), title: cut(b.title, 20) || 'Opção' } }));
    return { ...base, type: 'interactive', interactive: { type: 'button', header, body: { text }, footer, action: { buttons } } };
  }
  if (text.length <= 4096 && card.sections?.length) {
    let left = 10;
    const sections = card.sections.map((s) => {
      const rows = s.rows.slice(0, Math.max(left, 0)).map((r) => ({ id: cut(r.id, 200), title: cut(r.title, 24) || 'Opção', ...(r.description ? { description: cut(r.description, 72) } : {}) }));
      left -= rows.length;
      return { title: cut(s.title || 'Opções', 24), rows };
    }).filter((s) => s.rows.length);
    return { ...base, type: 'interactive', interactive: { type: 'list', header, body: { text }, footer, action: { button: cut(card.buttonText || 'Ver opções', 20), sections } } };
  }
  return { ...base, type: 'text', text: { body: text, preview_url: false } };
}

function graphConfig() {
  const token = optionalEnv('META_WHATSAPP_ACCESS_TOKEN'), version = optionalEnv('META_WHATSAPP_GRAPH_VERSION');
  if (!token || !/^v\d{1,2}\.\d+$/.test(version || '')) throw new Error('Credencial da Meta não configurada.');
  return { token, base: `https://graph.facebook.com/${version}` };
}

async function metaPost(phoneId: string, body: Record<string, unknown>): Promise<string> {
  const { token, base } = graphConfig();
  const r = await fetch(`${base}/${phoneId}/messages`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d: any = await r.json().catch(() => null);
  const id = d?.messages?.[0]?.id;
  if (!r.ok || typeof id !== 'string') throw new Error(`Meta HTTP ${r.status}${Number.isSafeInteger(d?.error?.code) ? ` (código ${d.error.code})` : ''}`);
  return id;
}

export const sendMetaCard = (phoneId: string, to: string, card: Card, title: string) => metaPost(phoneId, metaCardPayload(to, card, title));

/** Envia o card e registra em Conversas (o registro nunca derruba o atendimento). */
async function sendCard(svc: SupabaseClient, phoneId: string, to: string, card: Card, title: string): Promise<string> {
  const id = await sendMetaCard(phoneId, to, card, title);
  await logMetaChat(svc, { phoneId, id, phone: to, fromMe: true, text: cardText(card), kind: 'bot' });
  return id;
}

/** Mídia: envia o arquivo à Meta (fica só lá, por até 30 dias) e manda pelo id. Nunca expõe URL do armazenamento. */
async function sendMetaFile(svc: SupabaseClient, phoneId: string, to: string, kind: 'image' | 'document', file: Blob, mime: string, extra: Record<string, string>) {
  const { token, base } = graphConfig();
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', mime);
  form.append('file', new Blob([await file.arrayBuffer()], { type: mime }), extra.filename || (kind === 'image' ? 'imagem' : 'arquivo'));
  const up = await fetch(`${base}/${phoneId}/media`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000), headers: { Authorization: `Bearer ${token}` }, body: form });
  const media: any = await up.json().catch(() => null);
  if (!up.ok || typeof media?.id !== 'string') throw new Error(`Meta mídia HTTP ${up.status}`);
  const id = await metaPost(phoneId, { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: kind, [kind]: { id: media.id, ...extra } });
  await logMetaChat(svc, { phoneId, id, phone: to, fromMe: true, text: `[${kind === 'image' ? 'Foto' : 'Documento'}] ${extra.caption || extra.filename || ''}`.trim(), kind });
}

async function dispatchMetaMedia(svc: SupabaseClient, phoneId: string, to: string, action: MediaAction): Promise<void> {
  if (action.kind === 'photos') {
    for (const [i, path] of action.paths.entries()) {
      const { data } = await svc.storage.from('tenant-private').download(path);
      if (data) await sendMetaFile(svc, phoneId, to, 'image', data, 'image/jpeg', { caption: `Etiqueta ${i + 1}/${action.paths.length} — Encomenda ${action.ref}` });
    }
  } else if (action.kind === 'receipt_pdf') {
    const { data } = await svc.storage.from('tenant-receipts').download(action.path);
    const proto = action.protocol.replace(/[^A-Za-z0-9-]/g, '');
    if (data) await sendMetaFile(svc, phoneId, to, 'document', data, 'application/pdf', { filename: `comprovante-entrega-${proto || 'portaria-prime'}.pdf`, caption: `Comprovante de entrega — Protocolo ${action.protocol}` });
  } else {
    const png = await QRCode.toBuffer(action.qr, { type: 'png', width: 512, margin: 2 });
    await sendMetaFile(svc, phoneId, to, 'image', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'image/png',
      { caption: `Convite de acesso — ${action.visitorName} (válido até ${action.validUntil}). Apresente este QR Code na portaria.` });
  }
}

/** Uma mensagem recebida no número oficial do condomínio. Duplicatas (reentrega da Meta) são ignoradas pelo id. */
export async function metaResidentBot(svc: SupabaseClient, phoneId: string, m: any): Promise<{ handled: boolean; ignored?: string; duplicate?: boolean }> {
  const who = metaWho(m?.from), msgId = String(m?.id ?? '');
  if (!who || !msgId.startsWith('wamid.') || msgId.length > 512) return { handled: false, ignored: 'sender' };
  // Reentrega atrasada da Meta (ex.: após indisponibilidade): não responder conversa velha.
  const ts = Number(m?.timestamp);
  if (!Number.isFinite(ts) || Date.now() / 1000 - ts > 600) return { handled: false, ignored: 'stale' };
  const replyTo = String(m.from);
  const { data: tenantId, error: te } = await svc.rpc('meta_channel_tenant', { p_phone_id: phoneId });
  if (te || typeof tenantId !== 'string') return { handled: false, ignored: 'tenant' };
  const { data: resolved, error } = await svc.rpc('resident_bot_resolve', { p_tenant: tenantId, p_who: who });
  if (error || !resolved?.active) return { handled: false, ignored: 'tenant' };
  const saved: BotSession = resolved.state && typeof resolved.state === 'object' ? resolved.state : {};
  const ev = parseMetaIncoming(m, saved.options || []);
  if (ev.kind === 'ignored') return { handled: false, ignored: 'type' };
  const { error: dup } = await svc.from('assistant_messages').insert({ provider_id: msgId, phone: who });
  if (dup) return { handled: true, duplicate: true };
  const tenantName = String(resolved.tenant_name || 'Portaria Prime');

  // Fora de atendimento: lembra que o número não tem atendimento humano e oferece o menu (uma vez por 30 min).
  if (!residentActive(ev, saved)) {
    const { card, ids } = numberedCard(`👋 Olá! Este é o WhatsApp oficial do *${tenantName.replace(/[*_~`]/g, '')}*, usado para avisos automáticos de encomendas.\n\nEste número não tem atendimento humano. Para falar com o condomínio, procure a portaria ou a administração.\n\n👇 Para ver suas encomendas e o QR Code de retirada, toque no botão abaixo.`,
      [{ id: 'rb:m', title: '📦 Ver encomendas' }], false, { numbers: false });
    await sendCard(svc, phoneId, replyTo, card, tenantName);
    await svc.rpc('resident_bot_save', { p_tenant: tenantId, p_who: who, p_state: { options: ids, until: Date.now() + 30 * 60_000 } });
    return { handled: true };
  }

  const ctx = { tenantId, who, appUrl: appUrl(), slug: String(resolved.slug), tenantName, plain: true };
  try {
    const reply = await residentReply(svc, ctx, ev, saved);
    let { session, card } = reply;
    if (reply.logout) await svc.rpc('resident_bot_logout', { p_tenant: tenantId, p_who: who });
    if (reply.submitSignup) {
      const out = await submitSignup(svc, ctx, session.draft || {});
      card = { text: out.text };
      session = out.ok ? {} : { ...session, step: 'email', draft: undefined, options: [] };
    }
    const sent = await sendCard(svc, phoneId, replyTo, card, tenantName).then(() => true, (e) => { console.error('[meta-bot] envio', (e as Error).message); return false; });
    await svc.rpc('resident_bot_save', { p_tenant: tenantId, p_who: who, p_state: sent ? session : { ...saved, options: [] } });
    if (sent && reply.mediaAction) await dispatchMetaMedia(svc, phoneId, replyTo, reply.mediaAction).catch((e) => console.error('[meta-bot] mídia', (e as Error).message));
  } catch (e) {
    console.error('[meta-bot]', (e as Error).message);
    await sendCard(svc, phoneId, replyTo, { text: 'Não consegui concluir agora. Tente de novo em instantes ou use o aplicativo. Nada foi alterado.' }, tenantName).catch(() => {});
  }
  return { handled: true };
}
