/**
 * Hipóteses limitadas de BLOCO + UNIDADE a partir do complemento lido (ou dos campos separados), sem adivinhar.
 *
 * Regras (docs/OCR_ECONOMIA.md §Unidade):
 * - Marcadores ("bloco", "bl", "torre", "quadra", "ap", "apto", "casa", "lote"...) definem o papel do valor.
 * - Sem marcadores, "23 12B" vira DUAS hipóteses (bloco/unidade e unidade/bloco); quem decide é o cadastro do
 *   condomínio certo + o nome, no servidor. Número corrido ("2312") nunca é fatiado.
 * - Troca de caractere (B/8, O/0, I/1, S/5, Z/2) só como hipótese de BAIXA confiança, na posição de um token cuja
 *   leitura foi fraca; nunca substituição global, nunca no registro canônico. "23" nunca vira "32".
 * - Inversão só de campos inteiros. Logradouro, CEP, CPF, pedido, telefone, rota e NF-e não são unidade.
 * Pura e determinística: usada igualmente pela leitura individual e pelo lote.
 */

export type HypothesisOrigin = 'marcadores' | 'campos' | 'ordem_bloco_unidade' | 'ordem_unidade_bloco' | 'caractere_duvidoso';

export interface UnitHypothesis {
  block: string | null;
  unit: string | null;
  origin: HypothesisOrigin;
  /** Ordem/papel impresso explicitamente (marcador). Inversão contra o cadastro exige revisão. */
  explicit: boolean;
  /** Tokens originais que geraram a hipótese, como lidos. */
  tokens: string[];
  /** Transformações aplicadas (ex.: "inverteu campos", "8→B na posição 3"). */
  transforms: string[];
  alerts: string[];
  /** Hipótese que nunca pode ser sugerida sozinha (troca de caractere). */
  lowConfidence: boolean;
}

export interface HypothesisInput {
  complement?: string | null;
  block?: string | null;
  unit?: string | null;
  /** Confiança bruta (0–1) da região do complemento no leitor; abaixo de 0,80 habilita hipóteses de caractere. */
  complementScore?: number | null;
}

const GROUP_MARK = /^(BLOCO|BLC|BL|TORRE|TR|EDIFICIO|EDIF|ED|QUADRA|QD|SETOR|MODULO)$/;
const UNIT_MARK = /^(APARTAMENTO|APTO|APT|AP|UNIDADE|UN|SALA|CASA|CS|LOTE|LT|LOJA)$/;
const HORIZONTAL = /^(QUADRA|QD|LOTE|LT|CASA|CS)$/;
const VALUE = /^(?:\d{1,4}[A-Z]{0,2}|[A-Z]{1,2}\d{0,3})$/;          // "23", "12B", "B", "5A", "A1"
const ROUTE_CODE = /^[A-Z]{1,4}\d?-\d{1,4}$/;                          // RJ2-2, LSP-105, SPI-12
const CEP = /\b\d{5}-?\d{3}\b/;
const CPF = /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/;
const PHONE = /\(?\d{2}\)?\s?9?\d{4}-?\d{4}\b/;
const CONFUSABLE: Record<string, string> = { '8': 'B', B: '8', '0': 'O', O: '0', '1': 'I', I: '1', '5': 'S', S: '5', '2': 'Z', Z: '2', '4': 'A', A: '4' };

const strip = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();

/** Erros típicos de OCR só nas PALAVRAS-MARCADOR ("BIOCO" → "BLOCO", "APT0" → "APTO"); valores nunca são tocados. */
export function fixMarkers(upper: string): string {
  return upper
    .replace(/\b[B8][IL1|][O0]C[O0]\b/g, 'BLOCO')
    .replace(/\bAP[T7I1][O0]\b/g, 'APTO')
    .replace(/\b(?:8L|BI)(?=\s+\d)/g, 'BL')  // nunca "B1" (bloco legítimo)
    .replace(/\bT[O0]RRE\b/g, 'TORRE')
    .replace(/\bL[O0]TE\b/g, 'LOTE')
    .replace(/\bQUADR4\b/g, 'QUADRA');
}

/** Tira do complemento o que nunca é unidade: rota, CEP, CPF, telefone e prefixos de logradouro com número. */
export function cleanComplement(raw: string): { text: string; removed: string[] } {
  const removed: string[] = [];
  let t = fixMarkers(strip(raw)).replace(/[|;]/g, ' ');
  for (const re of [CEP, CPF, PHONE]) {
    const m = t.match(re);
    if (m) { removed.push(m[0]); t = t.replace(re, ' '); }
  }
  // Logradouro com número ("AV. BRASIL 1500", "RUA X, 250"): o número é do logradouro, não unidade.
  // Sem atravessar marcador de unidade: em "RUA X - BLOCO 12A APT 23" o 12A é o bloco, não o número da rua (21/12/2026).
  t = t.replace(/\b(RUA|R\.|AV\.?|AVENIDA|ALAMEDA|AL\.|TRAVESSA|TV\.|ESTRADA|RODOVIA|PRACA)\b(?:(?!\b(?:BLOCO|BLC|BL|TORRE|TR|APARTAMENTO|APTO|APT|AP|QUADRA|QD|LOTE|LT|CASA|CS|SALA|UNIDADE|UN)(?:\b|(?=\d)))[^0-9])*\d+[A-Z]?\b/g,
    (m) => { removed.push(m.trim()); return ' '; });
  const tokens = t.split(/\s+/).filter(Boolean).filter((tok) => {
    if (ROUTE_CODE.test(tok)) { removed.push(tok); return false; }
    return true;
  });
  return { text: tokens.join(' '), removed };
}

/** Tokens: separa "BL12B" → "BL 12B", "AP23" → "AP 23"; junta "12 B" → "12B" quando segue marcador de grupo. */
function tokenize(text: string): string[] {
  const spaced = text
    .replace(/[\/,\-–—_:.º°#]+/g, ' ')
    // “B 12 A AP 23”: B isolado também pode ser o bloco literal. Exigir os dois valores completos.
    .replace(/^\s*B\s+(\d{1,2})\s*([A-Z])\s+(?=(?:APARTAMENTO|APTO|APT|AP)\s*\d{1,4}\b)/, 'BL $1$2 ')
    .replace(/\b(BLOCO|BLC|BL|TORRE|TR|APTO|APT|AP|APARTAMENTO|QUADRA|QD|LOTE|LT|CASA|CS|SALA|UNIDADE|UN)(\d)/g, '$1 $2')
    // Separar só um início de localidade reconhecido, nunca um sufixo alfanumérico arbitrário.
    .replace(/\b(APARTAMENTO|APTO|APT|AP)\s+(\d{1,4})(?=(?:JARDIM|BAIRRO|VILA|CENTRO|CEP)\b)/g, '$1 $2 ');
  // Um traço estreito pode virar região separada. Só juntar dígitos observados entre marcadores explícitos.
  return spaced.replace(/\b(BLOCO|BLC|BL|TORRE|TR)\s+1\s+5(?:\s*([A-Z]))?\s+(?=(?:APARTAMENTO|APTO|APT|AP|UNIDADE|UN)\s+\d)/g, '$1 15$2 ')
    .split(/\s+/).filter(Boolean);
}

interface Marked { role: 'block' | 'unit'; value: string; marker: string; raw: string[] }

function parseMarked(tokens: string[]): { marked: Marked[]; loose: string[] } {
  const marked: Marked[] = [];
  const loose: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const isGroup = GROUP_MARK.test(tok), isUnit = UNIT_MARK.test(tok);
    if ((isGroup || isUnit) && i + 1 < tokens.length && VALUE.test(tokens[i + 1])) {
      let value = tokens[i + 1];
      const raw = [tok, tokens[i + 1]];
      // "BL 12 B": número + letra isolada seguinte formam o bloco (só depois de marcador de grupo).
      if (isGroup && /^\d{1,4}$/.test(value) && i + 2 < tokens.length && /^[A-Z]$/.test(tokens[i + 2])
          && !(i + 3 < tokens.length && UNIT_MARK.test(tokens[i + 2]))) {
        value += tokens[i + 2]; raw.push(tokens[i + 2]); i++;
      }
      // Horizontal mantém o prefixo ("Quadra 3", "Lote 15"), como no cadastro.
      const keep = HORIZONTAL.test(tok) ? `${tok === 'QD' ? 'Quadra' : tok === 'LT' ? 'Lote' : tok === 'CS' ? 'Casa' : tok[0] + tok.slice(1).toLowerCase()} ${value}` : value;
      marked.push({ role: isGroup ? 'block' : 'unit', value: keep, marker: tok, raw });
      i++;
    } else if (!isGroup && !isUnit) {
      loose.push(tok);
    }
  }
  return { marked, loose };
}

/** No máximo uma troca de caractere por token, na última posição ambígua entre letra e dígito. */
function confusableVariant(value: string): { value: string; transform: string } | null {
  for (let p = value.length - 1; p >= 0; p--) {
    const c = value[p];
    const alt = CONFUSABLE[c];
    if (!alt) continue;
    // Dígito→letra só como sufixo de unidade/bloco ("128" → "12B"); letra→dígito em qualquer posição ("B0" → "80").
    if (/\d/.test(c) && !(p === value.length - 1 && p > 0 && /\d/.test(value[p - 1]))) continue;
    const next = value.slice(0, p) + alt + value.slice(p + 1);
    if (VALUE.test(next) && next !== value) return { value: next, transform: `${c}→${alt} na posição ${p + 1}` };
  }
  return null;
}

const MAX_HYPOTHESES = 4;

export function unitHypotheses(input: HypothesisInput): { hypotheses: UnitHypothesis[]; alerts: string[] } {
  const alerts: string[] = [];
  const out: UnitHypothesis[] = [];
  const weak = typeof input.complementScore === 'number' && input.complementScore < 0.8;
  const push = (h: UnitHypothesis) => {
    if (out.length >= MAX_HYPOTHESES) return;
    if (out.some((o) => o.block === h.block && o.unit === h.unit)) return;
    out.push(h);
  };
  const addConfusables = (base: UnitHypothesis) => {
    if (!weak) return;
    for (const field of ['block', 'unit'] as const) {
      const v = base[field];
      if (!v || /\s/.test(v)) continue;
      const c = confusableVariant(v);
      if (c) push({ ...base, [field]: c.value, origin: 'caractere_duvidoso', explicit: base.explicit, lowConfidence: true,
        transforms: [...base.transforms, `${field === 'block' ? 'bloco' : 'unidade'}: ${c.transform}`],
        alerts: ['Caractere com leitura fraca: hipótese alternativa só para conferência.'] });
    }
  };

  const raw = (input.complement || '').trim();
  if (raw) {
    const { text, removed } = cleanComplement(raw);
    if (removed.length) alerts.push(`Ignorado no complemento (não é unidade): ${removed.slice(0, 3).join(', ')}.`);
    const tokens = tokenize(text);
    const { marked, loose } = parseMarked(tokens);
    const blocks = marked.filter((m) => m.role === 'block'), units = marked.filter((m) => m.role === 'unit');
    // Só ignorar texto de localidade após o par. Nunca juntar dígitos dispersos de rota, peso ou volume.
    // Par no fim, depois do nome do condomínio ("COND VILLAGE 4A 23"): dois valores vizinhos, um deles com letra de
    // bloco, e só palavras em volta. Dois números puros no meio do texto continuam fora (rota, peso, volume).
    const digitAt = loose.map((v, i) => (VALUE.test(v) && /\d/.test(v) ? i : -1)).filter((i) => i >= 0);
    const tailPair = !marked.length && loose.length > 2 && digitAt.length === 2 && digitAt[1] === digitAt[0] + 1 && digitAt[0] > 0
      && loose.every((v, i) => digitAt.includes(i) || /^[A-Z]+$/.test(v))
      && [loose[digitAt[0]], loose[digitAt[1]]].filter((v) => /^\d{1,2}[A-Z]$/.test(v)).length === 1
      ? [loose[digitAt[0]], loose[digitAt[1]]] : null;
    const pair = tailPair ?? (!marked.length && loose.length > 2 && loose.slice(0, 2).every((v) => VALUE.test(v) && /\d/.test(v))
      && loose.slice(2).every((v) => /^[A-Z]+$/.test(v)) ? loose.slice(0, 2) : loose);
    const looseVals = pair.filter((t) => VALUE.test(t) && (/\d/.test(t) || t.length === 1));
    if (blocks.length > 1 || units.length > 1) {
      alerts.push('Mais de um bloco ou unidade no complemento (etiqueta sobreposta?).');
    } else if (blocks.length === 1 && units.length === 1) {
      const h: UnitHypothesis = { block: blocks[0].value, unit: units[0].value, origin: 'marcadores', explicit: true,
        tokens: [...blocks[0].raw, ...units[0].raw], transforms: [], alerts: [], lowConfidence: false };
      push(h); addConfusables(h);
      // "AP 12A BL 3": o remetente trocou os marcadores (o valor com letra é o bloco). Só vale se o cadastro confirmar
      // pelo nome; entra como ordem invertida, nunca como leitura explícita.
      if (/^\d{1,2}[A-Z]$/.test(units[0].value) && /^\d{1,3}$/.test(blocks[0].value)) {
        push({ block: units[0].value, unit: blocks[0].value, origin: 'ordem_unidade_bloco', explicit: false,
          tokens: [...blocks[0].raw, ...units[0].raw], transforms: ['marcadores trocados na etiqueta'], alerts: [], lowConfidence: false });
      }
    } else if ((blocks.length === 1 || units.length === 1) && looseVals.length === 1) {
      // Um lado marcado e o outro solto ("23 BL 12 B", "12B apto 23"): o marcador fixa o papel de ambos.
      const m = (blocks[0] || units[0])!;
      const h: UnitHypothesis = m.role === 'block'
        ? { block: m.value, unit: looseVals[0], origin: 'marcadores', explicit: true, tokens: [...m.raw, looseVals[0]], transforms: [], alerts: [], lowConfidence: false }
        : { block: looseVals[0], unit: m.value, origin: 'marcadores', explicit: true, tokens: [looseVals[0], ...m.raw], transforms: [], alerts: [], lowConfidence: false };
      push(h); addConfusables(h);
    } else if (blocks.length === 0 && units.length === 1 && looseVals.length === 0) {
      const h: UnitHypothesis = { block: null, unit: units[0].value, origin: 'marcadores', explicit: true, tokens: units[0].raw, transforms: [], alerts: [], lowConfidence: false };
      push(h); addConfusables(h);
    } else if (marked.length === 0 && looseVals.length === 2 && pair.length === 2) {
      // Sem marcador: as duas orientações, como campos inteiros (palavras sem dígito, como a cidade, não contam).
      const [a, b] = looseVals;
      const h1: UnitHypothesis = { block: a, unit: b, origin: 'ordem_bloco_unidade', explicit: false, tokens: [a, b], transforms: [], alerts: [], lowConfidence: false };
      const h2: UnitHypothesis = { block: b, unit: a, origin: 'ordem_unidade_bloco', explicit: false, tokens: [a, b], transforms: ['inverteu campos inteiros'], alerts: [], lowConfidence: false };
      push(h1); push(h2); addConfusables(h1);
    } else if (marked.length === 0 && looseVals.length === 1 && pair.length === 1) {
      if (/^\d{3,}$/.test(looseVals[0])) alerts.push('Número corrido sem separador: bloco e unidade não são deduzidos.');
      else push({ block: null, unit: looseVals[0], origin: 'campos', explicit: false, tokens: looseVals, transforms: [], alerts: [], lowConfidence: false });
    } else if (tokens.length) {
      alerts.push('Complemento sem formato reconhecível: confira bloco e unidade.');
    }
  }

  // Zero à esquerda é formatação ("06A" = "6A"): variante com o mesmo papel, conferida no cadastro.
  for (const h of [...out]) {
    if (h.lowConfidence) continue;
    const z = (v: string | null) => (v && /^0+\d/.test(v) ? v.replace(/^0+(?=\d)/, '') : v);
    if (z(h.block) !== h.block || z(h.unit) !== h.unit) push({ ...h, block: z(h.block), unit: z(h.unit), transforms: [...h.transforms, 'zero à esquerda'] });
  }

  if (!out.length && (input.block || input.unit)) {
    // Campos separados (leitor ou reserva): o papel não é garantido; as duas orientações são conferidas no cadastro.
    const b = input.block?.trim() || null, u = input.unit?.trim() || null;
    push({ block: b, unit: u, origin: 'campos', explicit: false, tokens: [b, u].filter(Boolean) as string[], transforms: [], alerts: [], lowConfidence: false });
    if (b && u && VALUE.test(strip(b).replace(/\s/g, '')) && VALUE.test(strip(u).replace(/\s/g, ''))) {
      push({ block: u, unit: b, origin: 'ordem_unidade_bloco', explicit: false, tokens: [b, u], transforms: ['inverteu campos inteiros'], alerts: [], lowConfidence: false });
    }
  }
  return { hypotheses: out, alerts };
}
