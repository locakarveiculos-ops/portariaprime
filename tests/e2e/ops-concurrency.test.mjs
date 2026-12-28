// Disputa de verdade: conexões simultâneas no PostgreSQL 17 pelo PostgREST e pelo Auth reais (stack local descartável).
//   PP_E2E_ALLOW=1 node --env-file=.env.stack.local --test tests/e2e/ops-concurrency.test.mjs
import { createHash } from 'node:crypto';
import { before, test } from 'node:test';
import { assert, condo, race, svc, uuid } from '../lab/stack-world.mjs';
import { at, DAY } from '../lab/ops-seed.mjs';

let w; const ROUNDS = 5;
before(async () => { w = await condo({ name: 'Residencial Disputa' }); });
const n = async (table, match) => { const { count, error } = await svc.from(table).select('*', { count: 'exact', head: true }).match(match); if (error) throw error; return count; };
const sole = (r, why, label) => { assert.equal(r.ok.length, 1, `${label}: ${r.ok.length} venceram (${r.no.join(' | ')})`); for (const m of r.no) assert.match(m, why); };

test('PP-08 · retirada disputada em dois postos: uma entrega, um comprovante, saldo certo', async () => {
  for (let i = 0; i < ROUNDS; i++) {
    const p = await w.receive(w.u.a101), { qr } = await w.mor.rpc('issue_pickup_token', { p_tenant: w.T, p_package: p }), r = await race([w.por, w.por2, w.por, w.por2].map((by) => () => w.deliver(p, { by, qr })));
    sole(r, /já|retirad|utilizad|entreg|status|disponível|QR/i, 'retirada'); assert.equal(await n('receipts', { package_id: p }), 1);
  }
  // Três volumes: dois retirados e um devolvido; o saldo fecha.
  const [a, b, c] = [await w.receive(w.u.a102), await w.receive(w.u.a102), await w.receive(w.u.a102)]; await Promise.all([w.deliver(a), w.deliver(b, { by: w.por2 })]); await w.por.rpc('resolve_package', { p_tenant: w.T, p_package: c, p_status: 'DEVOLVIDA', p_reason: 'Recusada pelo morador' });
  assert.equal(await n('receipts', { tenant_id: w.T }), ROUNDS + 2);
});
test('PP-12 · convite de uso único lido por duas guaritas ao mesmo tempo: só uma entrada', async () => {
  for (let i = 0; i < ROUNDS; i++) {
    const pass = await w.mor.rpc('visitor_pass_create', { p_tenant: w.T, p_unit: w.u.a101, p_name: `Visita ${i}`, p_kind: 'visita', p_valid_until: at(1, 20), p_max_uses: 1 });
    sole(await race([w.por, w.por2, w.por, w.por2].map((by) => () => w.act(by, 'visit_desk', 'qr', { qr: pass.qr }))), /já|utilizad|uso|dentro/i, 'convite'); assert.equal(await n('visitor_visits', { pass_id: pass.id, denied: false }), 1);
  }
});
test('PP-37 · duas unidades no mesmo horário: uma reserva confirmada', async () => {
  const { id: r } = await w.act(w.sind, 'booking', 'resource_save', { kind: 'espaco', name: 'Salão', open_from: '08:00', open_until: '23:00' });
  for (let i = 1; i <= ROUNDS; i++) { const d = { resource_id: r, title: 'Festa', starts_at: at(i, 10), ends_at: at(i, 14), accept_rules: true }; sole(await race([[w.mor, w.u.a101], [w.mor2, w.u.b101], [w.mor, w.u.a101], [w.mor2, w.u.b101]].map(([who, unit_id]) => () => w.act(who, 'booking', 'book', { ...d, unit_id }))), /ocupad|reserv|conflito/i, 'reserva'); }
  assert.equal(await n('bookings', { resource_id: r, state: 'confirmada' }), ROUNDS);
});
test('PP-28 · dois postos ocupam a mesma vaga: só um registro', async () => {
  const { id: s } = await w.act(w.sind, 'parking', 'spot_save', { code: 'V-1', kind: 'visitante' });
  for (let i = 0; i < ROUNDS; i++) { const r = await race([w.por, w.por2, w.por, w.por2].map((by, k) => () => w.act(by, 'parking', 'enter', { spot_id: s, unit_id: w.u.a101, plate: `ABC1D2${k}` }))); sole(r, /ocupad|igual|conflito/i, 'vaga'); await w.act(w.por, 'parking', 'leave', { id: r.ok[0].id }); }
});
test('PP-16 · dois porteiros emprestam a mesma chave: um empréstimo', async () => {
  const { id } = await w.act(w.por, 'custody', 'item_save', { kind: 'chave', name: 'Chave da bomba', place: 'Quadro' });
  sole(await race([w.por, w.por2, w.por, w.por2].map((by) => () => w.act(by, 'custody', 'lend', { id, person: 'Paulo Zelador', condition: 'Boa', due_at: at(1, 12) }))), /emprestad|indispon|igual/i, 'chave');
});
test('PP-26 · dois operadores assumem o mesmo chamado: um vence', async () => {
  const { data: m } = await svc.from('tenant_memberships').select('id,user_id').eq('tenant_id', w.T).in('user_id', [w.por.id, w.por2.id]); for (const x of m) await w.sind.rpc('prime_operator_set', { p_tenant: w.T, p_member: x.id, p_enabled: true });
  for (let i = 0; i < ROUNDS; i++) { const id = await w.sind.rpc('prime_task', { p_tenant: w.T, p_module: 'remote_operations', p_action: 'create', p_id: uuid(), p_text: `Chamado ${i}`, p_urgent: false }); sole(await race([w.por, w.por2, w.por, w.por2].map((by) => () => by.rpc('prime_task', { p_tenant: w.T, p_module: 'remote_operations', p_action: 'claim', p_id: id, p_text: '', p_urgent: false }))), /Atualize a fila|ausente/i, 'chamado'); }
});
test('PP-41 · voto simultâneo da mesma unidade: conta uma vez', async () => {
  const { id } = await w.act(w.sind, 'assembly', 'create', { kind: 'enquete', title: 'Cor do hall', call_text: 'Consulta informal sem deliberação.', opens_at: new Date(Date.now() - 6e4).toISOString(), closes_at: at(2, 20), questions: [{ question: 'Tons claros?' }] }); await w.act(w.sind, 'assembly', 'call', { id }).catch(() => {});
  const v = await w.view(w.mor, 'assembly'), q = v.items.find((x) => x.id === id), item = q.questions[0].id; const r = await race(Array.from({ length: 4 }, () => () => w.act(w.mor, 'assembly', 'vote', { id, item_id: item, unit_id: w.u.a101, choice: 1 })));
  assert.equal(r.ok.length, 1, r.no.join(' | ')); const { count } = await svc.from('assembly_ballots').select('*', { count: 'exact', head: true }).eq('item_id', item); assert.equal(count, 1);
});
test('PP-39 PP-48 · retorno do provedor repetido em paralelo: uma baixa, um evento', async () => {
  const { id: src } = await w.act(w.sind, 'finance', 'source_save', { name: 'Provedor local', kind: 'provedor' }), comp = DAY(0).slice(0, 7); await w.act(w.sind, 'finance', 'charges_import', { source_id: src, rows: [{ block: 'A', unit: '101', external_ref: 'BOL-1', competence: comp, due_on: DAY(5), amount_cents: 9900 }] });
  const { secret } = await w.act(w.sind, 'integrations', 'create', { name: 'Provedor', kind: 'financeiro', source_id: src }), hash = createHash('sha256').update(secret).digest('hex'), ev = { event_id: 'evento-0001', type: 'charge.settled', version: 1, subject: 'BOL-1', occurred_at: new Date().toISOString(), data: { external_ref: 'BOL-1', amount_cents: 9900 } };
  const r = await race(Array.from({ length: 8 }, () => async () => { const x = await svc.rpc('integration_receive', { p_secret_hash: hash, p_event: ev }); if (x.error) throw new Error(x.error.message); return x.data; }));
  assert.equal(r.ok.filter((x) => !x.duplicate).length, 1, JSON.stringify(r)); assert.equal(r.no.length, 0); const c = (await w.view(w.mor, 'finance')).charges.find((x) => x.amount_cents === 9900); assert.equal(c.state, 'paga'); assert.equal(await n('integration_events', { tenant_id: w.T, event_id: 'evento-0001' }), 1);
});
test('PP-43 · mesma anotação enviada quatro vezes em paralelo, com reinício no meio: entra uma vez', async () => {
  const notes = [1, 2].map((i) => ({ id: uuid(), kind: 'ocorrencia', body: `Pendência ${i} anotada sem internet`, unit_id: null, origin: 'aparelho-guarita', taken_at: new Date(Date.now() - 6e5).toISOString() }));
  const r = await race([() => w.act(w.por, 'contingency', 'sync', { notes }), () => w.act(w.por, 'contingency', 'sync', { notes }), () => w.act(w.por, 'contingency', 'sync', { notes: [notes[0]] }), () => w.act(w.por, 'contingency', 'sync', { notes })]);
  assert.equal(r.no.length, 0, r.no.join()); assert.equal(r.ok.flatMap((x) => x.results).filter((x) => x.state === 'conferir').length, 2); assert.equal(await n('offline_notes', { tenant_id: w.T }), 2);
});
test('PP-05 PP-15 · a mesma requisição reenviada em paralelo grava uma ocorrência só', async () => {
  const request = uuid(), r = await race(Array.from({ length: 6 }, () => () => w.act(w.por, 'cases', 'open', { title: 'Vidro quebrado', category: 'seguranca' }, request)));
  assert.equal(r.no.length, 0, r.no.join()); assert.equal(new Set(r.ok.map((x) => x.id)).size, 1); assert.equal(await n('incidents', { tenant_id: w.T, title: 'Vidro quebrado' }), 1);
});
test('PP-10 · dois trabalhadores ao mesmo tempo não pegam o mesmo aviso', async () => {
  for (let i = 0; i < 4; i++) await w.receive(w.u.b101); const claim = async () => { const r = await svc.rpc('claim_notification_jobs', { p_limit: 10 }); if (r.error) throw new Error(r.error.message); return r.data || []; };
  const got = (await Promise.all([claim(), claim(), claim()])).flat().map((x) => x.id); assert.ok(got.length > 0); assert.equal(new Set(got).size, got.length, 'aviso duplicado entre trabalhadores');
});
