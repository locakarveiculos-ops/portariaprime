/**
 * Consumidor da COMPARAÇÃO SILENCIOSA (shadow). Roda depois do trabalho oficial, com prioridade e orçamento baixos.
 * - Só fala com o banco por uma lista fechada de RPCs (fila + conferência somente leitura). Qualquer outra RPC é negada
 *   aqui E no banco (papel ocr_eval sem grant), inclusive batch_receive, batch_item_result, franquia, QR e avisos.
 * - Lê a foto já existente do item (sem gravar segunda cópia) só para o serviço local; nada de Gemini.
 * - Guarda só ids, decisão, presença de campos e tempos (sem texto lido, nome, endereço ou rastreio).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { runLabelPipeline } from './pipeline.js';
import type { LocalReader } from './local-client.js';

export const SHADOW_RPCS = new Set(['ocr_shadow_claim', 'ocr_shadow_match', 'ocr_shadow_complete']);

/** Acesso restrito: lança antes de sair do processo se o código tentar outra RPC. */
export function shadowDb(rpcClient: Pick<SupabaseClient, 'rpc'>) {
  return async <T = any>(fn: string, args: Record<string, unknown>): Promise<T> => {
    if (!SHADOW_RPCS.has(fn)) throw Object.assign(new Error(`RPC não permitida na comparação: ${fn}`), { code: 'SHADOW_DENIED' });
    const { data, error } = await rpcClient.rpc(fn, args);
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
    return data as T;
  };
}

export async function runShadow(rpcClient: Pick<SupabaseClient, 'rpc'>, download: (path: string) => Promise<Buffer | null>, reader: LocalReader,
  opts: { budgetMs?: number; limit?: number } = {}) {
  const db = shadowDb(rpcClient);
  const until = performance.now() + (opts.budgetMs ?? 8_000);
  const out = { done: 0, failed: 0 };
  while (performance.now() < until - 3_000) {
    const jobs = await db<{ id: string; tenant_id: string; item_id: string | null; photo_path: string | null }[]>('ocr_shadow_claim', { p_limit: opts.limit ?? 2 });
    if (!jobs.length) break;
    for (const j of jobs) {
      try {
        const bytes = j.photo_path ? await download(j.photo_path) : null;
        if (!bytes) { await db('ocr_shadow_complete', { p_job: j.id, p_status: 'failed', p_result: { error: 'photo_missing' } }); out.failed++; continue; }
        const r = await runLabelPipeline({ reader, match: (name, hyps) => db('ocr_shadow_match', { p_job: j.id, p_name: name, p_hyps: hyps }) },
          { bytes, mime: 'image/jpeg', mode: 'local', deadlineAt: performance.now() + 6_000, requestId: `shadow:${j.id}` });
        await db('ocr_shadow_complete', { p_job: j.id, p_status: 'done', p_result: {
          decision: r.decision.decision, klass: r.decision.klass, unit_id: r.decision.unitId, bulk: r.decision.bulkEligible,
          would_call_gemini: r.decision.klass === 'B' && r.decision.decision !== 'suggest',
          fields: { recipient: !!r.label.recipientName, complement: !!r.label.complement, tracking: !!r.label.trackingCode },
          local_error: r.localError, timings: r.timings, version: r.version ? `${r.version.rec}@${(r.version as any).rec_engine || 'paddle'}` : null } });
        out.done++;
      } catch (e: any) {
        if (e?.code === 'SHADOW_DENIED') throw e;
        await db('ocr_shadow_complete', { p_job: j.id, p_status: 'failed', p_result: { error: String(e?.code || 'error').slice(0, 40) } }).catch(() => {});
        out.failed++;
      }
      if (performance.now() > until - 3_000) break;
    }
  }
  return out;
}
