import { supabase } from './supabase';
import { COMODATO, KIOSK } from './kiosk-offer';

export interface PlanRow {
  id: string;
  code: string;
  name: string;
  description: string | null;
  sort_order: number;
  is_custom: boolean;
  published: boolean;
  /** false = fora da venda nova (planos legados mantidos só para quem já assina). */
  sellable?: boolean;
  prices: { id: string; cycle: 'monthly' | 'quarterly' | 'yearly'; amount_cents: number; version: number; active: boolean }[];
  ent: {
    max_units: number; max_concierges: number; ocr_monthly: number; whatsapp_monthly: number; storage_mb: number;
    feature_ocr: boolean; feature_whatsapp: boolean; feature_totem: boolean; feature_reports_plus: boolean;
  } | null;
}

/** Catálogo publicado (RLS mostra só o publicado para quem não é superadmin). */
export async function loadCatalog(): Promise<PlanRow[]> {
  const [{ data: plans, error }, { data: prices }, { data: ents }] = await Promise.all([
    supabase.from('plans').select('*').order('sort_order'),
    supabase.from('plan_prices').select('*').eq('active', true),
    supabase.from('plan_entitlements').select('*'),
  ]);
  if (error) throw new Error('Não foi possível carregar os planos.');
  return (plans || []).map((p: any) => ({
    ...p,
    prices: (prices || []).filter((x: any) => x.plan_id === p.id),
    ent: (ents || []).find((e: any) => e.plan_id === p.id) || null,
  }));
}

export interface AddonService { code: string; name: string; description: string | null; pricing: 'fixed' | 'quote'; amount_cents: number | null; sort_order: number }

/** Serviços adicionais opcionais (valor fixo ou sob orçamento), do catálogo no banco. */
export async function loadAddons(): Promise<AddonService[]> {
  const { data, error } = await supabase.from('addon_services').select('code, name, description, pricing, amount_cents, sort_order').order('sort_order');
  if (error) return [];
  return (data || []) as AddonService[];
}

/** Campanha pública de cobertura de orçamento (só existe quando ativada pelo Admin Master, com critérios). */
export async function loadQuotePolicy(): Promise<{ campaign_active: boolean; discount_pct: number | null; criteria_text: string | null }> {
  const { data, error } = await supabase.rpc('quote_policy_public');
  if (error || !data) return { campaign_active: false, discount_pct: null, criteria_text: null };
  return data;
}

export function featureList(p: PlanRow): string[] {
  const e = p.ent;
  if (!e) return [];
  const f = [
    /^plano_\d+$/.test(p.code) ? COMODATO.short : '',
    p.is_custom ? 'Unidades e portarias sob medida' : `Até ${e.max_units} unidades`,
    p.is_custom ? '' : `${e.max_concierges} portaria${e.max_concierges > 1 ? 's' : ''}`,
    'Recebimento, guarda e retirada com QR Code',
    'Assinatura na retirada e comprovante',
    'Moradores, equipe e personalização da marca',
    'Avisos no app (e-mail e notificação no celular quando configurados)',
  ];
  if (e.feature_ocr) f.push(p.is_custom ? 'Leitura de etiquetas (OCR)' : `Leitura de etiquetas (OCR): ${e.ocr_monthly}/mês`);
  if (e.feature_whatsapp) f.push(p.is_custom ? 'Avisos por WhatsApp' : `Avisos por WhatsApp: ${e.whatsapp_monthly}/mês`);
  if (e.feature_totem) f.push('Totem de autoatendimento para entregadores');
  f.push(e.feature_reports_plus ? 'Relatórios ampliados' : 'Relatórios básicos e exportação CSV');
  f.push(KIOSK.feature); // todos os planos; nota obrigatória via KioskPlanNote
  return f.filter(Boolean);
}
