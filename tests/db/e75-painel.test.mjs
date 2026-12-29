// Detalhe dos cartões do painel do síndico: total igual ao do cartão, uma causa por encomenda, só administração, só leitura.
import { world, item, denied, assert, uuid, BASE, NEW } from './ops-fixture.mjs';

const H = 3600e3, ago = (h) => new Date(Date.now() - h * H).toISOString(), CARDS = ['waiting', 'stale', 'rejected', 'unidentified', 'preregistered', 'occupancy', 'access_requests', 'notification_failures', 'receipt_failures', 'visits', 'denied', 'inside', 'passes', 'incidents', 'today'];
const group = (d, k) => Object.fromEntries((d.groups.find((g) => g.key === k)?.rows || []).map((r) => [r.k, r.n]));

item(['E1', 'PP-49'], 'cada cartão abre com o mesmo total do painel, a causa raiz de cada encomenda e nenhuma escrita', async () => {
  const w = await world({ modules: [...BASE, ...NEW] }), { db, A, B, uA, uA3, uB, morA, porA, sindA, sindB } = w;
  const det = (card, args = {}, who = sindA, T = A) => db.rpc(who, 'painel_detalhe', { p_tenant: T, p_card: card, p_args: args });
  const [{ id: conc }] = await db.sql('select id from concierge_locations where tenant_id=$1', [A]), [{ id: loc }] = await db.as(sindA, "insert into storage_locations (tenant_id, concierge_location_id, code, capacity) values ($1,$2,'A1',4) returning id", [A, conc]);
  await db.sql("insert into resident_contacts (tenant_id, unit_id, user_id, name, email, notify_email) values ($1,$2,$3,'Fictícia','ma@pm.invalid',true)", [A, uA, morA]);
  const pkg = async (h, o = {}) => { const c = { tenant_id: A, unit_id: uA, carrier: 'Correios', status: 'RECEBIDA', received_at: ago(h), received_by: porA, idempotency_key: uuid(), ...o }, k = Object.keys(c); const id = (await db.sql(`insert into packages (${k.join(',')}) values (${k.map((_, i) => '$' + (i + 1)).join(',')}) returning id`, Object.values(c)))[0].id; await db.sql('update packages set resident_release_at=null where id=$1', [id]); return id; };
  const avisada = await pkg(100, { storage_location_id: loc, status: 'ARMAZENADA' }), semAviso = await pkg(90, { storage_location_id: loc, status: 'ARMAZENADA' }), semContato = await pkg(80, { unit_id: uA3 }), recusada = await pkg(75, { rejected_at: ago(5), rejection_reason: 'other' }), nova = await pkg(2), semNome = await pkg(3, { unidentified_reason: 'unregistered_resident' });
  await pkg(1, { status: 'PRE_REGISTRADA' }); await pkg(200, { tenant_id: B, unit_id: uB, received_by: w.porB });
  await db.sql("insert into notification_jobs (tenant_id, event, channel, recipient, ref_id, payload, status) values ($1,'package_received','email','ma@pm.invalid',$2,$3,'accepted')", [A, avisada, { package_id: avisada }]);
  await db.sql("insert into notification_jobs (tenant_id, event, channel, recipient, ref_id, payload, status, attempts, last_error) values ($1,'package_received','email','ma@pm.invalid',$2,$3,'queued',0,null)", [A, semAviso, { package_id: semAviso }]);
  await db.sql("update notification_jobs set status='failed', attempts=5, last_error='550 mailbox not found' where tenant_id=$1 and ref_id=$2", [A, semAviso]);
  const snap = async () => JSON.stringify(await db.sql("select (select count(*) from notification_jobs) a, (select count(*) from audit_logs) b, (select count(*) from package_events) c, (select max(updated_at) from packages) d, (select count(*) from notifications) e")), before = await snap();
  const dash = await db.rpc(sindA, 'dashboard_operation', { p_tenant: A }), out = {}; for (const c of CARDS) out[c] = await det(c);
  assert.equal(out.waiting.total, dash.waiting_now); assert.equal(out.stale.total, dash.stale_now); assert.equal(out.preregistered.total, dash.attention.preregistered); assert.equal(out.notification_failures.total, dash.attention.notification_failures); assert.equal(out.access_requests.total, dash.attention.access_requests); assert.equal(out.occupancy.total, dash.occupancy.used); assert.equal(out.today.groups.find((g) => g.key === 'cause').rows.reduce((n, r) => n + r.n, 0), dash.received_today + dash.picked_today);
  assert.deepEqual(group(out.stale, 'cause'), { avisada: 1, sem_aviso: 1, sem_contato: 1, recusada: 1 }); assert.deepEqual(group(out.waiting, 'cause'), { avisada: 1, sem_aviso: 2, sem_contato: 1, recusada: 1, nao_identificada: 1 });
  assert.equal(out.stale.items[0].id, avisada, 'a mais antiga primeiro'); assert.deepEqual(out.rejected.items.map((x) => x.id), [recusada]); assert.deepEqual(out.unidentified.items.map((x) => x.id), [semNome]); assert.equal(out.waiting.trend.length, 14);
  assert.deepEqual(group(out.notification_failures, 'cause'), { contato_invalido: 1 }); assert.doesNotMatch(JSON.stringify(out.notification_failures), /ma@pm/, 'contato mascarado');
  assert.equal((await det('stale', { hours: 48 })).facts.hours, 48); assert.equal((await det('location', { id: loc })).total, 2); assert.equal((await det('location', { id: loc })).facts.capacity, 4);
  const p = await det('package', { id: avisada }); assert.equal(p.facts.cause, 'avisada'); assert.ok(p.history.some((h) => h.what === 'aviso:package_received:email:enviado')); assert.equal(await snap(), before, 'abrir o detalhe não grava nada'); void nova; void semContato;
  // Só a administração deste condomínio.
  for (const who of [porA, morA, sindB]) for (const c of ['waiting', 'package', 'access_requests']) await denied(det(c, { id: avisada }, who), /administração/);
  await denied(det('package', { id: avisada }, sindB, B), /não encontrada/); await denied(det('location', { id: loc }, sindB, B), /não encontrado/); await denied(det('x'), /desconhecido/); await denied(det('waiting', { hours: 'abc' }), /inválido/);
  await w.setModule(A, 'visitors', false); await denied(det('visits'), /não contratado/); assert.equal((await det('waiting')).total, dash.waiting_now, 'encomendas não dependem de módulo');
});
item(['PP-15', 'PP-42'], 'trilha do registro mostra quem fez o quê; relato protegido não aparece; área desligada e outro condomínio negam', async () => {
  const w = await world({ modules: [...BASE, ...NEW] }), { db, A, B, porA, sindA, sindB, morA, uA, act } = w, trail = (area, id, who = sindA, T = A) => db.rpc(who, 'painel_registro', { p_tenant: T, p_area: area, p_id: id });
  const k = await act(porA, 'custody', 'item_save', { kind: 'chave', code: 'C-1', name: 'Salão', unit_id: uA }); await act(porA, 'custody', 'lend', { id: k.id, person: 'Paulo', condition: 'Boa', due_at: new Date(Date.now() + H).toISOString() });
  const t = await trail('custody', k.id); assert.deepEqual(t.history.map((h) => h.what), ['ops.custody.lend', 'ops.custody.item_save']); assert.ok(t.history.every((h) => h.at));
  await denied(trail('custody', k.id, porA), /administração/); await denied(trail('custody', k.id, morA), /administração/); await denied(trail('custody', k.id, sindB), /administração/); await denied(trail('custody', k.id, sindB, B), /não contratado/);
  await w.setModule(A, 'custody', false); await denied(trail('custody', k.id), /não contratado/);
});
