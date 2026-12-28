// Base da Entrega 51: dois condomínios com unidades de mesmo número, equipe com dois porteiros e módulos ligados só em A.
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { setup } from './operations-fixture.mjs';

export const uuid = () => crypto.randomUUID();
export const BASE = ['visitors', 'concierge', 'incident', 'garage', 'cctv', 'access_control', 'intercom', 'remote_operations', 'analytics_ai'];
export const NEW = ['sites', 'setup_guide', 'occupancy', 'portaria_plus', 'notice_recovery', 'parcel_inventory', 'custody', 'patrol', 'unattended', 'booking', 'business',
  'lodging', 'documents', 'maintenance', 'condo_finance', 'assembly', 'community', 'continuity', 'privacy_desk', 'integrations', 'biometrics'];

export async function world({ modules = [...BASE, ...NEW] } = {}) {
  const x = await setup();
  const { db, A, B, uA } = x;
  // PGlite tem uma única conexão: chamadas "ao mesmo tempo" são enfileiradas aqui. A disputa real entre conexões
  // é provada em PostgreSQL verdadeiro (tests/e2e/ops-concurrency.mjs).
  let queue = Promise.resolve();
  for (const k of ['as', 'service']) { const run = db[k].bind(db); db[k] = (...a) => { const p = queue.then(() => run(...a)); queue = p.catch(() => {}); return p; }; }
  db.rpc = (uid, fn, args = {}) => { const keys = Object.keys(args); return db.as(uid, `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`, keys.map((k) => args[k])).then((r) => r[0].r); };
  await db.sql("update subscriptions set trial_ends_at = '2030-01-01'");
  for (const m of modules) await x.setModule(A, m, true);
  const unit = async (T, block, label) => (await db.sql('insert into units (tenant_id, block, label) values ($1,$2,$3) returning id', [T, block, label]))[0].id;
  const member = async (T, role, email, u = null, perms = []) => {
    const id = await db.createUser(email, { name: email.split('@')[0] });
    await db.sql("insert into tenant_memberships (tenant_id, user_id, role, status, permissions) values ($1,$2,$3,'active',$4)", [T, id, role, perms]);
    if (u) await db.sql('insert into unit_memberships (tenant_id, unit_id, user_id) values ($1,$2,$3)', [T, u, id]);
    return id;
  };
  const uA2 = await unit(A, 'B', '101'), uA3 = await unit(A, 'A', '102');
  const porA2 = await member(A, 'porteiro', 'pa2@pm.invalid'), morA2 = await member(A, 'morador', 'ma2@pm.invalid', uA2);
  const view = (uid, area, args = {}, T = A) => db.rpc(uid, 'ops_view', { p_tenant: T, p_area: area, p_args: args });
  const act = (uid, area, action, data = {}, { T = A, request = uuid() } = {}) => db.rpc(uid, 'ops_do', { p_tenant: T, p_area: area, p_action: action, p_request: request, p_data: data });
  const recent = async (uid, area, action, data = {}, T = A) => (await x.asRecent(uid, 'select public.ops_do($1,$2,$3,$4,$5) r', [T, area, action, uuid(), data]))[0].r;
  const tick = () => db.service('select public.ops_tick() r').then((r) => r[0].r);
  const one = async (sql, p = []) => (await db.sql(sql, p))[0];
  return { ...x, uA2, uA3, porA2, morA2, unit, member, view, act, recent, tick, one };
}

/** Registra "PP-NN" no nome do teste: a evidência de execução fica rastreável por item. */
export const item = (ids, name, fn) => test(`${[].concat(ids).join(' ')} · ${name}`, { timeout: 120000 }, fn);
export const denied = (p, re = /permiss|Sem|Somente|contratado|restrit|desconhecida|vínculo/i) => assert.rejects(p, re);
export { assert };

/** Gateway de laboratório pareado pelo fluxo real. `field` avança a homologação só nesta base descartável. */
export async function gateway(w, { T = w.A, by = w.sindA, kind = 'linux' } = {}) {
  const { db, asRecent, owner } = w; const secret = createHash('sha256').update(uuid()).digest('hex'), hash = createHash('sha256').update(secret).digest('hex');
  const [{ r: g }] = await asRecent(by, 'select public.gateway_create($1,$2,$3) r', [T, `Gateway ${secret.slice(0, 4)}`, kind]); await db.service("select public.gateway_pair($1,$2,'pp-gateway/1.2.0')", [g.pair_code, hash]);
  const hb = (devices) => db.service('select public.gateway_heartbeat($1, now(), $2::jsonb) r', [hash, JSON.stringify(devices)]).then((r) => r[0].r);
  const sync = (data) => db.service('select public.gateway_sync($1, $2::jsonb) r', [hash, JSON.stringify(data)]).then((r) => r[0].r);
  const cam = (id, extra = {}) => ({ id, name: `Câmera ${id.slice(0, 4)}`, device_type: 'camera', driver: 'rtsp', capabilities: ['stream'], state: 'online', vendor: 'Lab', model: 'Sintético', firmware: '1.0', ...extra });
  const field = async (id, fn = 'video') => { for (const state of ['tested_lab', 'tested_field']) await asRecent(owner, fn === 'video' ? "select public.platform_prime_camera_review($1,$2,'Sintético','1.0',$3,'Ensaio local descartável')" : "select public.platform_device_function_review($1,$2,$4,$3,'laboratorio',1,'Ensaio local descartável')", fn === 'video' ? [T, id, state] : [T, id, state, fn]); };
  return { id: g.id, hash, secret, hb, sync, cam, field };
}
