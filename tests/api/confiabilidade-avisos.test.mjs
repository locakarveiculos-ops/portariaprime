// C06, C07 e M04 pela porta real do agendador (GET /api/jobs/tick?fila=1) sobre o banco com todas as migrations.
// Provedores simulados, dados fictícios, rede externa bloqueada. O mesmo arquivo roda na versão anterior para mostrar o defeito.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDb } from '../db/harness.mjs';
import { condos, restDb, serial } from '../lab/rest-db.mjs';
import { GET as tick } from '../../api/jobs/tick.ts';

const ENV = { SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'svc', CRON_SECRET: 'c'.repeat(40), APP_URL: 'https://app.test', EVOLUTION_API_URL: 'https://evo.test', EVOLUTION_API_KEY: 'k',
  RESEND_API_KEY: 'r', RESEND_FROM_EMAIL: 'avisos@app.test', BREVO_API_KEY: '', META_WHATSAPP_ACCESS_TOKEN: 't', META_WHATSAPP_GRAPH_VERSION: 'v23.0' };
const db = await createDb(), rules = { fault: null, after: null }, lab = restDb(serial(db), { fault: (x) => rules.fault?.(x), after: (x) => rules.after?.(x) });
const [A, B] = await condos(db, 2), sent = [];
for (const c of [A, B]) await db.sql(`insert into tenant_integrations (tenant_id, provider, enabled, config) values ($1, 'whatsapp_evolution', true, jsonb_build_object('instance', $2::text))`, [c.T, `pp-${c.slug}`]);
let evolution = (u, b) => { sent.push(['whatsapp', b.number, u.pathname.split('/').pop()]); return Response.json({ key: { id: `WA${sent.length}` } }); }, resend = (u, b) => { sent.push(['email', b.to[0]]); return Response.json({ id: `re_${sent.length}` }); };
let meta = () => { sent.push(['meta']); return Response.json({ messages: [{ id: `wamid.TESTE${String(sent.length).padStart(8, '0')}` }] }); };
const providers = { 'https://evo.test/instance/': () => Response.json({ instance: { state: 'open' } }), 'https://evo.test/message/': (u, b) => evolution(u, b), 'https://api.resend.com/': (u, b, i) => resend(u, b, i), 'https://graph.facebook.com/': (u, b) => meta(u, b) };
const run = async () => { const saved = { ...process.env }, f = globalThis.fetch; Object.assign(process.env, ENV); globalThis.fetch = lab.fetchOver(providers); try { const r = await tick(new Request('https://app.test/api/jobs/tick?fila=1', { headers: { authorization: `Bearer ${ENV.CRON_SECRET}` } })); return { status: r.status, ...(await r.json()) }; } finally { globalThis.fetch = f; process.env = saved; } };
const queue = async (c, p, i) => (await db.sql(`insert into notification_jobs (tenant_id, event, channel, recipient, ref_id, payload) values ($1, 'package_reminder', 'email', $2, $3, jsonb_build_object('package_id', $4::text)) returning id`, [c.T, c.mail, `${p}:${i}`, p]))[0].id;
// Aviso de lembrete ligado a uma encomenda real do condomínio fictício: passa pelas regras de autorização de verdade.
const parcel = async (c) => (await db.rpc(c.por, 'receive_and_store', { p_tenant: c.T, p_idempotency_key: crypto.randomUUID(), p_unit: c.U, p_tracking: null, p_carrier: 'Loja', p_recipient: 'Ana Souza', p_notes: null, p_storage_location: null, p_courier: 'Entregador Fictício', p_received_by_name: 'Porteiro Fictício' })).id;
const clear = async () => { await db.sql('delete from notification_jobs'); await db.sql('delete from whatsapp_pacing'); sent.length = 0; lab.calls.length = 0; rules.fault = rules.after = null; };
const jobs = (ids) => db.sql(`select id, status, attempts, last_error, next_attempt_at > now() later from notification_jobs where id = any($1) order by array_position($1, id)`, [ids]);
const due = () => db.sql(`update notification_jobs set next_attempt_at = now() - interval '1 second' where status in ('queued', 'failed') and attempts < 5`);
const two = async (channel) => { const out = []; for (const c of [A, B]) { await parcel(c); out.push((await db.sql(`select id from notification_jobs where tenant_id = $1 and channel = $2 and event = 'package_received' order by created_at desc limit 1`, [c.T, channel]))[0]?.id); } await db.sql('delete from notification_jobs where not id = any($1)', [out]); await db.sql(`update notification_jobs set next_attempt_at = now() - interval '1 second'`); return out; };

test('C06 · erro, demora e resposta vazia não enviam nem desligam; depois da recuperação sai um de cada', async () => {
  for (const [kind, rule] of [['erro', (x) => x.fn === 'notification_context' && new Error('canceling statement due to statement timeout')], ['queda', (x) => x.fn === 'notification_context' && new TypeError('fetch failed')],
    ['rota', (x) => x.fn === 'meta_package_route' && new Error('connection reset')], ['autorização', (x) => x.fn === 'notification_is_authorized' && new Error('timeout')], ['franquia', (x) => x.fn === 'consume_whatsapp' && new Error('timeout')]]) {
    await clear(); const ids = await two('whatsapp'); assert.ok(ids.every(Boolean)); rules.fault = rule; const r = await run(); assert.equal(r.status, 200);
    assert.equal(sent.length, 0, `${kind}: nada sai na incerteza`); let j = await jobs(ids); assert.ok(j.every((x) => x.status === 'failed' && x.attempts === 1 && x.later), `${kind}: volta com espera, sem desligar (${j.map((x) => x.status + ' ' + x.last_error)})`);
    rules.fault = null; await due(); await db.sql('delete from whatsapp_pacing'); await run(); j = await jobs(ids); assert.ok(j.every((x) => x.status === 'accepted'), kind); assert.equal(sent.length, 2); assert.equal(new Set(sent.map((x) => x[1])).size, 2, 'um por aviso'); await run(); assert.equal(sent.length, 2);
  }
  // Resposta vazia (sem erro) também é inconclusiva.
  await clear(); const ids = await two('whatsapp'), saved = lab.svc.rpc; rules.after = null; const f = lab.fetchOver(providers), g = globalThis.fetch, env = { ...process.env }; Object.assign(process.env, ENV);
  globalThis.fetch = async (u, i) => (String(u).endsWith('/rpc/notification_context') ? new Response('null', { headers: { 'content-type': 'application/json' } }) : f(u, i)); try { await tick(new Request('https://app.test/api/jobs/tick?fila=1', { headers: { authorization: `Bearer ${ENV.CRON_SECRET}` } })); } finally { globalThis.fetch = g; process.env = env; } void saved;
  assert.equal(sent.length, 0); assert.ok((await jobs(ids)).every((x) => x.status === 'failed' && x.attempts === 1), 'vazio não é desligado');
});

test('C06 · desligado de verdade e autorização retirada continuam valendo', async () => {
  await clear(); const ids = await two('whatsapp'); await db.sql(`update tenant_integrations set config = '{}' where tenant_id = $1`, [A.T]); await db.sql('update resident_contacts set active = false where tenant_id = $1', [B.T]);
  await run(); const j = await jobs(ids); assert.deepEqual(j.map((x) => x.status), ['disabled', 'disabled']); assert.match(j[0].last_error, /não conectado/); assert.match(j[1].last_error, /sem autorização/); assert.equal(sent.length, 0);
  await db.sql(`update tenant_integrations set config = jsonb_build_object('instance', $2::text) where tenant_id = $1`, [A.T, `pp-${A.slug}`]); await db.sql('update resident_contacts set active = true where tenant_id = $1', [B.T]);
});

test('C07 · dois aceites e banco fora: duas confirmações pendentes, nenhum sucesso indevido, recuperação sem reenvio', async () => {
  for (const channel of ['whatsapp', 'email']) {
    await clear(); const ids = await two(channel); let down = true;
    rules.fault = (x) => down && /^(complete_notification_job|notification_send_finish|package_email_finish)$/.test(x.fn) && new Error('banco indisponível');
    const r = await run(); assert.equal(sent.length, 2, channel); assert.equal(r.degraded, true, 'resposta sinaliza degradação'); assert.equal(r.pending_confirmations, 2); assert.equal(r.notifications[`${channel}:accepted`], undefined, 'sem sucesso consolidado'); assert.equal(r.notifications[`${channel}:confirmacao_pendente`], 2);
    assert.ok((await jobs(ids)).every((x) => x.status === 'sending')); down = false;
    // A reserva vence: nenhuma versão do agendador reenvia às cegas.
    await db.sql(`update notification_jobs set locked_until = now() - interval '1 second' where id = any($1)`, [ids]); await run(); await due(); await run(); assert.equal(sent.length, 2, 'nenhum segundo envio'); const j = await jobs(ids); assert.ok(j.every((x) => x.status === 'failed' && /^ambiguous/.test(x.last_error)), 'vai para revisão');
  }
});

test('C07 · falha passageira na gravação: confirma na mesma rodada, com o mesmo identificador', async () => {
  await clear(); const ids = await two('email'); let n = 0; rules.fault = (x) => /^(notification_send_finish|package_email_finish)$/.test(x.fn) && ++n <= 4 && new Error('oscilação');
  const r = await run(); assert.equal(sent.length, 2); assert.ok(!r.degraded); assert.ok((await jobs(ids)).every((x) => x.status === 'accepted')); assert.equal(new Set(lab.of('notification_send_finish').map((c) => c.args.p_token)).size, 2, 'um identificador por aviso');
});

test('C07 · comprovante guardado mesmo se a conclusão do aviso falhar; a rodada seguinte conclui sem enviar', async () => {
  await clear(); const ids = await two('email'); await db.sql(`create function public.__quebra() returns trigger language plpgsql as $$ begin if new.status = 'accepted' then raise exception 'falha simulada'; end if; return new; end $$`); await db.sql('create trigger __quebra before update on notification_jobs for each row execute function public.__quebra()');
  const r = await run(); assert.equal(r.pending_confirmations, 2); assert.equal((await db.sql(`select count(*)::int n from app.notification_sends where state = 'aceito' and provider_ref like 're_%'`))[0].n, 2); await db.sql('drop trigger __quebra on notification_jobs'); await db.sql('drop function public.__quebra()');
  await db.sql(`update notification_jobs set locked_until = now() - interval '1 second'`); await run(); assert.equal(sent.length, 2); assert.ok((await jobs(ids)).every((x) => x.status === 'accepted')); assert.equal((await db.sql(`select count(*)::int n from notification_attempts where ok`))[0].n, 2);
});

test('C07 · falha antes da chamada externa: nada saiu, e o aviso volta para a fila', async () => {
  await clear(); const ids = await two('email'); rules.fault = (x) => x.fn === 'notification_send_begin' && new Error('banco indisponível'); await run(); assert.equal(sent.length, 0); rules.fault = null;
  await db.sql(`update notification_jobs set locked_until = now() - interval '1 second'`); await run(); assert.equal(sent.length, 2); assert.ok((await jobs(ids)).every((x) => x.status === 'accepted'));
  // Resposta do banco perdida DEPOIS de gravar a intenção: nada é enviado e a intenção é desfeita, sem ir para revisão.
  await clear(); const again = await two('email'); rules.after = (x) => x.fn === 'notification_send_begin' && new Error('resposta perdida'); await run(); assert.equal(sent.length, 0); rules.after = null; assert.ok((await jobs(again)).every((x) => x.status === 'failed' && !/^ambiguous/.test(x.last_error))); await due(); await run(); assert.equal(sent.length, 2);
});

test('C07 · resposta repetida, fora de ordem e de outra execução não muda o que já foi confirmado', async () => {
  await clear(); const [id] = await two('email'), call = (fn, a) => lab.rpc(fn, a).then((r) => { if (r.error) throw new Error(r.error.message); return r.data; });
  const [j1] = await call('claim_notification_jobs_paced', { p_limit: 1 }), mine = j1.id === id ? j1 : (await call('claim_notification_jobs_paced', { p_limit: 5 })).find((x) => x.id === id), k = crypto.randomUUID();
  assert.equal(await call('notification_send_begin', { p_job: id, p_attempt: mine.attempts, p_token: k }), 'pronto'); assert.equal(await call('notification_send_begin', { p_job: id, p_attempt: mine.attempts, p_token: crypto.randomUUID() }), 'perdido', 'segunda intenção para o mesmo aviso não existe');
  // O aviso foi para revisão e só depois chega o aceite original: confirma.
  assert.deepEqual((await jobs([id])).map((x) => x.status), ['failed']); assert.equal(await call('notification_send_finish', { p_token: k, p_status: 'accepted', p_ref: 're_x' }), 'gravado'); assert.equal((await jobs([id]))[0].status, 'accepted');
  for (const s of ['accepted', 'failed', 'disabled']) assert.equal(await call('notification_send_finish', { p_token: k, p_status: s, p_error: 'atrasado' }), 'repetido'); assert.equal(await call('complete_notification_job', { p_job: id, p_status: 'failed', p_error: 'atrasado' }), false); assert.equal((await jobs([id]))[0].status, 'accepted'); assert.equal(await call('notification_send_finish', { p_token: crypto.randomUUID(), p_status: 'accepted' }), 'desconhecido');
});

test('M04 · a execução antiga não conclui a tentativa que outra assumiu', async () => {
  await clear(); const ids = await two('email'), old = (await lab.rpc('claim_notification_jobs_paced', { p_limit: 5 })).data; await db.sql(`update notification_jobs set locked_until = now() - interval '1 second'`); const now = (await lab.rpc('claim_notification_jobs_paced', { p_limit: 5 })).data; assert.equal(now.length, 2);
  for (const o of old) { assert.equal((await lab.rpc('notification_attempt_renew', { p_job: o.id, p_attempt: o.attempts })).data, false); assert.equal((await lab.rpc('notification_send_begin', { p_job: o.id, p_attempt: o.attempts, p_token: crypto.randomUUID() })).data, 'perdido'); assert.equal((await lab.rpc('complete_notification_job', { p_job: o.id, p_status: 'disabled', p_attempt: o.attempts })).data, false); }
  assert.ok((await jobs(ids)).every((x) => x.status === 'sending' && x.attempts === 2));
});

test('M04 · autorização retirada entre a reserva e o envio é respeitada no último instante', async () => {
  await clear(); const ids = await two('email'); rules.after = async (x) => { if (x.fn === 'notification_context') await db.sql('update resident_contacts set active = false'); }; await run(); rules.after = null; await db.sql('update resident_contacts set active = true'); assert.equal(sent.length, 0); assert.ok((await jobs(ids)).every((x) => x.status === 'disabled' && /autorização/.test(x.last_error)));
});

test('M04 · fila grande de um condomínio não segura os outros', async () => {
  await clear(); const a = await parcel(A), b = await parcel(B); await db.sql('delete from notification_jobs'); for (let i = 0; i < 60; i++) await queue(A, a, i); await db.sql(`update notification_jobs set next_attempt_at = now() - interval '1 hour'`); const id = await queue(B, b, 1); await db.sql(`update notification_jobs set next_attempt_at = now() - interval '1 second' where id = $1`, [id]);
  const first = (await lab.rpc('claim_notification_jobs_paced', { p_limit: 10 })).data; assert.ok(first.some((x) => x.id === id), 'o aviso do segundo condomínio entra na primeira leva'); assert.equal(first.length, 10);
});

test('Canal oficial · aceite sem gravação é confirmado pelo recibo da Meta; franquia indisponível devolve a reserva', async () => {
  await clear(); const phone = '1234567890'; await db.sql(`insert into app.meta_package_channels (tenant_id, phone_id, activated_at, consent_mode, arrival_template) select $1, $2, now() - interval '1 day', 'registered', 'chegada_teste' where not exists (select 1 from app.meta_package_channels where tenant_id = $1)`, [A.T, phone]).catch(async (e) => { throw new Error(`canal: ${e.message}`); });
  await db.sql(`update packages set received_at = now() - interval '2 hours'`); const [id] = await two('whatsapp'); await db.sql(`update packages set received_at = now() - interval '2 hours'`); await db.sql('delete from notification_jobs where id <> $1', [id]);
  let bad = true; rules.fault = (x) => bad && x.fn === 'consume_whatsapp' && new Error('timeout'); await run(); assert.equal(sent.length, 0); assert.deepEqual((await jobs([id])).map((x) => [x.status, x.attempts]), [['failed', 1]]); assert.equal((await db.sql('select count(*)::int n from app.meta_package_dispatch where job_id = $1', [id]))[0].n, 0, 'reserva devolvida');
  rules.fault = (x) => /^(meta_package_accept|complete_notification_job)$/.test(x.fn) && new Error('banco indisponível'); await due(); await db.sql('delete from whatsapp_pacing'); const r = await run(); assert.equal(sent.length, 1); assert.equal(r.pending_confirmations, 1); rules.fault = null;
  await db.sql(`update notification_jobs set locked_until = now() - interval '1 second'`); await run(); assert.equal(sent.length, 1, 'não reenvia'); assert.match((await jobs([id]))[0].last_error, /^ambiguous/);
  await db.service('select public.meta_package_receipt($1, $2, $3, $4)', [phone, 'wamid.TESTE99999999', 'delivered', id]); assert.equal((await jobs([id]))[0].status, 'accepted', 'recibo confirma'); assert.equal((await db.sql('select app.notification_state(j) s from notification_jobs j where id = $1', [id]))[0].s, 'entregue');
});

test('M04 · aviso que volta a vencer no meio da rodada é tratado de novo, sem ficar preso nem gastar tentativa', async () => {
  await clear(); const pkg = await parcel(A); await db.sql('delete from notification_jobs'); for (let i = 0; i < 15; i++) await queue(A, pkg, i); await db.sql(`update notification_jobs set next_attempt_at = now() - interval '1 hour'`);
  let first = null; rules.fault = async (x) => { if (x.fn === 'notification_context' && !first) { first = x.args.p_job; return new Error('timeout'); } if (first && sent.length === 9) await db.sql(`update notification_jobs set next_attempt_at = now() - interval '1 second' where id = $1 and status = 'failed'`, [first]); };
  await run(); assert.equal(sent.length, 15); const [j] = await jobs([first]); assert.deepEqual([j.status, j.attempts], ['accepted', 2]); assert.equal((await db.sql(`select count(*)::int n from notification_jobs where status = 'sending'`))[0].n, 0, 'nenhum reservado sem dono');
});

test('reenvio pedido pela pessoa sai de verdade: boas-vindas e cópia de contrato já aceitas', async () => {
  await clear(); await db.rpc(A.sind, 'resend_portal_welcome', { p_tenant: A.T }); await run(); assert.equal(sent.length, 1); await db.sql(`update notification_jobs set status = 'queued', attempts = 0, next_attempt_at = now() - interval '1 second', last_error = null, locked_until = null where event = 'portal_welcome'`); await run(); assert.equal(sent.length, 2, 'o segundo pedido também sai'); await run(); assert.equal(sent.length, 2);
  // Encomenda continua com a trava antiga: aviso já aceito não sai de novo pelo mesmo registro.
  await clear(); const pkg = await parcel(B); await db.sql('delete from notification_jobs'); const id = await queue(B, pkg, 1); await run(); assert.equal(sent.length, 1); await db.sql(`update notification_jobs set status = 'queued', attempts = 0, next_attempt_at = now() - interval '1 second' where id = $1`, [id]); await run(); assert.equal(sent.length, 1); assert.equal((await jobs([id]))[0].status, 'accepted');
});

test('C06 · canal oficial: reserva gravada sem a resposta chegar é devolvida; o aviso sai uma vez na rodada seguinte', async () => {
  await clear(); const [id] = await two('whatsapp'); await db.sql(`update packages set received_at = now() - interval '2 hours'`); await db.sql('delete from notification_jobs where id <> $1', [id]); rules.after = (x) => x.fn === 'meta_package_begin' && new Error('resposta perdida'); await run(); assert.equal(sent.length, 0); assert.equal((await jobs([id]))[0].status, 'failed'); rules.after = null; await due(); await db.sql('delete from whatsapp_pacing'); await run(); assert.equal((await jobs([id]))[0].status, 'accepted'); assert.deepEqual(sent.map((x) => x[0]), ['meta']);
});

test('sem rede externa em nenhum cenário', () => assert.deepEqual(lab.strange, []));
