// Custo oficial da Meta: consulta só leitura, soma por dia, número certo, erro sem apagar valores, e contas do quadro.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { costWindow, parseCosts, syncMetaCosts } from '../../api/_lib/meta-costs.ts';
import { byEvent, money, summarize } from '../../src/lib/meta-costs.ts';

const NOW = new Date('2026-12-23T12:00:00Z');
const at = (iso) => Date.parse(iso) / 1000;
const point = (o) => ({ start: at('2026-12-15T03:00:00Z'), end: at('2026-12-16T03:00:00Z'), phone_number: '551130000626', pricing_type: 'REGULAR', pricing_category: 'UTILITY', volume: 10, cost: 0.35, ...o });
const reply = (...data_points) => ({ currency: 'BRL', id: '1', pricing_analytics: { data: [{ data_points }] } });

test('janela: mês anterior inteiro, inclusive na virada do ano e do mês em São Paulo', () => {
  assert.equal(costWindow(NOW).from, '2026-11-01');
  assert.equal(costWindow(new Date('2027-01-01T02:00:00Z')).from, '2026-11-01', 'ainda é dezembro em São Paulo');
  assert.equal(costWindow(new Date('2027-01-01T04:00:00Z')).from, '2026-12-01');
});

test('soma por dia e categoria, no dia certo em qualquer fuso, sem inventar custo', () => {
  const rows = parseCosts(reply(point(), point({ volume: 5, cost: 0.175 }), point({ pricing_category: 'SERVICE', pricing_type: 'FREE_CUSTOMER_SERVICE', cost: undefined }),
    point({ start: at('2026-10-31T03:00:00Z') })), '+55 11 3000-0626', '2026-11-01');
  assert.deepEqual(rows, [{ day: '2026-12-15', category: 'UTILITY', pricing_type: 'REGULAR', volume: 15, cost: 0.35 + 0.175, currency: 'BRL' },
    { day: '2026-12-15', category: 'SERVICE', pricing_type: 'FREE_CUSTOMER_SERVICE', volume: 10, cost: null, currency: 'BRL' }]);
  for (const start of ['2026-12-15T08:00:00Z', '2026-12-14T18:30:00Z']) assert.equal(parseCosts(reply(point({ start: at(start) })), null, '2026-11-01')[0].day, '2026-12-15');
  assert.deepEqual(parseCosts({ currency: 'BRL', id: '1' }, null, '2026-11-01'), []);
  assert.throws(() => parseCosts({ id: '1' }, null, '2026-11-01'), /moeda/);
});

test('conta com dois números: só o do condomínio; se não identificar, não atribui o gasto', () => {
  const d = reply(point(), point({ phone_number: '551140000000', cost: 99 }));
  assert.equal(parseCosts(d, '+55 11 3000-0626', '2026-11-01')[0].cost, 0.35);
  assert.throws(() => parseCosts(d, '+55 21 9999-9999', '2026-11-01'), /mais de um número/);
});

test('coleta: um GET por conta, sem POST; falha registra o motivo sem mandar linhas', async () => {
  const saved = { ...process.env }, fetch0 = globalThis.fetch;
  Object.assign(process.env, { META_WHATSAPP_ACCESS_TOKEN: 'token-test', META_WHATSAPP_GRAPH_VERSION: 'v23.0' });
  const urls = [], saves = [];
  try {
    globalThis.fetch = async (u, init) => {
      assert.equal(init.method, 'GET'); assert.equal(init.headers.Authorization, 'Bearer token-test');
      urls.push(decodeURIComponent(String(u)));
      return String(u).includes('/222222?') ? Response.json({ error: { code: 200, message: 'segredo' } }, { status: 403 }) : Response.json(reply(point()));
    };
    const svc = { rpc: async (fn, a) => fn === 'meta_costs_due' ? { data: [{ tenant_id: 'a', waba_id: '111111', display_phone: null }, { tenant_id: 'b', waba_id: '222222', display_phone: null }] } : (saves.push([fn, a]), {}) };
    assert.deepEqual(await syncMetaCosts(svc, NOW), { channels: 2, rows: 1, errors: 1 });
    assert.match(urls[0], /^https:\/\/graph\.facebook\.com\/v23\.0\/111111\?fields=currency,pricing_analytics\.start\(\d+\)\.end\(\d+\)\.granularity\(DAILY\)/);
    assert.deepEqual(saves.map(([fn, a]) => [fn, a.p_tenant, a.p_rows?.length ?? null]), [['meta_costs_save', 'a', 1], ['meta_costs_save', 'b', null]]);
    assert.equal(saves[0][1].p_error, null);
    assert.match(saves[1][1].p_error, /HTTP 403, código 200/); assert.doesNotMatch(saves[1][1].p_error, /segredo/);
  } finally { process.env = saved; globalThis.fetch = fetch0; }
});

test('quadro: previsão pela média recente, custo desconhecido nunca vira zero, divisão por aviso', () => {
  const row = (day, cost, o = {}) => ({ day, category: 'UTILITY', type: 'REGULAR', volume: 100, cost, currency: 'BRL', ...o });
  const rows = Array.from({ length: 8 }, (_, i) => row(`2026-12-${15 + i}`, i === 0 ? 100 : 7)).concat(row('2026-12-23', 1));
  const s = summarize(rows, '2026-12-01', '2026-12-23');
  assert.equal(s.cost, 150); assert.equal(s.charged, 900); assert.equal(s.days.length, 23);
  assert.equal(s.forecast, 149 + 7 * 9, 'até ontem + média dos 7 últimos dias × 9 dias (23 a 31)');
  const past = summarize(rows, '2026-12-01', '2027-01-05'); assert.equal(past.forecast, null); assert.equal(past.days.length, 31);
  const unknown = summarize([row('2026-12-15', null)], '2026-12-01', '2026-12-23');
  assert.equal(unknown.cost, null); assert.equal(unknown.forecast, null); assert.equal(money(unknown.cost), '—');
  assert.equal(summarize([], '2026-12-01', '2026-12-23').cost, 0);
  const free = summarize([row('2026-12-15', null, { type: 'FREE_CUSTOMER_SERVICE' }), row('2026-12-15', 3.5)], '2026-12-01', '2026-12-23');
  assert.deepEqual([free.cost, free.charged, free.free, free.average], [3.5, 100, 100, 0.035]);
  const ev = byEvent({ rows: [row('2026-12-15', 10), row('2026-12-15', 5, { category: 'SERVICE' })], events: { package_received: { sent: 80, delivered: 75, failed: 5 }, package_reminder: { sent: 25, delivered: 25, failed: 0 } } });
  assert.deepEqual(ev.map((e) => [e.event, e.cost]), [['package_received', 7.5], ['package_reminder', 2.5]]);
});
