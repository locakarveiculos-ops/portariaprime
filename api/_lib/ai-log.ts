/**
 * Medição da leitura de etiquetas: uma linha por chamada, para o Super Admin. Nunca muda o resultado nem segura a resposta:
 * grava uma vez, com prazo curto, e falha em silêncio. Sem imagem, texto ou dado da etiqueta; a foto vira uma impressão irreversível.
 */
import { createHash } from 'node:crypto';

export interface AiCall { engine: 'gemini' | 'local'; model?: string | null; attempt?: number; status: 'ok' | 'erro' | 'tempo' | 'invalida'; ms?: number; reason?: string; usage?: any }
export interface AiLog { add: (c: AiCall) => void; local: (r: any) => void; flush: () => Promise<void> }

const WAIT_MS = 1500;
const n = (v: unknown) => (Number.isSafeInteger(v) ? v : null);

/** client é função: sem leitura medida, nenhum cliente é criado. attempt: tentativa do item (reprocessamento). */
export function aiLog(client: () => any, base: { tenant: string; op: string; flow: 'individual' | 'lote' | 'cnh'; data: string | Buffer; attempt?: number }): AiLog {
  const calls: Record<string, unknown>[] = [];
  let hash: string | null = null;
  const add = (c: AiCall) => {
    try {
      hash ??= createHash('sha256').update(base.tenant).update(typeof base.data === 'string' ? Buffer.from(base.data, 'base64') : base.data).digest('hex').slice(0, 32);
      calls.push({ tenant: base.tenant, op: base.op, flow: base.flow, hash, engine: c.engine, model: c.model ?? null, attempt: Math.max(c.attempt ?? 1, base.attempt ?? 1), status: c.status, reason: c.reason ?? null, ms: n(c.ms),
        in: n(c.usage?.promptTokenCount), out: n(c.usage?.candidatesTokenCount), think: n(c.usage?.thoughtsTokenCount), cache: n(c.usage?.cachedContentTokenCount) });
    } catch { /* medição não interfere */ }
  };
  return {
    add,
    /** Resultado do leitor local (PaddleOCR), do jeito que o pipeline devolve. */
    local: (r) => { if (r) add({ engine: 'local', model: typeof r.version === 'string' ? r.version : 'paddleocr', status: r.localError ? (/timeout|deadline/i.test(String(r.localError)) ? 'tempo' : 'erro') : 'ok', ms: Math.round(r.timings?.local ?? 0) }); },
    flush: async () => {
      if (!calls.length) return;
      const batch = calls.splice(0, 20);
      try { await Promise.race([Promise.resolve(client().rpc('ai_calls_log', { p_calls: batch })).then(() => {}, () => {}), new Promise<void>((r) => { const t = setTimeout(r, WAIT_MS); (t as any).unref?.(); })]); } catch { /* medição não interfere */ }
    },
  };
}
