/**
 * Envio de mensagens interativas (botões, listas e mídia) pela Evolution API v2 do condomínio.
 * Nunca usa Whaileys; sempre usa a instância Evolution própria do condomínio (pp-<tenant>).
 * Se o provedor ou aparelho recusar o payload interativo, faz fallback automático para texto numerado.
 */
import { optionalEnv } from './env.js';
import type { Card } from './whatsapp-card.js';

function evoConfig() {
  const base = (optionalEnv('EVOLUTION_API_URL') || '').replace(/\/+$/, '');
  const key = optionalEnv('EVOLUTION_API_KEY') || '';
  return base && key ? { base, key } : null;
}

function normalizeDest(to: string): string {
  if (/@(s\.whatsapp\.net|lid)$/.test(to)) return to;
  const d = to.replace(/\D/g, '');
  return d.startsWith('55') ? d : `55${d}`;
}

async function postEvo(instance: string, path: string, body: Record<string, unknown>, timeoutMs = 20_000): Promise<{ ok: boolean; status: number; data: any }> {
  const cfg = evoConfig();
  if (!cfg) throw new Error('Evolution não configurada.');
  const r = await fetch(`${cfg.base}${path}/${encodeURIComponent(instance)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: cfg.key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data };
}

/** Garante títulos únicos nos botões (a Evolution recusa displayText repetido com HTTP 400). */
function uniqueButtons(buttons: { id: string; title: string }[]) {
  const seen = new Set<string>();
  return buttons.slice(0, 3).map((b, idx) => {
    let label = b.title.trim().slice(0, 20) || `Opção ${idx + 1}`;
    if (seen.has(label.toLowerCase())) label = `${idx + 1}. ${label}`.slice(0, 20);
    seen.add(label.toLowerCase());
    return { type: 'reply' as const, displayText: label, id: b.id.slice(0, 200) };
  });
}

export async function sendEvolutionCard(
  instance: string,
  to: string,
  card: Card,
  title = 'Portaria Prime',
): Promise<{ id: string | null; mode: 'buttons' | 'list' | 'text' }> {
  const number = normalizeDest(to);
  const safeTitle = String(title || 'Portaria Prime').replace(/[*_~`]/g, '').trim().slice(0, 60) || 'Portaria Prime';
  const text = String(card.text || '').slice(0, 3900);

  if (card.buttons?.length) {
    const res = await postEvo(instance, '/message/sendButtons', {
      number,
      title: safeTitle,
      description: text,
      footer: 'Autoatendimento do morador',
      buttons: uniqueButtons(card.buttons),
      delay: 500,
    }).catch(() => ({ ok: false, status: 0, data: null }));
    if (res.ok) return { id: res.data?.key?.id || null, mode: 'buttons' };
  } else if (card.sections?.length) {
    const sections = card.sections.slice(0, 10).map((sec, sIdx) => ({
      title: (sec.title || `Opções ${sIdx + 1}`).slice(0, 24),
      rows: sec.rows.slice(0, 10).map((row) => ({
        title: row.title.slice(0, 24),
        description: (row.description || '').slice(0, 72),
        rowId: row.id.slice(0, 200),
      })),
    }));
    const res = await postEvo(instance, '/message/sendList', {
      number,
      title: safeTitle,
      description: text,
      buttonText: (card.buttonText || 'Ver opções').slice(0, 20),
      footerText: 'Autoatendimento do morador',
      sections,
      delay: 500,
    }).catch(() => ({ ok: false, status: 0, data: null }));
    if (res.ok) return { id: res.data?.key?.id || null, mode: 'list' };
  }

  const fallback = await postEvo(instance, '/message/sendText', {
    number,
    text,
    options: { delay: 500, linkPreview: false },
  });
  if (!fallback.ok) throw new Error(`Evolution HTTP ${fallback.status}`);
  return { id: fallback.data?.key?.id || null, mode: 'text' };
}

export async function sendEvolutionMedia(
  instance: string,
  to: string,
  opts: { mediatype: 'image' | 'document'; mimetype: string; mediaBase64: string; fileName?: string; caption?: string },
): Promise<{ id: string | null }> {
  const number = normalizeDest(to);
  const res = await postEvo(instance, '/message/sendMedia', {
    number,
    mediatype: opts.mediatype,
    mimetype: opts.mimetype,
    media: opts.mediaBase64,
    ...(opts.fileName ? { fileName: opts.fileName } : {}),
    ...(opts.caption ? { caption: opts.caption.slice(0, 1000) } : {}),
  }, 30_000);
  if (!res.ok) throw new Error(`Evolution mídia HTTP ${res.status}`);
  return { id: res.data?.key?.id || null };
}
