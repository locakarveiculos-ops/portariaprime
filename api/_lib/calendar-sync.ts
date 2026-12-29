/**
 * Leitura de calendário de fonte autorizada (S5). Desligada por padrão: só roda com CALENDAR_SYNC=on no servidor E com a lista de
 * hosts em app.config 'calendar_sync'. O endereço vem do banco, já conferido no cadastro, e é conferido de novo aqui.
 * Nunca segue redirecionamento, nunca passa do tempo ou do tamanho e nunca escreve o endereço em relatório ou registro.
 */
import { createHash } from 'node:crypto';
import { decodeIcs, IcalError, readIcal } from '../../src/lib/ical.js';

export interface Source { id: string; url: string; host: string; timezone: string; timeout_ms: number; max_bytes: number }
type Outcome = 'ok' | 'tempo' | 'tamanho' | 'bloqueado' | 'formato' | 'falha';
type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/** Só https, porta padrão, sem usuário na URL e exatamente o host autorizado. */
export function allowedUrl(raw: string, host: string): boolean {
  try { const u = new URL(raw); return u.protocol === 'https:' && !u.port && !u.username && !u.password && u.hostname === host && /[a-z]/.test(host) && host.includes('.'); } catch { return false; }
}
async function body(r: Response, max: number, stop: AbortController): Promise<Uint8Array | null> {
  if (Number(r.headers.get('content-length') || 0) > max || !r.body) { stop.abort(); return r.body ? null : new Uint8Array(); }
  const parts: Uint8Array[] = [], rd = r.body.getReader(); let n = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; n += value.length; if (n > max) { stop.abort(); return null; } parts.push(value); }
  const out = new Uint8Array(n); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out;
}
export async function readSource(s: Source, fetcher: Fetcher): Promise<{ result: Outcome; events?: unknown[]; hash?: string }> {
  if (!allowedUrl(s.url, s.host)) return { result: 'bloqueado' };
  const stop = new AbortController(); let late = false, timer: ReturnType<typeof setTimeout> | undefined;
  // O prazo cobre conexão e corpo, inclusive quando a fonte ignora o cancelamento.
  const limit = new Promise<never>((_, no) => { timer = setTimeout(() => { late = true; stop.abort(); no(new Error('prazo')); }, s.timeout_ms); });
  try {
    const work = (async () => { const r = await fetcher(s.url, { redirect: 'manual', signal: stop.signal, headers: { Accept: 'text/calendar' } }); return r.status >= 300 && r.status < 400 ? 'bloqueado' as const : r.status !== 200 ? 'falha' as const : body(r, s.max_bytes, stop); })();
    work.catch(() => {}); const got = await Promise.race([work, limit]);
    if (typeof got === 'string') return { result: got }; if (!got) return { result: 'tamanho' };
    const r = readIcal(decodeIcs(got, s.max_bytes), { tz: s.timezone, maxBytes: s.max_bytes });
    // Leitura parcial faria evento parecer cancelado: prefere falhar e manter o que já vale.
    if (r.problems.length || r.truncated) return { result: 'formato' };
    return { result: 'ok', hash: createHash('sha256').update(got).digest('hex'), events: r.events.map(({ uid, rid, seq, stamp, status, title, all_day, start, end }) => ({ uid, rid, seq, stamp, status, title, all_day, start, end })) };
  } catch (e) { return { result: late ? 'tempo' : e instanceof IcalError ? 'formato' : 'falha' }; } finally { clearTimeout(timer); }
}
/** Relatório só com contagens. */
export async function syncCalendars(svc: { rpc: (fn: string, args?: any) => PromiseLike<{ data: any; error: any }> }, fetcher: Fetcher = fetch, limit = 10): Promise<Record<string, number>> {
  const { data, error } = await svc.rpc('calendar_sources_due', { p_limit: limit }), out: Record<string, number> = {};
  if (error) return { erro: 1 };
  for (const s of (data || []) as Source[]) {
    const r = await readSource(s, fetcher), { data: d, error: e } = await svc.rpc('calendar_reconcile', { p_calendar: s.id, p_result: r.result, p_events: r.events ?? null, p_hash: r.hash ?? null });
    const k = e ? 'erro' : d?.error || d?.state || r.result; out[k] = (out[k] || 0) + 1;
  }
  return out;
}
