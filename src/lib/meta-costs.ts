/** Contas do quadro de custos da Meta (puras, testadas em tests/api/meta-costs.test.mjs). */
export interface CostRow { day: string; category: string; type: string; volume: number; cost: number | null; currency: string }
export interface CostTenant {
  id: string; name: string; slug: string; channel_active: boolean; phone: string | null; synced_at: string | null; error: string | null;
  quota_limit: number | null; quota_used: number; previous: Record<string, number | null> | null; rows: CostRow[];
  events: Record<string, { sent: number; delivered: number; failed: number }>;
}
export interface MetaCosts { month: string; today: string; without_channel: number; tenants: CostTenant[] }

export const EVENT_LABEL: Record<string, string> = { package_received: 'Chegada de encomenda', package_reminder: 'Lembrete de retirada',
  package_picked_up: 'Confirmação de retirada', access_received: 'Cadastro recebido', access_decision: 'Resposta de cadastro' };
export const CATEGORY_LABEL: Record<string, string> = { UTILITY: 'Avisos', SERVICE: 'Atendimento automático', MARKETING: 'Marketing', AUTHENTICATION: 'Autenticação' };

export const money = (v: number | null | undefined, currency = 'BRL', digits = 2) => v == null ? '—'
  : v.toLocaleString('pt-BR', { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits });
/** Moedas diferentes nunca são somadas entre si. */
export const moneyMap = (m: Record<string, number>) => Object.entries(m).map(([c, v]) => money(v, c)).join(' + ') || '—';

const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 864e5;
export const monthDays = (month: string) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };

export interface Summary { currency: string; cost: number | null; charged: number; free: number; average: number | null; forecast: number | null; days: { day: string; cost: number; volume: number }[] }
export function summarize(rows: CostRow[], month: string, today: string): Summary {
  const currency = rows[0]?.currency || 'BRL', known = rows.filter((r) => r.cost != null);
  // Sem nenhum valor informado para mensagens cobradas: custo desconhecido, nunca zero.
  const cost = rows.length && !known.length ? null : known.reduce((a, r) => a + Number(r.cost), 0);
  const isFree = (r: CostRow) => r.type.startsWith('FREE') || Number(r.cost) === 0 && r.cost != null;
  const charged = rows.filter((r) => !isFree(r)).reduce((a, r) => a + r.volume, 0), free = rows.filter(isFree).reduce((a, r) => a + r.volume, 0);
  const total = monthDays(month), current = today.slice(0, 7) === month.slice(0, 7);
  const last = current ? Number(today.slice(8, 10)) : total;
  const days = Array.from({ length: last }, (_, i) => {
    const d = `${month.slice(0, 7)}-${String(i + 1).padStart(2, '0')}`, of = rows.filter((r) => r.day === d);
    return { day: d, cost: of.reduce((a, r) => a + Number(r.cost || 0), 0), volume: of.reduce((a, r) => a + r.volume, 0) };
  });
  // Previsão: gasto até ontem + média dos últimos 7 dias completos (desde o primeiro uso) × dias restantes, contando hoje.
  let forecast: number | null = null;
  if (current && cost != null) {
    const first = rows.map((r) => r.day).sort()[0], done = days.filter((d) => first && d.day >= first && day(d.day) < day(today));
    const recent = done.slice(-7);
    if (recent.length) forecast = done.reduce((a, d) => a + d.cost, 0) + (recent.reduce((a, d) => a + d.cost, 0) / recent.length) * (total - last + 1);
  }
  return { currency, cost, charged, free, average: cost != null && charged ? cost / charged : null, forecast, days };
}

export function addByCurrency(items: { currency: string; value: number | null }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const { currency, value } of items) if (value != null) out[currency] = (out[currency] || 0) + value;
  return out;
}

/** A Meta não separa por tipo de aviso: divide o custo dos avisos (utilidade) pela quantidade entregue de cada um. */
export function byEvent(t: CostTenant) {
  const utility = t.rows.filter((r) => r.category === 'UTILITY' && r.cost != null), cost = utility.length ? utility.reduce((a, r) => a + Number(r.cost), 0) : null;
  const all = Object.values(t.events).reduce((a, e) => a + e.delivered, 0);
  return Object.entries(t.events).map(([event, e]) => ({ event, label: EVENT_LABEL[event] || event, ...e, share: all ? e.delivered / all : 0,
    cost: cost != null && all ? cost * e.delivered / all : null })).sort((a, b) => b.delivered - a.delivered);
}
