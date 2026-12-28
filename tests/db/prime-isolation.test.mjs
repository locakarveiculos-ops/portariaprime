// V4: um módulo por vez, só no condomínio A. B (mesma numeração de unidades) e os outros quatro
// módulos seguem negados por perfil, por RPC direta e por condomínio; desligar revoga na sessão aberta.
// Também confere o expurgo prime_cleanup (retenção de 7 e 90 dias) em banco descartável.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './operations-fixture.mjs';

const KEYS = ['cctv', 'access_control', 'intercom', 'remote_operations', 'analytics_ai'];
const probes = (db) => ({
  cctv: (u, t) => db.rpc(u, 'prime_cameras', { p_tenant: t }),
  access_control: (u, t) => db.rpc(u, 'prime_board', { p_tenant: t, p_module: 'access_control' }),
  intercom: (u, t) => db.rpc(u, 'prime_call', { p_tenant: t, p_action: 'list', p_id: null, p_sdp: null }),
  remote_operations: (u, t) => db.rpc(u, 'prime_board', { p_tenant: t, p_module: 'remote_operations' }),
  analytics_ai: (u, t) => db.rpc(u, 'prime_analytics', { p_tenant: t }),
});
const counts = async (db) =>
  (
    await db.sql(`select (select count(*) from prime_calls)::int calls, (select count(*) from prime_tasks)::int tasks,
      (select count(*) from prime_operators)::int ops, (select count(*) from access_commands)::int cmds`)
  )[0];

test('V4 • um módulo por vez só em A: B, outros módulos e perfis negados; desligar revoga na hora', async () => {
  const s = await setup();
  const { db, A, B, sindA, sindB, porA, morA, setModule } = s;
  try {
    const p = probes(db);
    // Portaria (concierge) é contrato já existente; liga nos dois para isolar só o efeito do módulo V4.
    for (const t of [A, B]) await setModule(t, 'concierge', true);
    for (const k of KEYS) for (const [u, t] of [[sindA, A], [sindB, B], [porA, A]]) await assert.rejects(p[k](u, t), `${k} desligado`);
    for (const m of KEYS) {
      await setModule(A, m, true);
      await p[m](sindA, A);
      await assert.rejects(p[m](sindB, B), `${m}: B sem contrato`);
      await assert.rejects(p[m](sindB, A), `${m}: equipe de B não lê A`);
      if (m !== 'intercom') await assert.rejects(p[m](morA, A), `${m}: morador negado`);
      for (const other of KEYS.filter((k) => k !== m)) await assert.rejects(p[other](sindA, A), `${other} segue desligado`);
      const modsB = await db.rpc(sindB, 'tenant_modules', { p_tenant: B });
      assert.equal(modsB.find((x) => x.key === m).enabled, false, `${m}: B continua desligado`);
      await setModule(A, m, false);
      await assert.rejects(p[m](sindA, A), `${m}: revogado sem novo login`);
    }
    assert.deepEqual(await counts(db), { calls: 0, tasks: 0, ops: 0, cmds: 0 });
  } finally {
    await s.db.raw.close();
  }
});

test('V4 • prime_cleanup só pelo serviço, retenção de 7 dias (chamadas) e 90 dias (tarefas encerradas)', async () => {
  const s = await setup();
  const { db, A, uA, sindA, porA } = s;
  try {
    await assert.rejects(db.rpc(sindA, 'prime_cleanup'), /permission denied/);
    await db.service('select public.prime_cleanup()'); // sem dados e com os cinco módulos desligados
    const task = (state, days, expires = null) =>
      db.sql(
        `insert into prime_tasks(tenant_id,module_key,subject,priority,state,creator,request_id,created_at,changed_at,expires_at)
         values($1,'remote_operations','Teste de retenção','normal',$2,$3,gen_random_uuid(),now()-$4::float8*interval '1 day',now()-$4::float8*interval '1 day',$5) returning id`,
        [A, state, porA, days, expires],
      );
    const call = (state, ageDays, sdp) =>
      db.sql(
        `insert into prime_calls(tenant_id,unit_id,from_staff,caller,offer,state,created_at,expires_at)
         values($1,$2,true,$3,$4,$5,now()-$6::float8*interval '1 day',now()-$6::float8*interval '1 day'+interval '1 minute') returning id`,
        [A, uA, porA, sdp, state, ageDays],
      );
    const [[oldDone], [recentDone], [oldPending]] = [await task('completed', 91), await task('completed', 30), await task('pending', 91)];
    const [[oldCall], [recentCall], [ringing]] = [await call('ended', 8, null), await call('ended', 2, null), await call('ringing', 0.01, 'v=0')];
    await db.service('select public.prime_cleanup()');
    const ids = async (table) => (await db.sql(`select id from ${table}`)).map((r) => r.id);
    const tasks = await ids('prime_tasks'), calls = await ids('prime_calls');
    assert.ok(!tasks.includes(oldDone.id) && tasks.includes(recentDone.id) && tasks.includes(oldPending.id));
    assert.ok(!calls.includes(oldCall.id) && calls.includes(recentCall.id) && calls.includes(ringing.id));
    const [r] = await db.sql('select state, offer from prime_calls where id=$1', [ringing.id]);
    assert.deepEqual(r, { state: 'missed', offer: null }, 'chamada vencida perde a sinalização');
  } finally {
    await s.db.raw.close();
  }
});
