/**
 * Interpretação de etiquetas brasileiras a partir das regiões lidas pelo serviço local (PaddleOCR).
 * Só dados: nenhum texto da etiqueta é tratado como instrução. Campo ilegível ou ausente = null.
 * Saída compatível com normalizeLabel (contrato atual do PWA) + metadados locais para a decisão.
 */

import { fixMarkers } from './unit-hypotheses.js';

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
  };
}

interface Line { text: string; score: number; box: [number, number, number, number]; altText: string | null }

const strip = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();

/** Agrupa regiões em linhas (centro vertical próximo), da esquerda para a direita. */
export function toLines(regions: OcrRegion[]): Line[] {
  const rs = regions.filter((r) => r.text?.trim()).map((r) => ({ ...r, cy: (r.box[1] + r.box[3]) / 2, h: Math.max(0.004, r.box[3] - r.box[1]) }))
    .sort((a, b) => a.cy - b.cy);
  const lines: (typeof rs)[] = [];
  for (const r of rs) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last[0].cy - r.cy) < Math.min(last[0].h, r.h) * 0.6) last.push(r);
    else lines.push([r]);
  }
  return lines.map((l) => {
    const s = l.sort((a, b) => a.box[0] - b.box[0]);
    const hasAlt = s.some((x) => x.alt);
    return {
      // Leitura alternativa (2ª passagem) só como evidência de dúvida; o texto principal é sempre o original.
      altText: hasAlt ? s.map((x) => (x.alt?.text ?? x.text).trim()).join(' ').replace(/\s+/g, ' ') : null,
      text: s.map((x) => x.text.trim()).join(' ').replace(/\s+/g, ' '),
      score: Math.min(...s.map((x) => x.score)),
      box: [Math.min(...s.map((x) => x.box[0])), Math.min(...s.map((x) => x.box[1])), Math.max(...s.map((x) => x.box[2])), Math.max(...s.map((x) => x.box[3]))],
    };
  });
}

const DEST = /\b(DESTINATARIO|DESTINATARIA|DESTINO|ENTREGAR A|PARA)\b\s*:?/;
const SENDER = /\b(REMETENTE|DEVOLUCAO|DEVOLVER A|EXPEDIDOR|VENDEDOR)\b/;
const STREET = /^(RUA|R\.|AV\.?|AVENIDA|ALAMEDA|AL\.|TRAVESSA|TV\.|ESTRADA|RODOVIA|PRACA|LARGO)\b/;
const UNIT_WORDS = /\b(BLOCO|BLC|BL|TORRE|TR|APTO|APT|AP|APARTAMENTO|QUADRA|QD|LOTE|LT|CASA|CS|SALA|UNIDADE|UN|EDIFICIO|ED)\b/;
const COMPACT_UNIT = /^\d{1,4}[A-Z]{0,2}\s*[\/\-\s]\s*\d{1,4}[A-Z]{0,2}$|^\d{1,4}[A-Z]{1,2}\s+\d{1,4}$/;
const CEP_LINE = /\b(CEP)\b|\b\d{5}-\d{3}\b/;
const NOISE = /\b(PEDIDO|CPF|CNPJ|NF-?E|NOTA FISCAL|CHAVE|TEL|TELEFONE|PESO|VOLUME|DATA|BAIRRO|JARDIM|VILA|CENTRO)\b/;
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
  if (/^BR\d{13}[A-Z]?$/.test(code)) return 'Shopee';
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

export function parseLocalRead(read: LocalRead): ParsedLabel {
  const alerts: string[] = [];
  const evidence: { field: string; text: string }[] = [];
  const lines = toLines(read.regions || []);
  const U = lines.map((l) => fixMarkers(strip(l.text)));
  let injected = false;
  const all = U.join(' \n ');

  // Seções: destinatário vai do marcador até o remetente (ou fim); sem marcador, tudo menos o remetente.
  const di = U.findIndex((t) => DEST.test(t));
  const si = U.findIndex((t, i) => SENDER.test(t) && i !== di);
  const destStart = di >= 0 ? di : 0;
  const destEnd = si > destStart ? si : U.length;
  const destIdx: number[] = [];
  for (let i = destStart; i < destEnd; i++) destIdx.push(i);

  let recipientName: string | null = null, recipientLine: Line | null = null;
  let complementLine: Line | null = null, complementText: string | null = null;
  const destLines = destIdx.map((i) => ({ i, l: lines[i], u: U[i] }));
  for (const { i, l, u } of destLines) {
    if (INJECTION.test(u)) { injected = true; continue; }
    if (i === di) {
      // "DESTINATÁRIO: Ana Martins" na mesma linha
      const rest = cleanName(l.text.replace(/^.*?destinat[aá]ri[oa]\s*:?/i, ''));
      if (rest.split(' ').length >= 2 && !recipientName) { recipientName = rest; recipientLine = l; }
      continue;
    }
    if (CEP_LINE.test(u) || NOISE.test(u)) continue;
    const isStreet = STREET.test(u);
    const hasUnit = UNIT_WORDS.test(u) || COMPACT_UNIT.test(u.trim());
    if (!recipientName && !isStreet && !hasUnit && !/\d/.test(u)) {
      const n = cleanName(l.text);
      if (n.split(' ').length >= 2 && n.length >= 5) { recipientName = n; recipientLine = l; continue; }
    }
    if (!complementText && hasUnit && !isStreet) { complementText = l.text.trim(); complementLine = l; continue; }
    if (!complementText && isStreet) {
      // Complemento colado no logradouro: "Rua X, 250 Bloco 12B Apto 23", "Av. Brasil 1500 | Bloco B | Apto 12B"
      // (o número do logradouro fica de fora; a leitura usa os marcadores já corrigidos).
      const m = /^(.*?\d+[A-Z]?)[\s,|;-]+((?:BLOCO|BL|TORRE|APTO|AP|QUADRA|QD|LOTE|CASA)\b.*)$/.exec(u);
      if (m) { complementText = m[2].trim(); complementLine = l; }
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
  if (di < 0) alerts.push('Marcador de destinatário não encontrado: confira o nome.');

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
    local: { recipientScore: rs, complementScore: cs, recipientBox: recipientLine?.box ?? null, complementBox: complementLine?.box ?? null,
      complementAltConflict, complementAlt: complementAlt?.slice(0, 60) ?? null, destinationFound: di >= 0, trackingCandidates: valid.length, qualityWarnings, injectedTextIgnored: injected },
  };
}
