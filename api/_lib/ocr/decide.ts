/**
 * Regra de decisão ÚNICA para leitura individual e lote nos modos novos (híbrido, local, econômico).
 * Entrada: etiqueta interpretada + hipóteses de unidade já conferidas no servidor (match_recipient por hipótese).
 * Saída: sugerir para conferência, pedir a reserva (Gemini) uma vez, ou revisão humana — nunca registro automático.
 *
 *  A. legível, endereço consistente, nome e unidade compatíveis       → suggest (sem Gemini)
 *  B. dúvida só visual com pixels suficientes, ou falha técnica local   → fallback (no máximo 1 consulta, se permitido)
 *  C. conflito de cadastro, duas unidades, homônimos, sem informação    → review (nunca Gemini para escolher pessoa)
 *  D. sem orçamento/erro/timeout/resposta incompleta                     → review/pendência (tratado por quem chama)
 */
import type { UnitHypothesis } from './unit-hypotheses.js';
import type { ParsedLabel } from './label-parse.js';

export type MatchStatus = 'matched' | 'name_only' | 'unit_only' | 'ambiguous' | 'conflict' | 'not_found';
export interface MatchResult { status: MatchStatus; unit_id: string | null; alerts?: string[]; units?: unknown[]; people?: unknown[] }
export interface CheckedHypothesis { hypothesis: UnitHypothesis; match: MatchResult; unitExists: boolean }

export type Decision = 'suggest' | 'fallback' | 'review';
export interface DecisionOut {
  decision: Decision;
  unitId: string | null;
  match: MatchResult | null;
  /** Motivos curtos para o porteiro (mostrados na conferência). */
  reasons: string[];
  /** Instrução curta de nova foto, quando a dúvida é de captura. */
  hint: string | null;
  /** Pode entrar na confirmação coletiva (item claro, sem nenhuma dúvida). */
  bulkEligible: boolean;
  /** Classe do caso (A/B/C) para métricas. */
  klass: 'A' | 'B' | 'C';
  swappedByName: boolean;
  /** Conflito de cadastro (nome de outra unidade, homônimos, dois destinos possíveis): nunca vai para a IA decidir. */
  conflict: boolean;
}

const SWAP_ALERT = /trocados na etiqueta/i;

/** Unidade única, entre as de mesmo número, com morador de nome forte (≥ 0,9); nenhuma outra unidade com nome ≥ 0,75. */
function nameBreaksTie(m: MatchResult): string | null {
  const units = new Set(((m.units || []) as { unit_id?: string }[]).map((u) => u.unit_id).filter(Boolean) as string[]);
  const people = ((m.people || []) as { unit_id?: string; score?: number }[]).filter((p) => p.unit_id && Number(p.score) >= 0.75);
  const strong = [...new Set(people.map((p) => p.unit_id!))];
  if (units.size < 2 || strong.length !== 1 || !units.has(strong[0])) return null;
  return people.some((p) => Number(p.score) >= 0.9) ? strong[0] : null;
}

export function decide(label: ParsedLabel, checked: CheckedHypothesis[], hypAlerts: string[], opts: { localFailed?: boolean } = {}): DecisionOut {
  const reasons: string[] = [...hypAlerts];
  const q = label.local.qualityWarnings;
  const visualDoubt = q.includes('blur') || q.includes('glare') || q.includes('low_contrast') || q.includes('dark')
    || (label.local.complementScore ?? 1) < 0.8 || (label.local.recipientScore ?? 1) < 0.8;
  // Dúvida recuperável: o complemento existe na foto, mas a leitura foi fraca (confiança, qualidade ou 2ª leitura).
  const recoverable = !!label.complement && ((label.local.complementScore ?? 1) < 0.9 || q.length > 0);
  const hint = !label.complement && !label.recipientName ? 'Enquadre a etiqueta inteira, com o destinatário e o endereço.'
    : !label.complement ? 'Inclua o bloco e o apartamento na foto.'
    : q.includes('glare') ? 'Incline a etiqueta para tirar o reflexo e fotografe de novo.'
    : q.includes('blur') ? 'Segure firme e aproxime: a foto ficou tremida.' : null;
  const out = (decision: Decision, klass: 'A' | 'B' | 'C', extra: Partial<DecisionOut> = {}): DecisionOut =>
    ({ decision, klass, unitId: null, match: null, reasons, hint, bulkEligible: false, swappedByName: false, conflict: false, ...extra });

  if (opts.localFailed) { reasons.push('Leitor local indisponível.'); return out('fallback', 'B'); }
  // Duas leituras incompatíveis do complemento: dúvida visual (pixels existem). Nunca escolher sozinho.
  if (label.local.complementAltConflict) return out('fallback', 'B');

  const solid = checked.filter((c) => !c.hypothesis.lowConfidence);
  const confusable = checked.filter((c) => c.hypothesis.lowConfidence);
  // Hipótese de caractere duvidoso que aponta para unidade existente: dúvida real entre destinos (ex.: 128 × 12B).
  if (confusable.some((c) => c.unitExists)) {
    reasons.push(`Caractere duvidoso no endereço (${confusable.map((c) => c.hypothesis.transforms.at(-1)).join('; ')}): confira na foto.`);
    return out('review', 'C', { conflict: true });
  }
  const statuses = solid.map((c) => c.match.status);
  if (statuses.includes('conflict')) { reasons.push('O nome lido é de morador de outra unidade.'); return out('review', 'C', { conflict: true, match: solid.find((c) => c.match.status === 'conflict')!.match }); }
  // Apartamento lido sem o bloco: se o nome confere com morador de UMA só das unidades com esse número, o nome
  // desempata o bloco (etiquetas reais de 21/12/2026). Homônimos em mais de uma unidade continuam em revisão.
  const byName = solid.length === 1 && solid[0].match.status === 'ambiguous' && !solid[0].hypothesis.block ? nameBreaksTie(solid[0].match) : null;
  if (byName && !visualDoubt) {
    reasons.push('Bloco não lido: unidade confirmada pelo nome do morador.');
    return out('suggest', 'A', { unitId: byName, match: { ...solid[0].match, status: 'matched', unit_id: byName } });
  }
  if (statuses.includes('ambiguous')) { reasons.push('Mais de uma unidade ou homônimos: escolha o destino.'); return out('review', 'C', { conflict: true, match: solid.find((c) => c.match.status === 'ambiguous')!.match }); }

  const existing = solid.filter((c) => c.unitExists);
  const matchedUnits = [...new Set(solid.filter((c) => c.match.status === 'matched' && c.match.unit_id).map((c) => c.match.unit_id!))];

  if (!solid.length) {
    if (label.complement) { reasons.push('Bloco e unidade não identificados no complemento lido.'); return out(visualDoubt || recoverable ? 'fallback' : 'review', visualDoubt || recoverable ? 'B' : 'C'); }
    // Sem complemento: dúvida visual recuperável pede reserva; sem nada visível, revisão.
    if (!label.recipientName && !label.trackingCode) { reasons.push('Etiqueta sem informação legível.'); return out(visualDoubt ? 'fallback' : 'review', visualDoubt ? 'B' : 'C'); }
    reasons.push('Complemento (bloco/apartamento) não lido.');
    return out(visualDoubt ? 'fallback' : 'review', visualDoubt ? 'B' : 'C');
  }

  // Duas orientações sem marcador apontando para unidades que existem: risco real, sempre revisão.
  const unmarked = solid.filter((c) => c.hypothesis.origin === 'ordem_bloco_unidade' || c.hypothesis.origin === 'ordem_unidade_bloco'
    || (c.hypothesis.origin === 'campos' && solid.length === 2));
  if (matchedUnits.length > 1) { reasons.push('Leituras levam a unidades diferentes: confira.'); return out('review', 'C', { conflict: true }); }
  if (unmarked.length === 2 && unmarked.every((c) => c.unitExists)) {
    reasons.push('As duas leituras (bloco/apartamento e apartamento/bloco) existem neste condomínio: confira o destino.');
    // O destino confirmado pelo nome aparece como candidato (com o motivo), nunca pré-selecionado em silêncio.
    if (matchedUnits.length === 1) {
      const hit = solid.find((c) => c.match.unit_id === matchedUnits[0] && c.match.status === 'matched')!;
      reasons.push('O nome confere com uma delas: confirme antes de registrar.');
      return out('review', 'C', { conflict: true, unitId: hit.match.unit_id, match: hit.match });
    }
    return out('review', 'C', { conflict: true });
  }

  if (matchedUnits.length === 1) {
    const hit = solid.find((c) => c.match.unit_id === matchedUnits[0] && c.match.status === 'matched')!;
    const swapAlert = (hit.match.alerts || []).some((a) => SWAP_ALERT.test(a));
    const inverted = hit.hypothesis.origin === 'ordem_unidade_bloco' || swapAlert;
    // Marcadores trocados pelo remetente ("AP 12A BL 3"): se a unidade como impressa NÃO existe e o nome confirma a
    // ordem invertida, não há dois destinos em disputa; segue como sugestão conferida pelo nome.
    if (hit.hypothesis.explicit && swapAlert && hit.unitExists) {
      reasons.push('A ordem impressa (com marcador) contraria o cadastro: confira bloco e apartamento.');
      return out('review', 'C', { conflict: true, match: hit.match, unitId: hit.match.unit_id });
    }
    if (existing.length > 1 && existing.some((c) => c.match.unit_id !== matchedUnits[0] && c.unitExists && c.hypothesis.origin !== 'campos')) {
      reasons.push('Outra leitura também corresponde a uma unidade existente: confira.');
      return out('review', 'C', { conflict: true, match: hit.match, unitId: hit.match.unit_id });
    }
    if (inverted) reasons.push('Ordem conferida pelo nome.');
    const clean = !inverted && !visualDoubt && !(hit.match.alerts || []).length && !hypAlerts.length;
    return out('suggest', 'A', { unitId: hit.match.unit_id, match: hit.match, bulkEligible: clean, swappedByName: inverted });
  }

  // Nenhuma hipótese confirmada pelo nome.
  // Entre as hipóteses, a que o cadastro reconhece (nome ou endereço) orienta a conferência.
  const pick = solid.find((c) => c.match.status === 'name_only') ?? solid.find((c) => c.match.status === 'unit_only') ?? solid[0];
  const st = pick.match.status;
  if (st === 'name_only') { reasons.push('Unidade não confirmada pela leitura: sugerida só pelo nome.'); return out(recoverable ? 'fallback' : 'review', recoverable ? 'B' : 'C', { match: pick.match }); }
  if (st === 'unit_only') { reasons.push('Unidade encontrada, mas o nome não confere com os moradores ativos.'); return out(visualDoubt && !label.recipientName ? 'fallback' : 'review', visualDoubt && !label.recipientName ? 'B' : 'C', { match: pick.match }); }
  reasons.push('Nenhum morador ativo corresponde à leitura.');
  return out(visualDoubt || recoverable ? 'fallback' : 'review', visualDoubt || recoverable ? 'B' : 'C', { match: pick.match });
}
