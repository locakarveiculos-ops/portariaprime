// Faixas comerciais por unidades (PLANO 100 … PLANO 1000). Regras puras: o catálogo publicado
// (plans/plan_prices/plan_entitlements) é a fonte dos valores; aqui só classificação e formatação.

export { COMODATO } from './kiosk-offer';

export const TIER_RE = /^plano_(\d+)$/;
/** Códigos das faixas vendáveis (ordem crescente). Usado onde o catálogo ainda não carregou (Admin). */
export const TIER_CODES = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000].map((n) => `plano_${n}`);

export interface TierLike {
  code: string;
  name: string;
  published?: boolean;
  is_custom?: boolean;
  sellable?: boolean;
  ent: { max_units: number } | null;
  prices: { cycle: string; amount_cents: number }[];
}

export const isTier = (code?: string | null) => !!code && TIER_RE.test(code);

/** Faixas vendáveis do catálogo, ordenadas pelo teto de unidades. */
export function tierPlans<T extends TierLike>(plans: T[]): T[] {
  return plans
    .filter((p) => isTier(p.code) && p.published !== false && !p.is_custom && p.sellable !== false && p.ent && p.prices.length)
    .sort((a, b) => a.ent!.max_units - b.ent!.max_units);
}

/** Menor faixa que comporta as unidades; null acima da maior faixa (sob orçamento) ou para valor inválido. */
export function tierForUnits<T extends TierLike>(units: number, tiers: T[]): T | null {
  if (!Number.isFinite(units) || units < 1) return null;
  return tiers.find((t) => units <= t.ent!.max_units) || null;
}

/** Primeira e última unidade da faixa (a primeira começa em 1; as demais logo após a anterior). */
export function tierRange<T extends TierLike>(plan: T, tiers: T[]): { min: number; max: number } {
  const i = tiers.findIndex((t) => t.code === plan.code);
  return { min: i > 0 ? tiers[i - 1].ent!.max_units + 1 : 1, max: plan.ent?.max_units || 0 };
}

export const monthlyCents = (p: TierLike) => p.prices.find((x) => x.cycle === 'monthly')?.amount_cents ?? null;

/** Custo de referência por unidade/mês no teto da faixa (centavos, arredondado). */
export function perUnitCents(p: TierLike): number | null {
  const m = monthlyCents(p);
  return m != null && p.ent?.max_units ? Math.round(m / p.ent.max_units) : null;
}

export const fmtUnits = (n: number) => n.toLocaleString('pt-BR');
export const rangeLabel = (r: { min: number; max: number }) => `${fmtUnits(r.min)} a ${fmtUnits(r.max)} unidades`;
/** Teto da maior faixa (acima disso: sob orçamento). */
export const maxTierUnits = (tiers: TierLike[]) => tiers.at(-1)?.ent?.max_units ?? 1000;
