// Evolução V3 · Portaria + Visitantes (20261217000100): estabilização (negadas fora do morador, replay, mesma pessoa
// não entra duas vezes, condomínio restrito não registra novas entradas), janela recorrente do convite, placa, canal,
// veículos, turnos com passagem de plantão, painel ao vivo, resumo da unidade, busca única, histórico filtrado e
// retenção LGPD. Três condomínios (A, B, C) com a mesma unidade "A 101" para provar isolamento.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

const uuid = () => crypto.randomUUID();

async function setup() {
  const db = await createDb();
  await db.sql('update plans set published = true');
  const owner = await db.createUser('owner@v3.invalid');
  await db.sql("insert into platform_admins (user_id, role) values ($1, 'owner')", [owner]);
  const sind = {};
  const prov = async (k, doc) => {
    sind[k] = await db.createUser(`s${k}@v3.invalid`, { name: `Síndico ${k}` });
    await db.sql("update auth.users set raw_user_meta_data = raw_user_meta_data where id = $1", [sind[k]]);
    return (await db.rpc(sind[k], 'provision_tenant', { p_request_id: uuid(), p_name: `Cond ${k}`, p_slug: `v3-${k.toLowerCase()}`, p_document: doc,
      p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' })).tenant_id;
  };
  const A = await prov('A', '11444777000161'), B = await prov('B', '04252011000110'), C = await prov('C', '60701190000104');
  const unit = async (T, label = '101') => (await db.sql("insert into units (tenant_id, block, label) values ($1, 'A', $2) returning id", [T, label]))[0].id;
  const uA = await unit(A), uA2 = await unit(A, '102'), uB = await unit(B), uC = await unit(C);
  const member = async (T, role, email, u = null, name) => {
    const id = await db.createUser(email, { name });
    await db.sql("insert into tenant_memberships (tenant_id, user_id, role, status) values ($1,$2,$3,'active')", [T, id, role]);
    if (u) await db.sql('insert into unit_memberships (tenant_id, unit_id, user_id) values ($1,$2,$3)', [T, u, id]);
    return id;
  };
  const porA = await member(A, 'porteiro', 'pa@v3.invalid', null, 'Paulo Porteiro');
  const porA2 = await member(A, 'porteiro', 'pa2@v3.invalid', null, 'Rita Porteira');
  const porB = await member(B, 'porteiro', 'pb@v3.invalid'), porC = await member(C, 'porteiro', 'pc@v3.invalid');
  const morA = await member(A, 'morador', 'ma@v3.invalid', uA, 'Marina Moradora');
  const morA2 = await member(A, 'morador', 'ma2@v3.invalid', uA2, 'Otávio Vizinho');
  const on = (T, key) => db.rpc(owner, 'platform_module_set', { p_tenant: T, p_module: key, p_enabled: true, p_reason: 'Piloto V3 contratado' });
  for (const T of [A, B, C]) for (const k of ['visitors', 'concierge', 'incident', 'garage']) await on(T, k);
  await db.sql("update tenant_memberships set permissions = '{approve,settings,team}' where user_id = any($1)", [[sind.A, sind.B, sind.C]]);
  const entry = (who, T, extra) => db.rpc(who, 'visitor_entry', { p_tenant: T, p_idempotency_key: uuid(), p_authorized_by: 'Morador por interfone', ...extra });
  return { db, owner, sind, A, B, C, uA, uA2, uB, uC, porA, porA2, porB, porC, morA, morA2, on, entry };
}

test('estabilização: replay, mesma pessoa não entra duas vezes, saída idempotente e condomínio restrito', async () => {
  const { db, A, uA, porA, entry } = await setup();
  try {
    const key = uuid();
    const first = await db.rpc(porA, 'visitor_entry', { p_tenant: A, p_idempotency_key: key, p_unit: uA, p_name: 'Carlos Prestador', p_authorized_by: 'Marina (interfone)' });
    const again = await db.rpc(porA, 'visitor_entry', { p_tenant: A, p_idempotency_key: key, p_unit: uA, p_name: 'Carlos Prestador', p_authorized_by: 'Marina (interfone)' });
    assert.deepEqual([again.id, again.replayed], [first.id, true], 'mesma chave = mesmo registro');
    await assert.rejects(entry(porA, A, { p_unit: uA, p_name: 'carlos  PRESTADOR' }), (e) => /já está no condomínio/.test(e.message));
    assert.equal((await db.sql('select count(*)::int n from visitor_visits where tenant_id = $1', [A]))[0].n, 1, 'nenhum segundo acesso aberto');

    const out1 = await db.rpc(porA, 'visitor_check_out', { p_tenant: A, p_visit: first.id });
    const out2 = await db.rpc(porA, 'visitor_check_out', { p_tenant: A, p_visit: first.id });
    assert.deepEqual([out1.replayed, out2.replayed, out2.checked_out_at], [false, true, out1.checked_out_at]);
    assert.equal((await db.sql("select count(*)::int n from audit_logs where action = 'visitor.checked_out'"))[0].n, 1, 'saída repetida não duplica auditoria');
    assert.equal((await db.sql("select count(*)::int n from domain_events where event_type = 'visitor.departed.v1'"))[0].n, 1);
    const back = await entry(porA, A, { p_unit: uA, p_name: 'Carlos Prestador' });
    assert.equal(back.denied, false, 'depois da saída pode entrar de novo');

    // Restrito: não registra NOVA entrada; saída continua.
    await db.sql("update subscriptions set status = 'suspended' where tenant_id = $1", [A]);
    await assert.rejects(entry(porA, A, { p_unit: uA, p_name: 'Nova Pessoa' }), /acesso restrito/);
    assert.equal((await db.rpc(porA, 'visitor_check_out', { p_tenant: A, p_visit: back.id })).replayed, false, 'saída liberada mesmo restrito');
  } finally { await db.raw.close(); }
});

test('morador não lê entradas negadas por REST; placa e canal só pelas RPCs da equipe', async () => {
  const { db, sind, A, uA, porA, morA, entry } = await setup();
  try {
    const ok = await entry(porA, A, { p_unit: uA, p_name: 'Bia Visita', p_vehicle_plate: 'abc-1d23', p_channel: 'whatsapp' });
    assert.equal(ok.vehicle_plate, 'ABC1D23', 'placa normalizada');
    await assert.rejects(entry(porA, A, { p_unit: uA, p_name: 'Outra', p_vehicle_plate: 'XY12' }), /Placa inválida/);
    await assert.rejects(entry(porA, A, { p_unit: uA, p_name: 'Outra', p_channel: 'telepatia' }), /Canal/);
    const pid = (await db.sql('select profile_id from visitor_visits where id = $1', [ok.id]))[0].profile_id;
    await db.rpc(porA, 'visitor_check_out', { p_tenant: A, p_visit: ok.id });
    await db.rpc(sind.A, 'visitor_profile_block', { p_tenant: A, p_profile: pid, p_blocked: true, p_reason: 'Agressão ao porteiro' });
    const denied = await entry(porA, A, { p_unit: uA, p_profile: pid });
    assert.equal(denied.denied, true);
    const rows = await db.as(morA, 'select id, denied from public.visitor_visits');
    assert.deepEqual(rows.map((r) => r.id), [ok.id], 'morador vê a visita, não a tentativa negada');
    await assert.rejects(db.as(morA, 'select vehicle_plate from public.visitor_visits'), /permission denied/);
    const staff = await db.rpc(porA, 'visitor_list', { p_tenant: A });
    assert.equal(staff.visits.find((v) => v.id === ok.id).channel, 'whatsapp');
    assert.equal(staff.visits.find((v) => v.id === ok.id).checked_in_by_name, 'Paulo Porteiro');
    const blocked = await db.rpc(sind.A, 'visitor_blocked_list', { p_tenant: A });
    assert.deepEqual(blocked.map((b) => [b.full_name, b.blocked_reason]), [['Bia Visita', 'Agressão ao porteiro']]);
    await assert.rejects(db.rpc(porA, 'visitor_blocked_list', { p_tenant: A }), /aprova/);
  } finally { await db.raw.close(); }
});

test('convite recorrente: dias e horário no fuso do condomínio; placa do convite vai para a visita', async () => {
  const { db, A, uA, porA, morA } = await setup();
  try {
    // Próxima quarta-feira às 10:00 em São Paulo (13:00Z), depois da ativação dos módulos.
    const wed = new Date(); wed.setUTCDate(wed.getUTCDate() + 1 + ((3 - wed.getUTCDay() - 1 + 14) % 7)); wed.setUTCHours(13, 0, 0, 0);
    const at = (days, h) => new Date(wed.getTime() + days * 86400_000 + (h - 13) * 3600_000).toISOString();
    db.setNow(at(0, 13));
    const mk = (extra) => db.rpc(morA, 'visitor_pass_create', { p_tenant: A, p_unit: uA, p_name: 'Diarista Ana', p_kind: 'prestador',
      p_max_uses: 5, p_valid_until: at(9, 12), ...extra });
    await assert.rejects(mk({ p_time_from: '08:00' }), /início e fim/);
    await assert.rejects(mk({ p_weekdays: [9] }), /Dias da semana/);
    const seg = await mk({ p_weekdays: [1, 5], p_time_from: '08:00', p_time_until: '17:00', p_vehicle_plate: 'FUS1A23' });
    assert.equal(seg.window, 'seg, sex · 08:00–17:00');
    await assert.rejects(db.rpc(porA, 'visitor_entry', { p_tenant: A, p_idempotency_key: uuid(), p_qr: seg.qr }), /fora do dia ou horário/);
    const qua = await mk({ p_name: 'Jardineiro Léo', p_weekdays: [3], p_time_from: '08:00', p_time_until: '09:30' });
    await assert.rejects(db.rpc(porA, 'visitor_entry', { p_tenant: A, p_idempotency_key: uuid(), p_qr: qua.qr }), /horário/, '10:00 fora de 08:00–09:30');
    const noturno = await mk({ p_name: 'Vigia Noturno', p_time_from: '22:00', p_time_until: '11:00' });
    const e = await db.rpc(porA, 'visitor_entry', { p_tenant: A, p_idempotency_key: uuid(), p_qr: noturno.qr });
    assert.equal(e.denied, false, 'faixa que cruza a meia-noite');
    db.setNow(at(2, 14)); // sexta 11:00
    const ok = await db.rpc(porA, 'visitor_entry', { p_tenant: A, p_idempotency_key: uuid(), p_qr: seg.qr });
    assert.equal(ok.vehicle_plate, 'FUS1A23', 'placa do convite');
    const [p] = await db.sql('select uses, status from visitor_passes where id = $1', [seg.id]);
    assert.deepEqual([p.uses, p.status], [1, 'active'], 'recorrente continua ativo');
  } finally { await db.raw.close(); }
});

test('veículos: morador só na própria unidade, placa única por condomínio, isolamento A/B/C', async () => {
  const { db, sind, A, B, C, uA, uA2, uB, porA, porB, morA, morA2 } = await setup();
  try {
    const save = (who, T, unit, plate, extra = {}) => db.rpc(who, 'vehicle_save', { p_tenant: T, p_id: null, p_unit: unit, p_plate: plate, ...extra });
    const v = await save(morA, A, uA, 'abc1234', { p_model: 'Onix', p_color: 'Prata' });
    assert.equal(v.plate, 'ABC1234');
    await assert.rejects(save(morA, A, uA2, 'DEF1G23'), /Sem permissão/, 'unidade de outro morador');
    await assert.rejects(save(morA2, A, uA2, 'ABC-1234'), /já está cadastrada/);
    await assert.rejects(save(morA, A, uA, 'ZZ'), /Placa inválida/);
    await assert.rejects(save(porA, A, uA, 'POR1A23'), /Sem permissão/, 'porteiro não cadastra veículo');
    assert.ok((await save(sind.B, B, uB, 'ABC1234')).id, 'mesma placa em outro condomínio é outro cadastro');
    assert.equal((await db.rpc(morA, 'vehicle_list', { p_tenant: A, p_unit: uA })).length, 1);
    await assert.rejects(db.rpc(morA2, 'vehicle_list', { p_tenant: A, p_unit: uA }), /Sem permissão/);
    await assert.rejects(db.rpc(porB, 'vehicle_list', { p_tenant: A }), /permissão|não contratado/i);
    await assert.rejects(db.as(morA, 'select * from public.vehicles'), /permission denied/);
    const found = await db.rpc(porA, 'concierge_search', { p_tenant: A, p_query: 'abc12' });
    assert.deepEqual(found.vehicles.map((x) => [x.plate, x.unit]), [['ABC1234', 'Bloco A · 101']]);
    const inB = await db.rpc(porB, 'concierge_search', { p_tenant: B, p_query: 'ABC1234' });
    assert.deepEqual(inB.vehicles.map((x) => x.unit), ['Bloco A · 101'], 'B só vê o próprio');
    await assert.rejects(db.rpc(porB, 'concierge_search', { p_tenant: C, p_query: 'abc' }), /permissão|não contratado/i);
    await db.rpc(morA, 'vehicle_remove', { p_tenant: A, p_id: v.id });
    assert.ok((await save(morA2, A, uA2, 'ABC1234')).id, 'placa liberada após remover');
    // Módulo desligado: nem pela RPC.
    await db.rpc((await db.sql("select user_id from platform_admins limit 1"))[0].user_id, 'platform_module_set',
      { p_tenant: A, p_module: 'garage', p_enabled: false, p_reason: 'Teste de desligamento' });
    await assert.rejects(db.rpc(morA, 'vehicle_list', { p_tenant: A, p_unit: uA }), /não contratado/);
    assert.deepEqual((await db.rpc(porA, 'concierge_search', { p_tenant: A, p_query: 'abc1234' })).vehicles, [], 'busca respeita o módulo');
  } finally { await db.raw.close(); }
});

test('turno: assumir, passagem com nota e resumo, recebimento; outro condomínio não vê', async () => {
  const { db, A, B, uA, porA, porA2, porB, entry } = await setup();
  try {
    const s1 = await db.rpc(porA, 'concierge_shift_start', { p_tenant: A });
    assert.equal((await db.rpc(porA, 'concierge_shift_start', { p_tenant: A })).replayed, true, 'idempotente');
    await entry(porA, A, { p_unit: uA, p_name: 'Fica Dentro' });
    await db.rpc(porA, 'incident_create', { p_tenant: A, p_idempotency_key: uuid(), p_category: 'manutencao', p_title: 'Portão da garagem lento' });
    await assert.rejects(db.rpc(porA2, 'concierge_shift_end', { p_tenant: A, p_note: 'x' }), /Só quem abriu/);
    const end = await db.rpc(porA, 'concierge_shift_end', { p_tenant: A, p_note: 'Portão da garagem lento; visitante do 101 ainda dentro.' });
    assert.deepEqual(end.summary, { inside: 1, parcels_waiting: 0, open_incidents: 1 });
    const live = await db.rpc(porA2, 'concierge_live', { p_tenant: A });
    assert.equal(live.handover.note, 'Portão da garagem lento; visitante do 101 ainda dentro.');
    assert.equal(live.handover.closed_by_name, 'Paulo Porteiro');
    assert.equal(live.shift, null);
    assert.equal(live.inside.length, 1);
    assert.equal(live.incidents[0].title, 'Portão da garagem lento');
    await db.rpc(porA2, 'concierge_shift_start', { p_tenant: A });
    assert.equal((await db.rpc(porA2, 'concierge_shift_ack', { p_tenant: A, p_shift: s1.id })).replayed, false);
    assert.equal((await db.rpc(porA2, 'concierge_live', { p_tenant: A })).handover, null, 'passagem recebida some do painel');
    // Assumir com turno de outro aberto: encerra o anterior com nota automática.
    const s3 = await db.rpc(porA, 'concierge_shift_start', { p_tenant: A });
    assert.ok(s3.took_over);
    const hist = await db.rpc(porA, 'concierge_shift_history', { p_tenant: A });
    assert.match(hist[1].handover_note, /assumiu sem passagem formal/);
    await assert.rejects(db.rpc(porB, 'concierge_shift_history', { p_tenant: A }), /permissão|não contratado/i);
    assert.equal((await db.rpc(porB, 'concierge_shift_history', { p_tenant: B })).length, 0);
  } finally { await db.raw.close(); }
});

test('painel ao vivo, resumo da unidade e histórico: permanência excedida, recados, filtro e autor', async () => {
  const { db, sind, A, B, uA, porA, porB, morA, entry } = await setup();
  try {
    await db.rpc(sind.A, 'concierge_settings_save', { p_tenant: A, p_cfg: JSON.stringify({ max_stay_hours: 2, retention_days: 30 }) });
    const e = await entry(porA, A, { p_unit: uA, p_name: 'Demorado Silva' });
    await db.sql("update visitor_visits set checked_in_at = now() - interval '3 hours' where id = $1", [e.id]);
    await db.rpc(porA, 'incident_create', { p_tenant: A, p_idempotency_key: uuid(), p_category: 'recado', p_title: 'Deixar chave com a vizinha', p_unit: uA });
    await db.rpc(morA, 'visitor_pass_create', { p_tenant: A, p_unit: uA, p_name: 'Tia Rosa' });
    const ov = await db.rpc(porA, 'concierge_overview', { p_tenant: A });
    assert.deepEqual([ov.visitors.inside, ov.visitors.overstay, ov.open_incidents], [1, 1, 1]);
    const live = await db.rpc(porA, 'concierge_live', { p_tenant: A });
    assert.equal(live.inside[0].overstay, true);
    assert.equal(live.inside[0].by, 'Paulo Porteiro');
    assert.equal(live.expected[0].visitor_name, 'Tia Rosa');
    const brief = await db.rpc(porA, 'unit_brief', { p_tenant: A, p_unit: uA });
    assert.deepEqual(brief.residents, ['Marina Moradora']);
    assert.equal(brief.notes[0].title, 'Deixar chave com a vizinha');
    assert.equal(brief.passes[0].visitor_name, 'Tia Rosa');
    assert.equal(brief.inside[0].visitor_name, 'Demorado Silva');
    await assert.rejects(db.rpc(porB, 'unit_brief', { p_tenant: B, p_unit: uA }), /não encontrada/, 'unidade de A por B');
    await assert.rejects(db.rpc(morA, 'unit_brief', { p_tenant: A, p_unit: uA }), /permissão/i);
    const s = await db.rpc(porA, 'concierge_search', { p_tenant: A, p_query: 'marina' });
    assert.deepEqual(s.residents.map((r) => [r.name, r.unit]), [['Marina Moradora', 'Bloco A · 101']]);
    assert.equal((await db.rpc(porA, 'concierge_search', { p_tenant: A, p_query: 'demorado' })).visitors[0].inside_visit_id, e.id);
    assert.equal((await db.rpc(porB, 'concierge_search', { p_tenant: B, p_query: 'marina' })).residents.length, 0, 'B não acha morador de A');
    const tl = await db.rpc(porA, 'portaria_timeline', { p_tenant: A, p_types: ['visit_in'] });
    assert.deepEqual(tl.map((x) => [x.type, x.by]), [['visit_in', 'Paulo Porteiro']]);
    assert.equal((await db.rpc(porA, 'portaria_timeline', { p_tenant: A, p_types: ['incident'] })).length, 1);
  } finally { await db.raw.close(); }
});

test('retenção LGPD: anonimiza visitas antigas, remove convites/cadastros vencidos, preserva bloqueados e quem está dentro', async () => {
  const { db, sind, A, B, uA, uB, porA, porB, entry } = await setup();
  try {
    await db.rpc(sind.A, 'concierge_settings_save', { p_tenant: A, p_cfg: JSON.stringify({ retention_days: 30 }) });
    const old = await entry(porA, A, { p_unit: uA, p_name: 'Antigo Visitante', p_vehicle_plate: 'OLD1A23', p_notes: 'trouxe ferramentas' });
    await db.rpc(porA, 'visitor_check_out', { p_tenant: A, p_visit: old.id });
    const inside = await entry(porA, A, { p_unit: uA, p_name: 'Ainda Dentro' });
    const blk = await entry(porA, A, { p_unit: uA, p_name: 'Bloqueado Antigo' });
    await db.rpc(porA, 'visitor_check_out', { p_tenant: A, p_visit: blk.id });
    await db.rpc(sind.A, 'visitor_profile_block', { p_tenant: A, p_profile: blk.profile_id, p_blocked: true, p_reason: 'Furto comprovado' });
    const oldB = await entry(porB, B, { p_unit: uB, p_name: 'Antigo de B' });
    await db.rpc(porB, 'visitor_check_out', { p_tenant: B, p_visit: oldB.id });
    await db.sql("update visitor_visits set checked_in_at = now() - interval '60 days', checked_out_at = case when checked_out_at is null then null else now() - interval '60 days' end");
    await db.sql("update visitor_profiles set last_visit_at = now() - interval '60 days', created_at = now() - interval '60 days'");
    await assert.rejects(db.as(porA, 'select public.concierge_retention(100)'), /permission denied/);
    const r = (await db.service('select public.concierge_retention(100) r'))[0].r;
    const [v] = await db.sql('select visitor_name, vehicle_plate, notes, anonymized_at is not null anon from visitor_visits where id = $1', [old.id]);
    assert.deepEqual(v, { visitor_name: 'Visitante (anonimizado)', vehicle_plate: null, notes: null, anon: true });
    const [vin] = await db.sql('select anonymized_at is not null anon from visitor_visits where id = $1', [inside.id]);
    assert.equal(vin.anon, true, 'visita aberta há mais que o prazo também é anonimizada (só dados pessoais)');
    assert.equal((await db.sql('select count(*)::int n from visitor_profiles where id = $1', [blk.profile_id]))[0].n, 1, 'bloqueado preservado');
    assert.equal((await db.sql("select visitor_name from visitor_visits where id = $1", [oldB.id]))[0].visitor_name, 'Antigo de B',
      'B usa o padrão de 365 dias');
    assert.equal(r.visits_anonymized, 3);
    assert.equal((await db.service('select public.concierge_retention(100) r'))[0].r.visits_anonymized, 0, 'idempotente');
  } finally { await db.raw.close(); }
});
