/**
 * Recebimento em lote no servidor: lê e registra os itens enviados pela portaria, fora da tela.
 * Cada item usa as MESMAS regras do recebimento normal, executadas como o porteiro do lote (RPCs batch_*):
 * franquia de OCR → leitura → correspondência com moradores → registro só com "matched". O resto vira pendência.
 * Chamado pelo /api/jobs/tick (a cada minuto) e logo após o envio do lote (POST /api/ocr/analyze-label kind 'batch-run').
 */
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { checkBlockPair, reviewCandidate, type OcrMode, type PipelineDeps } from './ocr/pipeline.js';
import { localWithD, verifySecondD, type CheckD } from './ocr/hybrid-d.js';
import { aiLog, type AiLog } from './ai-log.js';

export interface Label {
  carrier: string; recipientName: string | null; block: string | null; unit: string | null;
  trackingCode: string | null; alerts: string[];
}
export interface BatchDeps {
  /** Lê a etiqueta (OCR). Lança erro se indisponível. */
  read: (mimeType: string, base64: string, log?: AiLog) => Promise<Label>;
  /** Modo congelado do item (batch_item_mode). Ausente = fluxo atual, sem nenhuma chamada extra. */
  modeFor?: (itemId: string) => Promise<OcrMode>;
  verifyD?: (tenantId:string,op:string) => CheckD;
  /** Pipeline local (mesma regra da leitura individual). Só usado nos modos novos; no híbrido roda como 'local'. */
  local?: (svc: SupabaseClient, itemId: string, tenantId: string, mode: OcrMode) => Omit<PipelineDeps, 'match'>;
  /**
   * Segunda opção do híbrido: o fluxo ATUAL do Gemini (um modelo, uma chamada por item, orçamento do condomínio).
   * Devolve a leitura normalizada ou null (recusa de orçamento/falha: vale a pendência do leitor local).
   */
  second?: (tenantId: string, op: string, mime: string, base64: string, reason: string, log?: AiLog) => Promise<Label | null>;
}
const NEW_MODES = new Set<OcrMode>(['hybrid', 'local', 'economy']);
/** Janela do leitor local por item do lote (variante B: ~4,2 s de motor + rede), contada quando chega a vez do item. */
const BATCH_LOCAL_WINDOW_MS = 10000;

// O serviço local tem um leitor e fila curta: o lote manda UMA foto por vez (por instância), deixando a fila livre
// para a leitura individual da portaria. A segunda opção (Gemini) não entra nesta fila.
let localTail: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const run = localTail.then(fn, fn);
  localTail = run.catch(() => {});
  return run;
}
export interface Claimed { id: string; batch_id: string; tenant_id: string; position: number; photo_path: string; attempts: number; carrier: string | null }

const BUCKET = 'tenant-private';
const CONCURRENCY = Math.min(8, Math.max(1, Number(process.env.BATCH_CONCURRENCY) || 4));

async function rpc<T = any>(svc: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await svc.rpc(fn, args);
  if (error) throw Object.assign(new Error(error.message || fn), { code: error.code });
  return data as T;
}

/**
 * Modos novos: leitura local (+ reserva no híbrido) → hipóteses → conferência no cadastro → SUGESTÃO para o operador.
 * Nunca chama batch_receive: item claro fica "pronto para conferir" (ready_to_confirm); dúvida fica pendente.
 */
async function processItemNew(svc: SupabaseClient, deps: BatchDeps, it: Claimed, mode: OcrMode, bytes: Buffer, log: AiLog): Promise<'review' | 'error'> {
  const result = (status: 'review' | 'error', reason: string, ocr: unknown, unit: string | null) =>
    rpc(svc, 'batch_item_result', { p_item: it.id, p_status: status, p_reason: reason, p_ocr: ocr, p_unit: unit, p_attempt: it.attempts }).then(() => status);
  if (!(await rpc<boolean>(svc, 'batch_consume_ocr_op', { p_item: it.id, p_mode: mode }))) return result('review', 'ocr_unavailable', null, null);
  const op = `item:${it.id}`;
  // Híbrido: leitor local primeiro (sem Gemini dentro do pipeline); sem sugestão segura, a segunda opção abaixo.
  const pipeMode: OcrMode = mode === 'hybrid' ? 'local' : mode;
  const check: PipelineDeps['match'] = (name, hyps) => rpc(svc, 'batch_match_hypotheses', { p_item: it.id, p_name: name, p_hyps: hyps });
  const verify = mode==='hybrid' ? deps.verifyD?.(it.tenant_id,op) : undefined;
  const {result:r,d} = await oneAtATime(() => localWithD({
    ...deps.local!(svc, it.id, it.tenant_id, pipeMode), match: check,
  }, { bytes, mime: 'image/jpeg', mode: pipeMode, deadlineAt: performance.now() + BATCH_LOCAL_WINDOW_MS, requestId: op },verify));
  log.local(r);
  if (d?.action==='visual' && verify && deps.second) {
    const label = await deps.second(it.tenant_id,op,'image/jpeg',bytes.toString('base64'),r.localError?'local_failure':'visual_doubt',log).catch(()=>null);
    const second = label && await verifySecondD(label,verify);
    if (second) return result('review',second.match.unit_id?'ready_to_confirm':'needs_review',{
      recipientName:second.recipientName,block:second.block,unit:second.unit,carrier:second.carrier,trackingCode:second.trackingCode,
      alerts:second.alerts.slice(0,4),suggestion:{decision:second.decision,reasons:second.reviewReasons,bulk:false,engine:'gemini',mode,second_option:true},
    },second.match.unit_id);
  }
  const suggest = r.decision.decision === 'suggest';
  // Conflito de cadastro (duas orientações, nome de outra unidade…) é dúvida real: vai para a portaria, sem Gemini.
  if (!d && mode === 'hybrid' && !suggest && !r.decision.conflict && !reviewCandidate(r) && deps.second) {
    const label = await deps.second(it.tenant_id, op, 'image/jpeg', bytes.toString('base64'), r.localError ? 'local_failure' : 'no_destination', log).catch(() => null);
    if (label) {
      const pair = await checkBlockPair(check, label.recipientName, label.block, label.unit);
      if (pair) return result('review', 'needs_review', {
        recipientName: label.recipientName, block: null, unit: label.unit, carrier: label.carrier,
        trackingCode: label.trackingCode, alerts: label.alerts.slice(0, 4),
        suggestion: { decision: 'review', hint: pair.reason, bulk: false, engine: 'gemini', candidate_unit: pair.candidate, mode, second_option: true },
      }, null);
      const match = await rpc<any>(svc, 'batch_match', { p_item: it.id, p_name: label.recipientName, p_block: label.block, p_unit: label.unit });
      const ok = match?.status === 'matched' && !!match.unit_id;
      const alerts = label.alerts.slice(0, 4);
      const ocr = { recipientName: label.recipientName, block: label.block, unit: label.unit, carrier: label.carrier,
        trackingCode: label.trackingCode, alerts,
        suggestion: { decision: ok ? 'suggest' : 'review', reasons: alerts, hint: null, bulk: ok && !alerts.length,
          engine: 'gemini', candidate_unit: ok ? null : match?.unit_id || null, mode, second_option: true } };
      // Nunca registra aqui: casou = "pronto para conferir"; senão a pendência leva o motivo do cadastro (texto na tela).
      return result('review', ok ? 'ready_to_confirm' : String(match?.status || 'not_found'), ocr, ok ? match.unit_id : null);
    }
  }
  const ocr = { recipientName: r.label.recipientName, block: r.label.block, unit: r.label.unit, carrier: r.label.carrier,
    trackingCode: r.label.trackingCode, alerts: r.label.alerts.slice(0, 4),
    suggestion: { decision: r.decision.decision, reasons: r.decision.reasons.slice(0, 4), hint: r.decision.hint, bulk: suggest && r.decision.bulkEligible,
      engine: r.engine, candidate_unit: reviewCandidate(r), mode } };
  return result('review', suggest ? 'ready_to_confirm' : 'needs_review', ocr, suggest ? r.decision.unitId : null);
}

/** Um item: OCR → correspondência → registro (matched) ou pendência. Nunca lança: o resultado vai para o banco. */
export async function processItem(svc: SupabaseClient, deps: BatchDeps, it: Claimed): Promise<'done' | 'review' | 'error'> {
  const mode: OcrMode = deps.modeFor ? await deps.modeFor(it.id).catch(() => 'current' as OcrMode) : 'current';
  const out = await processItemCurrentOrNew(svc, deps, it, mode);
  // Comparação silenciosa: enfileirada DEPOIS do resultado oficial; falha nunca afeta o item.
  if (mode === 'shadow' && out !== 'error') await svc.rpc('ocr_shadow_enqueue', { p_tenant: it.tenant_id, p_flow: 'batch', p_ref: it.id, p_item: it.id }).then(() => {}, () => {});
  return out;
}

async function processItemCurrentOrNew(svc: SupabaseClient, deps: BatchDeps, it: Claimed, mode: OcrMode): Promise<'done' | 'review' | 'error'> {
  const review = async (reason: string, ocr: unknown = null, unit: string | null = null, status: 'review' | 'error' = 'review') => {
    await rpc(svc, 'batch_item_result', { p_item: it.id, p_status: status, p_reason: reason, p_ocr: ocr, p_unit: unit, p_attempt: it.attempts });
    return status;
  };
  let log: AiLog | null = null;
  try {
    const { data: file, error: fe } = await svc.storage.from(BUCKET).download(it.photo_path);
    if (fe || !file) return await review('photo_missing', null, null, 'error');
    const bytes = Buffer.from(await file.arrayBuffer());
    log = aiLog(() => svc, { tenant: it.tenant_id, op: `item:${it.id}`, flow: 'lote', data: bytes, attempt: it.attempts });
    if (NEW_MODES.has(mode) && deps.local) return await processItemNew(svc, deps, it, mode, bytes, log);
    if (!(await rpc<boolean>(svc, 'batch_consume_ocr', { p_item: it.id }))) return await review('ocr_unavailable');
    let label: Label;
    try { label = await deps.read('image/jpeg', bytes.toString('base64'), log); }
    catch { return await review('ocr_failed'); }
    const ocr = { recipientName: label.recipientName, block: label.block, unit: label.unit, carrier: label.carrier,
      trackingCode: label.trackingCode, alerts: label.alerts.slice(0, 4) };
    const match = await rpc<any>(svc, 'batch_match', { p_item: it.id, p_name: label.recipientName, p_block: label.block, p_unit: label.unit });
    if (match?.status !== 'matched' || !match.unit_id) return await review(String(match?.status || 'not_found'), ocr, match?.unit_id || null);
    try {
      const result = await rpc(svc, 'batch_receive', { p_item: it.id, p_unit: match.unit_id, p_recipient: label.recipientName,
        p_carrier: it.carrier || label.carrier || 'Outra', p_tracking: label.trackingCode });
      if (result?.review) return 'review'; // O banco já guardou a suspeita e a leitura na mesma transação.
    } catch (e: any) {
      return await review(String(e?.message || 'Falha ao registrar').slice(0, 300), ocr, match.unit_id, 'error');
    }
    return 'done';
  } catch (e: any) {
    // Porteiro sem permissão agora (turno encerrado, acesso removido): não adianta repetir; vira pendência na hora.
    if (e?.code === '42501') return await review('no_permission').catch(() => 'error' as const);
    // Falha de infraestrutura (banco/storage): o item volta para a fila quando o lock vencer (até 3 tentativas).
    console.error('[batch] item', it.id, e?.message || e);
    return 'error';
  } finally { await log?.flush(); }
}

/** Impressão do arquivo guardado. null = não foi possível ler agora (nunca tratado como "igual" nem como "diferente"). */
async function digest(svc: SupabaseClient, path: string): Promise<string | null> {
  const { data, error } = await svc.storage.from(BUCKET).download(path).then((r) => r, (e) => ({ data: null, error: e }));
  return error || !data ? null : createHash('sha256').update(Buffer.from(await data.arrayBuffer())).digest('hex');
}

interface PhotoJob { id: string; tenant_id: string; package_id: string; photo_path: string; token: string; dest: string; attempts: number }
/**
 * Foto do item registrado: vai para a pasta da encomenda e vira o anexo da etiqueta. Falha não desfaz o registro.
 * O banco entrega cada item a uma execução por vez e o destino é fixo por item: repetir nunca cria outra cópia.
 * O original só sai depois de a cópia ter sido conferida byte a byte e vinculada.
 */
export async function movePhotos(svc: SupabaseClient, limit: number) {
  const out = { moved: 0, repeated: 0, conflict: 0, failed: 0 };
  for (const p of await rpc<PhotoJob[]>(svc, 'batch_photo_claim', { p_limit: limit })) {
    let conflict = false;
    try {
      const source = await digest(svc, p.photo_path);
      const { error: ce } = source ? await svc.storage.from(BUCKET).copy(p.photo_path, p.dest) : { error: null };
      const copy = await digest(svc, p.dest);
      if (!copy) throw new Error(ce?.message || (source ? 'Cópia não encontrada' : 'Foto original indisponível'));
      // Destino já existia com outro conteúdo: para aqui, sem sobrescrever e sem apagar nada.
      if (source && source !== copy) { conflict = true; throw new Error('O arquivo final já existe com conteúdo diferente.'); }
      const r = await rpc<string>(svc, 'batch_photo_attach', { p_item: p.id, p_token: p.token, p_path: p.dest });
      if (r === 'criado') out.moved++; else if (r === 'conflito') out.conflict++; else out.repeated++;
      // Limpeza do temporário (regra já existente), só com original e cópia iguais e vínculo confirmado.
      if (source && p.photo_path !== p.dest && (r === 'criado' || r === 'existente')) await svc.storage.from(BUCKET).remove([p.photo_path]).then(() => {}, () => {});
    } catch (e: any) {
      if (conflict) out.conflict++; else out.failed++;
      console.error('[batch] foto', p.id, e?.message || e);
      await svc.rpc('batch_photo_fail', { p_item: p.id, p_token: p.token, p_note: String(e?.message || 'falha').slice(0, 200), p_conflict: conflict }).then(() => {}, () => {});
    }
  }
  return out;
}

/**
 * Processa itens até acabar a fila ou o tempo. batchId: só aquele lote (disparo logo após o envio).
 * Devolve contagens para o relatório do worker.
 */
export async function runBatches(svc: SupabaseClient, deps: BatchDeps, opts: { budgetMs?: number; batchId?: string | null } = {}) {
  const until = Date.now() + (opts.budgetMs ?? 35_000);
  const out = { done: 0, review: 0, error: 0, photos: 0, photo_issues: 0 };
  while (Date.now() < until - 15_000) {   // 15 s de folga: uma leitura não passa do tempo da função
    const items = await rpc<Claimed[]>(svc, 'batch_claim_items', { p_limit: CONCURRENCY * 2, p_batch: opts.batchId || null });
    if (!items.length) break;
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
      while (next < items.length) { const r = await processItem(svc, deps, items[next++]); out[r]++; }
    }));
  }
  const photos = await movePhotos(svc, 40).catch(() => null);
  out.photos = photos?.moved ?? 0;
  out.photo_issues = photos ? photos.conflict + photos.failed : 1;
  return out;
}
