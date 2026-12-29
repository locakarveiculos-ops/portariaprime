// Sobe um Postgres em memória (PGlite) com as migrations canônicas e oferece
// helpers para agir como um usuário comum (papel authenticated + JWT sub),
// exatamente como o PostgREST faz. Sem service role nos testes de isolamento.
import { PGlite } from '@electric-sql/pglite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, openAsBlob, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// O banco aberto a partir da cópia mantém um temporizador interno do PGlite que impediria o processo de terminar.
const later = globalThis.setTimeout;
globalThis.setTimeout = Object.assign((fn, ...rest) => { const t = later(fn, ...rest); if (typeof fn === 'function' && String(fn).includes('_emscripten_timeout')) t.unref?.(); return t; }, later);

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** skip: deixa de fora as migrations que casam com a expressão (simula ambiente que recebeu outras, mais novas, antes delas). */
/** before: aplica só as migrations anteriores a esse nome (simula dados criados antes dela; use applyMigration depois). */
export async function createDb({ seed = false, before = null, skip = null, legacyPlans = true } = {}) {
  const dir = join(root, 'supabase/migrations');
  // PP_E75=encomendas: durante a construção, só as migrations comuns e as do próprio grupo.
  const mine = process.env.PP_E75 && new RegExp(`_e75_(core|correcoes|painel|ajustes|${process.env.PP_E75})`);
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql') && (!mine || !f.includes('_e75_') || mine.test(f)) && (!before || f < before) && !skip?.test(f)).sort();
  const db = await migrated([['supabase-shim', join(root, 'tests/db/supabase-shim.sql')], ...files.map((f) => [f, join(dir, f)])]);
  await db.exec(`insert into app.config values ('test_clock', 'on')`);
  // Cenários antigos provisionam nos planos legados (fora da venda desde 20261216000100); legacyPlans:false testa a regra real.
  if (legacyPlans) await db.exec(`insert into app.config values ('test_legacy_plans', 'on') on conflict do nothing`);
  if (seed) await db.exec(readFileSync(join(root, 'supabase/seed/demo.sql'), 'utf8'));
  return wrap(db);
}

/**
 * Banco com as migrations aplicadas. A primeira vez aplica tudo de verdade e guarda uma cópia na pasta temporária; as próximas
 * abrem a cópia. A chave é o conteúdo exato dos arquivos: mudou uma vírgula, aplica de novo. PP_DB_CACHE=0 desliga.
 */
async function migrated(list) {
  const sql = list.map(([name, path]) => [name, readFileSync(path, 'utf8').replace(/\r\n/g, '\n')]);
  const hash = createHash('sha256').update(JSON.stringify(sql)).digest('hex').slice(0, 32), dir = join(tmpdir(), 'pp-db-cache'), file = join(dir, `${hash}.tar`);
  const cache = process.env.PP_DB_CACHE !== '0';
  if (cache && existsSync(file)) return PGlite.create({ loadDataDir: await openAsBlob(file) });
  const db = new PGlite();
  for (const [name, text] of sql) {
    try { await db.exec(text); } catch (e) { throw new Error(`Migration ${name} falhou: ${e.message}`); }
  }
  if (cache) {
    mkdirSync(dir, { recursive: true });
    const part = `${file}.${process.pid}.${Date.now()}`;
    writeFileSync(part, Buffer.from(await (await db.dumpDataDir('none')).arrayBuffer()));
    try { renameSync(part, file); } catch { rmSync(part, { force: true }); /* outro processo gravou primeiro */ }
  }
  return db;
}

function wrap(db) {
  let clock = null;
  const api = {
    raw: db,
    applyMigration: (name) => db.exec(readFileSync(join(root, 'supabase/migrations', name), 'utf8').replace(/\r\n/g, '\n')),
    setNow(iso) { clock = iso; },
    async sql(text, params = []) { return (await db.query(text, params)).rows; },
    async createUser(email, { verified = true, name } = {}) {
      const [u] = await api.sql(
        `insert into auth.users (email, email_confirmed_at, raw_user_meta_data) values ($1, $2, $3) returning id`,
        [email, verified ? new Date().toISOString() : null, JSON.stringify({ full_name: name || email.split('@')[0] })]);
      return u.id;
    },
    // Executa como usuário autenticado (ou anon se uid = null), em transação isolada.
    async as(uid, text, params = []) {
      await db.exec('begin');
      try {
        await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid || '']);
        if (clock) await db.query(`select set_config('app.test_now', $1, true)`, [clock]);
        await db.exec(uid ? 'set local role authenticated' : 'set local role anon');
        const r = await db.query(text, params);
        await db.exec('commit');
        return r.rows;
      } catch (e) {
        await db.exec('rollback');
        throw e;
      }
    },
    async service(text, params = []) {
      await db.exec('begin');
      try {
        if (clock) await db.query(`select set_config('app.test_now', $1, true)`, [clock]);
        await db.exec('set local role service_role');
        const r = await db.query(text, params);
        await db.exec('commit');
        return r.rows;
      } catch (e) { await db.exec('rollback'); throw e; }
    },
    rpc(uid, fn, args = {}) {
      const keys = Object.keys(args);
      const call = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`;
      return api.as(uid, call, keys.map((k) => args[k])).then((rows) => rows[0].r);
    },
  };
  return api;
}
