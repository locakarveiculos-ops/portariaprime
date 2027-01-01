// Demonstração: recebimento em lote "no servidor" simulado no navegador.
// Mesmo contrato das RPCs batch_* reais; a leitura usa as etiquetas fictícias do OCR da demo (acertos e pendências).
import { TENANT } from './mode';
import { store } from './store';
import { demoApi } from './api';
import { HANDLERS, staff, tenant, type Handler } from './rpc';

type Item = { id: string; position: number; status: string; reason: string | null; ocr: any; unit_id: string | null; package_id: string | null;
  photo_path: string; sha: string; idem: string };
type Batch = { id: string; status: 'open' | 'processing' | 'done'; courier: string; carrier: string | null; received_by_name: string;
  created_at: string; submitted_at: string | null; finished_at: string | null; items: Item[] };
const lots = (): (Batch & { owner?: string; discarded?: boolean; draft?: Record<string, Record<string, unknown>> })[] => store.s.batches;
const reading = new Set<string>();
/** Recarregar a página não perde a leitura em andamento: ela continua do ponto em que estava. */
const wake = () => { for (const b of lots()) if (b.status === 'processing' && !reading.has(b.id)) { for (const i of b.items) if (i.status === 'reading') i.status = 'queued'; void work(b); } };
const fail = (m: string): never => { throw new Error(m); };
const find = (id: string) => lots().find((b) => b.id === id && (b.status !== 'open' || b.owner === store.userId)) || fail('Lote não encontrado.');

const unitLabel = (id: string | null) => { const u = id ? store.unit(id) : null; return u ? [u.block, u.label].filter(Boolean).join(' ') : null; };
function status(b: Batch) {
  const n = (s: string) => b.items.filter((i) => i.status === s).length;
  return { id: b.id, status: b.status, courier: b.courier, carrier: b.carrier, received_by_name: b.received_by_name, created_at: b.created_at,
    submitted_at: b.submitted_at, finished_at: b.finished_at, total: b.items.length,
    counts: { queued: n('queued'), reading: n('reading'), done: n('done'), review: n('review'), error: n('error'), discarded: n('discarded') },
    items: b.items.map((i) => { const p = i.package_id ? store.pkg(i.package_id) : null;
      return { id: i.id, position: i.position, status: i.status, reason: i.reason, ocr: i.ocr, unit_id: i.unit_id, package_id: i.package_id,
        photo_path: i.photo_path, unit: unitLabel(p?.unit_id || i.unit_id), storage: null, recipient: p?.recipient_name || i.ocr?.recipientName || null,
        carrier: p?.carrier || i.ocr?.carrier || null }; }) };
}
const finish = (b: Batch) => { if (b.status === 'processing' && !b.items.some((i) => ['queued', 'reading'].includes(i.status))) { b.status = 'done'; b.finished_at = new Date().toISOString(); } };

const normCode = (s?: string | null) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '') || null;
const normName = (s?: string | null) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').trim().replace(/ +/g, ' ') || null;
function findCandidate(unitId: string, recipient: string | null, tracking: string | null, sha: string) {
  const code = normCode(tracking), name = normName(recipient), now = Date.now();
  return store.s.packages.filter((p) => p.unit_id === unitId && ['RECEBIDA', 'ARMAZENADA', 'RETIRADA'].includes(p.status)
    && now - Date.parse(p.received_at) <= 30 * 86_400_000).find((p: any) => {
    const c = normCode(p.tracking_code);
    if ((code && c === code) || (p.label_sha256 && p.label_sha256 === sha)) return true;
    return now - Date.parse(p.received_at) <= 86_400_000 && name && normName(p.recipient_name) === name
      && (!code || !c || (Math.min(c.length, code.length) >= 8 && Math.abs(c.length - code.length) <= 2 && (c.startsWith(code) || code.startsWith(c))));
  }) || null;
}

/** "Servidor" da demo: lê um item a cada 700 ms, como se fosse o worker. */
async function work(b: Batch) {
  if (reading.has(b.id)) return; reading.add(b.id);
  const H = HANDLERS;
  for (const it of b.items) {
    if (it.status !== 'queued') continue;
    it.status = 'reading'; store.changed('packages');
    await new Promise((r) => setTimeout(r, 700));
    const ocr: any = await demoApi('/api/ocr/analyze-label', { tenantId: TENANT, imageBase64: 'data:image/jpeg;base64,AA==', demoVariant: it.position - 1 });
    it.ocr = { recipientName: ocr.recipientName, block: ocr.block, unit: ocr.unit, carrier: ocr.carrier, trackingCode: ocr.trackingCode };
    if (ocr.match?.status === 'matched' && ocr.match.unit_id) {
      const dup = findCandidate(ocr.match.unit_id, ocr.recipientName, ocr.trackingCode, it.sha);
      if (dup) {
        it.ocr = { ...it.ocr, duplicateOf: dup.id, duplicateTracking: dup.tracking_code, duplicateReceivedAt: dup.received_at };
        Object.assign(it, { status: 'review', reason: 'possible_duplicate', unit_id: ocr.match.unit_id });
      } else {
        const r: any = H.receive_and_store({ p_tenant: TENANT, p_idempotency_key: it.idem, p_unit: ocr.match.unit_id, p_tracking: ocr.trackingCode,
          p_carrier: b.carrier || ocr.carrier, p_recipient: ocr.recipientName, p_notes: 'Recebida no lote.', p_storage_location: null,
          p_courier: b.courier, p_received_by_name: b.received_by_name });
        Object.assign(it, { status: 'done', package_id: r.id, unit_id: ocr.match.unit_id });
      }
    } else Object.assign(it, { status: 'review', reason: ocr.match?.status || 'not_found', unit_id: ocr.match?.unit_id || null });
    finish(b); store.changed('packages');
  }
}

export const BATCH_HANDLERS: Record<string, Handler> = {
  batch_create: (a) => {
    tenant(a); staff();
    if (String(a.p_courier || '').trim().length < 2) fail('Informe o nome do entregador.');
    const b = { id: crypto.randomUUID(), owner: store.userId, status: 'open' as const, courier: a.p_courier.trim(), carrier: a.p_carrier || null,
      received_by_name: String(a.p_received_by_name || '').trim(), created_at: new Date().toISOString(), submitted_at: null, finished_at: null, items: [] };
    lots().unshift(b); store.save();
    return { id: b.id, status: b.status };
  },
  batch_add_item: (a) => {
    const b = find(a.p_batch);
    const same = b.items.find((i) => i.sha === a.p_sha);
    if (same) return { id: same.id, status: same.status, position: same.position };
    if (b.status !== 'open') fail('Este lote já foi enviado. Comece outro.');
    if (!store.files.has(a.p_path)) fail('A foto não foi enviada. Tente novamente.');
    const it: Item = { id: crypto.randomUUID(), position: b.items.length + 1, status: 'queued', reason: null, ocr: null, unit_id: null, package_id: null,
      photo_path: a.p_path, sha: a.p_sha, idem: crypto.randomUUID() };
    b.items.push(it); store.save();
    return { id: it.id, status: it.status, position: it.position };
  },
  batch_submit: (a) => {
    const b = find(a.p_batch);
    if (!b.items.length) fail('Fotografe pelo menos uma etiqueta.');
    if (b.status === 'open') { b.status = 'processing'; b.submitted_at = new Date().toISOString(); store.save(); void work(b); }
    return { id: b.id, status: b.status, total: b.items.length, courier: b.courier };
  },
  batch_status: (a) => { wake(); return status(find(a.p_batch)); },
  batch_drafts: (a) => { tenant(a); staff(); return lots().filter((b) => b.status === 'open' && !b.discarded && b.owner === store.userId && b.items.length).map((b) => ({ id: b.id, courier: b.courier, carrier: b.carrier, created_at: b.created_at, total: b.items.length, updated_at: b.created_at })); },
  batch_draft: (a) => { const b = find(a.p_batch); if (b.discarded) fail('Lote não encontrado.'); return { id: b.id, status: b.status, courier: b.courier, carrier: b.carrier, received_by_name: b.received_by_name, created_at: b.created_at, items: b.items.map((i) => ({ id: i.id, position: i.position, photo_path: i.photo_path, sha: i.sha })), data: b.draft?.[store.userId] ?? {} }; },
  batch_draft_save: (a) => { const b = find(a.p_batch); b.draft = { ...b.draft, [store.userId]: { ...b.draft?.[store.userId], ...a.p_data } }; store.save(); return new Date().toISOString(); },
  batch_discard: (a) => { const b = find(a.p_batch); if (b.status !== 'open') fail('Este lote já foi concluído e não pode ser descartado.'); b.discarded = true; store.save(); return null; },
  batch_list: () => (wake(), lots()).filter((b) => b.status !== 'open').map((b) => { const s = status(b);
    return { id: b.id, status: b.status, courier: b.courier, created_at: b.created_at, total: s.total, done: s.counts.done,
      pending: s.counts.review + s.counts.error, processing: s.counts.queued + s.counts.reading }; }),
  batch_resolve_item: (a) => BATCH_HANDLERS.batch_resolve_checked({ ...a, p_candidate: null }),
  batch_resolve_checked: (a) => {
    const b = lots().find((x) => x.items.some((i) => i.id === a.p_item)) || fail('Item não encontrado.');
    const it = b!.items.find((i) => i.id === a.p_item)!;
    if (it.status === 'done') return { package_id: it.package_id, replayed: true };
    const dup = findCandidate(a.p_unit, a.p_recipient, it.ocr?.trackingCode || null, it.sha);
    if (dup && !(it.reason === 'possible_duplicate' && it.ocr?.duplicateOf === dup.id && a.p_candidate === dup.id)) {
      it.ocr = { ...it.ocr, duplicateOf: dup.id, duplicateTracking: dup.tracking_code, duplicateReceivedAt: dup.received_at };
      Object.assign(it, { status: 'review', reason: 'possible_duplicate', unit_id: a.p_unit });
      return { review: true, reason: 'possible_duplicate' };
    }
    {
      const r: any = HANDLERS.receive_and_store({ p_tenant: TENANT, p_idempotency_key: it.idem, p_unit: a.p_unit, p_tracking: it.ocr?.trackingCode || null,
        p_carrier: b!.carrier || it.ocr?.carrier || 'Outra', p_recipient: a.p_recipient, p_notes: 'Recebida no lote.', p_storage_location: null,
        p_courier: b!.courier, p_received_by_name: b!.received_by_name });
      Object.assign(it, { status: 'done', package_id: r.id, unit_id: a.p_unit, reason: null });
      return { package_id: r.id, replayed: false };
    }
  },
  batch_discard_item: (a) => {
    const b = lots().find((x) => x.items.some((i) => i.id === a.p_item)) || fail('Item não encontrado.');
    b!.items.find((i) => i.id === a.p_item)!.status = 'discarded'; store.save();
    return null;
  },
};
