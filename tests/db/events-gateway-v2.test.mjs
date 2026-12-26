// V3 · Etapas D/F (20261217000200): consumidor de eventos com credencial, backfill, dead-letter por reserva vencida,
// retenção que preserva dead-letter; gateway suspenso com módulo desligado, resultado desconhecido sem derrubar o agente,
// inventário de câmeras 'candidate' isolado por condomínio.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createDb } from './harness.mjs';

const uuid = () => crypto.randomUUID();
const sha = (s) => createHash('sha256').update(s).digest('hex');

async function setup() {
  const db = await createDb();
  await db.sql('update plans set published = true');
  const owner = await db.createUser('owner@ev.invalid');
  await db.sql("insert into platform_admins (user_id, role) values ($1, 'owner')", [owner]);
  const sindA = await db.createUser('sa@ev.invalid'), sindB = await db.createUser('sb@ev.invalid');
  const prov = (u, slug, doc) => db.rpc(u, 'provision_tenant', { p_request_id: uuid(), p_name: `Cond ${slug}`, p_slug: slug, p_document: doc,
    p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' }).then((r) => r.tenant_id);
  const A = await prov(sindA, 'ev-a', '11444777000161'), B = await prov(sindB, 'ev-b', '04252011000110');
  const [{ id: uA }] = await db.sql("insert into units (tenant_id, block, label) values ($1, 'A', '101') returning id", [A]);
  const porA = await db.createUser('pa@ev.invalid');
  await db.sql("insert into tenant_memberships (tenant_id, user_id, role, status) values ($1,$2,'porteiro','active')", [A, porA]);
  const asRecent = async (uid, sql, params = []) => {
    await db.raw.exec('begin');
    try {
      await db.raw.query("select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)",
        [uid, JSON.stringify({ sub: uid, amr: [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) }] })]);
      await db.raw.exec('set local role authenticated');
      const r = await db.raw.query(sql, params);
      await db.raw.exec('commit');
      return r.rows;
    } catch (e) { await db.raw.exec('rollback'); throw e; }
  };
  const setModule = (T, key, on) => db.rpc(owner, 'platform_module_set', { p_tenant: T, p_module: key, p_enabled: on, p_reason: 'Ensaio V3 em teste' });
  const receive = (key) => db.rpc(porA, 'receive_and_store', { p_tenant: A, p_idempotency_key: key, p_unit: uA, p_tracking: null, p_carrier: 'Loggi',
    p_recipient: null, p_notes: null, p_storage_location: null, p_courier: 'Entregador Teste' });
  return { db, owner, sindA, A, B, uA, porA, asRecent, setModule, receive };
}

test('consumidor: só a plataforma cria, segredo uma vez, backfill, pull/ack só com a credencial, dead-letter e retenção', async () => {
  const { db, owner, sindA, A, B, receive } = await setup();
  try {
    await receive('ev-0000001'); await receive('ev-0000002');
    const create = (who, extra = {}) => db.rpc(who, 'platform_event_consumer_create', { p_key: 'portaria.painel', p_description: 'Painel da portaria',
      p_types: ['parcel.received.v1'], p_tenant: A, p_backfill_hours: 24, p_reason: 'Integração autorizada', ...extra });
    await assert.rejects(create(sindA), /permissão|platform|Acesso/i, 'síndico não cria consumidor');
    const c = await create(owner);
    assert.equal(c.backfilled, 2, 'eventos recentes do condomínio entregues ao consumidor novo');
    assert.match(c.secret, /^[A-Za-z0-9_-]{20,}$/);
    const [{ secret_hash }] = await db.sql("select secret_hash from event_consumers where key = 'portaria.painel'");
    assert.equal(secret_hash, sha(c.secret), 'banco guarda só o hash');
    const pull = (secret) => db.service('select public.event_pull_auth($1, $2, 10) r', ['portaria.painel', sha(secret)]).then((r) => r[0].r);
    await assert.rejects(pull('segredo-errado-0000000000'), /não autorizado/);
    await assert.rejects(db.as(sindA, "select public.event_pull_auth('portaria.painel', $1, 10)", [sha(c.secret)]), /permission denied/, 'só o servidor');
    const evs = await pull(c.secret);
    assert.equal(evs.length, 2);
    assert.ok(evs.every((e) => e.tenant_id === A && e.event_type === 'parcel.received.v1'));
    assert.ok(!JSON.stringify(evs).includes('Entregador'), 'payload mínimo, sem nome');
    const ack = (id, ok) => db.service('select public.event_ack_auth($1, $2, $3, $4, $5) r', ['portaria.painel', sha(c.secret), id, ok, ok ? null : 'falha simulada']).then((r) => r[0].r);
    assert.equal(await ack(evs[0].event_id, true), 'done');
    assert.equal(await ack(evs[0].event_id, true), 'done', 'ack repetido idempotente');
    // Reserva vencida 6 vezes sem ack: dead-letter (antes ficava em loop infinito).
    await db.sql("update event_deliveries set status = 'leased', attempts = 6, lease_until = now() - interval '1 minute' where event_id = $1", [evs[1].event_id]);
    assert.equal((await pull(c.secret)).length, 0);
    assert.equal((await db.sql('select status from event_deliveries where event_id = $1', [evs[1].event_id]))[0].status, 'dead');
    // Retenção: evento antigo com dead-letter recente (< 180 dias) fica; entregue a todos sai.
    // (append-only: o gatilho é desligado só aqui, no teste, para envelhecer os eventos)
    await db.sql('alter table domain_events disable trigger user');
    await db.sql("update domain_events set occurred_at = now() - interval '120 days'");
    await db.sql('alter table domain_events enable trigger user');
    const n = (await db.service('select public.event_retention(100) r'))[0].r;
    const left = (await db.sql('select id from domain_events')).map((x) => x.id);
    assert.ok(left.includes(evs[1].event_id), 'dead-letter preservada para reprocessamento');
    assert.ok(!left.includes(evs[0].event_id), 'entregue e antigo sai');
    assert.ok(n >= 1);
    // Reprocessar dead-letter: só plataforma, com auditoria.
    await assert.rejects(db.rpc(sindA, 'event_redeliver', { p_consumer: 'portaria.painel', p_event: evs[1].event_id }), /permissão|platform|Acesso/i);
    await db.rpc(owner, 'event_redeliver', { p_consumer: 'portaria.painel', p_event: evs[1].event_id });
    assert.equal((await pull(c.secret)).length, 1);
    // Painel e desligamento.
    const ov = await db.rpc(owner, 'platform_event_overview');
    assert.equal(ov.consumers[0].has_credential, true);
    await db.rpc(owner, 'platform_event_consumer_set', { p_key: 'portaria.painel', p_active: false, p_reason: 'Integração encerrada' });
    await assert.rejects(pull(c.secret), /não autorizado/);
    // Consumidor de A nunca recebe evento de B.
    assert.equal((await db.sql("select count(*)::int n from event_deliveries d join domain_events e on e.id = d.event_id where e.tenant_id = $1", [B]))[0].n, 0);
  } finally { await db.raw.close(); }
});

test('gateway v2: suspenso com módulo desligado, resultado desconhecido não derruba, inventário de câmera isolado', async () => {
  const { db, sindA, A, porA, asRecent, setModule } = await setup();
  try {
    await setModule(A, 'concierge', true);
    await setModule(A, 'access_control', true);
    const [{ r: gw }] = await asRecent(sindA, "select public.gateway_create($1, 'Agente Go', 'linux') r", [A]);
    const secret = 'c'.repeat(64);
    await db.service("select public.gateway_pair($1, $2, 'pp-gateway-go/1.0.0')", [gw.pair_code, sha(secret)]);
    const dev = uuid(), cam = uuid();
    const hb = () => db.service('select public.gateway_heartbeat($1, now(), $2::jsonb) r', [sha(secret), JSON.stringify([
      { id: dev, name: 'Portão (simulado)', device_type: 'access_point', driver: 'simulator', capabilities: ['pulse_open'], has_physical_sensor: true, state: 'online' },
      { id: cam, name: 'Câmera hall', device_type: 'camera', driver: 'onvif', vendor: 'Fabricante X', model: 'IPC-1', firmware: '1.2', capabilities: ['stream', 'pulse_open'], has_physical_sensor: true, state: 'online' },
      { id: uuid(), name: 'Fechadura real', device_type: 'access_point', driver: 'rtsp', state: 'online' },
    ])]).then((r) => r[0].r);
    assert.equal((await hb()).suspended, false);
    const inv = await db.rpc(porA, 'camera_inventory', { p_tenant: A });
    assert.deepEqual(inv.map((c) => [c.driver, c.homologation, c.capabilities.join(','), c.model]), [['onvif', 'candidate', 'stream', 'IPC-1']],
      'câmera real: candidata, só capacidade de vídeo; fechadura "real" não aceita');
    const [{ s: sensor }] = await db.sql('select has_physical_sensor s from gateway_devices where id = $1', [cam]);
    assert.equal(sensor, false, 'sensor físico declarado por dispositivo real é ignorado');
    await assert.rejects(asRecent(sindA, "select public.access_command_request($1, $2, 'pulse_open', 'Tentar abrir câmera') r", [A, cam]), /não homologado/);
    // Comando pelo síndico (administração) no simulado; depois o módulo é desligado: nada é entregue, pendente vence.
    const [{ r: cmd }] = await asRecent(sindA, "select public.access_command_request($1, $2, 'pulse_open', 'Teste do simulador') r", [A, dev]);
    await setModule(A, 'concierge', false);
    const sus = await hb();
    assert.deepEqual([sus.suspended, sus.commands.length], [true, 0]);
    assert.equal((await db.sql('select status from access_commands where id = $1', [cmd.id]))[0].status, 'expired');
    // Resultado para comando desconhecido: status (não exceção) e auditoria.
    const r = (await db.service("select public.gateway_command_result($1, $2, 1, $3, 'acknowledged') r", [sha(secret), uuid(), 'a'.repeat(32)]))[0].r;
    assert.equal(r, 'rejected_unknown');
    assert.equal((await db.sql("select count(*)::int n from audit_logs where action = 'access.command_rejected' and data->>'why' = 'unknown_command'"))[0].n, 1);
    await assert.rejects(db.rpc(porA, 'camera_inventory', { p_tenant: A }), /não contratado/, 'inventário some com o módulo desligado');
  } finally { await db.raw.close(); }
});
