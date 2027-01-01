// Duas construções: instalação vazia (ordem do nome) e ambiente publicado, que já tem 20261229000100 e 20261229000200 quando as
// 15 migrations da entrega 51 (20261228…) as da entrega 75 (20261230…) e as de confiabilidade (2027…) chegam, nessa ordem. O resultado tem de ser o mesmo e os dados de antes não podem mudar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { createDb } from './harness.mjs';

const OPS = /^(202612(28|30)|2027)/, uuid = () => crypto.randomUUID(), files = readdirSync('supabase/migrations').filter((f) => OPS.test(f)).sort();
const SHAPE = `select k, md5(string_agg(v, E'\\n' order by v)) h, count(*)::int n from (
  select 'funções' k, p.oid::regprocedure::text || replace(pg_get_functiondef(p.oid), E'\\r', '') || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname in ('public','app') and p.prokind = 'f'
  union all select 'colunas', concat_ws('|', table_schema, table_name, column_name, data_type, is_nullable, column_default) from information_schema.columns where table_schema in ('public','app')
  union all select 'restrições', conrelid::regclass::text || conname || pg_get_constraintdef(oid) from pg_constraint where connamespace in ('public'::regnamespace, 'app'::regnamespace)
  union all select 'índices', indexdef from pg_indexes where schemaname in ('public','app')
  union all select 'gatilhos', pg_get_triggerdef(t.oid) from pg_trigger t join pg_class c on c.oid = t.tgrelid where not t.tgisinternal and c.relnamespace in ('public'::regnamespace, 'app'::regnamespace)
  union all select 'políticas', concat_ws('|', schemaname, tablename, policyname, cmd, roles::text, qual, with_check) from pg_policies
  union all select 'permissões', concat_ws('|', table_schema, table_name, grantee, privilege_type) from information_schema.role_table_grants where table_schema in ('public','app') and grantee in ('anon','authenticated','service_role','PUBLIC')
  union all select 'rls', c.oid::regclass::text || c.relrowsecurity from pg_class c where c.relkind = 'r' and c.relnamespace in ('public'::regnamespace, 'app'::regnamespace)
  union all select 'módulos', to_jsonb(m)::text from public.module_catalog m) x group by k order by k`;

async function world(db) {
  await db.sql('update plans set published=true'); const [sind, por, ana, bia] = await Promise.all(['s', 'p', 'ana', 'bia'].map((k) => db.createUser(`${k}@ordem.invalid`)));
  const T = (await db.rpc(sind, 'provision_tenant', { p_request_id: uuid(), p_name: 'Ordem', p_slug: 'ordem', p_document: '11444777000161', p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' })).tenant_id;
  await db.sql('update tenant_settings set resident_release_minutes=0, reminder_enabled=true, reminder_start_hour=0, reminder_end_hour=24, reminder_after_hours=72, reminder_interval_hours=24, reminder_max=2 where tenant_id=$1', [T]);
  const unit = async (l) => (await db.as(sind, 'insert into units(tenant_id,label) values($1,$2) returning id', [T, l]))[0].id, u1 = await unit('101'), u2 = await unit('102');
  for (const [u, e, r, n] of [[por, 'p@ordem.invalid', 'porteiro', null], [ana, 'ana@ordem.invalid', 'morador', u1], [bia, 'bia@ordem.invalid', 'morador', u2]]) { const i = await db.rpc(sind, 'create_invitation', { p_tenant: T, p_email: e, p_role: r, p_unit: n, p_permissions: '{}' }); await db.rpc(u, 'accept_invitation', { p_token: i.token }); }
  for (const [u, n, e] of [[ana, u1, 'ana@ordem.invalid'], [bia, u2, 'bia@ordem.invalid']]) await db.sql(`insert into resident_contacts(tenant_id,unit_id,user_id,name,email,notify_email) values($1,$2,$3,'Fictícia',$4,true)`, [T, n, u, e]);
  const receive = async (k, n = u1) => (await db.rpc(por, 'receive_package', { p_tenant: T, p_idempotency_key: `ordem-key-${k}`, p_unit: n, p_tracking: `BR-O${k}`, p_carrier: 'Correios', p_courier: 'Teste' })).id;
  const fresh = async (fn, args) => { const keys = Object.keys(args); await db.raw.exec('begin'); try { await db.raw.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)", [sind, JSON.stringify({ sub: sind, aal: 'aal1', amr: [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) }] })]); await db.raw.exec('set local role authenticated'); const r = (await db.raw.query(`select public.${fn}(${keys.map((k, i) => `${k}=>$${i + 1}`).join(',')}) r`, keys.map((k) => args[k]))).rows[0].r; await db.raw.exec('commit'); return r; } catch (e) { await db.raw.exec('rollback'); throw e; } };
  const correct = async (id, over, call = fresh) => { const c = await db.rpc(sind, 'package_correction_context', { p_tenant: T, p_package: id }); return call('package_correct', { p_tenant: T, p_package: id, p_version: c.version, p_request: uuid(), p_reason: 'Registro errado na portaria', p_unit: c.unit_id, p_recipient: c.recipient_name, p_tracking: c.tracking_code, p_carrier: c.carrier, p_notify: false, ...over }); };
  const rounds = async (id) => (await db.sql(`select count(*)::int n from notification_jobs where event='package_reminder' and payload->>'package_id'=$1`, [id]))[0].n, age = (id, h) => db.sql('update packages set received_at=now()-make_interval(hours=>$2) where id=$1', [id, h]);
  const notice = (id) => db.rpc(sind, 'package_notice_send', { p_tenant: T, p_package: id }), auto = () => db.service('select public.enqueue_package_reminders(200)');
  return { db, T, sind, por, ana, bia, u1, u2, receive, correct, rounds, age, notice, auto };
}
/** Jornada curta das duas entregas: recebimento, QR, correção, troca de unidade, aviso, exceção, reabertura e retirada. */
async function journey(w, k) {
  const { db, T } = w, p = await w.receive(`${k}1`); const tok = await db.rpc(w.ana, 'issue_pickup_token', { p_tenant: T, p_package: p }); assert.ok((await db.rpc(w.por, 'lookup_pickup_token', { p_tenant: T, p_qr: tok.token })).id);
  assert.equal((await w.correct(p, { p_carrier: 'Loggi' }, (fn, a) => db.rpc(w.sind, fn, a))).kind, 'corrected'); await assert.rejects(w.correct(p, { p_unit: w.u2, p_notify: true }, (fn, a) => db.rpc(w.sind, fn, a)), /Confirme sua senha/); await w.correct(p, { p_unit: w.u2, p_notify: true });
  assert.equal((await db.as(w.ana, 'select id from packages where id=$1', [p])).length, 0); assert.equal((await db.as(w.bia, 'select id from packages where id=$1', [p])).length, 1); await assert.rejects(db.rpc(w.por, 'lookup_pickup_token', { p_tenant: T, p_qr: tok.token }), /substituído/);
  await w.age(p, 80); await w.auto(); const n = await w.rounds(p); assert.ok(n > 0); await assert.rejects(w.notice(p), /já foi avisada/); assert.equal(await w.rounds(p), n); const home = await db.rpc(w.bia, 'resident_home', { p_tenant: T, p_unit: w.u2 }); assert.match(JSON.stringify(home), new RegExp(p));
  await db.rpc(w.sind, 'resolve_package', { p_tenant: T, p_package: p, p_status: 'CANCELADA', p_reason: 'Registrada por engano' }); await db.rpc(w.sind, 'package_reopen', { p_tenant: T, p_package: p, p_reason: 'Continua na portaria hoje' });
  await db.sql(`update packages set status='RETIRADA', picked_up_at=now(), picked_up_by_name='Bia', pickup_method='qr' where id=$1`, [p]); await assert.rejects(db.rpc(w.sind, 'package_reopen', { p_tenant: T, p_package: p, p_reason: 'Tentativa depois da retirada' }), /comprovante/);
  const seen = async (u) => JSON.stringify(await db.rpc(u, 'resident_history', { p_tenant: T, p_unit: null })); assert.match(await seen(w.bia), new RegExp(p)); assert.doesNotMatch(await seen(w.ana), new RegExp(p)); return p;
}

test('a ordem publicada termina com o mesmo banco da instalação vazia: funções, permissões, isolamento e módulos', async () => {
  assert.equal(files.filter((f) => f.startsWith('20261228')).length, 15); assert.ok(files.filter((f) => f.startsWith('20261230')).length >= 8); const clean = await createDb(), live = await createDb({ skip: OPS });
  try { for (const f of files) await live.applyMigration(f); const a = await clean.sql(SHAPE), b = await live.sql(SHAPE); assert.deepEqual(b, a); console.log('objetos iguais nas duas ordens:', a.map((x) => `${x.k} ${x.n}`).join(', ')); }
  finally { await clean.raw.close(); await live.raw.close(); }
});

test('instalação vazia e ambiente publicado: mesma jornada; dados anteriores intactos; nada novo ligado', async () => {
  const clean = await createDb(), live = await createDb({ skip: OPS });
  try {
    await journey(await world(clean), 'v'); const w = await world(live); await journey(w, 'a'); const open = await w.receive('aberta'); await w.age(open, 90); await w.notice(open);
    const tables = (await live.sql(`select format('%I.%I', schemaname, tablename) t from pg_tables where schemaname in ('public','app') and tablename not in ('module_catalog') order by 1`)).map((x) => x.t), dump = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, (await live.sql(`select count(*)::int n, md5(coalesce(string_agg(x::text, '|' order by x::text), '')) h from ${t} x`))[0]])));
    const cols = async () => JSON.stringify(await live.sql(`select table_schema||'.'||table_name t, count(*)::int n from information_schema.columns where table_schema in ('public','app') group by 1`)); const before = await dump(), c0 = Object.fromEntries(JSON.parse(await cols()).map((x) => [x.t, x.n])), mods = await live.sql('select key from module_catalog'), on = await live.sql('select tenant_id, to_jsonb(e)::text v from tenant_module_entitlements e order by 2');
    for (const f of files) await live.applyMigration(f); const after = await dump(), c1 = Object.fromEntries(JSON.parse(await cols()).map((x) => [x.t, x.n]));
    for (const t of tables) { assert.equal(after[t].n, before[t].n, `linhas de ${t}`); if (c0[t] === c1[t]) assert.equal(after[t].h, before[t].h, `conteúdo de ${t}`); }
    assert.deepEqual(await live.sql('select tenant_id, to_jsonb(e)::text v from tenant_module_entitlements e order by 2'), on, 'nenhum módulo contratado sozinho'); const fresh = (await live.sql('select key, default_on from module_catalog')).filter((m) => !mods.some((x) => x.key === m.key)); assert.ok(fresh.length >= 19); assert.ok(fresh.every((m) => m.default_on === false), 'novos nascem desligados');
    await assert.rejects(w.notice(open), /já foi avisada/, 'a espera sobrevive à atualização'); assert.equal((await live.rpc(w.sind, 'package_notice_state', { p_tenant: w.T })).find((x) => x.id === open).can_send, false); await journey(w, 'd');
  } finally { await clean.raw.close(); await live.raw.close(); }
});
