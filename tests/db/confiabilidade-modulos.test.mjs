// C03, C04, C05, M05 e M06 no banco: operação guardada, dependências, parâmetros preservados, histórico e reversão. Condomínios fictícios.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDb } from './harness.mjs';
import { condos } from '../lab/rest-db.mjs';

const db = await createDb(), [A, B] = await condos(db, 2), owner = await db.createUser('dono@mod.invalid', { name: 'Dona Fictícia' }), other = await db.createUser('dono2@mod.invalid', { name: 'Outro Dono' }), audit = await db.createUser('aud@mod.invalid');
for (const [u, r] of [[owner, 'owner'], [other, 'owner'], [audit, 'auditor']]) await db.sql('insert into platform_admins (user_id, role) values ($1, $2)', [u, r]);
const uuid = () => crypto.randomUUID(), row = async (c, m) => (await db.sql('select * from tenant_module_entitlements where tenant_id = $1 and module_key = $2', [c.T, m]))[0], call = (fn, a, by = owner) => db.rpc(by, fn, a);
const four = (c, m, on, by) => call('platform_module_set', { p_tenant: c.T, p_module: m, p_enabled: on, p_reason: 'Ensaio fictício' }, by);
const start = (c, keys, on = true, extra = {}) => { const a = { p_request: uuid(), p_tenant: c.T, p_reason: 'Contrato fictício', p_items: JSON.stringify(keys.map((k) => ({ module: k, enabled: on, ...extra }))) }; return { a, go: (by) => call('platform_module_op_start', a, by) }; };
const states = (o) => Object.fromEntries(o.items.map((i) => [i.module, i.state])), step = (id, n = 1) => call('platform_module_op_step', { p_operation: id, p_limit: n }), on = async (c) => (await db.sql('select module_key k from tenant_module_entitlements where tenant_id = $1 and enabled order by 1', [c.T])).map((x) => x.k);
const fresh = async (c) => { await db.sql('delete from app.module_operations where tenant_id = $1', [c.T]); await db.sql('delete from tenant_module_entitlements where tenant_id = $1', [c.T]); await db.sql('delete from tenant_module_prefs where tenant_id = $1', [c.T]); };

test('C05 · desligar e religar com quatro campos conserva limite e validade; módulo sem prazo, vencido e pausado', async () => {
  await fresh(A); const until = '2027-12-31T12:00:00.000Z';
  await call('platform_module_set', { p_tenant: A.T, p_module: 'visitors', p_enabled: true, p_reason: 'Ensaio fictício', p_valid_until: until, p_limits: JSON.stringify({ max: 5 }) }); const first = await row(A, 'visitors');
  for (const v of [false, true, false, true]) { await four(A, 'visitors', v); const r = await row(A, 'visitors'); assert.equal(r.enabled, v); assert.deepEqual(r.limits, { max: 5 }); assert.equal(r.valid_until.toISOString(), until); assert.deepEqual(r.valid_from, first.valid_from, 'início do contrato preservado'); }
  // Pela operação nova também.
  for (const v of [false, true]) { const o = await start(A, ['visitors'], v).go(); await step(o.id); const r = await row(A, 'visitors'); assert.deepEqual([r.enabled, r.limits.max, r.valid_until.toISOString()], [v, 5, until]); }
  // Remoção explícita, em laboratório, só do que foi pedido.
  await call('platform_module_set', { p_tenant: A.T, p_module: 'visitors', p_enabled: true, p_reason: 'Ensaio fictício', p_clear: ['valid_until'] }); let r = await row(A, 'visitors'); assert.equal(r.valid_until, null); assert.deepEqual(r.limits, { max: 5 });
  await call('platform_module_set', { p_tenant: A.T, p_module: 'visitors', p_enabled: true, p_reason: 'Ensaio fictício', p_clear: ['limits'] }); assert.deepEqual((await row(A, 'visitors')).limits, {}); await assert.rejects(call('platform_module_set', { p_tenant: A.T, p_module: 'visitors', p_enabled: true, p_reason: 'Ensaio fictício', p_clear: ['reason'] }), /inválido/);
  // Vencido: religar não renova; a resposta diz que continua vencido.
  await db.sql(`update tenant_module_entitlements set valid_from = now() - interval '9 days', valid_until = now() - interval '1 day', limits = '{"max": 7}' where tenant_id = $1 and module_key = 'visitors'`, [A.T]); const gone = (await row(A, 'visitors')).valid_until; await four(A, 'visitors', false);
  assert.equal((await four(A, 'visitors', true)).contract, 'vencido'); r = await row(A, 'visitors'); assert.deepEqual([r.valid_until, r.limits], [gone, { max: 7 }]); assert.equal((await db.sql('select app.module_enabled($1, $2) v', [A.T, 'visitors']))[0].v, false);
  // Pausa do síndico continua dele.
  await four(B, 'visitors', true); await db.rpc(B.sind, 'module_configure', { p_tenant: B.T, p_module: 'visitors', p_paused: true, p_reason: 'Obra na portaria' }); await four(B, 'visitors', false); await four(B, 'visitors', true); assert.equal((await db.sql(`select paused from tenant_module_prefs where tenant_id = $1 and module_key = 'visitors'`, [B.T]))[0].paused, true);
  // Uma função só: sem sobrecarga que confunda o aplicativo anterior.
  assert.equal((await db.sql(`select count(*)::int n from pg_proc where proname = 'platform_module_set'`))[0].n, 1);
});

test('C05 · formulário antigo não sobrescreve mudança mais nova; condomínio suspenso mantém contrato', async () => {
  await fresh(A); await four(A, 'visitors', true); const v = (await row(A, 'visitors')).version; await call('platform_module_set', { p_tenant: A.T, p_module: 'visitors', p_enabled: true, p_reason: 'Prazo combinado', p_valid_until: '2028-01-01T00:00:00Z' }, other);
  await assert.rejects(call('platform_module_set', { p_tenant: A.T, p_module: 'visitors', p_enabled: false, p_reason: 'Ensaio fictício', p_expected_version: v }), /mudou depois/); assert.equal((await row(A, 'visitors')).enabled, true);
  const o = await start(A, ['visitors'], false, { expected_version: v }).go(), r = await step(o.id); assert.deepEqual(states(r), { visitors: 'conflito' }); assert.equal(r.state, 'parcial'); await assert.rejects(call('platform_module_op_retry', { p_operation: o.id }), /Não há item/, 'conflito pede nova seleção');
  await db.sql(`update tenants set status = 'suspended' where id = $1`, [A.T]); await four(A, 'visitors', false); await four(A, 'visitors', true); assert.ok((await row(A, 'visitors')).valid_until); await db.sql(`update tenants set status = 'active' where id = $1`, [A.T]);
});

test('C04 · sem a base o dependente não liga, nem por chamada direta; base com dependente ligado não desliga sozinha', async () => {
  await fresh(A); await assert.rejects(four(A, 'portaria_plus', true), /Ligue antes: Visitantes, Portaria\./); await assert.rejects(four(A, 'cctv', true), /Ligue antes: Portaria/); assert.deepEqual(await on(A), []);
  for (const m of ['visitors', 'concierge', 'portaria_plus', 'shift_digest']) await four(A, m, true); await assert.rejects(four(A, 'concierge', false), /Desligue antes: .*Portaria avançada/);
  // Base vencida também não serve.
  await fresh(A); await four(A, 'concierge', true); await db.sql(`update tenant_module_entitlements set valid_from = now() - interval '3 days', valid_until = now() - interval '1 day' where tenant_id = $1`, [A.T]); await assert.rejects(four(A, 'cctv', true), /Ligue antes: Portaria/);
  // Recomendação avisa, não bloqueia.
  await fresh(A); await four(A, 'incident', true); const p = await call('platform_module_plan', { p_tenant: A.T, p_modules: ['incident'], p_enabled: true }); assert.deepEqual(p.items[0].missing.map((x) => [x.module, x.kind]), [['visitors', 'recomendada']]);
  await assert.rejects(db.sql(`insert into app.module_needs (module_key, needs, why) values ('visitors', 'portaria_plus', 'ciclo')`), /circular/);
});

test('C04 · falha da Portaria no grupo: dependentes bloqueados com motivo, independentes concluídos, repetição só do que faltou', async () => {
  await fresh(A); await db.sql(`create function public.__quebra() returns trigger language plpgsql as $$ begin if new.module_key = 'concierge' then raise exception 'falha simulada do banco'; end if; return new; end $$`); await db.sql('create trigger __quebra before insert or update on tenant_module_entitlements for each row execute function public.__quebra()');
  const o = await start(A, ['shift_digest', 'documents', 'portaria_plus', 'concierge', 'visitors']).go(); assert.deepEqual(o.items.map((i) => i.module).slice(-2), ['portaria_plus', 'shift_digest'], 'a base vem antes'); let r = await step(o.id, 60);
  assert.deepEqual(states(r), { visitors: 'feito', concierge: 'falhou', documents: 'feito', portaria_plus: 'bloqueado', shift_digest: 'bloqueado' }); assert.equal(r.state, 'parcial'); assert.match(r.items.find((i) => i.module === 'portaria_plus').error, /Ligue antes: Portaria/); assert.deepEqual(await on(A), ['documents', 'visitors']);
  await db.sql('drop trigger __quebra on tenant_module_entitlements'); await db.sql('drop function public.__quebra()'); const before = (await row(A, 'visitors')).version; r = await call('platform_module_op_retry', { p_operation: o.id }); assert.equal(r.items.filter((i) => i.state === 'pendente').length, 3); r = await step(o.id, 60);
  assert.equal(r.state, 'concluida'); assert.equal((await row(A, 'visitors')).version, before, 'concluído não roda de novo'); assert.equal((await on(A)).length, 5);
  // Desligar na ordem inversa.
  const d = await start(A, ['visitors', 'concierge', 'portaria_plus', 'shift_digest'], false).go(); assert.deepEqual(d.items.map((i) => i.module).slice(0, 2), ['shift_digest', 'portaria_plus']); assert.equal((await step(d.id, 60)).state, 'concluida'); assert.deepEqual(await on(A), ['documents']);
});

test('C04 · dependência recomendada não vira falta no diagnóstico; obrigatória continua aparecendo', async () => {
  await fresh(A); await four(A, 'incident', true); const layer = async (k) => (await db.sql('select app.module_layers($1, null) l', [A.T]))[0].l.find((x) => x.key === k).missing.map((m) => m.key); assert.deepEqual(await layer('incident'), []); assert.ok((await layer('shift_digest')).includes('portaria_plus'));
  const rows = (await db.sql('select app.e75_release_rows($1) r', [A.T]))[0].r; assert.equal(rows.find((x) => x.key === 'incident').configured, true); assert.ok(!rows.find((x) => x.key === 'visitors').needed_by.length); await four(A, 'incident', false);
});
test('C04 · catálogo completo liga e desliga em ordem; Encomendas protegida; dependências mudadas no meio são revalidadas', async () => {
  await fresh(B); const all = (await db.sql(`select key from module_catalog where key <> 'parcels' order by key`)).map((x) => x.key); assert.equal(all.length, 50); const o = await start(B, all).go(), r = await step(o.id, 60); assert.equal(r.state, 'concluida', JSON.stringify(r.items.filter((i) => i.state !== 'feito'))); assert.equal((await on(B)).length, 50);
  await assert.rejects(start(B, ['parcels'], false).go(), /Encomendas/); const d = await start(B, all, false).go(); assert.equal((await step(d.id, 60)).state, 'concluida'); assert.deepEqual(await on(B), []);
  const m = await start(B, ['visitors', 'lodging']).go(); await step(m.id); await four(B, 'visitors', false, other); assert.deepEqual(states(await step(m.id)), { visitors: 'feito', lodging: 'bloqueado' }, 'a base caiu no meio do caminho');
});

test('C03 · dez módulos, janela fechada depois do primeiro: nove pendentes guardados; continua sem repetir', async () => {
  await fresh(A); const ten = ['visitors', 'concierge', 'documents', 'maintenance', 'sites', 'booking', 'occupancy', 'custody', 'continuity', 'my_day'], s = start(A, ten), o = await s.go(); assert.deepEqual(await on(A), [], 'confirmar não liga: só grava'); await step(o.id);
  const list = await call('platform_tenant_modules', { p_tenant: A.T }); assert.equal(list.open_operation.id, o.id); assert.equal(list.open_operation.items.filter((i) => i.state === 'pendente').length, 9); assert.equal(list.open_operation.items.filter((i) => i.state === 'feito').length, 1); assert.equal((await on(A)).length, 1);
  assert.deepEqual(await s.go(), list.open_operation, 'mesmo pedido, mesma operação'); await assert.rejects(call('platform_module_op_start', { ...s.a, p_reason: 'Outra justificativa' }), /idempotência/); await assert.rejects(start(A, ['garage']).go(other), /em andamento/, 'segunda aba não abre outra');
  // Duas abas continuando ao mesmo tempo: cada item uma vez.
  await Promise.all(Array.from({ length: 14 }, () => step(o.id))).catch(() => {}); let r = await call('platform_module_op_get', { p_operation: o.id }); if (r.state === 'aberta') r = await step(o.id, 60); assert.equal(r.state, 'concluida'); assert.ok(r.items.every((i) => i.state === 'feito'));
  assert.equal((await db.sql('select count(*)::int n from tenant_module_audit where operation_id = $1', [o.id]))[0].n, 10, 'uma gravação por item'); assert.deepEqual(await step(o.id, 60), r, 'depois de concluída nada muda');
});

test('C03 · falha em 2 de 10, repetição só dos dois e encerramento do que não rodou', async () => {
  await fresh(A); await db.sql(`create function public.__quebra() returns trigger language plpgsql as $$ begin if new.module_key in ('documents', 'my_day') then raise exception 'indisponível'; end if; return new; end $$`); await db.sql('create trigger __quebra before insert or update on tenant_module_entitlements for each row execute function public.__quebra()');
  const ten = ['visitors', 'concierge', 'documents', 'maintenance', 'sites', 'booking', 'occupancy', 'custody', 'continuity', 'my_day'], o = await start(A, ten).go(); let r = await step(o.id, 60); assert.equal(r.items.filter((i) => i.state === 'feito').length, 8); assert.deepEqual(r.items.filter((i) => i.state === 'falhou').map((i) => i.module).sort(), ['documents', 'my_day']); const versions = await db.sql('select module_key, version from tenant_module_entitlements where tenant_id = $1 order by 1', [A.T]);
  await db.sql('drop trigger __quebra on tenant_module_entitlements'); await db.sql('drop function public.__quebra()'); await call('platform_module_op_retry', { p_operation: o.id }); r = await step(o.id, 60); assert.equal(r.state, 'concluida'); const now = await db.sql('select module_key, version from tenant_module_entitlements where tenant_id = $1 order by 1', [A.T]); for (const v of versions) assert.equal(now.find((x) => x.module_key === v.module_key).version, v.version);
  const c = await start(A, ['garage', 'community']).go(); await step(c.id); r = await call('platform_module_op_cancel', { p_operation: c.id }); assert.equal(r.state, 'encerrada'); assert.deepEqual(r.items.map((i) => i.state).sort(), ['cancelado', 'feito']); assert.equal((await call('platform_tenant_modules', { p_tenant: A.T })).open_operation, null);
});

test('M05 · simulação antes de confirmar: dependências, validade, limites, pausa e bloqueios, sem gravar', async () => {
  await fresh(A); await call('platform_module_set', { p_tenant: A.T, p_module: 'visitors', p_enabled: false, p_reason: 'Ensaio fictício', p_valid_until: '2027-12-31T00:00:00Z', p_limits: JSON.stringify({ max: 5 }) }); const n = (await db.sql('select count(*)::int n from tenant_module_audit'))[0].n;
  const p = await call('platform_module_plan', { p_tenant: A.T, p_modules: ['visitors', 'portaria_plus', 'cctv', 'parcels'], p_enabled: true }, audit), by = Object.fromEntries(p.items.map((i) => [i.module, i])); assert.equal(p.tenant.id, A.T); assert.equal(by.visitors.limits.max, 5); assert.ok(by.visitors.valid_until); assert.equal(by.cctv.hardware, true); assert.match(by.parcels.block, /sempre ligado/);
  assert.deepEqual(by.portaria_plus.missing.map((m) => [m.module, m.included]), [['visitors', true], ['concierge', false]]); assert.equal((await db.sql('select count(*)::int n from tenant_module_audit'))[0].n, n); await four(A, 'visitors', true); await four(A, 'concierge', true); await four(A, 'portaria_plus', true);
  const d = await call('platform_module_plan', { p_tenant: A.T, p_modules: ['concierge'], p_enabled: false }); assert.deepEqual(d.items[0].dependents.map((x) => [x.module, x.included]), [['portaria_plus', false]]);
});

test('M06 · histórico com autor e antes/depois; reversão total, parcial, repetida e concorrente', async () => {
  await fresh(A); await call('platform_module_set', { p_tenant: A.T, p_module: 'documents', p_enabled: true, p_reason: 'Contrato anterior', p_valid_until: '2027-12-31T00:00:00Z', p_limits: JSON.stringify({ max: 5 }) });
  const o = await start(A, ['visitors', 'concierge', 'portaria_plus']).go(); await step(o.id, 60); let h = await call('platform_module_history', { p_tenant: A.T }, audit); assert.equal(h.operations[0].id, o.id); assert.equal(h.operations[0].by, 'Dona Fictícia'); assert.equal(h.operations[0].items[0].before, null); assert.equal(h.operations[0].items[0].after.enabled, true); assert.equal(h.single[0].module, 'documents');
  // Alguém mexeu em Visitantes depois: esse item não pode mais ser revertido.
  await call('platform_module_set', { p_tenant: A.T, p_module: 'visitors', p_enabled: true, p_reason: 'Prazo combinado', p_valid_until: '2028-06-01T00:00:00Z' }, other); let p = await call('platform_module_revert_plan', { p_operation: o.id }); assert.deepEqual(Object.fromEntries(p.items.map((i) => [i.module, i.can])), { portaria_plus: true, concierge: true, visitors: false }); assert.match(p.items.find((i) => i.module === 'visitors').why, /depois/);
  await assert.rejects(call('platform_module_revert', { p_request: uuid(), p_operation: o.id, p_modules: ['visitors'], p_reason: 'Desfazer ensaio' }), /não pode mais/); const q = uuid(), part = { p_request: q, p_operation: o.id, p_modules: ['portaria_plus'], p_reason: 'Desfazer ensaio' }, r1 = await call('platform_module_revert', part); assert.equal(r1.kind, 'reversao'); assert.deepEqual(await call('platform_module_revert', part), r1, 'repetir o pedido não cria outra');
  assert.equal((await step(r1.id, 60)).state, 'concluida'); assert.deepEqual(await on(A), ['concierge', 'documents', 'visitors']); p = await call('platform_module_revert_plan', { p_operation: o.id }); assert.match(p.items.find((i) => i.module === 'portaria_plus').why, /depois|como antes/); assert.equal((await call('platform_module_op_get', { p_operation: o.id })).reverted_by, r1.id);
  // Reversão de um desligamento devolve os parâmetros do contrato. E a reversão também pode ser desfeita.
  const off = await start(A, ['documents'], false).go(); await step(off.id); const back = await call('platform_module_revert', { p_request: uuid(), p_operation: off.id, p_modules: ['documents'], p_reason: 'Desligado por engano' }); await step(back.id); const d = await row(A, 'documents'); assert.deepEqual([d.enabled, d.limits.max], [true, 5]); assert.ok(d.valid_until);
  // Concorrente: a mudança entra entre a simulação e a execução.
  const o2 = await start(A, ['booking']).go(); await step(o2.id); const r2 = await call('platform_module_revert', { p_request: uuid(), p_operation: o2.id, p_modules: ['booking'], p_reason: 'Desfazer ensaio' }); await call('platform_module_set', { p_tenant: A.T, p_module: 'booking', p_enabled: true, p_reason: 'Novo prazo', p_valid_until: '2028-01-01T00:00:00Z' }, other); assert.deepEqual(states(await step(r2.id)), { booking: 'conflito' }); assert.equal((await row(A, 'booking')).enabled, true);
  await assert.rejects(db.sql(`update tenant_module_audit set reason = 'apagar'`), /./, 'o histórico não se altera');
});

test('permissões: auditor consulta e não altera; síndico e visitante não entram; nada vaza entre condomínios', async () => {
  for (const u of [audit]) { await call('platform_module_history', { p_tenant: A.T }, u); await assert.rejects(start(A, ['garage']).go(u), /plataforma/); await assert.rejects(four(A, 'garage', true, u), /plataforma/); }
  for (const u of [A.sind, null]) for (const [fn, a] of [['platform_module_plan', { p_tenant: A.T, p_modules: ['garage'], p_enabled: true }], ['platform_module_history', { p_tenant: A.T }], ['platform_module_op_step', { p_operation: uuid() }], ['platform_module_op_get', { p_operation: uuid() }], ['platform_module_revert_plan', { p_operation: uuid() }]]) await assert.rejects(call(fn, a, u), /plataforma|permission denied/, fn);
  const ops = (await call('platform_module_history', { p_tenant: B.T })).operations; assert.ok(ops.every((o) => o.tenant_id === B.T)); await assert.rejects(db.as(owner, 'select * from app.module_operations'), /permission denied/);
});
