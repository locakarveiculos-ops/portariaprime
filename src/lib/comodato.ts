// Aparelho da Portaria Prime em comodato (contrato v1.2, Cláusula 7ª-A): rótulos e download do Termo.
import { api } from './api';

export type ComodatoStatus = 'aguardando_envio' | 'entregue_ativo' | 'em_manutencao' | 'devolvido' | 'sinistrado_avariado' | 'retido_em_cobranca';
export interface ComodatoDevice {
  id: string; tenant_id: string; brand: string; model: string; imei1: string | null; imei2: string | null; serial_number: string | null;
  accessories: string[]; market_value_cents: number | null; condition: string | null; status: ComodatoStatus;
  shipped_at: string | null; delivered_at: string | null; returned_at: string | null; delivery_photos: string[]; return_photos: string[];
  notes: string | null; term_status: 'nao_gerado' | 'aguardando_assinaturas' | 'assinado' | 'recusado' | 'falha_envio';
  term_sent_at: string | null; term_signed_at: string | null; term_signed_pdf_path: string | null; term_contractor_url?: string | null;
  created_at: string; updated_at: string; tenant_name?: string; tenant_slug?: string;
}

export const COMODATO_STATUS: Record<ComodatoStatus, [string, 'neutral' | 'success' | 'warning' | 'danger' | 'accent']> = {
  aguardando_envio: ['Aguardando envio', 'accent'], entregue_ativo: ['Entregue e ativo', 'success'], em_manutencao: ['Em manutenção', 'warning'],
  devolvido: ['Devolvido', 'neutral'], sinistrado_avariado: ['Sinistrado / avariado', 'danger'], retido_em_cobranca: ['Retido em cobrança', 'danger'],
};
export const TERM_STATUS: Record<ComodatoDevice['term_status'], string> = {
  nao_gerado: 'Termo não enviado', aguardando_assinaturas: 'Termo aguardando assinaturas', assinado: 'Termo assinado', recusado: 'Termo recusado', falha_envio: 'Falha no envio do Termo',
};
export const ACCESSORIES = ['Carregador', 'Cabo USB', 'Capa', 'Película', 'Caixa original', 'Suporte de mesa'];

/** Baixa o Termo: assinado (link temporário) ou gerado agora pelo servidor com os dados do banco. */
export async function downloadComodatoTerm(deviceId: string) {
  const r = await api<{ url?: string; pdfBase64?: string; filename?: string }>('/api/billing/comodato_term_pdf', { deviceId });
  if (r.url) { location.href = r.url; return; }
  const bin = Uint8Array.from(atob(r.pdfBase64 || ''), (c) => c.charCodeAt(0));
  const href = URL.createObjectURL(new Blob([bin], { type: 'application/pdf' }));
  const a = document.createElement('a'); a.href = href; a.download = r.filename || 'termo-comodato.pdf'; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}
