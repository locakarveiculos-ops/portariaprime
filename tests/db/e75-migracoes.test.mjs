// Entrega 75 · atualização: base com os 51 já aplicados (III), plano pelo migrador, segunda execução, retomada após falha.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDb } from './harness.mjs';
import { applyPending, plan } from '../../scripts/migrations-plan.mjs';

const NEW = /^(20261230|2027)/, all = readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql')).sort(), v = (f) => f.split('_')[0];
const CATALOG = ['public.module_catalog', 'app.ops_areas', 'app.ops_ticks', 'app.module_needs', 'app.handover_sources'];
const SHAPE = `select md5(string_agg(x, E'\\n' order by x)) h, count(*)::int n from (
  select p.oid::regprocedure::text || replace(pg_get_functiondef(p.oid), E'\\r', '') || coalesce(p.proacl::text, '') x from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname in ('public','app') and p.prokind = 'f'
  union all select concat_ws('|', table_schema, table_name, column_name, data_type, is_nullable, column_default) from information_schema.columns where table_schema in ('public','app')
  union all select conrelid::regclass::text || conname || pg_get_constraintdef(oid) from pg_constraint where connamespace in ('public'::regnamespace, 'app'::regnamespace)
  union all select indexdef from pg_indexes where schemaname in ('public','app')
  union all select pg_get_triggerdef(t.oid) from pg_trigger t join pg_class c on c.oid = t.tgrelid where not t.tgisinternal and c.relnamespace in ('public'::regnamespace, 'app'::regnamespace)
  union all select concat_ws('|', table_schema, table_name, grantee, privilege_type) from information_schema.role_table_grants where table_schema in ('public','app') and grantee in ('anon','authenticated','service_role','PUBLIC')
  union all select c.oid::regclass::text || c.relrowsecurity from pg_class c where c.relkind = 'r' and c.relnamespace in ('public'::regnamespace, 'app'::regnamespace)) y`;
async function ledger(db, applied) { await db.raw.exec('create schema if not exists supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key, statements text[], name text)'); for (const f of applied) await db.sql('insert into supabase_migrations.schema_migrations (version, name) values ($1,$2)', [v(f), f.slice(15, -4)]); return { exec: (s) => db.raw.exec(s), applied: async () => (await db.sql('select version from supabase_migrations.schema_migrations')).map((x) => x.version) }; }
const dump = async (db) => { const t = (await db.sql(`select format('%I.%I', schemaname, tablename) t from pg_tables where schemaname in ('public','app') order by 1`)).map((x) => x.t).filter((x) => !CATALOG.includes(x) && !/\.e75_/.test(x)); return Object.fromEntries(await Promise.all(t.map(async (x) => [x, (await db.sql(`select count(*)::int n, md5(coalesce(string_agg((to_jsonb(x) - 'x')::text, '|' order by to_jsonb(x)::text), '')) h from ${x} x`))[0]]))); };

test('III · base com os 51 aplicados e dados: só as novas entram, dados intactos, banco igual ao da instalação limpa, nada ligado', { timeout: 600000 }, async () => {
  const clean = await createDb(), db = await createDb({ skip: NEW });
  try {
    const run = await ledger(db, all.filter((f) => !NEW.test(f))), p = plan(await run.applied()); assert.deepEqual(p.pending.map((m) => m.file), all.filter((f) => NEW.test(f))); assert.ok(p.pending.every((m) => !m.late)); assert.deepEqual(p.unknown, []);
    await db.sql('update plans set published = true'); const s = await db.createUser('s@iii.invalid'); const T = (await db.rpc(s, 'provision_tenant', { p_request_id: crypto.randomUUID(), p_name: 'Três', p_slug: 'tres', p_document: '11444777000161', p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' })).tenant_id; const [{ id: u }] = await db.sql("insert into units (tenant_id, block, label) values ($1,'A','101') returning id", [T]); await db.rpc(s, 'receive_package', { p_tenant: T, p_idempotency_key: crypto.randomUUID(), p_unit: u, p_tracking: 'BR3', p_carrier: 'Correios', p_courier: 'Teste' });
    const cols = async () => Object.fromEntries((await db.sql(`select table_schema||'.'||table_name t, count(*)::int n from information_schema.columns where table_schema in ('public','app') group by 1`)).map((x) => [x.t, x.n])), before = await dump(db), c0 = await cols(); assert.equal((await applyPending(run)).length, p.pending.length); const after = await dump(db), c1 = await cols();
    for (const [t, x] of Object.entries(before)) { assert.equal(after[t].n, x.n, `linhas de ${t}`); if (c0[t] === c1[t]) assert.equal(after[t].h, x.h, `conteúdo de ${t}`); }
    assert.deepEqual(await db.sql(SHAPE), await clean.sql(SHAPE)); assert.equal((await db.sql("select count(*)::int n from tenant_module_entitlements e join module_catalog c on c.key = e.module_key where c.sort >= 140 and e.enabled"))[0].n, 0);
    // Segunda execução do plano: nada a fazer, nada muda.
    const shape = await db.sql(SHAPE); assert.deepEqual(await applyPending(run), []); assert.deepEqual(await db.sql(SHAPE), shape); assert.deepEqual(await dump(db), after);
  } finally { await clean.raw.close(); await db.raw.close(); }
});

test('II · trajetória publicada (sem 28/12, com 29/12): falha no meio não deixa resto; retomar termina igual; versão desconhecida para tudo', { timeout: 600000 }, async () => {
  const LATE = /^(202612(28|30)|2027)/, clean = await createDb(), db = await createDb({ skip: LATE }), dir = mkdtempSync(join(tmpdir(), 'pp-mig-'));
  try {
    const run = await ledger(db, all.filter((f) => !LATE.test(f))), p = plan(await run.applied()); assert.equal(p.pending.filter((m) => m.late).length, 15, 'as 15 de 28/12 são anteriores à última publicada'); assert.deepEqual(p.pending.map((m) => m.version), p.pending.map((m) => m.version).sort());
    cpSync('supabase/migrations', dir, { recursive: true }); const bad = '20261228000610_ops_garagem.sql'; writeFileSync(join(dir, bad), readFileSync(join(dir, bad), 'utf8') + '\nselect 1/0;\n');
    const e = await applyPending(run, dir).catch((x) => x); assert.match(e.message, /ops_garagem.*division by zero/); assert.equal(e.done.length, 7); assert.ok(!(await run.applied()).includes('20261228000610')); assert.equal((await db.sql("select to_regclass('public.parking_spots') t"))[0].t, null, 'arquivo que falhou não deixa tabela');
    const rest = await applyPending(run); assert.equal(rest[0], '20261228000610'); assert.equal(rest.length + e.done.length, p.pending.length); assert.deepEqual(await db.sql(SHAPE), await clean.sql(SHAPE));
    await db.sql("insert into supabase_migrations.schema_migrations (version, name) values ('20991231000000','de_fora')"); await assert.rejects(applyPending(run), /não conhece: 20991231000000/);
  } finally { await clean.raw.close(); await db.raw.close(); }
});
