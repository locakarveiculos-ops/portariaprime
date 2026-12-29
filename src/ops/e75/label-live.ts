/** Etiqueta conferida (A3) ligada à captura do lote. Desligado: não carrega nada, não mede e não consulta. Falha aqui nunca aparece como erro do lote. */
import { useEffect, useRef, useState } from 'react';
import { newKey, rpc } from '../../lib/api';
import type { UploadState } from '../../lib/upload-queue';
import type { Checked, Issue, Seen } from './label-check';

export interface LabelNote { issues: Issue[]; repeatOf?: string }
export interface Repeated { position: number; of: number }
interface Mark { blob?: Blob; tap: number; ready: number; sending?: number; sent?: number; item?: string; result?: Checked | null; done?: boolean }
export const ISSUE_TEXT: Record<Issue, string> = { sem_nitidez: 'sem nitidez', cortada: 'com a etiqueta cortada', reflexo: 'com reflexo', repetida: 'parecida com outra foto do lote' };

function create(tenant: string, onNote: (key: string, n: LabelNote | null) => void, onServer: (l: Repeated[]) => void) {
  const marks = new Map<string, Mark>(), seen: Seen[] = [], outbox: string[] = []; let queue: { add: (k: string) => void; close: () => void } | null = null, closed = false, timer: ReturnType<typeof setTimeout> | undefined, batch = '', last = 0, making = 0;
  // Só mede quando a captura sossega: nenhuma foto sendo preparada e 600 ms desde a última.
  const quiet = async () => { while (!closed && (making > 0 || performance.now() - last < 600)) await new Promise((r) => setTimeout(r, 200)); };
  const lib = import('./label-check').then((m) => { if (closed) return null; queue = m.createLabelQueue<Checked>({ max: 40, idle: async () => { await quiet(); await m.whenIdle(); }, analyze: (k) => { const b = marks.get(k)?.blob; if (!b) throw new Error('foto removida'); return m.checkPhoto(b); }, onResult: (k, r) => {
    const mark = marks.get(k); if (!mark) return; mark.result = r; mark.blob = undefined; if (!r) return;
    const x: Seen = { key: k, shape: r.shape, code: r.code }, same = m.findRepeat(seen, x); seen.push(x); if (r.issues.length || same) onNote(k, { issues: same ? [...r.issues, 'repetida'] : r.issues, repeatOf: same?.key }); collect(k); } }); return queue; }).catch(() => null);
  const collect = (k: string) => { const m = marks.get(k); if (!m || m.done || !m.item || !m.sent || !m.result) return; m.done = true; outbox.push(k); clearTimeout(timer); if (outbox.length >= 10) void flush(); else timer = setTimeout(() => void flush(), 1500); };
  const flush = async () => {
    clearTimeout(timer); const keys = outbox.splice(0, 40); if (!keys.length || !batch) return; const now = performance.now(), ms = (a?: number, b?: number) => Math.max(0, Math.round((b ?? 0) - (a ?? 0)));
    const items = keys.map((k) => { const m = marks.get(k)!, r = m.result!; return { item_id: m.item, sharpness: r.sharpness, glare: r.glare, cut: r.cut, issues: r.issues, shape: r.shape, code: r.code, ms_check: r.ms, ms_prepare: ms(m.tap, m.ready), ms_queue: ms(m.ready, m.sending), ms_upload: ms(m.sending, m.sent), age_ms: ms(m.tap, now) }; });
    // Sem nova tentativa: perder uma medida não muda o lote.
    try { const r = await rpc<{ repeated: Repeated[] }>('ops_do', { p_tenant: tenant, p_area: 'label_check', p_action: 'report', p_request: newKey(), p_data: { batch_id: batch, items } }); if (!closed) onServer(r.repeated || []); } catch { /* observação */ }
  };
  return {
    /** Foto entrando no preparo; devolve o que chamar quando terminar, com ou sem erro. */
    begin() { making++; last = performance.now(); let open = true; return () => { if (open) { open = false; making--; last = performance.now(); } }; },
    shot(key: string, blob: Blob, tap: number) { marks.set(key, { blob, tap, ready: performance.now() }); void lib.then((q) => q?.add(key)); },
    state(key: string, s: UploadState) { const m = marks.get(key); if (!m) return; if (s === 'sending') m.sending = performance.now(); if (s === 'sent') { m.sent = performance.now(); collect(key); } },
    item(key: string, item: string | undefined, id: string) { batch = id; const m = marks.get(key); if (m) m.item = item; },
    drop(key: string) { marks.delete(key); const i = seen.findIndex((s) => s.key === key); if (i >= 0) seen.splice(i, 1); onNote(key, null); },
    flush() { void flush(); },
    close() { void flush(); closed = true; queue?.close(); },
  };
}
export type LabelApi = ReturnType<typeof create>;

export function useLabelCheck(on: boolean, tenant: string) {
  const [notes, setNotes] = useState<Record<string, LabelNote>>({}), [repeated, setRepeated] = useState<Repeated[]>([]), api = useRef<LabelApi | null>(null);
  useEffect(() => {
    if (!on) return;
    const a = create(tenant, (k, n) => setNotes((all) => { const x = { ...all }; if (n) x[k] = n; else delete x[k]; return x; }), setRepeated); api.current = a;
    return () => { a.close(); if (api.current === a) api.current = null; };
  }, [on, tenant]);
  return { api, notes, repeated };
}
