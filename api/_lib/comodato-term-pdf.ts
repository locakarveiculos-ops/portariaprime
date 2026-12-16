/**
 * Termo de Recebimento e Comodato (1 página A4) do aparelho da Portaria Prime (contrato v1.2, Cláusula 7ª-A).
 * Puro e testável: recebe os dados do banco (comodato_term_data) e devolve o PDF e as posições de assinatura
 * usadas pela Autentique (x/y em % da página, z = página). Assinatura presencial: os mesmos campos impressos.
 */
import { PDFDocument, PDFFont, StandardFonts, rgb } from 'pdf-lib';

export interface TermData {
  device: { id: string; brand: string; model: string; imei1?: string | null; imei2?: string | null; serial_number?: string | null;
    accessories?: string[]; market_value_cents?: number | null; condition?: string | null; delivered_at?: string | null; status?: string };
  tenant: { name: string; document?: string | null; timezone?: string | null };
  contract?: { document_version?: string; accepted_at?: string; representative_name?: string; representative_cpf?: string | null;
    representative_email?: string; contractor_address?: string | null } | null;
}

const A4: [number, number] = [595.28, 841.89];
const M = 50;
const brl = (c?: number | null) => (c ? (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : 'a apurar na forma da Cláusula 7A.4');
export const fmtDoc = (d?: string | null) => !d ? '—' : d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
  : d.length === 11 ? d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4') : d;

/** Linhas do Termo (exportadas para teste: o PDF só desenha estas linhas). */
export function termLines(d: TermData): { title: string; rows: [string, string][]; clauses: string[] } {
  const v = d.device, c = d.contract || {};
  const tz = d.tenant.timezone || 'America/Sao_Paulo';
  const day = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString('pt-BR', { timeZone: tz }) : '____/____/________');
  return {
    title: 'TERMO DE RECEBIMENTO E COMODATO DE APARELHO CELULAR – PORTARIA PRIME',
    rows: [
      ['Comodante (CONTRATADA)', '59.760.458 MARCO ANTONIO BOGGIAN – CNPJ 59.760.458/0001-91 (Portaria Prime)'],
      ['Comodatária (CONTRATANTE)', `${d.tenant.name} – CNPJ/CPF ${fmtDoc(d.tenant.document)}`],
      ['Endereço da portaria', c.contractor_address || 'conforme cadastro do contrato'],
      ['Representante', c.representative_name ? `${c.representative_name} – CPF ${fmtDoc(c.representative_cpf)}` : '______________________________________ – CPF ____________________'],
      ['Contrato vinculado', c.document_version ? `Contrato de Licenciamento SaaS e Comodato v${c.document_version}${c.accepted_at ? `, aceito em ${day(c.accepted_at)}` : ''}` : 'Contrato de Licenciamento SaaS e Comodato vigente'],
      ['Aparelho (marca/modelo)', `${v.brand} ${v.model}`],
      ['IMEI 1 / IMEI 2', [v.imei1 || '—', v.imei2 || '—'].join(' / ')],
      ['Número de série', v.serial_number || '—'],
      ['Acessórios entregues', v.accessories?.length ? v.accessories.join(', ') : 'nenhum'],
      ['Estado de conservação', v.condition || 'novo, sem avarias aparentes, conferido na entrega'],
      ['Valor de referência de mercado', brl(v.market_value_cents)],
      ['Data de entrega', day(v.delivered_at)],
    ],
    clauses: [
      'A COMODATÁRIA declara receber o aparelho acima, de propriedade exclusiva da COMODANTE, em regime de comodato gratuito (arts. 579 a 585 do Código Civil), para uso exclusivo na portaria e na operação da Plataforma Portaria Prime, enquanto o plano contratado estiver ativo, nos termos da Cláusula 7ª-A do contrato vinculado.',
      'A COMODATÁRIA atua como fiel depositária: é vedado vender, ceder, emprestar, usar fora da portaria, remover o Modo Kiosk/MDM, fazer root ou formatação não autorizada e vincular contas pessoais que bloqueiem o aparelho (FRP).',
      'Mau uso, queda, quebra ou trinca, líquido/oxidação, sobrecarga elétrica, violação técnica, extravio, perda, furto ou roubo serão indenizados pelo valor atual de mercado de um aparelho novo igual ou equivalente (Cláusulas 7A.4 e 7A.5). Defeito de fabricação sem sinais de mau uso é reparado ou substituído sem custo (7A.6).',
      'Na rescisão, no cancelamento do teste ou na inadimplência superior a 30 dias, o aparelho e os acessórios serão devolvidos intactos e desbloqueados em até 10 dias corridos; a não devolução autoriza o bloqueio remoto e a cobrança do valor de mercado acrescido de multa de 10% (7A.7 e 7A.8).',
    ],
  };
}

export async function renderComodatoTerm(d: TermData): Promise<{ bytes: Uint8Array; positions: { contractor: { x: string; y: string; z: number }[]; owner: { x: string; y: string; z: number }[] } }> {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Termo de Recebimento e Comodato – Portaria Prime'); pdf.setProducer('Portaria Prime'); pdf.setCreator('Portaria Prime');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const charset = new Set(font.getCharacterSet());
  const safe = (s: string) => Array.from(String(s).replace(/[–—]/g, '-').replace(/[“”]/g, '"').replace(/[‘’]/g, "'"))
    .map((c) => (charset.has(c.codePointAt(0)!) ? c : '?')).join('');
  const ink = rgb(0.094, 0.157, 0.227), muted = rgb(0.32, 0.38, 0.45), line = rgb(0.85, 0.83, 0.79);
  const page = pdf.addPage(A4); const W = A4[0] - 2 * M; let y = A4[1] - M;
  const wrap = (s: string, f: PDFFont, sz: number, width: number) => {
    const out: string[] = []; let cur = '';
    for (const w of safe(s).split(/\s+/).filter(Boolean)) { const n = cur ? `${cur} ${w}` : w; if (f.widthOfTextAtSize(n, sz) > width && cur) { out.push(cur); cur = w; } else cur = n; }
    if (cur) out.push(cur); return out;
  };
  const t = termLines(d);
  for (const ln of wrap(t.title, bold, 11.5, W)) { page.drawText(ln, { x: M, y, size: 11.5, font: bold, color: ink }); y -= 15; }
  y -= 4;
  const labelW = 150;
  for (const [k, v] of t.rows) {
    const vs = wrap(v, font, 8.6, W - labelW - 8);
    page.drawText(safe(k), { x: M, y, size: 8.6, font: bold, color: ink });
    vs.forEach((ln, i) => page.drawText(ln, { x: M + labelW, y: y - i * 11, size: 8.6, font, color: ink }));
    y -= Math.max(1, vs.length) * 11 + 3;
    page.drawLine({ start: { x: M, y: y + 5 }, end: { x: M + W, y: y + 5 }, thickness: 0.4, color: line });
  }
  y -= 6;
  t.clauses.forEach((c, i) => { for (const ln of wrap(`${i + 1}. ${c}`, font, 8.4, W)) { page.drawText(ln, { x: M, y, size: 8.4, font, color: ink }); y -= 10.6; } y -= 3; });
  y -= 6;
  page.drawText(safe('Assinaturas (eletrônicas via Autentique ou presenciais):'), { x: M, y, size: 8.6, font: bold, color: ink }); y -= 14;
  const boxH = 92, gap = 14, bw = (W - gap) / 2, top = Math.max(y, M + boxH + 24);
  const box = (x: number, title: string, who: string) => {
    page.drawRectangle({ x, y: top - boxH, width: bw, height: boxH, borderColor: line, borderWidth: 0.8 });
    page.drawText(safe(title), { x: x + 8, y: top - 14, size: 8.6, font: bold, color: ink });
    wrap(who, font, 7.8, bw - 16).slice(0, 2).forEach((ln, i) => page.drawText(ln, { x: x + 8, y: top - 26 - i * 10, size: 7.8, font, color: muted }));
    page.drawLine({ start: { x: x + 8, y: top - boxH + 18 }, end: { x: x + bw - 8, y: top - boxH + 18 }, thickness: 0.6, color: muted });
    page.drawText(safe('Assinatura e data'), { x: x + 8, y: top - boxH + 7, size: 7, font, color: muted });
  };
  box(M, 'COMODATÁRIA (CONTRATANTE)', `${d.tenant.name}${d.contract?.representative_name ? ` · ${d.contract.representative_name}` : ''}`);
  box(M + bw + gap, 'COMODANTE (CONTRATADA)', 'Portaria Prime – 59.760.458/0001-91');
  const footer = `Termo vinculado ao aparelho ${d.device.id} · Portaria Prime · página 1 de 1`;
  page.drawText(safe(footer), { x: M, y: M - 24, size: 6.8, font, color: muted });
  const pct = (px: number, total: number) => (Math.round((px / total) * 1000) / 10).toFixed(1);
  const at = (x: number, dy: number) => ({ x: pct(x, A4[0]), y: pct(A4[1] - (top - dy), A4[1]), z: 1 });
  return { bytes: await pdf.save(), positions: { contractor: [at(M + 10, 60)], owner: [at(M + bw + gap + 10, 60)] } };
}
