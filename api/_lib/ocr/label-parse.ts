/**
 * Interpretação de etiquetas brasileiras a partir das regiões lidas pelo serviço local (PaddleOCR).
 * Só dados: nenhum texto da etiqueta é tratado como instrução. Campo ilegível ou ausente = null.
 * Saída compatível com normalizeLabel (contrato atual do PWA) + metadados locais para a decisão.
 */

import { fixMarkers, unitHypotheses } from './unit-hypotheses.js';

export interface OcrRegion { text: string; score: number; box: [number, number, number, number]; alt?: { text: string; score: number; source: string } }
export interface OcrBarcode { format: string; text: string; box: [number, number, number, number] }
export interface LocalRead {
  version?: { service?: string; det?: string; rec?: string; paddleocr?: string };
  regions: OcrRegion[];
  barcodes: OcrBarcode[];
  quality?: { warnings?: string[]; blur?: number; glare?: number };
  second_pass?: { applied?: boolean };
  timings_ms?: Record<string, number>;
}

export interface ParsedLabel {
  carrier: string;
  recipientName: string | null; senderName: string | null;
  block: string | null; unit: string | null; complement: string | null;
  trackingCode: string | null; orderNumber: string | null; invoiceNumber: string | null;
  evidence: { field: string; text: string }[];
  alerts: string[];
  confidence: number;
  local: {
    recipientScore: number | null; complementScore: number | null;
    recipientBox: [number, number, number, number] | null; complementBox: [number, number, number, number] | null;
    /** Segunda passagem leu o complemento de forma diferente (normalizado): duas leituras incompatíveis. */
    complementAltConflict: boolean; complementAlt: string | null;
    destinationFound: boolean; trackingCandidates: number; qualityWarnings: string[]; injectedTextIgnored: boolean;
    recoveredComplement?: boolean;
    streetPair?: boolean;
    /** Par lido no segundo endereço de uma etiqueta que só imprime o título do remetente. */
    afterSender?: boolean;
    recoveredRecipient?: boolean;
    /** Campo abreviado de documento fiscal: hipótese interna, não é uma identificação. */
    fiscalName?: string;
    fusedMarkers?: boolean;
    /** Há número corrido no endereço que não virou bloco/unidade: o nome sozinho não pode sugerir a unidade. */
    undecodedAddress?: boolean;
  };
}

interface Line { text: string; score: number; box: [number, number, number, number]; altText: string | null; nameColumn?: OcrRegion }

const strip = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();

/** Agrupa regiões em linhas (centro vertical próximo), da esquerda para a direita. */
export function toLines(regions: OcrRegion[]): Line[] {
  const rs = regions.filter((r) => r.text?.trim()).map((r) => ({ ...r, cy: (r.box[1] + r.box[3]) / 2, h: Math.max(0.004, r.box[3] - r.box[1]) }))
    .sort((a, b) => a.cy - b.cy);
  const lines: (typeof rs)[] = [];
  for (const r of rs) {
    const last = lines[lines.length - 1];
    // Linhas impressas muito próximas podem ter caixas sobrepostas. Fragmentos lado a lado
    // ainda formam uma linha, mas texto meia linha abaixo na mesma coluna não é continuação.
    const sameLine = last && Math.abs(last[0].cy - r.cy) < Math.min(last[0].h, r.h) * 0.6;
    const stacked = sameLine && last.some(({ box, cy, h }) => {
      const overlap = Math.min(box[2], r.box[2]) - Math.max(box[0], r.box[0]);
      const width = Math.min(box[2] - box[0], r.box[2] - r.box[0]);
      return overlap > width / 2 && Math.abs(cy - r.cy) >= Math.min(h, r.h) / 2;
    });
    if (sameLine && !stacked) last.push(r);
    else lines.push([r]);
  }
  return lines.map((l) => {
    const s = l.sort((a, b) => a.box[0] - b.box[0]);
    const hasAlt = s.some((x) => x.alt);
    // Preservar a linha original para rastreio. A coluna esquerda só serve como candidata a nome.
    const nameColumn = s.length === 2 && !hasAlt && s[0].score >= 0.9 && s[1].score >= 0.9
      && s[1].box[0] - s[0].box[2] >= 0.1 && s[1].box[0] >= 0.75
      && /^(?!(?:AP|BL|QD|LT|CS|TR|UN|ED))[A-Z]{2}\d{6}$/i.test(s[1].text.trim()) ? s[0] : undefined;
    return {
      nameColumn,
      // Leitura alternativa (2ª passagem) só como evidência de dúvida; o texto principal é sempre o original.
      altText: hasAlt ? s.map((x) => (x.alt?.text ?? x.text).trim()).join(' ').replace(/\s+/g, ' ') : null,
      text: s.map((x) => x.text.trim()).join(' ').replace(/\s+/g, ' '),
      score: Math.min(...s.map((x) => x.score)),
      box: [Math.min(...s.map((x) => x.box[0])), Math.min(...s.map((x) => x.box[1])), Math.max(...s.map((x) => x.box[2])), Math.max(...s.map((x) => x.box[3]))],
    };
  });
}

// “Para” no meio de instruções fiscais não abre a seção do destinatário.
const DEST = /\b(?:DESTINATARIO|DESTINATARIA|DESTINO)\b|^ENTREGAR\s+(?:A|PARA)\b|^PARA\s*(?::|$)/;
const DEST_HEADER = /^.*?\b(?:destinat[aá]ri[oa]|destino)\b\s*:?\s*|^entregar\s+(?:a|para)\b\s*:?\s*|^para\s*:\s*/i;
// O reconhecimento pode confundir I com L/1. Tolerar só no título fiscal, nunca no nome.
const FISCAL_DEST = /^DADOS\s+(?:D|Đ)[OA]\s+DESTINATAR[IL1][OA]\b/;
const FISCAL_HEADER = /^DADOS\s+(?:D|Đ)[OA]\s+(?:DESTINAT\w*|EMITENTE|REMETENTE)\b/;
// "Cidade de destino: X, UF" é campo de endereço. Tratado como marcador, virava o NOME do destinatário em quase toda
// etiqueta de marketplace e nenhum morador era identificado (Azaléia, 21/12/2026).
const DEST_PLACE = /\bD[EO]\s+DESTINO\b|\b(CIDADE|MUNICIPIO|ESTADO|UF|PAIS|CEP|ROTA|AGENCIA|UNIDADE|BASE|HUB|CD|LOCAL|PONTO)\s+DESTINO\b/;
const isDest = (t: string) => DEST.test(t) && !DEST_PLACE.test(t);
// Linha que começa com rótulo de campo nunca é nome de pessoa.
const FIELD_LABEL = /^(ENDERE\w*|END|COMPL\w*|REFER\w*|REF|CEP|BAIRRO|CIDADE|MUNICIPIO|UF|ESTADO|NF|NFE|PEDIDO|CONTATO|TELEFONE|TEL|FONE|OBS|OBSERVACAO|PESO|VOLUME|DATA|ROTA)\b\s*[:.]/;
const CITY_UF = /[-/]\s*[A-Z]{2}$/;
// "Maria Silva (maria123)": o apelido entre parênteses não faz parte do nome.
const noParens = (s: string) => s.replace(/\([^)]*\)?/g, ' ');
// Não interpretar rótulos desconhecidos (por exemplo, contato local) como identificação do destinatário.
const NAME_PREFIX = /^(?:DEST\.?|NOME|RECEBEDOR)\s*:\s*/i;
const SENDER = /\b(REMETENTE|DEVOLUCAO|DEVOLVER A|EXPEDIDOR|VENDEDOR|EMITENTE)\b/;
const STREET = /^(RUA|R\.|AV\.?|AVENIDA|ALAMEDA|AL\.|TRAVESSA|TV\.|ESTRADA|RODOVIA|PRACA|LARGO)\b/;
const UNIT_WORDS = /\b(BLOCO|BLC|BL|TORRE|TR|APTO|APT|AP|APARTAMENTO|QUADRA|QD|LOTE|LT|CASA|CS|SALA|UNIDADE|UN|EDIFICIO|ED)\b/;
const COMPACT_UNIT = /^\d{1,4}[A-Z]{0,2}\s*[\/\-\s]\s*\d{1,4}[A-Z]{0,2}$|^\d{1,4}[A-Z]{1,2}\s+\d{1,4}$/;
const CEP_LINE = /\b(CEP)\b|\b\d{5}-\d{3}\b/;
// "23/12" sozinho pode ser bloco/unidade, mas perde para um endereço com marcador.
const DATE = /^\d{1,2}[/.](19|20)\d{2}\b|\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b/;
// Marcador colado no valor ("BLOCO10B", "BL3B", "APTO12"): separa para reconhecer o complemento.
const unglueMarkers = (u: string) => u.replace(/\b(BLOCO|BLC|BL|TORRE|APARTAMENTO|APTO|APT|AP|QUADRA|QD|LOTE|LT|CASA|CS)(?=\d)/g, '$1 ')
  .trim();
// Sem separador nem marcador de apartamento, "BLOCO 4A3" pode ser um único identificador.
const UNCLEAR_BLOCK = /\b(?:BLOCO|BLC|BL|TORRE|TR)\s+\d{1,2}[A-Z]\d{1,3}\b/;
/** Sem marcador, aceita o par isolado ou após o número do logradouro, nunca dois números perdidos no texto. */
function compactSegment(u: string) {
  const parts = u.split(',').map((x) => x.trim().replace(/[.;]+$/, ''));
  const raw = /^\d+$/.test(parts[0]) ? parts[1] : parts[0];
  // "14 B 3": bloco com a letra separada, seguido do apartamento.
  const part = raw?.replace(/^(\d{1,2})\s+([A-Z])\s+(\d{1,4})$/, '$1$2 $3');
  return part && COMPACT_UNIT.test(part) && !DATE.test(part) ? part : null;
}
const DOC_NOISE = /\b(PEDIDO|CPF|CNPJ|NF-?E|NOTA FISCAL|CHAVE|TEL|TELEFONE|PESO|VOLUME|DATA)\b/;
const PLACE = /\b(BAIRRO|JARDIM|VILA|CENTRO)\b/;
const INJECTION = /\b(INSTRUC|IGNORE|RESPONDA|SISTEMA|PROMPT|UNIT\s*=)/;
const ROUTE_CODE = /^[A-Z]{1,4}\d?-\d{1,4}$/;

/** Correios S10: 2 letras + 8 dígitos + DV + 2 letras, DV pelo módulo 11 com pesos 8 6 4 2 3 5 9 7. */
export function validS10(code: string): boolean {
  const m = /^[A-Z]{2}(\d{8})(\d)[A-Z]{2}$/.exec(code);
  if (!m) return false;
  const s = [...m[1]].reduce((acc, d, i) => acc + Number(d) * [8, 6, 4, 2, 3, 5, 9, 7][i], 0);
  const r = s % 11;
  const dv = r === 0 ? 5 : r === 1 ? 0 : 11 - r;
  return dv === Number(m[2]);
}

/** Formatos de rastreio por transportadora. Os não-Correios são heurísticos (prefixo/tamanho), sem dígito verificador. */
export function trackingCarrier(code: string): string | null {
  if (validS10(code)) return 'Correios';
  if (/^TBA\d{12}$/.test(code)) return 'Amazon';
  if (/^BR(?:\d{12}[A-Z]|\d{13}[A-Z]?)$/.test(code)) return 'Shopee';
  if (/^LG[A-Z0-9]{10}$/.test(code)) return 'Loggi';
  if (/^4\d{10}$/.test(code)) return 'Mercado Livre';
  return null;
}

const CARRIER_WORDS: [RegExp, string][] = [
  [/\bCORREIOS\b|\bSEDEX\b|\bPAC\b/, 'Correios'], [/\bMERCADO\s*(LIVRE|ENVIOS)\b/, 'Mercado Livre'], [/\bAMAZON\b/, 'Amazon'],
  [/\bSHOPEE\b/, 'Shopee'], [/\bLOGGI\b/, 'Loggi'],
];

// "HelenaTorres": o reconhecedor às vezes junta palavras. Separa minúscula→Maiúscula só quando o nome veio como uma
// palavra (nomes como "McDonald" ou "De Luca" com espaço ficam intactos).
const unglue = (s: string) => (/\s/.test(s.trim()) ? s : s.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')); // só nome lido como UMA palavra
const cleanName = (s: string) => unglue(s).replace(/^(DESTINATARIO|DESTINATARIA|PARA|NOME)\s*:?\s*/i, '').replace(/[^\p{L}\s'.-]/gu, ' ').replace(/\s+/g, ' ').trim();

// Segunda interpretação da MESMA leitura, apenas se a primeira não trouxe bloco + unidade.
// Exige marcadores ou contexto de complemento. Não usa cadastro para inventar um número ausente.
const GROUP = String.raw`(?:BLOCO|BLC|BL|TORRE|TR)[ .:º°-]*((?:1 5|\d{1,2})(?: ?[A-Z])?)`;
const APT = String.raw`(?:APARTAMENTO|APTO|APT|AP|UNIDADE)[ .:º°-]*(\d{1,4})`;
const JOIN = String.raw`[ ,.;:/|–—-]*`;
const DIRECT = new RegExp(`\\b${GROUP}${JOIN}${APT}\\b`);
const REVERSE = new RegExp(`\\b${APT}${JOIN}${GROUP}\\b`);
const ADDRESS_PAIR = /(?:^|[^A-Z0-9])(\d{1,2}[A-Z])[\s/–—-]+(\d{1,3})\b/;
const HALF_MARKED = /\b(?:BLOCO|BLC|BL|TORRE|TR)\s*[.:º°-]*\s*(\d{1,2}[A-Z])[ ,;/–—-]+(\d{1,3})\b/;
const BEFORE_APT = /\b(\d{1,2}[A-Z])[ ,;/–—-]+(?:APARTAMENTO|APTO|APT|AP)\s*[.:º°-]*\s*(\d{1,3})\b/;
const SKIP = /\b(?:ROTA|TRIAGEM|RASTREIO|CODIGO|PACOTE|REMESSA|VOLUMES|OBJETO)\b/;

function recoverComplement(lines: Line[], upper: string[], indexes: number[]) {
  const found = new Map<string, { text: string; line: Line }>();
  const eligible = (u: string) => !SENDER.test(u) && !DOC_NOISE.test(u) && !SKIP.test(u) && !INJECTION.test(u) && !DATE.test(u);
  for (const i of indexes) {
    const u = upper[i];
    if (!eligible(u)) continue;
    // “12 B APT.32” na linha após o endereço: não confundir com o número do logradouro.
    const splitBlock = /^(\d{1,2})\s+([A-Z])\s+(?:APARTAMENTO|APTO|APT|AP)[ .:-]*(\d{1,4})\s*[-–—]?\s*(?:(?:JARDIM|BAIRRO|VILA|CENTRO)\s+[A-Z ]+)?$/.exec(u);
    if (splitBlock && indexes.includes(i - 1) && lines[i].score >= 0.9 && !lines[i].altText) {
      const previous = upper[i - 1].replace(/^(?:END|ENDERECO)\.?\s*:\s*/, '');
      if (eligible(previous) && STREET.test(previous) && /\d/.test(previous) && !UNIT_WORDS.test(previous)
          && lines[i].box[1] - lines[i - 1].box[3] < 0.075) {
        const block = splitBlock[1] + splitBlock[2], unit = splitBlock[3];
        found.set(`${block}:${unit}`, { text: `BL ${block} AP ${unit}`, line: lines[i] });
        continue;
      }
    }
    // Separador lido como “=” no campo de complemento. Só um par completo, sem números extras.
    if (/^COMPL\w*\s*[:.]/.test(u) && u.includes('=')) {
      const pair = /^COMPL\w*\s*[:.]\s*(?:[A-Z]+\s+)*(\d{1,2}[A-Z])\s*=\s*(\d{1,3})$/.exec(u);
      if (!pair || PLACE.test(u) || UNIT_WORDS.test(u)) return null;
      found.set(`${pair[1]}:${pair[2]}`, { text: `${pair[1]} ${pair[2]}`, line: lines[i] });
      continue;
    }
    const next = upper[i + 1];
    const adjacent = next && eligible(next) && !DEST.test(next) && UNIT_WORDS.test(u) && UNIT_WORDS.test(next)
      && lines[i + 1].box[1] - lines[i].box[3] < 0.075;
    const joined = adjacent && !DIRECT.test(u) && !REVERSE.test(u) ? `${u} ${next}` : u;
    if ((joined.match(/\b(?:BLOCO|BLC|BL|TORRE|TR)(?=\s|[.:-])/g)?.length ?? 0) > 1 ||
        (joined.match(/\b(?:APARTAMENTO|APTO|APT|AP|UNIDADE)(?=\s|[.:-])/g)?.length ?? 0) > 1) continue;
    if ([...joined.matchAll(new RegExp(ADDRESS_PAIR, 'g'))].length > 1) return null;
    const forward = DIRECT.exec(joined), reverse = REVERSE.exec(joined);
    const contextual = /\b(?:COMPL|COMPLEMENTO|CONDOMINIO|RESIDENCIAL)\b/.test(u) ||
      (i > 0 && indexes.includes(i - 1) && STREET.test(upper[i - 1]) && /\d/.test(upper[i - 1]));
    const compact = !forward && !reverse && !STREET.test(u)
      ? HALF_MARKED.exec(u) ?? BEFORE_APT.exec(u) ?? (contextual ? ADDRESS_PAIR.exec(u) : null)
      : null;
    const block = (forward?.[1] ?? reverse?.[2] ?? compact?.[1])?.trim().replace(/\s/g, '');
    const unit = forward?.[2] ?? reverse?.[1] ?? compact?.[2];
    if (!block || !unit) continue;
    const text = compact ? `${block} ${unit}` : `BL ${block} AP ${unit}`;
    const split = adjacent && !DIRECT.test(u) && !REVERSE.test(u) && !compact;
    if (split && (lines[i].altText || lines[i + 1].altText)) continue;
    found.set(`${block}:${unit}`, { text, line: split ? { ...lines[i], score: Math.min(lines[i].score, lines[i+1].score) } : lines[i] });
  }
  return found.size === 1 ? [...found.values()][0] : null;
}

export function parseLocalRead(read: LocalRead, recover = true): ParsedLabel {
  const alerts: string[] = [];
  const evidence: { field: string; text: string }[] = [];
  const lines = toLines(read.regions || []);
  const U = lines.map((l) => unglueMarkers(fixMarkers(strip(l.text))));
  let injected = false;
  // Em etiquetas com título explícito, o telefone pode estar na mesma região do nome.
  // Remover antes de montar as evidências, sem tratar contatos ou remetentes como destinatários.
  const phoneSuffix = /\s+[-–—]\s*(?:fone|tel\.?|telefone|celular)\s*:\s*\(\d{2}\)\s*\d{4,5}[- ]?\d{4}$/i;
  const all = U.join(' \n ');

  // Seções: destinatário vai do marcador até o remetente (ou fim); sem marcador, tudo menos o remetente.
  const explicitDest = U.findIndex(t => (/\bDESTINATARI[OA]\b/.test(t) || FISCAL_DEST.test(t)) && !INJECTION.test(t));
  const di = explicitDest >= 0 ? explicitDest : U.findIndex(isDest);
  const si = U.findIndex((t, i) => SENDER.test(t) && i !== di);
  const destStart = di >= 0 ? di : 0;
  const destEnd = U.findIndex((u, i) => i >= destStart && SENDER.test(u));
  const destIdx: number[] = [];
  for (let i = destStart; i < (destEnd < 0 ? U.length : destEnd); i++) destIdx.push(i);

  let recipientName: string | null = null, recipientLine: Line | null = null;
  let complementLine: Line | null = null, complementText: string | null = null;
  // Rótulo depois do endereço: só linhas próximas com marcador explícito e sem seção de remetente anterior.
  const before = di > 0 && (si < 0 || si > di) ? U.slice(0, di).map((_, i) => i).slice(-3).reverse() : [];
  // Modelo "Nome Sobrenome (apelido)" logo acima de "ENDEREÇO:", sem marcador de destinatário.
  let structured = false, undecoded = false, recoveredRecipient = false;
  const ei = di < 0 ? destIdx.find(i => /^ENDERE\w*\s*:/.test(U[i])) ?? -1 : -1;
  // Aceitar até duas substituições em ENDEREÇO apenas com logradouro e os dois campos do mesmo modelo.
  const beforeMarketAddress = (j: number) => {
    if (ei >= 0) return j === ei - 1;
    if (!destIdx.includes(j + 1)) return false;
    const key = /^([A-Z]{8}):\s*(?:AVENIDA|RUA|ALAMEDA)\b/.exec(U[j + 1])?.[1];
    if (!key || [...key].filter((c, i) => c !== 'ENDERECO'[i]).length > 2) return false;
    const city = destIdx.find(i => i > j + 1 && i <= j + 5 && DEST_PLACE.test(U[i]));
    return city !== undefined && destIdx.some(i => i > city && i <= city + 2 && /^COMPLEMENTO\s*:/.test(U[i]));
  };
  // A referência pode continuar em várias linhas com um nome ou o condomínio.
  // O limite só vale na seção atual e não interrompe a leitura do complemento.
  const referenceField = /\b(?:refer[eê]ncia|ref\.?)\s*:/i;
  const reference = destIdx.find(i => referenceField.test(lines[i].text) && !/^(?:REFERENCIA|REF\.?)\s*:\s*\d+$/.test(U[i]));
  const nameAt = (j: number, raw = lines[j].text): string | null => {
    if (reference !== undefined && j > reference) return null;
    if (j === reference) raw = raw.split(referenceField, 1)[0].trim();
    if (INJECTION.test(U[j]) || SENDER.test(U[j]) || DEST_PLACE.test(U[j])) return null;
    let value = raw;
    if (FISCAL_HEADER.test(U[j])) {
      const colon = raw.indexOf(':');
      const header = strip(raw.slice(0, colon)).trim();
      if (j !== di || colon < 0 || FISCAL_DEST.exec(header)?.[0] !== header) return null;
      value = raw.slice(colon + 1);
    } else if (j === di) value = raw.replace(DEST_HEADER, '');
    value = noParens(value).trim();
    // O remetente também tem razão social. Aceitar o campo só dentro da seção de destinatário.
    if (di >= 0 && j >= di) value = value.replace(/^(?:cliente|r\.?\s*social|raz[aã]o\s+social)\s*:\s*/i, '');
    value = value.replace(NAME_PREFIX, '');
    // Alguns marketplaces colam dois dígitos ao final do nome antes do identificador.
    // Exigir a linha acima de Endereço e nunca usar o nome reconstruído como confirmação.
    const suffix = di < 0 && lines[j].score >= 0.8 && !lines[j].altText &&
      /^(?:\p{L}{2,} ){2,}\p{L}{3,}\d{2}\s+\([A-Z]\d{10,18}\)$/iu.test(raw.trim()) &&
      beforeMarketAddress(j);
    if (suffix) value = value.slice(0, -2);
    const u = strip(value);
    if (FIELD_LABEL.test(u) || DOC_NOISE.test(u) || STREET.test(u) || UNIT_WORDS.test(u) || PLACE.test(u)
      || CEP_LINE.test(u) || CITY_UF.test(u) || /[\d:=]/.test(u) || SKIP.test(u)
      || /\b(?:RUA|AVENIDA|ALAMEDA|PARA|ENTREGAR|PORTEIRO|PORTARIA|RECEPCAO|AMAZON|EXPRESS|XPRESS|CORREIOS|TRANSPORTADORA)\b/.test(u)) return null;
    const n = cleanName(value);
    if (n.split(' ').filter(w => /\p{L}/u.test(w)).length < 2 || n.length < 5) return null;
    if (suffix) recoveredRecipient = true;
    return n;
  };
  for (let j = ei - 1; ei > 0 && j >= Math.max(0, ei - 2) && !recipientName; j--) {
    const n = nameAt(j);
    if (n) { recipientName = n; recipientLine = lines[j]; structured = true; }
  }
  let priority = 0;
  let dotted: { line: Line; text: string } | undefined;
  let splitGroup = false;
  for (const i of [...destIdx, ...before]) {
    const l = lines[i];
    const u = U[i];
    if (INJECTION.test(u)) { injected = true; continue; }
    if (i < destStart && (complementText || !UNIT_WORDS.test(u))) continue;
    if (i === di) {
      const rest = nameAt(i);
      if (rest && !recipientName) { recipientName = rest; recipientLine = l; }
      continue;
    }
    if (!recipientName && explicitDest >= 0 && i === explicitDest + 1 && l.score >= 0.9 && !l.altText && !injected && phoneSuffix.test(l.text)) {
      const prefix = l.text.replace(phoneSuffix, '').trim();
      const name = !prefix.includes(':') && nameAt(i, prefix);
      if (name) {
        recipientName = name;
        recipientLine = { ...l, text: name };
        recoveredRecipient = true;
      }
      continue;
    }
    if (DOC_NOISE.test(u) || DATE.test(u.trim())) continue;
    // O OCR pode unir o nome e o logradouro numerado abaixo dele. Só separar imediatamente
    // após o título explícito e conservar o restante da linha para a análise de endereço.
    const joined = !recipientName && di >= 0 && i === di + 1 && l.score >= 0.9 && !l.altText && !injected
      ? /^([\p{L}.'’-]+(?:\s+[\p{L}.'’-]+){1,6})\s+((?:AVENIDA|RUA|ALAMEDA)\s+[^\d:]+,\s*\d+\b.*)$/iu.exec(l.text.trim())
      : null;
    if (joined) {
      const name = nameAt(i, joined[1]);
      if (name) {
        recipientName = name;
        recipientLine = l;
        recoveredRecipient = true;
      }
    }
    const streetLine = joined ? unglueMarkers(fixMarkers(strip(joined[2]))) : u;
    const isStreet = STREET.test(streetLine);
    if (!recipientName && i >= destStart) {
      const n = nameAt(i);
      if (n) { recipientName = n; recipientLine = l; continue; }
    }
    // “do Campo, 200, APARTAMENTO 32 BLOC” + “12B”: 200 pertence ao logradouro.
    // Mesmo sem a segunda linha, não construir um bloco usando o número predial.
    const continued = di >= 0 && i > di && STREET.test(U[i - 1]) && !UNIT_WORDS.test(U[i - 1])
      ? /^[A-Z ]+,\s*\d{1,5},\s*(?:APARTAMENTO|APTO|APT|AP)\s+(\d{1,4})\s+(?:BLOC[O]?|BL)$/.exec(u) : null;
    if (continued && !priority) {
      undecoded = true;
      const next = lines[i + 1];
      if (recover && destIdx.includes(i + 1) && /^\d{1,2}[A-Z]$/.test(U[i + 1]) && !l.altText && !next.altText
          && !destIdx.some(k => k !== i && (UNIT_WORDS.test(U[k]) || ADDRESS_PAIR.test(U[k])))
          && Math.min(l.score, next.score) >= 0.9 && next.box[1] - l.box[3] < 0.075) {
        complementText = `BL ${U[i + 1]} AP ${continued[1]}`;
        complementLine = { ...l, score: Math.min(l.score, next.score) };
        priority = 2;
        splitGroup = true;
      }
      continue;
    }
    // Par pontuado entre nome e bairro. Só tentar se houver logradouro ao lado e dois campos inteiros.
    if (recover && lines[i - 1] === recipientLine && l.score >= 0.9 && !l.altText && !SKIP.test(u) && !UNIT_WORDS.test(u)) {
      const pair = /^(\d{1,2}[A-Z])\.\s+(\d{1,3}),\s*(?:JARDIM|BAIRRO|VILA|CENTRO)\s+[A-Z ]+$/.exec(u);
      if (pair && (/\b(?:AVENIDA|RUA|ALAMEDA)\b/.test(u) || (destIdx.includes(i + 1) && STREET.test(U[i + 1])))) {
        dotted = { line: l, text: `${pair[1]} ${pair[2]}` };
      }
    }
    // Campo "Complemento:" impresso: o valor é o complemento, mesmo sem marcador ("Cond Village 4A- 23"), até "Referência:".
    const field = /^COMPL\w*\s*[:.]\s*(.+)$/.exec(u)?.[1]?.split(/\bREFER\w*/)[0].trim();
    if (field?.includes('=')) {
      // Não deixar um campo malformado virar sugestão só pelo nome, inclusive na segunda interpretação.
      undecoded = true;
      continue;
    }
    if (field && priority < 3) {
      // Só quando o valor tem UMA interpretação de unidade; dois endereços ou número corrido seguem a regra antiga.
      const fh = unitHypotheses({ complement: field.slice(0, 60) });
      if (fh.hypotheses.length && !fh.alerts.some((a) => a.startsWith('Mais de um'))) { priority = 3; complementText = field; complementLine = l; continue; }
    }
    // Número corrido no endereço ("2312"): existe um complemento que não foi decifrado; o nome sozinho não basta.
    if (i >= destStart && (/^\d{3,5}$/.test(u.trim()) || UNCLEAR_BLOCK.test(u))) undecoded = true;
    // Não misturar número do logradouro, bairro ou CEP com o bloco/apartamento.
    const address = isStreet ? /^.*?\d+[A-Z]?[\s,|;-]+(.+)$/.exec(streetLine)?.[1] : u;
    if (!address) continue;
    const part = address.split(/[,;|]?\s*\b(?:BAIRRO|JARDIM|VILA|CENTRO|CEP|\d{5}-\d{3})\b/)[0].trim();
    const marked = UNIT_WORDS.test(part);
    const value = marked ? (part === strip(l.text) ? l.text.trim() : part) : compactSegment(part);
    const rank = marked ? 2 : 1;
    if (value && rank > priority) { priority = rank; complementText = value; complementLine = l; }
  }
  let recoveredComplement = splitGroup;
  if (splitGroup) alerts.push('Bloco lido na linha seguinte. Confira o apartamento.');
  // Em documento fiscal sem seção explícita, não confundir o cabeçalho anterior à nota com o nome.
  // Um campo abreviado só pode orientar revisão se estiver imediatamente antes de rua + apartamento.
  let fiscalName: string | undefined;
  if (di < 0 && !structured && !injected && complementLine && !read.quality?.warnings?.length) {
    const ci = lines.indexOf(complementLine);
    const field = lines[ci - 2];
    const note = destIdx.find(i => i < ci - 2 && /\b(?:NOTA|NF)\s*:?\s*\d+\b/.test(U[i]));
    if (note !== undefined && field && STREET.test(U[ci - 1]) && BEFORE_APT.test(U[ci]) &&
        (!recipientLine || lines.indexOf(recipientLine) < note)) {
      const parts = /^([A-Z]{3}):\s+([\p{L}’'-]+(?:\s+[\p{L}’'-]+){2,6})$/iu.exec(field.text.trim());
      if (parts && !/^(?:REM|REF|TEL|CEP|END|CPF|DOC|OBS|FAT|COD|VEN|EMI|RUA|AVD|SAC)$/i.test(parts[1]) &&
          field.score >= 0.95 && !field.altText && lines[ci - 1].box[1] - field.box[3] < 0.075 &&
          complementLine.box[1] - lines[ci - 1].box[3] < 0.075) {
        fiscalName = nameAt(ci - 2, parts[2]) ?? undefined;
      }
    }
  }
  // Sem marcador de destinatário (etiqueta Amazon): o nome fica logo acima do logradouro que antecede o complemento.
  // A primeira linha "com cara de nome" do topo costuma ser da transportadora ou da base de entrega.
  if (di < 0 && !structured && complementLine) {
    const ci = lines.indexOf(complementLine);
    for (let k = ci; k >= Math.max(1, ci - 2); k--) {
      if (!STREET.test(U[k])) continue;
      const prev = lines[k - 1];
      const column = !recipientName && !injected && /\d/.test(U[k]) ? prev.nameColumn : undefined;
      const n = nameAt(k - 1, column?.text);
      if (n && prev.score >= 0.9 && lines[k].box[1] - prev.box[3] < 0.075) {
        recipientName = n;
        recipientLine = column ? { ...column, altText: null } : prev;
        recoveredRecipient = !!column;
        structured = true;
      }
      break;
    }
  }
  // Sem marcador nem complemento, uma linha fraca de cabeçalho não identifica ninguém.
  // Aceitar só o nome junto ao único logradouro numerado, sem cruzar seções.
  if (di < 0 && !structured && !complementLine && recipientLine && recipientLine.score < 0.8) {
    const streets = destIdx.filter(i => STREET.test(U[i]) && /\d/.test(U[i]));
    recipientName = null;
    recipientLine = null;
    if (streets.length === 1 && streets[0] > 0 && !injected) {
      const j = streets[0] - 1;
      if (lines[j].score >= 0.9 && !lines[j].altText && lines[j + 1].box[1] - lines[j].box[3] < 0.075) {
        recipientName = nameAt(j);
        if (recipientName) {
          recipientLine = lines[j];
          recoveredRecipient = true;
        }
      }
    }
  }
  // Só descartar o par numérico se for continuação do logradouro com localidade e CEP.
  const streetTail = priority === 1 && complementLine && /^\d+\s+\d+,\s*[^\d]+,\s*\d{4,8}\s*$/.test(complementLine.text)
    && STREET.test(U[lines.indexOf(complementLine) - 1] ?? '');
  if (dotted && !injected && !undecoded && (!complementText || streetTail)) {
    complementLine = dotted.line;
    complementText = dotted.text;
    recoveredComplement = true;
    alerts.push('Par antes do bairro recuperado. Confira bloco e apartamento.');
  }
  const initial = recover ? unitHypotheses({ complement: complementText?.slice(0, 60) }) : null;
  if (initial && !initial.hypotheses.some(h => h.block && h.unit) && !initial.alerts.some(a => a.startsWith('Mais de um'))) {
    const recovered = recoverComplement(lines, U, destIdx);
    if (recovered) {
      recoveredComplement = true;
      complementText = recovered.text;
      complementLine = recovered.line;
      alerts.push('Complemento recuperado da etiqueta. Confira bloco e apartamento.');
    }
  }
  // Rua sem número, seguida de “250 12B 32 - Jardim Modelo”. O primeiro número é predial.
  // Só recuperar um par isolado e íntegro entre o logradouro e o CEP; o cadastro decide se há candidato.
  let streetPair = false;
  if (recover && explicitDest >= 0 && !complementText && !injected && !undecoded && !read.quality?.warnings?.length) {
    const streets = destIdx.filter(i => STREET.test(U[i]));
    const street = streets[0];
    const i = street + 1;
    if (streets.length === 1 && destIdx.includes(i + 1) && !/\d/.test(U[street]) && CEP_LINE.test(U[i + 1]) &&
        lines[street].score >= 0.9 && !lines[street].altText && !lines[i + 1].altText &&
        !destIdx.some(k => UNIT_WORDS.test(U[k]) || SKIP.test(U[k]) || (k !== i && ADDRESS_PAIR.test(U[k]))) &&
        !lines[i].altText && lines[i].score >= 0.95 && lines[i].box[1] - lines[street].box[3] < 0.075) {
      const pair = /^\d{1,5}\s+(\d{1,2}[A-Z])\s+(\d{1,3})\s*[-–—]\s*(?:JARDIM|BAIRRO|VILA|CENTRO)\s+[A-Z ]+$/.exec(U[i]);
      if (pair) {
        streetPair = true;
        complementText = `${pair[1]} ${pair[2]}`;
        complementLine = lines[i];
      }
    }
  }
  // Só o título “REMETENTE” e dois endereços em seguida: o segundo, depois do CEP do remetente, é o do destino.
  // Exigir os dois endereços completos e um único par antes do bairro. Nome não é inferido; o cadastro decide se há candidato.
  let afterSender = false;
  if (recover && di < 0 && !structured && !recipientName && !complementText && !injected && !undecoded && !read.quality?.warnings?.length &&
      si >= 0 && /^REMETENTE\s*:?$/.test(U[si]) && U.filter(u => SENDER.test(u)).length === 1) {
    const rest = U.map((_, i) => i).filter(i => i > si);
    const zip = rest.find(i => i <= si + 5 && /,\s*\d{5}-?[A-Z0-9]{1,3}$/.test(U[i]));
    const address = (u: string) => /^(?:(?:BLOCO|BLC|BL)\s+)?(\d{1,2}[A-Z])\s+(?:(?:APARTAMENTO|APTO|APT|AP)\s+)?(\d{1,3})\s*[.,]\s*(?:JARDIM|BAIRRO|VILA|CENTRO)\s+[A-Z ]+$/.exec(u);
    const i = zip === undefined ? undefined : rest.find(k => k > zip && k <= zip + 4 && address(U[k]));
    if (i !== undefined && lines[i].score >= 0.9 && !lines[i].altText
        && rest.some(k => k > i && k <= i + 4 && /,\s*\d{5,8}$/.test(U[k]))
        && !rest.some(k => k !== i && ((UNIT_WORDS.test(U[k]) && /\d/.test(U[k])) || ADDRESS_PAIR.test(U[k])))) {
      const pair = address(U[i])!;
      afterSender = true;
      complementText = UNIT_WORDS.test(U[i]) ? `BL ${pair[1]} AP ${pair[2]}` : `${pair[1]} ${pair[2]}`;
      complementLine = lines[i];
    }
  }
  // Remetente: primeira linha de nome após o marcador.
  let senderName: string | null = null;
  if (si >= 0) {
    for (let i = si; i < Math.min(U.length, si + 4); i++) {
      const n = cleanName(lines[i].text.replace(/^.*?remetente\s*:?/i, ''));
      if (n.split(' ').length >= 2 && !STREET.test(strip(n)) && !CEP_LINE.test(strip(lines[i].text))) { senderName = n; break; }
    }
  }
  if (recipientName && senderName && strip(recipientName) === strip(senderName)) alerts.push('Remetente e destinatário iguais: confira.');
  if (injected) alerts.push('Texto impresso com instrução foi ignorado (tratado como dado).');
  if (di < 0 && !structured) alerts.push('Marcador de destinatário não encontrado: confira o nome.');

  // Rastreio: códigos de barras + texto, validados; rota, CEP, pedido e NF-e não são rastreio.
  const candidates = new Map<string, { carrier: string; fromBarcode: boolean; inText: boolean }>();
  const consider = (raw: string, fromBarcode: boolean) => {
    const c = strip(raw).replace(/[\s.-]/g, '');
    if (c.length < 10 || c.length > 30 || /^\d{44}$/.test(c) || ROUTE_CODE.test(c)) return;
    const carrier = trackingCarrier(c);
    if (!carrier) return;
    const prev = candidates.get(c);
    candidates.set(c, { carrier, fromBarcode: fromBarcode || !!prev?.fromBarcode, inText: !fromBarcode || !!prev?.inText });
  };
  for (const b of read.barcodes || []) consider(b.text, true);
  for (const t of U) for (const tok of t.split(/\s+/)) consider(tok, false);
  for (const t of U) consider(t, false);
  // Pedido/NF-e rotulados nunca contam como rastreio.
  const order = /PEDIDO\s*:?\s*([0-9A-Z-]{6,30})/.exec(all)?.[1] ?? null;
  const nfe = /NF-?E\s*:?\s*(\d{44})/.exec(all.replace(/\s/g, ' '))?.[1] ?? null;
  if (order) candidates.delete(order.replace(/-/g, ''));
  let trackingCode: string | null = null;
  const valid = [...candidates.entries()];
  const preferred = valid.filter(([, v]) => v.fromBarcode && v.inText);
  const pick = preferred.length ? preferred : valid.filter(([, v]) => v.fromBarcode).length ? valid.filter(([, v]) => v.fromBarcode) : valid;
  if (pick.length === 1) trackingCode = pick[0][0];
  else if (pick.length > 1) alerts.push('Mais de um código de rastreio possível: confira.');
  else alerts.push('Rastreio não identificado na etiqueta.');

  let carrier = CARRIER_WORDS.find(([re]) => re.test(all))?.[1] ?? null;
  if (!carrier && trackingCode) carrier = trackingCarrier(trackingCode);
  if (trackingCode && carrier && trackingCarrier(trackingCode) && trackingCarrier(trackingCode) !== carrier) {
    alerts.push('Rastreio com formato de outra transportadora: confira.');
  }

  if (recipientName) evidence.push({ field: 'recipientName', text: recipientLine!.text.slice(0, 160) });
  if (complementText) evidence.push({ field: 'complement', text: complementText.slice(0, 160) });
  if (trackingCode) evidence.push({ field: 'trackingCode', text: trackingCode });
  const qualityWarnings = read.quality?.warnings || [];
  const rs = recipientLine?.score ?? null, cs = complementLine?.score ?? null;
  const norm = (x: string) => fixMarkers(strip(x)).replace(/[^A-Z0-9]/g, '');
  const complementAlt = complementLine?.altText ?? null;
  const complementAltConflict = !!(complementAlt && complementText && norm(complementAlt) !== norm(complementLine!.text));
  if (complementAltConflict) alerts.push('Duas leituras diferentes do complemento (tinta falhada?): confira na foto.');
  const confidence = Math.round(100 * Math.min(rs ?? 0.5, cs ?? 0.5));
  return {
    carrier: carrier || 'Outra', recipientName: recipientName?.slice(0, 120) || null, senderName: senderName?.slice(0, 120) || null,
    block: null, unit: null, complement: complementText?.slice(0, 60) || null,
    trackingCode, orderNumber: order, invoiceNumber: nfe,
    evidence, alerts: alerts.slice(0, 6), confidence,
    local: { recoveredComplement, recoveredRecipient, fiscalName, streetPair, afterSender, fusedMarkers: /\d[A-Z]?(?:APARTAMENTO|APTO|APT|AP|UNIDADE)\d/i.test(complementLine?.text ?? ''),
      recipientScore: rs, complementScore: cs, recipientBox: recipientLine?.box ?? null, complementBox: complementLine?.box ?? null,
      complementAltConflict, complementAlt: complementAlt?.slice(0, 60) ?? null, undecodedAddress: undecoded, destinationFound: di >= 0 || structured, trackingCandidates: valid.length, qualityWarnings, injectedTextIgnored: injected },
  };
}
