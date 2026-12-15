/**
 * Conversas do número oficial (Meta) no painel do síndico (/conversas), ao lado das da Evolution.
 * Gravação: mensagens recebidas (webhook assinado), respostas do autoatendimento, avisos automáticos e respostas do painel.
 * Leitura: RPCs com a mesma permissão das Conversas. Resposta do painel só dentro das 24h abertas pelo morador
 * (regra da Meta para texto livre); fora disso o síndico vê o motivo.
 * Conversa da Meta no painel = jid "meta:<telefone>".
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { HttpError, json } from './http.js';
import { optionalEnv } from './env.js';
import { rpcError, serviceClient } from './supabase.js';
import { withNotice } from './channels.js';

export const META_JID = /^meta:55\d{10,11}$/;
const WAMID = /^wamid\.[A-Za-z0-9+/=_-]{8,500}$/;
const WINDOW_MS = 24 * 60 * 60 * 1000;
const MEDIA: Record<string, string> = { image: 'Foto', video: 'Vídeo', audio: 'Áudio', document: 'Documento', sticker: 'Figurinha' };

/** Rótulo do aviso automático (o texto do modelo fica na Meta; aqui só o que o síndico precisa ver). */
export function noticeLabel(template: string): string {
  const t = template.replace(/_v\d+$/, '');
  if (t.endsWith('encomenda_recebida')) return '📦 Aviso automático: encomenda disponível para retirada';
  if (t.endsWith('lembrete_retirada')) return '⏰ Aviso automático: lembrete de retirada';
  if (t.endsWith('retirada_confirmada')) return '✅ Aviso automático: retirada registrada';
  if (t.endsWith('cadastro_recebido')) return '📝 Aviso automático: solicitação de cadastro recebida';
  if (t.endsWith('cadastro_nao_aprovado')) return 'ℹ️ Aviso automático: cadastro não aprovado';
  if (t.endsWith('cadastro_aprovado')) return '🎉 Aviso automático: cadastro aprovado';
  return 'Aviso automático';
}

/** Mensagem recebida da Meta -> texto curto e tipo (o painel não interpreta o objeto cru). */
export function metaIncomingText(m: any): { text: string; kind: string } {
  const t = String(m?.type || '');
  if (t === 'text') return { text: String(m.text?.body || ''), kind: 'text' };
  if (t === 'interactive') return { text: `➡️ ${String(m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || 'Opção escolhida')}`, kind: 'text' };
  if (t === 'button') return { text: `➡️ ${String(m.button?.text || 'Botão')}`, kind: 'text' };
  if (MEDIA[t]) {
    const caption = String(m[t]?.caption || m[t]?.filename || '');
    return { text: `[${MEDIA[t]}]${caption ? ` ${caption}` : ''}`, kind: ['image', 'video', 'audio', 'document'].includes(t) ? t : 'other' };
  }
  if (t === 'reaction') return { text: `Reagiu com ${String(m.reaction?.emoji || '')}`.trim(), kind: 'other' };
  if (t === 'location') return { text: '[Localização]', kind: 'other' };
  return { text: '[Mensagem não suportada]', kind: 'other' };
}

/** Texto de um card do autoatendimento como o morador vê (botões/lista listados no fim). */
export function cardText(card: { text: string; buttons?: { title: string }[]; sections?: { rows: { title: string }[] }[] }): string {
  const opts = [...(card.buttons || []).map((b) => b.title), ...(card.sections || []).flatMap((s) => s.rows.map((r) => r.title))];
  return `${card.text}${opts.length ? `\n\n[${opts.join(' · ')}]` : ''}`;
}

/** Grava uma mensagem do número oficial. Nunca interrompe o envio: falha só vai para o log. */
export async function logMetaChat(svc: SupabaseClient, row: { phoneId: string; id: unknown; phone: string; fromMe: boolean; at?: Date;
  text: string; kind: string; name?: string | null }): Promise<void> {
  if (typeof row.id !== 'string' || !WAMID.test(row.id)) return;
  try {
    const { error } = await svc.rpc('meta_chat_log', { p_phone_id: row.phoneId, p_id: row.id, p_phone: row.phone, p_from_me: row.fromMe,
      p_at: (row.at || new Date()).toISOString(), p_text: row.text.slice(0, 4096), p_kind: row.kind, p_name: row.name || null });
    if (error) console.error('[meta-chat] gravar', error.code || 'db');
  } catch { console.error('[meta-chat] gravar indisponível'); }
}

const phoneOf = (jid: string) => jid.slice(5);

/** Conversas da Meta para a lista do painel (formato igual ao da Evolution). */
export async function metaChatList(client: SupabaseClient, tenantId: string) {
  const { data, error } = await client.rpc('meta_chat_list', { p_tenant: tenantId });
  if (error) rpcError(error);
  return (data || []).map((r: any) => ({
    jid: `meta:${r.phone}`, name: r.full_name || r.push_name || null, unit: r.unit || null, phone: `+${r.phone}`, unread: 0,
    at: Date.parse(r.at) || 0, last: { text: r.text, media: null, fromMe: !!r.from_me }, channel: 'meta',
    canReply: !!r.last_in && Date.now() - Date.parse(r.last_in) < WINDOW_MS,
  }));
}

/** Mensagens / envio de uma conversa da Meta. */
export async function metaChatOp(client: SupabaseClient, tenantId: string, op: string, body: any): Promise<Response> {
  const jid = String(body.jid || '');
  if (!META_JID.test(jid)) throw new HttpError(400, 'Conversa inválida.');
  const phone = phoneOf(jid);
  const page = (p: number) => client.rpc('meta_chat_messages_page', { p_tenant: tenantId, p_phone: phone, p_page: p });

  if (op === 'messages') {
    const n = Math.min(Math.max(Number(body.page) || 1, 1), 50);
    const { data, error } = await page(n);
    if (error) rpcError(error);
    return json({
      messages: (data?.messages || []).map((m: any) => ({ id: m.id, fromMe: m.from_me, at: Date.parse(m.at), text: m.text, media: null, fileName: null, status: m.status, kind: m.kind })),
      pages: Math.max(1, Math.ceil(Number(data?.total || 0) / 50)), page: n,
      canReply: !!data?.last_in && Date.now() - Date.parse(data.last_in) < WINDOW_MS,
    });
  }
  if (op !== 'send') throw new HttpError(400, 'No WhatsApp oficial o painel envia só texto.');
  if (body.file) throw new HttpError(400, 'No WhatsApp oficial o painel envia só texto.');
  const raw = String(body.text || '').trim();
  if (!raw) throw new HttpError(400, 'Escreva a mensagem.');

  // Permissão (lê) e janela de 24h aberta pelo próprio morador: confere antes de gastar franquia.
  const { data: cur, error: ce } = await page(1);
  if (ce) rpcError(ce);
  if (!cur?.last_in || Date.now() - Date.parse(cur.last_in) >= WINDOW_MS) {
    throw new HttpError(409, 'Pelo WhatsApp oficial só dá para responder até 24 horas depois da última mensagem do morador. Peça que ele mande uma mensagem ao condomínio.');
  }
  const svc = serviceClient();
  const { data: channel } = await svc.rpc('meta_channel_phone', { p_tenant: tenantId }).then((r) => r, () => ({ data: null }));
  const phoneId = typeof channel === 'string' && /^\d{5,32}$/.test(channel) ? channel : null;
  if (!phoneId) throw new HttpError(409, 'WhatsApp oficial não está ativo neste condomínio.');
  const { error: ge } = await client.rpc('whatsapp_chat_gate', { p_tenant: tenantId, p_action: 'text' });
  if (ge) rpcError(ge);

  const token = optionalEnv('META_WHATSAPP_ACCESS_TOKEN'), version = optionalEnv('META_WHATSAPP_GRAPH_VERSION');
  if (!token || !/^v\d{1,2}\.\d+$/.test(version || '')) throw new HttpError(503, 'Credencial da Meta não configurada no servidor.');
  const text = withNotice(raw);
  let r: Response;
  try {
    r = await fetch(`https://graph.facebook.com/${version}/${phoneId}/messages`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: phone, type: 'text', text: { body: text, preview_url: false } }) });
  } catch { throw new HttpError(502, 'A Meta não respondeu. Confira na conversa antes de enviar de novo.'); }
  const d: any = await r.json().catch(() => null);
  const id = d?.messages?.[0]?.id;
  if (!r.ok || typeof id !== 'string') {
    throw new HttpError(502, `A Meta recusou a mensagem${Number.isSafeInteger(d?.error?.code) ? ` (código ${d.error.code})` : ''}.`);
  }
  await logMetaChat(svc, { phoneId, id, phone, fromMe: true, text, kind: 'panel' });
  return json({ sent: true, id });
}
