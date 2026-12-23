/**
 * Custo oficial da Meta (pricing_analytics) por condomínio. Só leitura na Meta; nada aqui envia mensagem.
 * O valor é o que a Meta informa para a conta (aproximado, na moeda dela); a fatura continua sendo a referência final.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { graph } from './meta-channel.js';

export interface CostRow { day: string; category: string; pricing_type: string; volume: number; cost: number | null; currency: string }
const digits = (v: unknown) => String(v ?? '').replace(/\D/g, '');

/** Primeiro dia do mês anterior (São Paulo): cobre o mês atual e o fechamento do anterior. */
export function costWindow(now = new Date()): { from: string; start: number; end: number } {
  const [y, m] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' }).format(now).split('-').map(Number);
  const first = Date.UTC(y, m - 2, 1);
  // Um dia de folga: a conta pode estar em outro fuso; dias anteriores a "from" são descartados.
  return { from: new Date(first).toISOString().slice(0, 10), start: first / 1000 - 86400, end: Math.floor(now.getTime() / 1000) };
}

/** Soma os pontos por dia, categoria e tipo. Conta com mais de um número: só o do condomínio. */
export function parseCosts(d: any, displayPhone: string | null, from: string): CostRow[] {
  const currency = d?.currency;
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) throw new Error('A Meta não informou a moeda da conta.');
  // Sem nenhum envio no período a Meta omite o campo ou devolve lista vazia.
  let points: any[] = (Array.isArray(d.pricing_analytics?.data) ? d.pricing_analytics.data : []).flatMap((x: any) => Array.isArray(x?.data_points) ? x.data_points : []);
  if (new Set(points.map((p) => digits(p.phone_number))).size > 1) {
    points = points.filter((p) => digits(p.phone_number) === digits(displayPhone));
    if (!points.length) throw new Error('A conta tem mais de um número e o do condomínio não foi identificado.');
  }
  const out = new Map<string, CostRow>();
  for (const p of points) {
    if (!Number.isFinite(p.start) || !Number.isFinite(p.volume)) throw new Error('Resposta de custos inesperada da Meta.');
    // O ponto começa à meia-noite no fuso da conta: somar 12 h dá o dia certo em qualquer fuso.
    const day = new Date((p.start + 43200) * 1000).toISOString().slice(0, 10);
    if (day < from) continue;
    const category = String(p.pricing_category || 'OTHER'), pricing_type = String(p.pricing_type || 'OTHER'), key = `${day}|${category}|${pricing_type}`;
    const cost = Number.isFinite(p.cost) ? Number(p.cost) : null, cur = out.get(key);
    if (cur) { cur.volume += p.volume; cur.cost = cur.cost === null || cost === null ? cur.cost ?? cost : cur.cost + cost; }
    else out.set(key, { day, category, pricing_type, volume: p.volume, cost, currency });
  }
  return [...out.values()];
}

export async function syncMetaCosts(svc: SupabaseClient, now = new Date()): Promise<{ channels: number; rows: number; errors: number }> {
  const out = { channels: 0, rows: 0, errors: 0 };
  const { data, error } = await svc.rpc('meta_costs_due');
  if (error) throw new Error(error.message);
  const w = costWindow(now);
  for (const c of (data || []) as { tenant_id: string; waba_id: string; display_phone: string | null }[]) {
    out.channels++;
    let rows: CostRow[] | null = null, reason: string | null = null;
    try {
      const fields = `currency,pricing_analytics.start(${w.start}).end(${w.end}).granularity(DAILY).metric_types(["COST","VOLUME"]).dimensions(["PHONE","PRICING_CATEGORY","PRICING_TYPE"])`;
      rows = parseCosts(await graph(`${c.waba_id}?fields=${encodeURIComponent(fields)}`), c.display_phone, w.from);
      out.rows += rows.length;
    } catch (e: any) { out.errors++; reason = String(e?.message || 'Falha ao consultar a Meta.').slice(0, 200); }
    const { error: se } = await svc.rpc('meta_costs_save', { p_tenant: c.tenant_id, p_from: w.from, p_rows: rows, p_error: reason });
    if (se) throw new Error(se.message);
  }
  return out;
}
