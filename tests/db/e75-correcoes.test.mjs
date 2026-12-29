// Entrega 75 · E1 (atraso com a mesma regra) e E3 (situação do aviso). Todos os módulos novos desligados.
import { world, item, denied, assert, uuid } from './ops-fixture.mjs';

const NOW = '2026-12-29T13:00:00.000Z';                      // 29/12/2026 10h em São Paulo
const ago = (h, m = 0) => new Date(Date.parse(NOW) - (h * 60 + m) * 60e3).toISOString();
async function base() {
  const w = await world({ modules: [] }), { db, A, uA, uA2, porA } = w;
  await db.sql('update tenant_settings set resident_release_minutes = 0 where tenant_id = $1', [A]);
  const pkg = async (at, { status = 'RECEBIDA', unit = uA, T = A, extra = {} } = {}) => {
    const cols = { tenant_id: T, unit_id: unit, carrier: 'Correios', status, received_at: at, received_by: porA, idempotency_key: uuid(), ...extra }, k = Object.keys(cols);
    const id = (await db.sql(`insert into packages (${k.join(',')}) values (${k.map((_, i) => '$' + (i + 1)).join(',')}) returning id`, Object.values(cols)))[0].id;
    await db.sql('update packages set resident_release_at = null where id = $1', [id]);   // a liberação usa o relógio real; aqui o relógio é o do cenário
    return id;
  };
  db.setNow(NOW);
  return { ...w, pkg, uA2 };
}
const ids = (r) => r.map((x) => x.id).sort();

item('E1', 'relógio em 29/12/2026 10h: 61 h e 71h59 ficam fora, 72 h e 72h01 entram; painel, lista, total e páginas trazem os mesmos registros', async () => {
  const w = await base(), { db, A, sindA, porA, sindB, pkg, uB, B } = w;
  const h61 = await pkg(ago(61)), h7159 = await pkg(ago(71, 59)), h72 = await pkg(ago(72)), h7201 = await pkg(ago(72, 1), { status: 'ARMAZENADA' });
  // Mesmos horários fora do estado de espera, e de outro condomínio: nunca entram.
  const done = { resolution_reason: 'Ensaio de encerramento', resolved_at: NOW };
  await pkg(ago(90), { status: 'PRE_REGISTRADA' }); await pkg(ago(91), { status: 'DEVOLVIDA', extra: done }); await pkg(ago(92), { status: 'CANCELADA', extra: done }); await pkg(ago(93), { status: 'EXTRAVIADA', extra: done });
  await pkg(ago(94), { status: 'RETIRADA', extra: { picked_up_at: ago(1), picked_up_by_name: 'Maria', pickup_method: 'qr', delivered_by: porA } });
  await pkg(ago(95), { T: B, unit: uB, extra: { received_by: w.porB } });
  const rep = (f, x = {}) => db.rpc(sindA, 'report_packages', { p_tenant: A, p_filters: f, p_limit: 1000, ...x }), sum = (f) => db.rpc(sindA, 'report_packages_summary', { p_tenant: A, p_filters: f });
  // Como era: "72 h" simulado com o dia inteiro de três dias atrás incluía quem tinha 61 horas.
  assert.ok(ids(await rep({ status: 'PENDENTES', received_to: '2026-12-26' })).includes(h61), 'o atalho antigo trazia 61 h');
  const dash = await db.rpc(sindA, 'dashboard_operation', { p_tenant: A }), f = { status: 'PENDENTES', waiting_hours: String(dash.stale_hours), as_of: dash.as_of };
  const list = await rep(f), total = await sum(f);
  assert.deepEqual(ids(list), [h72, h7201].sort()); assert.ok(!ids(list).includes(h7159));
  assert.equal(dash.stale_now, 2); assert.equal(dash.attention.stale_packages, 2); assert.equal(total.total, 2); assert.equal(total.pending, 2);
  assert.equal(new Date(total.as_of).toISOString(), NOW); assert.deepEqual(list.map((x) => x.late), [true, true]);
  // Página de 1 em 1 com o mesmo instante, mesmo que o relógio ande entre uma página e outra.
  const p1 = await rep(f, { p_limit: 1 }); db.setNow(new Date(Date.parse(NOW) + 5 * 60e3).toISOString());
  const p2 = await rep(f, { p_limit: 1, p_cursor_at: p1[0].received_at, p_cursor_id: p1[0].id }), p3 = await rep(f, { p_limit: 1, p_cursor_at: p2[0].received_at, p_cursor_id: p2[0].id });
  assert.deepEqual(ids([...p1, ...p2, ...p3]), [h72, h7201].sort()); assert.equal((await rep({ ...f, as_of: undefined })).length, 3, 'sem instante informado vale o relógio do servidor');
  // O prazo do cartão viaja: 48 h é outro conjunto. O instante do cliente nunca adianta o relógio.
  db.setNow(NOW); assert.equal((await db.rpc(sindA, 'dashboard_operation', { p_tenant: A, p_stale_hours: 48 })).stale_now, 4); assert.equal((await rep({ waiting_hours: '48' })).length, 4);
  assert.equal((await rep({ waiting_hours: '72', as_of: '2027-02-01T00:00:00Z' })).length, 2, 'instante futuro é ignorado');
  for (const bad of [{ waiting_hours: '0' }, { waiting_hours: '721' }, { waiting_hours: 'x' }, { waiting_hours: '72', as_of: 'ontem' }, { notice: 'agora' }, { waiting_hours: '72', notice: 'x' }]) await denied(rep(bad), /inválid/);
  await denied(db.rpc(porA, 'report_packages', { p_tenant: A, p_filters: f }), /administração/); await denied(db.rpc(sindB, 'report_packages', { p_tenant: A, p_filters: f }), /administração/);
  // Datas livres continuam inclusivas no fuso do condomínio.
  assert.equal((await rep({ received_from: '2026-12-26', received_to: '2026-12-26' })).length, 4);
});

item('E1', 'atrasada não é o mesmo que poder receber novo aviso: recusada, avisada há pouco e trocada de unidade ficam no atraso e fora do envio', async () => {
  const w = await base(), { db, A, sindA, pkg } = w;
  const livre = await pkg(ago(80)), avisada = await pkg(ago(81)), recusada = await pkg(ago(82)), trocada = await pkg(ago(83));
  await db.sql("insert into package_reminders (tenant_id, package_id, sent, last_at) values ($1,$2,1,$3)", [A, avisada, ago(3)]);
  await db.sql("update packages set rejected_at = $2, rejection_reason = 'other' where id = $1", [recusada, ago(2)]);
  await db.sql('update packages set resident_release_at = $2 where id = $1', [trocada, new Date(Date.parse(NOW) + 30 * 60e3).toISOString()]);
  const f = { waiting_hours: '72', as_of: NOW }, rep = (x = {}) => db.rpc(sindA, 'report_packages', { p_tenant: A, p_filters: { ...f, ...x }, p_limit: 1000 });
  const s = await db.rpc(sindA, 'report_packages_summary', { p_tenant: A, p_filters: f });
  assert.equal(s.total, 4); assert.deepEqual(s.late, { hours: 72, agora: 1, depois: 2, recusada: 1 });
  assert.deepEqual(ids(await rep({ notice: 'agora' })), [livre]); assert.deepEqual(ids(await rep({ notice: 'depois' })), [avisada, trocada].sort()); assert.deepEqual(ids(await rep({ notice: 'recusada' })), [recusada]);
  assert.equal((await rep()).find((x) => x.id === recusada).rejected_at != null, true, 'a lista sabe que foi recusada');
  // O conjunto "agora" é exatamente o que o botão Enviar aviso aceita.
  const can = (await db.rpc(sindA, 'package_notice_state', { p_tenant: A })).filter((x) => x.can_send).map((x) => x.id); assert.deepEqual(can, [livre]);
});

item(['E3', 'PP-10'], 'registro com aviso na fila mostra só a fila; aceite do provedor não vira entrega; confirmação, falha e sem retorno por canal', async () => {
  const w = await base(), { db, A, uA, porA, sindA, morA, sindB } = w;
  await db.sql(`insert into resident_contacts (tenant_id, unit_id, user_id, name, email, notify_email, phone, notify_whatsapp) values ($1,$2,$3,'Fictícia','ma@pm.invalid',true,'+5511988887777',true)`, [A, uA, morA]);
  const id = (await db.rpc(porA, 'receive_package', { p_tenant: A, p_idempotency_key: uuid(), p_unit: uA, p_tracking: 'BR1', p_carrier: 'Correios', p_courier: 'Teste' })).id;
  const see = async (who = porA, ev = 'package_received') => (await db.rpc(who, 'package_notice_status', { p_tenant: A, p_packages: [id], p_event: ev })).items[0], ch = (s, c) => s.channels.find((x) => x.channel === c);
  let s = await see(); assert.equal(s.app, 1);
  for (const c of s.channels) { assert.equal(c.fila, 1, c.channel); assert.equal(c.enviado + c.confirmado + c.falha, 0, 'nada foi enviado ainda'); }
  assert.ok(ch(s, 'email')); assert.doesNotMatch(JSON.stringify(s), /5511|pm\.invalid|Fict/, 'sem contato nem nome');
  const set = (c, sql) => db.sql(`update notification_jobs set ${sql} where tenant_id = $1 and event = 'package_received' and channel = $2 and ref_id = $3`, [A, c, id]);
  await set('email', "status = 'accepted'"); s = await see(); assert.equal(ch(s, 'email').enviado, 1); assert.equal(ch(s, 'email').confirmado, 0, 'aceite não é entrega');
  await set('email', "status = 'delivered'"); assert.equal(ch(await see(), 'email').confirmado, 1);
  await set('push', "status = 'failed', attempts = 5, last_error = 'ambiguous: tempo esgotado'"); assert.equal(ch(await see(), 'push').sem_retorno, 1);
  await set('push', "status = 'failed', attempts = 5, last_error = 'token inválido'"); assert.equal(ch(await see(), 'push').falha, 1);
  await set('push', "status = 'failed', attempts = 2"); assert.equal(ch(await see(), 'push').fila, 1, 'ainda vai tentar');
  await set('push', "status = 'disabled'"); assert.equal(ch(await see(), 'push').desligado, 1);
  // Consultar não cria, não reenvia e não muda a fila.
  const n = () => db.sql('select id, status, attempts, next_attempt_at from notification_jobs order by id'); const before = await n(); for (let i = 0; i < 3; i++) await see(sindA); assert.deepEqual(await n(), before);
  await denied(see(morA)); await denied(see(sindB)); await denied(db.rpc(porA, 'package_notice_status', { p_tenant: A, p_packages: [], p_event: 'package_received' }), /inválida/);
  assert.deepEqual((await db.rpc(sindB, 'package_notice_status', { p_tenant: w.B, p_packages: [id] })).items, [], 'encomenda de outro condomínio não aparece');
});

item(['E3', 'PP-10'], 'dois cliques e dois administradores: uma rodada; sem contato não promete aviso; espera do morador aparece com horário', async () => {
  const w = await base(), { db, A, uA, uA3, porA, sindA, pkg, member } = w; const sind2 = await member(A, 'admin', 'sa2@pm.invalid', null, ['settings']);
  const old = await pkg(ago(80)), send = (u) => db.rpc(u, 'package_notice_send', { p_tenant: A, p_package: old });
  const r = await Promise.allSettled([send(sindA), send(sind2), send(sindA)]); assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal((await w.one("select count(*)::int n from notifications where package_id = $1 and kind = 'package_reminder'", [old])).n, 1);
  await db.sql('update tenant_settings set resident_release_minutes = 60 where tenant_id = $1', [A]); db.setNow(null);
  const vazio = (await db.rpc(porA, 'receive_package', { p_tenant: A, p_idempotency_key: uuid(), p_unit: uA3, p_tracking: 'BR3', p_carrier: 'Correios', p_courier: 'Teste' })).id;
  const com = (await db.rpc(porA, 'receive_package', { p_tenant: A, p_idempotency_key: uuid(), p_unit: uA, p_tracking: 'BR4', p_carrier: 'Correios', p_courier: 'Teste' })).id;
  const { items } = await db.rpc(porA, 'package_notice_status', { p_tenant: A, p_packages: [vazio, com] }), of = (id) => items.find((x) => x.id === id);
  assert.equal(of(vazio).app, 0); assert.deepEqual(of(vazio).channels, []);
  assert.ok(Date.parse(of(com).release_at) > Date.now() + 50 * 60e3, 'liberação ao morador em até 60 minutos'); assert.ok(of(com).channels.every((c) => c.fila === 1 && Date.parse(c.next_at) > Date.now()));
});
