/**
 * Tabela comercial das novas contratações: nome exibido, unidades mínima e máxima e identificador interno, separados.
 * O identificador (`plano_100` … `plano_1000`) guarda preço, franquias e assinaturas e NÃO muda: quem contratou antes
 * continua lendo "plano_N = N-99 a N unidades". Os preços seguem a ordem das linhas: a 1ª faixa continua sendo plano_100.
 * Puro (sem banco, sem ambiente): usado pelo site e pelo servidor. O banco tem a mesma regra em app.tier_offer.
 */
export interface Offer { number: number; name: string; min: number; max: number; code: string }

/** Acima disso: sob orçamento. */
export const MAX_OFFER_UNITS = 1000;

export const OFFERS: Offer[] = [99, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000].map((number) => ({
  number, name: `PLANO ${number}`,
  min: number === 99 ? 1 : number,
  max: number === 99 ? 99 : Math.min(number + 99, MAX_OFFER_UNITS),
  // Exatamente 1.000 unidades mantém a condição comercial da última faixa (mesmo identificador do PLANO 900).
  code: `plano_${number === 99 ? 100 : Math.min(number + 100, MAX_OFFER_UNITS)}`,
}));

/** Única oferta que atende a quantidade; null para zero, negativo, fração, inválido ou acima de 1.000 (sob orçamento). */
export function offerForUnits(units: number): Offer | null {
  if (!Number.isInteger(units) || units < 1) return null;
  return OFFERS.find((o) => units >= o.min && units <= o.max) || null;
}

/** Oferta de um identificador interno; `units` só desempata plano_1000 (900 a 999 ou exatamente 1.000). */
export function offerForCode(code?: string | null, units?: number | null): Offer | null {
  const same = OFFERS.filter((o) => o.code === code);
  return same.find((o) => o.number === offerForUnits(Number(units))?.number) || same[0] || null;
}

const fmt = (n: number) => n.toLocaleString('pt-BR');
export const offerRange = (r: { min: number; max: number }) => (r.min === r.max ? `${fmt(r.max)} unidades` : `${fmt(r.min)} a ${fmt(r.max)} unidades`);
