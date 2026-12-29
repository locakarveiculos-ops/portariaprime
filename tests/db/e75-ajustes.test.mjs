// Ajustes achados pelos 24 cenários e pelas revisões independentes.
import { world, item, denied, assert } from './ops-fixture.mjs';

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
