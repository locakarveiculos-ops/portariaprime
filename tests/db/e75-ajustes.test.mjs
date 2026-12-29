// Ajustes achados pelos 24 cenários e pelas revisões independentes.
import { world, item, denied, assert, uuid } from './ops-fixture.mjs';

const H = 3600e3, at = (h) => new Date(Date.now() + h * H).toISOString(), pause = (w, m, on = true) => w.db.rpc(w.sindA, 'module_configure', { p_tenant: w.A, p_module: m, p_paused: on, p_reason: 'Ensaio de pausa' });
async function firm(w) {
  const { act, sindA, uA, member, A } = w, C = (a, d) => act(sindA, 'companies', a, d).then((r) => r.id), id = await C('company_save', { name: 'Alfa Ltda' }), u = {}, p = {}; await C('room_add', { company_id: id, unit_id: uA });
  for (const [r, role] of [['host', 'funcionario'], ['resp', 'responsavel'], ['rec', 'recepcao']]) { const e = `a-${r}@pm.invalid`; u[r] = await member(A, 'morador', e); p[r] = await C('person_add', { company_id: id, name: `Alfa ${r}`, role, email: e }); } return { id, u, p };
}

item(['PP-06', 'PP-26'], 'operação remota só é aceita com operador ativo e supervisão; as outras operações não mudam', async () => {
  const w = await world(), { sindA, porA, view, act, db, A } = w;
  const ready = async (operation) => { await act(sindA, 'setup', 'profile', { profile: 'residencial_vertical', operation }); for (const s of (await view(sindA, 'setup')).steps.map((x) => x.key)) await act(sindA, 'setup', 'journey', { step: s, result: 'ok', note: 'Ensaiado' }); };
  const accept = () => act(sindA, 'setup', 'accept', { name: 'Carla Síndica', aware: true }), central = async () => (await view(sindA, 'setup')).checks.find((c) => c.key === 'central');
  await ready('remota'); assert.equal((await central()).ok, false); await denied(accept(), /operador autorizado e supervisão/);
  const m = (await w.one('select id from tenant_memberships where tenant_id=$1 and user_id=$2', [A, porA])).id; await db.sql('insert into prime_operators (tenant_id, membership_id) values ($1,$2)', [A, m]); await denied(accept(), /supervisão/);
  await act(sindA, 'remote_desk', 'settings', { supervisor: sindA, sla_minutes: 10, urgent_minutes: 3 }); assert.equal((await central()).ok, true); assert.equal((await accept()).state, 'aceito');
  await db.sql("update tenant_memberships set status='revoked' where id=$1", [m]); assert.equal((await central()).ok, false, 'operador desligado deixa de contar');
  await ready('presencial'); assert.equal((await central()).ok, true); assert.equal((await accept()).state, 'aceito');
});

item(['S4', 'PP-37', 'PP-28'], 'empresa não reserva em nome de unidade alheia; vaga de evento não é tomada por reserva comum; limite do setor vale na agenda', async () => {
  const w = await world(), { act, db, sindA, morA, morA2, uA, uA2 } = w, f = await firm(w), res = async (o) => (await act(sindA, 'booking', 'resource_save', { kind: 'espaco', ...o })).id, salao = await res({ name: 'Salão', capacity: 50 }), when = { starts_at: at(30), ends_at: at(32) };
  await denied(act(f.u.resp, 'event_planner', 'confirm', { company_id: f.id, unit_id: uA2, resource_id: salao, title: 'Festa da Alfa', people: 5, ...when }), /não é sua nem da empresa/); await denied(act(f.u.resp, 'booking', 'book', { company_id: f.id, unit_id: uA2, resource_id: salao, title: 'Festa da Alfa', ...when }), /não é sua nem da empresa/);
  assert.equal((await act(f.u.resp, 'booking', 'book', { company_id: f.id, unit_id: uA, resource_id: salao, title: 'Reunião da Alfa', ...when })).state, 'confirmada', 'sala da própria empresa');
  await act(sindA, 'event_planner', 'spots_save', { source: 'novas', count: 2 }); const [v] = await db.sql("select id from booking_resources where kind='vaga' order by name"); await denied(act(morA, 'booking', 'book', { unit_id: uA, resource_id: v.id, title: 'Minha vaga', starts_at: at(1), ends_at: at(700) }), /junto com o evento/);
  const e = await act(morA2, 'event_planner', 'confirm', { unit_id: uA2, resource_id: salao, title: 'Aniversário', people: 5, vehicles: 2, starts_at: at(240), ends_at: at(243) }); assert.equal(e.reserved, 3);
  const st = (await act(sindA, 'sites', 'sector_save', { name: 'Torre Norte', kind: 'torre' })).id, q = await res({ name: 'Quadra', sector_id: st }), c = await res({ name: 'Churrasqueira', sector_id: st }), x = { starts_at: at(300), ends_at: at(302), title: 'Uso' }; await act(sindA, 'event_planner', 'limit_save', { sector_id: st, max_events: 1 });
  await act(morA, 'event_planner', 'confirm', { unit_id: uA, resource_id: q, ...x }); await denied(act(morA2, 'booking', 'book', { unit_id: uA2, resource_id: c, ...x }), /Limite de atividades/); await pause(w, 'event_planner'); assert.equal((await act(morA2, 'booking', 'book', { unit_id: uA2, resource_id: c, ...x })).state, 'confirmada', 'planejador pausado: agenda de sempre');
});
item(['S3', 'PP-32'], 'recepção não aprova a própria lista; convite cai com o vínculo de quem aprovou; Empresas pausada não gera nada novo e cancelar continua', async () => {
  const w = await world(), { act, db, porA, A } = w, f = await firm(w), rows = [{ name: 'Convidado Um' }, { name: 'Convidado Dois' }], m = await act(f.u.rec, 'meeting_desk', 'draft', { company_id: f.id, title: 'Reunião X', host_id: f.p.host, starts_at: at(0.2), ends_at: at(3), rows });
  await denied(act(f.u.rec, 'meeting_desk', 'edit', { id: m.id, host_id: f.p.rec }), /anfitrião/); await denied(act(f.u.rec, 'meeting_desk', 'draft', { company_id: f.id, title: 'Outra', host_id: f.p.rec, starts_at: at(1), ends_at: at(3), rows }), /anfitrião/); await denied(act(f.u.rec, 'meeting_desk', 'approve', { id: m.id }), /Somente o anfitrião/);
  const many = (n) => Array.from({ length: 150 }, (_, i) => ({ name: `Pessoa ${n} ${i}` })), ev = { company_id: f.id, title: 'Feira', host_id: f.p.host, starts_at: at(50), ends_at: at(52), uid: 'feira@x' }; await act(f.u.rec, 'meeting_desk', 'draft', { ...ev, rows: many('A') }); await denied(act(f.u.rec, 'meeting_desk', 'draft', { ...ev, rows: many('B') }), /Limite de 200/);
  const ap = await act(f.u.host, 'meeting_desk', 'approve', { id: m.id }), entry = (qr) => db.rpc(porA, 'visitor_entry', { p_tenant: A, p_idempotency_key: uuid(), p_qr: qr }); assert.equal((await entry(ap.secret[0].qr)).denied, false);
  await pause(w, 'business'); await denied(act(f.u.rec, 'meeting_desk', 'draft', { company_id: f.id, title: 'Nova', host_id: f.p.host, starts_at: at(1), ends_at: at(3), rows }), /contratado/); await pause(w, 'business', false);
  await db.sql("update tenant_memberships set status='revoked' where user_id=$1", [f.u.host]); await denied(entry(ap.secret[1].qr), /./);
  const w2 = await act(f.u.rec, 'meeting_desk', 'draft', { company_id: f.id, title: 'Última', host_id: f.p.resp, starts_at: at(1), ends_at: at(3), rows: [{ name: 'Pessoa Quatro' }] }); await act(f.u.resp, 'meeting_desk', 'approve', { id: w2.id }); await pause(w, 'meeting_desk');
  await denied(act(f.u.resp, 'meeting_desk', 'people_add', { id: w2.id, rows }), /contratado/); assert.equal((await act(f.u.resp, 'meeting_desk', 'cancel', { id: w2.id })).passes_revoked, 1, 'revogar continua com o módulo pausado');
  await denied(act(porA, 'custody', 'item_save', { kind: 'chave', code: 'x', name: 'y' }, { T: w.B }), /permiss/);
});
item(['PP-01', 'PP-05'], 'pausado: devolver e revogar continuam, o resto nega; nunca contratado e funcionário restrito negam tudo', async () => {
  const w = await world({ modules: ['custody', 'visitors', 'concierge'] }), { act, porA, sindA, db, A } = w, k = await act(porA, 'custody', 'item_save', { kind: 'chave', code: 'C-1', name: 'Salão' }); await act(porA, 'custody', 'lend', { id: k.id, person: 'Paulo', condition: 'Boa', due_at: at(2) });
  await pause(w, 'custody'); await denied(act(porA, 'custody', 'item_save', { kind: 'chave', code: 'C-2', name: 'Outra' }), /contratado/); const always = (await w.one("select always from app.ops_areas where area='custody'")).always; assert.ok(always.includes('give_back'));
  const m = (await w.one('select id from tenant_memberships where tenant_id=$1 and user_id=$2', [A, porA])).id; await db.sql('insert into tenant_module_denials (tenant_id, membership_id, module_key) values ($1,$2,$3)', [A, m, 'custody']); await denied(act(porA, 'custody', 'give_back', { id: k.id, condition: 'Boa' }), /contratado/); await db.sql('delete from tenant_module_denials');
  assert.ok((await act(porA, 'custody', 'give_back', { id: k.id, condition: 'Boa' })).id); await denied(act(w.morA, 'custody', 'give_back', { id: k.id, condition: 'Boa' }), /permiss/i); await denied(act(porA, 'task_credential', 'end', { id: k.id }), /contratado/); void sindA;
});
item(['S5', 'PP-04'], 'calendário de quem saiu da unidade é encerrado, não aparece nem bloqueia quem chega', async () => {
  const w = await world(), { act, view, db, A, uA, sindA, member } = w, ex = await member(A, 'morador', 'ex@pm.invalid', uA); await act(sindA, 'lodging', 'rules_save', { allowed: true, needs_approval: false }); await act(sindA, 'occupancy', 'assign', { unit_id: uA, user_id: ex, role: 'inquilino', responsible: true });
  for (let i = 0; i < 5; i++) await db.sql("insert into e75_calendars (tenant_id, unit_id, host, name, kind, created_at) values ($1,$2,$3,$4,'arquivo',now())", [A, uA, ex, `Aluguel ${i}`]); await w.recent(sindA, 'occupancy', 'end', { unit_id: uA, user_id: ex, reason: 'Fim do contrato' });
  assert.equal((await w.one("select count(*)::int n from e75_calendars where unit_id=$1 and state='ativa'", [uA])).n, 0); const novo = await member(A, 'morador', 'novo@pm.invalid', uA); assert.equal((await view(novo, 'calendar_review')).calendars.length, 0);
});
item(['PP-05', 'PP-49'], 'pop-up de cadastros exige permissão de aprovar; trilha não aceita id informado por morador; rajada de ajuda e de perguntas é contida', async () => {
  const w = await world(), { db, A, member, act, morA, morA2, sindA } = w, adm = await member(A, 'admin', 'adm-lim@pm.invalid', null, ['settings']), det = (who) => db.rpc(who, 'painel_detalhe', { p_tenant: A, p_card: 'access_requests' }); await denied(det(adm), /aprovar cadastros/); assert.equal((await det(sindA)).total, 0);
  const l = await act(morA, 'community', 'listing_save', { title: 'Bicicleta', body: 'Bicicleta usada', contact: '119' }); await act(morA2, 'community', 'thing_save', { id: l.id, unit_id: w.uA2, kind: 'pet', name: 'Rex' }); assert.deepEqual((await db.rpc(sindA, 'painel_registro', { p_tenant: A, p_area: 'community', p_id: l.id })).history.map((x) => x.what), ['ops.community.listing_save']);
  let stop = ''; for (let i = 0; i < 12 && !stop; i++) { try { const r = await act(morA, 'assisted_help', 'ask', { need: ['retirada', 'visita', 'acesso', 'informacao', 'outro'][i % 5] }); await act(morA, 'assisted_help', 'cancel', { id: r.id }); } catch (e) { stop = e.message; } } assert.match(stop, /última hora/);
  stop = ''; for (let i = 0; i < 12 && !stop; i++) { try { await act(morA, 'rules_assistant', 'ask', { question: `Posso criar bicho número ${i}?` }); } catch (e) { stop = e.message; } } assert.match(stop, /Aguarde um minuto/);
});
