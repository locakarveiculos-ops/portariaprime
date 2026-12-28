// Disputa real entre dois acionamentos de lembrete: PostgreSQL descartável em loopback, duas conexões, a segunda começa antes
// do commit da primeira. Cria o próprio servidor em pasta temporária e apaga no fim. Nada é enviado.
//   PG_BIN=<pasta com initdb e psql> node tests/lab/avisos-concorrencia.mjs [repetições]
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BIN = process.env.PG_BIN; if (!BIN) throw new Error('Informe PG_BIN.');
const REP = Number(process.argv[2] || 3), dir = mkdtempSync(join(tmpdir(), 'pp-avisos-')), exe = (n) => join(BIN, process.platform === 'win32' ? `${n}.exe` : n), uuid = () => crypto.randomUUID(), wait = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const run = (n, a) => { const r = spawnSync(exe(n), a, { encoding: 'utf8', env: { ...process.env, PGCLIENTENCODING: 'UTF8' } }); if (r.status) throw new Error(`${n}: ${(r.stderr || r.stdout).slice(-800)}`); return r.stdout; };
const lit = (v) => (v == null ? 'null' : `'${String(v).replace(/'/g, "''")}'`);

/** Conexão psql persistente: cada chamada devolve as linhas ou lança o erro do banco. */
class Conn {
  constructor() { this.p = spawn(exe('psql'), ['-X', '-qAt', '-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', 'postgres'], { env: { ...process.env, PGCLIENTENCODING: 'UTF8' }, stdio: ['pipe', 'pipe', 'ignore'] }); this.buf = ''; this.n = 0; this.waits = []; this.p.stdout.setEncoding('utf8'); this.p.stdout.on('data', (d) => { this.buf += d; this.drain(); }); }
  drain() { const w = this.waits[0]; if (!w) return; const m = this.buf.match(new RegExp(`${w.tag} (true|false) ?(.*)\\r?\\n`)); if (!m) return; const out = this.buf.slice(0, m.index).trim(); this.buf = this.buf.slice(m.index + m[0].length); this.waits.shift(); if (m[1] === 'true') w.fail(new Error(m[2])); else w.ok(out ? out.split(/\r?\n/) : []); this.drain(); }
  q(sql) { const tag = `__fim_${++this.n}__`; return new Promise((ok, fail) => { this.waits.push({ tag, ok, fail }); this.p.stdin.write(`${sql.trim().replace(/;$/, '')};\n\\echo ${tag} :ERROR :LAST_ERROR_MESSAGE\n`); }); }
  end() { this.p.stdin.end('\\q\n'); }
}
let server; const conns = [], open = () => { const c = new Conn(); conns.push(c); return c; };
try {
  run('initdb', ['-D', join(dir, 'data'), '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--locale=C']);
  server = spawn(exe('pg_ctl'), ['-D', join(dir, 'data'), '-l', join(dir, 'pg.log'), '-o', `-h 127.0.0.1 -p ${port} -c fsync=off -c deadlock_timeout=500ms`, 'start'], { stdio: 'ignore' }); // pg_ctl também serve em conta de administrador no Windows
  for (let i = 0; ; i++) { if (spawnSync(exe('psql'), ['-X', '-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', 'postgres', '-c', 'select 1']).status === 0) break; if (i > 60) throw new Error('PostgreSQL não subiu'); await wait(250); }
  const files = ['tests/db/supabase-shim.sql', ...readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql')).sort().map((f) => `supabase/migrations/${f}`)];
  for (const f of files) run('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1', '-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', 'postgres', '-f', f]);
  const c0 = open(), one = async (sql) => (await c0.q(sql))[0];
  const user = (e) => one(`insert into auth.users(email,email_confirmed_at,raw_user_meta_data) values(${lit(e)},now(),'{"full_name":"Teste"}') returning id`);
  const asUser = async (c, uid, sql, commit = true) => { await c.q('begin'); await c.q(`do $$ begin perform set_config('request.jwt.claim.sub',${lit(uid)},true); perform set_config('request.jwt.claims',${lit(JSON.stringify({ sub: uid, amr: [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) }] }))},true); end $$`); await c.q('set local role authenticated'); try { const r = await c.q(sql); if (commit) await c.q('commit'); return r[0]; } catch (e) { if (commit) await c.q('rollback'); throw e; } };
  await one(`insert into app.config values ('test_legacy_plans','on') on conflict do nothing`); await one('update plans set published=true');
  const S = await user('s@av.invalid'), S2 = await user('s2@av.invalid'), M = await user('m@av.invalid'); const T = JSON.parse(await asUser(c0, S, `select provision_tenant(p_request_id=>${lit(uuid())},p_name=>'Disputa',p_slug=>'disputa',p_document=>'11444777000161',p_timezone=>'America/Sao_Paulo',p_plan_code=>'prime',p_cycle=>'monthly')`)).tenant_id;
  const U = await asUser(c0, S, `insert into units(tenant_id,label) values(${lit(T)},'101') returning id`);
  for (const [u, e, r, n] of [[S2, 's2@av.invalid', 'admin', null], [M, 'm@av.invalid', 'morador', U]]) { const i = JSON.parse(await asUser(c0, S, `select create_invitation(${lit(T)},${lit(e)},${lit(r)},${lit(n)},'{}')`)); await asUser(c0, u, `select accept_invitation(${lit(i.token)})`); }
  await one(`insert into resident_contacts(tenant_id,unit_id,user_id,name,email,notify_email,phone,notify_whatsapp) values(${lit(T)},${lit(U)},${lit(M)},'Fictícia','m@av.invalid',true,'+5511988887777',true)`);
  await one(`update tenant_settings set resident_release_minutes=0,reminder_enabled=true,reminder_start_hour=0,reminder_end_hour=24,reminder_after_hours=72,reminder_interval_hours=24,reminder_max=3 where tenant_id=${lit(T)}`);
  const L = JSON.parse(await asUser(c0, S, `select assistant_link_save(${lit(T)},null,${lit(S)},'11999990001','advanced',null,true)`)).id, S2L = JSON.parse(await asUser(c0, S, `select assistant_link_save(${lit(T)},null,${lit(S2)},'11999990002','advanced',null,true)`)).id;
  const novo = async () => { const id = JSON.parse(await asUser(c0, S, `select receive_package(p_tenant=>${lit(T)},p_idempotency_key=>${lit(uuid())},p_unit=>${lit(U)},p_tracking=>null,p_carrier=>'Correios',p_courier=>'Teste')`)).id; await one(`update packages set received_at=now()-interval '73 hours',resident_release_at=null where id=${lit(id)}`); return id; };
  // Prepara fora da transação (proposta do assistente) e devolve quem executa dentro dela.
  const prep = async (kind, ids, second) => { if (kind === 'automático') return async (c) => { await c.q('begin'); await c.q('set local role service_role'); return (await c.q('select enqueue_package_reminders(200)'))[0]; };
    if (kind === 'painel') return (c) => asUser(c, second ? S2 : S, `select package_notice_send(${lit(T)},${lit(ids[0])})`, false);
    const link = second ? S2L : L, p = JSON.parse(await one(`select assistant_propose(${lit(link)},${lit(kind === 'lote' ? 'bulk_resend' : 'resend_notice')},${lit(JSON.stringify(kind === 'lote' ? { package_ids: ids } : { package_id: ids[0] }))}::jsonb,'Teste')`)); return async (c) => { await c.q('begin'); await c.q('set local role service_role'); return (await c.q(`select assistant_confirm(${lit(link)},${lit(p.id)})`))[0]; }; };
  const total = async (ids) => { const [a, b] = (await one(`select (select count(*) from notification_jobs j where event='package_reminder' and status='queued' and payload->>'package_id' in (${ids.map(lit)}) and notification_is_authorized(j.id))||'|'||(select count(*) from notifications where kind='package_reminder' and package_id in (${ids.map(lit)}))`)).split('|').map(Number); return `${a} + ${b}`; };
  const pidOf = async (c) => Number((await c.q('select pg_backend_pid()'))[0]);
  const A = open(), B = open(), pa = await pidOf(A), pb = await pidOf(B), rows = [['caso', 'repetição', 'fim da primeira', 'a segunda esperou', 'resposta da segunda', 'fila + app']]; let bad = 0;
  const duel = async (x, y, rep, { rollback = false, n = 1, reverse = false } = {}) => {
    const ids = []; for (let i = 0; i < n; i++) ids.push(await novo()); const f = await prep(x, ids, false), g = await prep(y, reverse ? [...ids].reverse() : ids, true); await f(A); let done = false, reply = 'ok'; const second = g(B).then((r) => { done = true; if (/"status": ?"failed"/.test(r)) reply = 'recusada'; else if (/"packages": ?0/.test(r)) reply = 'nada a fazer'; else if (/"ok": ?0/.test(r)) reply = 'recusada'; }, (e) => { done = true; reply = /deadlock/.test(e.message) ? 'IMPASSE' : 'recusada'; });
    let blocked = false; for (let i = 0; i < 12 && !done && !blocked; i++) { await wait(40); blocked = (await one(`select ${pa} = any(pg_blocking_pids(${pb}))`)) === 't'; }
    await A.q(rollback ? 'rollback' : 'commit'); await second; await B.q(reply === 'recusada' && y === 'painel' ? 'rollback' : 'commit').catch(() => B.q('rollback'));
    if (rollback && y === 'automático') { await c0.q('select enqueue_package_reminders(200)'); reply += '; saiu na passada seguinte'; }
    const t = await total(ids), want = `${3 * n} + ${n}`; if (t !== want || reply.includes('IMPASSE')) bad++; rows.push([`${x} e ${y}${n > 1 ? ` com ${n} encomendas em ordem inversa` : ''}`, rep, rollback ? 'desfeita' : 'confirmada', blocked ? 'sim' : 'não', reply, `${t}${t === want ? '' : ` (esperado ${want})`}`]);
    await one(`update packages set status='DEVOLVIDA',resolution_reason='Fim do cenário',resolved_at=now() where id in (${ids.map(lit)})`);
  };
  const pairs = [['automático', 'painel'], ['painel', 'automático'], ['automático', 'assistente'], ['assistente', 'automático'], ['automático', 'lote'], ['lote', 'automático'], ['painel', 'painel'], ['painel', 'assistente'], ['assistente', 'painel']];
  for (const [x, y] of pairs) for (let i = 1; i <= REP; i++) await duel(x, y, i);
  for (let i = 1; i <= REP; i++) await duel('lote', 'lote', i, { n: 4, reverse: true });
  for (const [x, y] of pairs) await duel(x, y, 1, { rollback: true });
  console.log(run('psql', ['-X', '-qAt', '-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', 'postgres', '-c', 'show server_version']).trim()); for (const r of rows) console.log(r.join(';')); console.log(`${rows.length - 1 - bad} de ${rows.length - 1} disputas com uma rodada só`);
  assert.equal(bad, 0);
} finally { for (const c of conns) c.end(); await wait(200); if (server) { spawnSync(exe('pg_ctl'), ['-D', join(dir, 'data'), '-m', 'immediate', 'stop']); await wait(500); } rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
