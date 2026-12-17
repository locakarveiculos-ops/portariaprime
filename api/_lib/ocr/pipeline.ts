/**
 * Orquestração comum dos modos novos (individual e lote usam esta MESMA função):
 * leitura local → interpretação → hipóteses de unidade → conferência no cadastro (servidor) → decisão →
 * no máximo UMA consulta de reserva (só híbrido/econômico, com prazo, orçamento e permissão) → decisão final.
 * Nunca registra encomenda: devolve sugestão/pendência para o operador confirmar.
 */
import { parseLocalRead, trackingCarrier, type LocalRead, type ParsedLabel } from './label-parse.js';
import { unitHypotheses, type UnitHypothesis } from './unit-hypotheses.js';
import { decide, type CheckedHypothesis, type DecisionOut, type MatchResult } from './decide.js';
import { LocalOcrError, type LocalReader } from './local-client.js';
import { economyRead, type EconomyResult } from './gemini-economy.js';

export type OcrMode = 'current' | 'shadow' | 'hybrid' | 'local' | 'economy';
export interface RawChecked { idx: number; match: MatchResult; unit_exists: boolean }

export interface PipelineDeps {
  reader: LocalReader;
  /** Conferência no cadastro (match_recipient_hypotheses / batch_match_hypotheses), já com a sessão correta. */
  match: (name: string | null, hyps: { block: string | null; unit: string | null }[]) => Promise<RawChecked[]>;
  gemini?: { models: { generateContent: (req: any) => Promise<any> } } | null;
  budget?: { reserve: (reason: string, model: string) => Promise<{ id?: string; refused?: string }>; finish: (id: string, r: EconomyResult) => Promise<void> } | null;
  now?: () => number;
}

export interface PipelineInput { bytes: Buffer; mime: string; mode: OcrMode; deadlineAt: number; requestId: string }

export interface PipelineResult {
  label: Omit<ParsedLabel, 'local'> & { match: MatchResult | null };
  decision: DecisionOut;
  engine: 'paddle' | 'paddle+gemini' | 'gemini' | 'none';
  external: { called: boolean; status?: EconomyResult['status']; refused?: string; usage?: Record<string, number> | null; model?: string | null };
  localError: string | null;
  version: LocalRead['version'] | null;
  timings: Record<string, number>;
}

const MIN_GEMINI_MS = 2500;     // sem tempo útil, não inicia chamada externa
const RETURN_MARGIN_MS = 350;   // conferência + resposta depois da reserva
const norm = (s: string | null | undefined) => (s || '').normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function toChecked(hyps: UnitHypothesis[], raw: RawChecked[]): CheckedHypothesis[] {
  return raw.filter((r) => r.idx >= 0 && hyps[r.idx]).map((r) => ({ hypothesis: hyps[r.idx], match: r.match, unitExists: !!r.unit_exists }));
}

async function evaluate(deps: PipelineDeps, label: ParsedLabel, extraAlerts: string[] = [], opts: { localFailed?: boolean } = {}) {
  const { hypotheses, alerts } = unitHypotheses({ complement: label.complement, block: label.block, unit: label.unit, complementScore: label.local.complementScore });
  const raw = await deps.match(label.recipientName, hypotheses.map((h) => ({ block: h.block, unit: h.unit })));
  const checked = toChecked(hypotheses, raw);
  const nameOnly = raw.find((r) => r.idx === -1)?.match || null;
  let d = decide(label, checked, [...alerts, ...extraAlerts], opts);
  if (!hypotheses.length && nameOnly && d.decision === 'review' && !d.match) d = { ...d, match: nameOnly };
  const chosen = checked.find((c) => c.match.unit_id && c.match.unit_id === d.unitId)?.hypothesis || hypotheses[0] || null;
  return { d, hypotheses, checked, chosen };
}

const emptyLabel = (): ParsedLabel => ({ carrier: 'Outra', recipientName: null, senderName: null, block: null, unit: null, complement: null,
  trackingCode: null, orderNumber: null, invoiceNumber: null, evidence: [], alerts: [], confidence: 0,
  local: { recipientScore: null, complementScore: null, recipientBox: null, complementBox: null, complementAltConflict: false, complementAlt: null,
    destinationFound: false, trackingCandidates: 0, qualityWarnings: [], injectedTextIgnored: false } });

export async function runLabelPipeline(deps: PipelineDeps, input: PipelineInput): Promise<PipelineResult> {
  const now = deps.now || (() => performance.now());
  const t0 = now();
  const timings: Record<string, number> = {};
  let local: LocalRead | null = null, localError: string | null = null;
  if (input.mode !== 'economy') {
    try {
      local = await deps.reader.read(input.bytes, input.mime, { deadlineMs: Math.max(300, input.deadlineAt - now() - 1200), requestId: input.requestId });
    } catch (e) { localError = e instanceof LocalOcrError ? e.kind : 'unavailable'; }
    timings.local = now() - t0;
  } else localError = 'skipped_economy';
  let label = local ? parseLocalRead(local) : emptyLabel();
  const t1 = now();
  let ev = await evaluate(deps, label, [], { localFailed: !local });
  timings.match = now() - t1;
  let engine: PipelineResult['engine'] = local ? 'paddle' : 'none';
  const external: PipelineResult['external'] = { called: false };

  const mayCall = (input.mode === 'hybrid' || input.mode === 'economy') && !!deps.gemini && !!deps.budget;
  if (ev.d.decision === 'fallback' && mayCall) {
    const left = input.deadlineAt - now() - RETURN_MARGIN_MS;
    if (left < MIN_GEMINI_MS) external.refused = 'no_time';
    else {
      const model = process.env.GEMINI_OCR_ECONOMY_MODEL || 'gemini-3.5-flash-lite';
      const res = await deps.budget!.reserve(ev.d.klass === 'B' && !local ? 'local_failure' : 'visual_doubt', model);
      if (!res.id) external.refused = res.refused || 'refused';
      else {
        // Só o recorte do destino (com margem para distinguir remetente); sem caixa, a foto inteira reduzida.
        const tc = now();
        const b = label.local.recipientBox || label.local.complementBox;
        const c = label.local.complementBox || label.local.recipientBox;
        const box: [number, number, number, number] = b && c
          ? [Math.max(0, Math.min(b[0], c[0]) - 0.05), Math.max(0, Math.min(b[1], c[1]) - 0.06), Math.min(1, Math.max(b[2], c[2]) + 0.05), Math.min(1, Math.max(b[3], c[3]) + 0.06)]
          : [0, 0, 1, 1];
        let img = input.bytes, mime = input.mime;
        try { img = await deps.reader.crop(input.bytes, input.mime, box, { deadlineMs: 600 }); mime = 'image/jpeg'; } catch { /* sem serviço: imagem original */ }
        timings.crop = now() - tc;
        const tg = now();
        const g = await economyRead(deps.gemini!, img, mime, input.deadlineAt - now() - RETURN_MARGIN_MS);
        timings.gemini = now() - tg;
        await deps.budget!.finish(res.id, g).catch(() => {});
        Object.assign(external, { called: true, status: g.status, usage: g.usage, model: g.modelReturned });
        if (g.status === 'ok' && g.data && !g.data.illegible && (g.data.complement || g.data.block || g.data.unit || g.data.recipientName)) {
          const prev = label;
          const tracking = label.trackingCode || (g.data.trackingCode && trackingCarrier(norm(g.data.trackingCode)) ? norm(g.data.trackingCode) : null);
          label = { ...label, recipientName: label.recipientName || g.data.recipientName, complement: g.data.complement || label.complement,
            block: g.data.block, unit: g.data.unit, trackingCode: tracking,
            alerts: [...label.alerts.filter((a) => !/Duas leituras/.test(a)), 'Lido com apoio da consulta de reserva: confira com atenção.'],
            local: { ...label.local, complementAltConflict: false, qualityWarnings: [], complementScore: null } };
          const t2 = now();
          const ev2 = await evaluate(deps, label);
          timings.match2 = now() - t2;
          engine = local ? 'paddle+gemini' : 'gemini';
          // Reserva não decide sozinha: inconciliável com a leitura local, ou sem destino único → revisão; nunca coletivo.
          const localComp = norm(prev.complement), gComp = norm(g.data.complement);
          const irreconcilable = !!(localComp && gComp && localComp !== gComp && !prev.local.complementAltConflict && ev.d.unitId && ev2.d.unitId && ev.d.unitId !== ev2.d.unitId);
          ev = { ...ev2, d: { ...ev2.d, decision: ev2.d.decision === 'suggest' && !irreconcilable ? 'suggest' : 'review', bulkEligible: false,
            reasons: irreconcilable ? [...ev2.d.reasons, 'Leitura local e reserva levam a unidades diferentes.'] : ev2.d.reasons } };
        } else {
          ev = { ...ev, d: { ...ev.d, decision: 'review', reasons: [...ev.d.reasons, g.status === 'timeout_uncertain'
            ? 'Consulta de reserva sem resposta no prazo.' : g.status === 'ok' ? 'Reserva também não encontrou informação legível.' : 'Consulta de reserva indisponível.'] } };
        }
      }
    }
  }
  if (ev.d.decision === 'fallback') {
    ev = { ...ev, d: { ...ev.d, decision: 'review', reasons: [...ev.d.reasons, ...(external.refused ? [`Sem consulta de reserva (${external.refused}).`] : [])] } };
  }
  timings.total = now() - t0;
  const { local: _l, ...fields } = label;
  return {
    label: { ...fields, block: ev.chosen?.block ?? null, unit: ev.chosen?.unit ?? null, match: ev.d.match },
    decision: ev.d, engine, external, localError, version: local?.version ?? null,
    timings: Object.fromEntries(Object.entries(timings).map(([k, v]) => [k, Math.round(v)])),
  };
}
