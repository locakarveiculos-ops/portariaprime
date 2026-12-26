import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setup } from './operations-fixture.mjs';
const uuid = () => crypto.randomUUID();
const sha = (s) => createHash('sha256').update(s).digest('hex');
const keys = ['cctv', 'access_control', 'intercom', 'remote_operations', 'analytics_ai'];
const sample = 'v=0\r\no=- 11111 1 IN IP4 127.0.0.1\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n';
async function scenario(fn) {
  const s = await setup();
  try {
    await fn(s);
  } finally {
    await s.db.raw.close();
  }
}

test('V4 • catálogo opt-in, sem acesso direto, nenhum efeito sobre encomendas', () =>
  scenario(async ({ db, sindA, A, B, morB, porA, setModule }) => {
    for (const [t, u] of [
      [A, sindA],
      [B, morB],
    ]) {
      const mods = await db.rpc(u, 'tenant_modules', { p_tenant: t });
      assert.equal(mods.filter((x) => keys.includes(x.key) && x.available && !x.enabled).length, 5);
      assert.ok(mods.find((x) => x.key === 'parcels').enabled);
      for (const table of ['prime_calls', 'prime_tasks', 'prime_operators'])
        await assert.rejects(db.as(u, 'select * from ' + table), /permission denied/);
    }
    await assert.rejects(
      db.rpc(porA, 'prime_board', { p_tenant: A, p_module: 'access_control' }),
      /não contratado/,
    );
    await assert.rejects(db.rpc(null, 'prime_desks'), /permission denied/);
    await assert.rejects(db.rpc(sindA, 'prime_cleanup'), /permission denied/);
    for (const m of keys) await setModule(A, m, true);
    await assert.rejects(db.rpc(sindA, 'prime_board', { p_tenant: A, p_module: 'parcels' }));
    await assert.rejects(db.rpc(morB, 'prime_cameras', { p_tenant: A }));
    assert.equal((await db.sql('select count(*)::int n from packages'))[0].n, 0);
  }));

test('V4 • autorização por outra pessoa, expiração, revogação, uso único e recuperação sem reativar', () =>
  scenario(async ({ db, sindA, porA, porB, morA, A, B, setModule }) => {
    const m = 'access_control';
    for (const t of [A, B]) await setModule(t, m, true);
    const task = (u, a, id, t = A) =>
      db.rpc(u, 'prime_task', { p_tenant: t, p_module: m, p_action: a, p_id: id, p_text: 'Hall de serviço' });
    const key = uuid(),
      id = await task(porA, 'create', key);
    assert.equal(await task(porA, 'create', key), id);
    await assert.rejects(task(porB, 'consume', id, B));
    await assert.rejects(task(morA, 'create', uuid()));
    await assert.rejects(task(porA, 'approve', id));
    await assert.rejects(task(porA, 'consume', id));
    await task(sindA, 'approve', id);
    await task(porA, 'consume', id);
    await assert.rejects(task(porA, 'consume', id));
    const self = await task(sindA, 'create', uuid());
    await assert.rejects(task(sindA, 'approve', self));
    await task(sindA, 'revoke', self);
    await assert.rejects(task(porA, 'consume', self));
    const late = await task(porA, 'create', uuid());
    await db.sql("update prime_tasks set expires_at=now()-interval '1 minute' where id=$1", [late]);
    await assert.rejects(task(sindA, 'approve', late));
    const off = await task(porA, 'create', uuid());
    await task(sindA, 'approve', off);
    await setModule(A, m, false);
    await setModule(A, m, true);
    await assert.rejects(task(porA, 'consume', off));
    const board = await db.rpc(sindA, 'prime_board', { p_tenant: A, p_module: m });
    assert.equal(board.items.find((x) => x.id === late).status, 'expired');
    assert.equal((await db.sql('select count(*)::int n from access_commands'))[0].n, 0);
  }));

test('V4 • escopo individual, fila com reserva exclusiva, troca de operador e dois condomínios', () =>
  scenario(async ({ db, A, B, sindA, porA, porB, sindB, setModule }) => {
    const m = 'remote_operations';
    for (const t of [A, B]) await setModule(t, m, true);
    const board = (u) => db.rpc(u, 'prime_board', { p_tenant: A, p_module: m });
    const task = (u, a, id) =>
      db.rpc(u, 'prime_task', { p_tenant: A, p_module: m, p_action: a, p_id: id, p_text: 'Atendimento no hall' });
    const [member] = (await board(sindA)).team;
    const grant = (u, on) => db.rpc(u, 'prime_operator_set', { p_tenant: A, p_member: member.id, p_enabled: on });
    await assert.rejects(board(porA));
    await assert.rejects(grant(porB, true));
    await assert.rejects(grant(sindB, true));
    await grant(sindA, true);
    assert.equal((await db.rpc(porA, 'prime_desks')).length, 1);
    const id = await task(porA, 'create', uuid());
    await task(porA, 'claim', id);
    await assert.rejects(task(sindA, 'claim', id));
    await assert.rejects(task(sindA, 'close', id));
    await grant(sindA, false);
    await assert.rejects(board(porA));
    assert.equal((await board(sindA)).items[0].status, 'pending');
    await task(sindA, 'claim', id);
    await task(sindA, 'close', id);
    await assert.rejects(task(sindA, 'claim', id));
    assert.equal((await db.rpc(sindB, 'prime_board', { p_tenant: B, p_module: m })).items.length, 0);
  }));

test('V4 • chamadas por unidade, concorrência, expiração, revogação, sem acesso ao SDP após encerrar', () =>
  scenario(async ({ db, A, B, uA, uB, porA, morA, morB, sindA, setModule }) => {
    for (const t of [A, B]) await setModule(t, 'intercom', true);
    const call = (u, a, id = null, sdp = null) =>
      db.rpc(u, 'prime_call', { p_tenant: A, p_action: a, p_id: id, p_sdp: sdp });
    await assert.rejects(call(morA, 'start', uB, sample));
    await assert.rejects(call(morA, 'start', uA, sample + 'm=video 9 RTP\r\n'));
    const c = await call(morA, 'start', uA, sample);
    await assert.rejects(call(morB, 'list'));
    assert.equal(await db.rpc(porA, 'prime_ringing', { p_tenant: A }), true);
    assert.equal(await db.rpc(morB, 'prime_ringing', { p_tenant: A }), false);
    assert.equal((await call(porA, 'list'))[0].offer, sample);
    await assert.rejects(call(morA, 'answer', c.id, sample));
    await call(porA, 'answer', c.id, sample);
    await assert.rejects(call(sindA, 'answer', c.id, sample));
    assert.equal((await call(sindA, 'list')).length, 0);
    assert.equal((await call(morA, 'list'))[0].answer, sample);
    await call(morA, 'end', c.id);
    const c2 = await call(porA, 'start', uA, sample);
    await call(morA, 'decline', c2.id);
    const c3 = await call(morA, 'start', uA, sample);
    await db.sql("update prime_calls set expires_at=now()-interval '1 minute' where id=$1", [c3.id]);
    await db.service('select public.prime_cleanup()');
    await assert.rejects(call(porA, 'answer', c3.id, sample));
    await call(morA, 'start', uA, sample);
    await setModule(A, 'intercom', false);
    await assert.rejects(call(porA, 'list'));
    assert.deepEqual(await db.sql('select id from prime_calls where offer is not null or answer is not null'), []);
  }));

test('V4 • vídeo exige gateway recente, stream homologado e firmware estável', () =>
  scenario(async ({ db, A, porA, porB, sindA, owner, setModule, asRecent }) => {
    const camera = uuid();
    const read = (u = porA) => db.rpc(u, 'prime_cameras', { p_tenant: A, p_device: camera });
    await setModule(A, 'cctv', true);
    await assert.rejects(read());
    await setModule(A, 'concierge', true);
    const [{ r: g }] = await asRecent(sindA, "select public.gateway_create($1,'Gateway local','linux') r", [A]);
    await db.service("select public.gateway_pair($1,$2,'go-test')", [g.pair_code, sha('x')]);
    await db.service('select public.gateway_heartbeat($1, now(), $2::jsonb)', [
      sha('x'),
      JSON.stringify([
        {
          id: camera,
          name: 'Teste',
          device_type: 'camera',
          driver: 'onvif',
          capabilities: ['stream'],
          vendor: 'Lab',
          model: 'X',
          firmware: '1',
          state: 'online',
        },
      ]),
    ]);
    await assert.rejects(read());
    const review = (user, state, firmware = '1') =>
      db.rpc(user, 'platform_prime_camera_review', {
        p_tenant: A,
        p_device: camera,
        p_model: 'X',
        p_firmware: firmware,
        p_state: state,
        p_evidence: 'LAB-TEST-001',
      });
    await assert.rejects(review(sindA, 'tested_lab'));
    await assert.rejects(review(owner, 'tested_field'));
    await assert.rejects(review(owner, 'tested_lab', '2'));
    await review(owner, 'tested_lab');
    await assert.rejects(read());
    await review(owner, 'tested_field');
    assert.equal((await read()).ready, true);
    await assert.rejects(read(porB));
    await db.sql("update gateway_devices set firmware='2' where id=$1", [camera]);
    await assert.rejects(read());
    await setModule(A, 'cctv', false);
    await assert.rejects(read());
  }));

test('V4 • inteligência agregada, sem exposição dos dados de outras unidades ou condomínios', () =>
  scenario(async ({ db, A, B, porA, sindA, sindB, morA, setModule }) => {
    const stats = (u, t = A) => db.rpc(u, 'prime_analytics', { p_tenant: t });
    await assert.rejects(stats(sindA));
    for (const t of [A, B]) await setModule(t, 'analytics_ai', true);
    for (const u of [porA, morA, sindB]) await assert.rejects(stats(u));
    await db.sql(
      `insert into domain_events(tenant_id,event_type,aggregate_type,aggregate_id,payload,dedupe_key,occurred_at)
    select $1,'parcel.received.v1','parcel',gen_random_uuid(),'{}','v4-'||i, now()-make_interval(days=>greatest(0,i-12)) from generate_series(1,19) i`,
      [A],
    );
    const a = await stats(sindA);
    assert.equal(a.days.length, 8);
    assert.equal(a.days[7].received, 12);
    assert.ok(a.alerts.peak);
    const b = await stats(sindB, B);
    assert.equal(b.days[7].received, 0);
    assert.equal(b.alerts.peak, false);
  }));
