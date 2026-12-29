// Entrega 75 · disputas em conexões independentes, no PostgreSQL real da bancada. Cada caso prova um só efeito.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { condo, svc } from '../lab/stack-world.mjs';
import { DISPUTES } from '../lab/e75/index.mjs';

test('há disputas dos grupos que travam registro', () => { assert.ok(DISPUTES.length >= 14, `${DISPUTES.length} disputas`); });
for (const [name, fn] of DISPUTES) test(name, { timeout: 240000 }, async () => { const w = await condo(); await fn(w); });

test('atraso e aviso: dois administradores e três cliques geram uma rodada; total do cartão igual ao da lista', { timeout: 240000 }, async () => {
  const w = await condo({ modules: [] }), rpc = (who, fn, a) => who.rpc(fn, { p_tenant: w.T, ...a });
  const id = (await rpc(w.por, 'receive_package', { p_idempotency_key: crypto.randomUUID(), p_unit: w.u.a101, p_tracking: null, p_carrier: 'Correios', p_courier: 'Teste' })).id;
  const { error } = await svc.from('packages').update({ received_at: new Date(Date.now() - 80 * 36e5).toISOString() }).eq('id', id); assert.equal(error, null);
  const r = await Promise.allSettled([1, 2, 3].map(() => rpc(w.sind, 'package_notice_send', { p_package: id }))); assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  const { count } = await svc.from('notifications').select('id', { count: 'exact', head: true }).eq('package_id', id).eq('kind', 'package_reminder'); assert.equal(count, 1);
  const dash = await rpc(w.sind, 'dashboard_operation', {}), f = { waiting_hours: String(dash.stale_hours), as_of: dash.as_of }, list = await rpc(w.sind, 'report_packages', { p_filters: f }), sum = await rpc(w.sind, 'report_packages_summary', { p_filters: f }), det = await rpc(w.sind, 'painel_detalhe', { p_card: 'stale', p_args: { hours: 72 } });
  assert.deepEqual([dash.stale_now, list.length, sum.total, det.total], [1, 1, 1, 1]); await assert.rejects(rpc(w.por, 'painel_detalhe', { p_card: 'stale', p_args: {} }), /administração/); await assert.rejects(rpc(w.mor, 'painel_detalhe', { p_card: 'package', p_args: { id } }), /administração/);
});
