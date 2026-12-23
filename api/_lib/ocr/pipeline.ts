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
const LOCAL_NET_MARGIN_MS = 300; // rede Vercel↔serviço e interpretação da leitura local
export const LOCAL_MIN_MS = 1500; // abaixo disso a leitura local não tem chance útil

/** Reserva do Gemini: no mínimo 2,5 s, ou o p95 real configurado (OCR_GEMINI_P95_MS) se maior. */
export const geminiReserveMs = () => Math.max(MIN_GEMINI_MS, Number(process.env.OCR_GEMINI_P95_MS) || 0);

/** Tempo máximo do motor local dado o prazo restante; com reserva de Gemini só quando ela pode ser usada. */
export function localBudgetMs(remainingMs: number, withGeminiReserve: boolean): number {
  const reserve = withGeminiReserve ? geminiReserveMs() + RETURN_MARGIN_MS : RETURN_MARGIN_MS;
  return Math.floor(remainingMs - reserve - LOCAL_NET_MARGIN_MS);
}
const norm = (s: string | null | undefined) => (s || '').normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function toChecked(hyps: UnitHypothesis[], raw: RawChecked[]): CheckedHypothesis[] {
  return raw.filter((r) => r.idx >= 0 && hyps[r.idx]).map((r) => ({ hypothesis: hyps[r.idx], match: r.match, unitExists: !!r.unit_exists }));
}

/** Um 1 perdido distingue blocos reais com o mesmo apartamento. O cadastro só pode indicar um candidato manual. */
export async function checkBlockPair(match: PipelineDeps['match'], name: string | null, block: string | null, unit: string | null) {
  const pair = /^0*1?5\s*([A-Z]?)$/i.exec(block?.trim() || '');
  if (!pair || !unit || !/^\d{1,4}[a-z]?$/i.test(unit)) return null;
  const short = `5${pair[1].toUpperCase()}`, long = `1${short}`;
  const rows = await match(name, [{ block: short, unit }, { block: long, unit }]);
  const both = [0, 1].map(idx => rows.find(r => r.idx === idx));
  if (both.some(r => !r)) throw new Error('Conferência de blocos incompleta.');
  if (!both.every(r => r?.unit_exists)) return null;
  const candidates = both.filter(r => r?.match.status === 'matched' && r.match.unit_id && !r.match.alerts?.length);
  const candidate = candidates.length === 1 && !both.some(r => r?.match.status === 'ambiguous') ? candidates[0]!.match.unit_id : null;
  const reason = `Os blocos ${short} e ${long} têm esse apartamento. Confira o primeiro dígito na etiqueta antes de escolher.`;
  return { candidate, reason };
}

/** Sem endereço lido: nome com 2+ palavras, leitura firme, e morador de uma única unidade com nome praticamente igual. */
function nameAloneIsEnough(label: ParsedLabel, m: { status: string; unit_id: string | null; people?: unknown[] }) {
  if (label.local.recoveredRecipient || label.local.injectedTextIgnored || m.status !== 'name_only' || !m.unit_id
      || label.complement || label.local.undecodedAddress || label.local.qualityWarnings.length) return false;
  const words = (label.recipientName || '').split(/\s+/).filter((w) => w.length > 2);
  if (words.length < 2 || (label.local.recipientScore ?? 0) < 0.9) return false;
  const people = ((m.people || []) as { unit_id?: string; score?: number }[]).filter((p) => Number(p.score) >= 0.75);
  return new Set(people.map((p) => p.unit_id)).size === 1 && people.some((p) => p.unit_id === m.unit_id && Number(p.score) >= 0.9);
}

async function evaluate(deps: PipelineDeps, label: ParsedLabel, extraAlerts: string[] = [], opts: { localFailed?: boolean } = {}) {
  const { hypotheses, alerts } = unitHypotheses({ complement: label.complement, block: label.block, unit: label.unit, complementScore: label.local.complementScore });
  const raw = await deps.match(label.recipientName, hypotheses.map((h) => ({ block: h.block, unit: h.unit })));
  const checked = toChecked(hypotheses, raw);
  const nameOnly = raw.find((r) => r.idx === -1)?.match || null;
  let d = decide(label, checked, [...alerts, ...extraAlerts], opts);
  if (!hypotheses.length && nameOnly && d.decision === 'review' && !d.match) {
    // Há informação de endereço, mas não foi possível conferir os dígitos. Não induzir a escolha só pelo nome.
    if (nameOnly.status === 'name_only' && (label.complement || label.local.undecodedAddress)) {
      const reason = 'Endereço incompleto. Confira o bloco e o apartamento antes de escolher a unidade.';
      d = { ...d, conflict: true, match: { status: 'ambiguous', unit_id: null }, hint: reason, reasons: [reason, ...d.reasons] };
    } else d = { ...d, match: nameOnly };
    // Endereço não lido e nome completo de morador de UMA unidade: mesma pré-seleção do fluxo atual (Gemini), sempre
    // com conferência do porteiro e fora da confirmação coletiva.
    if (nameAloneIsEnough(label, nameOnly)) {
      d = { ...d, decision: 'suggest', klass: 'A', unitId: nameOnly.unit_id, conflict: false, bulkEligible: false,
        reasons: ['Endereço não lido: unidade sugerida pelo nome do morador. Confira na etiqueta.'] };
    }
  }
  if (label.local.recoveredComplement) {
    // Leitura recuperada só orienta conferência e nunca entra no lote coletivo; só fica sugerida quando o nome do
    // morador confirma a mesma unidade.
    // Marcador fundido ao bloco: a separação foi inferida. Não devolver um destino pré-selecionado nem candidato.
    if (label.local.fusedMarkers) {
      const reason = 'Bloco e apartamento sem separação. Confira os dígitos na etiqueta.';
      d = { ...d, decision: 'review', klass: 'C', conflict: true, bulkEligible: false, unitId: null,
        match: { status: 'ambiguous', unit_id: null }, reasons: [reason], hint: reason };
    } else {
      const confirmed = d.decision === 'suggest' && d.match?.status === 'matched' && !!d.unitId;
      d = { ...d, decision: confirmed ? 'suggest' : 'review', bulkEligible: false,
        reasons: [confirmed ? 'Complemento recuperado da etiqueta e confirmado pelo nome.' : 'Confira o complemento recuperado na etiqueta.', ...d.reasons] };
    }
  }
  if (label.local.streetPair || label.local.afterSender) {
    const direct = checked.find(c => c.hypothesis === hypotheses[0]);
    const eligible = !d.conflict && !label.local.complementAltConflict && checked.length === hypotheses.length &&
      direct?.unitExists && direct.match.unit_id && ['unit_only', 'matched'].includes(direct.match.status) &&
      checked.every(c => !c.unitExists || (c.hypothesis.block === direct.hypothesis.block && c.match.unit_id === direct.match.unit_id));
    const reason = label.local.afterSender ? 'Endereço lido depois do remetente, sem título de destinatário. Confira a etiqueta.'
      : 'Bloco e apartamento sem marcadores após o número da rua. Confira a etiqueta.';
    d = { ...d, decision: 'review', klass: 'C', bulkEligible: false, unitId: null,
      match: eligible ? direct.match : { status: 'ambiguous', unit_id: null },
      hint: reason, reasons: [reason, ...d.reasons] };
    if (!eligible) return { d, hypotheses, checked, chosen: null };
    if (direct.match.status === 'matched') d.unitId = direct.match.unit_id;
  }
  if (label.local.recoveredRecipient && d.decision === 'suggest') {
    d = { ...d, decision: 'review', klass: 'C', bulkEligible: false,
      reasons: ['Nome recuperado da etiqueta. Confira o destinatário e a unidade.', ...d.reasons] };
  }
  for (const h of hypotheses) {
    if (h.lowConfidence) continue;
    const pair = await checkBlockPair(deps.match, label.recipientName, h.block, h.unit);
    if (!pair) continue;
    d = { ...d, decision: 'review', klass: 'C', conflict: true, bulkEligible: false,
      unitId: label.local.complementAltConflict || label.local.fusedMarkers ? null : pair.candidate,
      match: { status: 'ambiguous', unit_id: null }, hint: pair.reason, reasons: ['Bloco com possível perda do dígito inicial.'] };
    return { d, hypotheses, checked, chosen: { ...h, block: null } };
  }
  const chosen = label.local.fusedMarkers && label.local.recoveredComplement ? null
    : checked.find((c) => c.match.unit_id && c.match.unit_id === d.unitId)?.hypothesis || hypotheses[0] || null;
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
  const mayCall = (input.mode === 'hybrid' || input.mode === 'economy') && !!deps.gemini && !!deps.budget;
  // Orçamento do leitor local = prazo RESTANTE da operação − reserva do Gemini (≥ 2,5 s ou o p95 medido, se maior) − margens.
  // Sem tempo útil, o local nem começa (não espera uma falha previsível): segue direto para a reserva única ou revisão.
  const localBudget = localBudgetMs(input.deadlineAt - now(), mayCall);
  if (input.mode === 'economy') localError = 'skipped_economy';
  else if (localBudget < LOCAL_MIN_MS) { localError = 'no_time'; timings.local = 0; }
  else {
    try {
      local = await deps.reader.read(input.bytes, input.mime, { deadlineMs: localBudget, requestId: input.requestId });
    } catch (e) { localError = e instanceof LocalOcrError ? e.kind : 'unavailable'; }
    timings.local = now() - t0;
  }
  let label = local ? parseLocalRead(local) : emptyLabel();
  const t1 = now();
  let ev = await evaluate(deps, label, [], { localFailed: !local });
  // Campo fiscal sem rótulo confiável: comparar o nome inteiro, sem ampliar o escopo do cadastro.
  // Só oferecer candidato manual se o endereço lido também confirmar a mesma unidade.
  const fiscalName = label.local.fiscalName;
  if (fiscalName && !label.local.destinationFound && !label.local.complementAltConflict && !label.local.recoveredComplement &&
      !label.local.fusedMarkers && !label.local.undecodedAddress && (label.local.complementScore ?? 0) >= 0.9 &&
      now() + RETURN_MARGIN_MS < input.deadlineAt) {
    const [h] = ev.hypotheses;
    const match = ev.checked.find(c => c.hypothesis === h);
    // “03” e “3” só são equivalentes se o cadastro devolver o mesmo destino para ambos.
    if (h?.block && h.unit && h.explicit && !h.lowConfidence && match?.unitExists && match.match.unit_id &&
        ev.checked.length === ev.hypotheses.length && ev.checked.every(c => c.match.status === 'unit_only' &&
          !c.match.people?.length && c.match.unit_id === match.match.unit_id && c.hypothesis.transforms.every(t => t === 'zero à esquerda'))) {
      const [row] = await deps.match(fiscalName, [{ block: h.block, unit: h.unit }]).catch(() => []);
      const m = row?.match;
      const people = (m?.people ?? []) as { unit_id?: string; name?: string }[];
      const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().trim().replace(/\s+/g, ' ');
      if (row?.idx === 0 && row.unit_exists && m?.status === 'matched' && m.unit_id && m.unit_id === match.match.unit_id &&
          !m.alerts?.length && people.length === 1 && people[0].unit_id === m.unit_id && people[0].name && fold(people[0].name) === fold(fiscalName) &&
          (!ev.d.conflict || (await checkBlockPair(deps.match, fiscalName, h.block, h.unit).catch(() => null))?.candidate === m.unit_id)) {
        label.recipientName = fiscalName;
        label.evidence = [...label.evidence.filter(e => e.field !== 'recipientName'), { field: 'recipientName', text: fiscalName }];
        label.local.recoveredRecipient = true;
        ev.d = { ...ev.d, decision: 'review', klass: 'C', bulkEligible: false, unitId: m.unit_id,
          reasons: ['Nome lido em campo abreviado. Confira o destinatário e a unidade na etiqueta.', ...ev.d.reasons] };
      }
    }
  }
  // Sem confirmação de nome e unidade, preserve a leitura anterior e a possibilidade de reserva.
  // Conflitos, inclusive 5/15, continuam bloqueados para conferência manual.
  if (local && label.local.recoveredComplement && !ev.d.conflict &&
      (ev.d.match?.status !== 'matched' || !ev.d.unitId || ev.d.match.alerts?.length)) {
    label = parseLocalRead(local, false);
    ev = await evaluate(deps, label);
  }
  timings.match = now() - t1;
  let engine: PipelineResult['engine'] = local ? 'paddle' : 'none';
  const external: PipelineResult['external'] = { called: false };

  if (ev.d.decision === 'fallback' && mayCall) {
    const left = input.deadlineAt - now() - RETURN_MARGIN_MS;
    if (left < geminiReserveMs()) external.refused = 'no_time';
    else {
      // Híbrido usa o MESMO modelo já aprovado do fluxo atual; o modelo econômico fica restrito ao modo de bancada.
      const model = input.mode === 'hybrid' ? (process.env.GEMINI_OCR_MODEL || 'gemini-4-argon') : (process.env.GEMINI_OCR_ECONOMY_MODEL || 'gemini-3.5-flash-lite');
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
        const g = await economyRead(deps.gemini!, img, mime, input.deadlineAt - now() - RETURN_MARGIN_MS, model);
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

/**
 * Unidade candidata para conferência quando não há sugestão: a da decisão ou, se o leitor achou a unidade no cadastro
 * só pelo endereço (nome diferente) ou só pelo nome, essa unidade. Nunca vem pré-selecionada: o operador confirma.
 */
export function reviewCandidate(r: PipelineResult): string | null {
  if (r.localError || r.decision.decision === 'suggest') return null;
  const m = r.label.match;
  return r.decision.unitId ?? (m && (m.status === 'unit_only' || m.status === 'name_only') ? m.unit_id : null);
}
