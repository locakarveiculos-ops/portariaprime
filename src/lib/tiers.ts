// Faixas comerciais por unidades. Regras puras: o catálogo publicado (plans/plan_prices/plan_entitlements)
// é a fonte dos valores; aqui só classificação e formatação.
// • Novas contratações: offerTiers (PLANO 99 … PLANO 1000, tabela em api/_lib/commercial-tiers.ts).
// • Assinaturas existentes: tierPlans/tierForUnits/tierRange, com a leitura original (plano_N = N-99 a N unidades).
import { MAX_OFFER_UNITS, offerForCode, OFFERS, offerRange } from '../../api/_lib/commercial-tiers';
export { MAX_OFFER_UNITS, OFFERS, offerForCode, offerForUnits } from '../../api/_lib/commercial-tiers';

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

/** Faixa de venda nova: nome e limites comerciais sobre o preço e as franquias do plano interno (`code` não muda). */
export type OfferTier<T> = T & { offer: { number: number; min: number; max: number } };

/** Tabela de novas contratações montada sobre o catálogo publicado. */
export function offerTiers<T extends TierLike>(plans: T[]): OfferTier<T>[] {
  const byCode = new Map(tierPlans(plans).map((p) => [p.code, p]));
  return OFFERS.flatMap(({ number, name, min, max, code }) => {
    const p = byCode.get(code);
    return p ? [{ ...p, name, ent: { ...p.ent!, max_units: max }, offer: { number, min, max } }] : [];
  });
}

/** Faixa única que atende a quantidade (inteira e positiva); null fora da tabela. */
export const offerTierForUnits = <T extends TierLike>(units: number, tiers: OfferTier<T>[]) =>
  (Number.isInteger(units) ? tiers.find((t) => units >= t.offer.min && units <= t.offer.max) : null) || null;

const tierNumber = (code?: string | null) => Number(code?.match(TIER_RE)?.[1]) || 0;
/** Nome e faixa para o Super Admin: tabela nova quando o condomínio (ou a proposta) contratou por ela; senão a leitura original. */
export function planLabel(code?: string | null, offerUnits?: number | null): string {
  const n = tierNumber(code), o = offerUnits ? offerForCode(code, offerUnits) : null;
  return o ? `${o.name} · ${offerRange(o)}` : n ? `PLANO ${n} · ${offerRange({ min: n === 100 ? 1 : n - 99, max: n })} (tabela anterior)` : code || '—';
}
/** Como o plano do catálogo é vendido hoje, ex.: "PLANO 300 (300 a 399 unidades)". */
export const saleLabel = (code?: string | null) => OFFERS.filter((o) => o.code === code).map((o) => `${o.name} (${offerRange(o)})`).join(' e ');

/** Quantidade digitada: inteiro positivo ou 0 (não enquadra zero, negativo, fração nem texto). */
export const parseUnits = (raw: unknown) => { const n = typeof raw === 'string' && !raw.trim() ? 0 : Number(raw); return Number.isInteger(n) && n > 0 ? Math.min(n, 99999) : 0; };

export const monthlyCents = (p: TierLike) => p.prices.find((x) => x.cycle === 'monthly')?.amount_cents ?? null;

/** Custo de referência por unidade/mês no teto da faixa (centavos, arredondado). */
export function perUnitCents(p: TierLike): number | null {
  const m = monthlyCents(p);
  return m != null && p.ent?.max_units ? Math.round(m / p.ent.max_units) : null;
}

export const fmtUnits = (n: number) => n.toLocaleString('pt-BR');
export const rangeLabel = offerRange;
/** Teto da maior faixa (acima disso: sob orçamento). */
export const maxTierUnits = (tiers: TierLike[]) => tiers.at(-1)?.ent?.max_units ?? 1000;
