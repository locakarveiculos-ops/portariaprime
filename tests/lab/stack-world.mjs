// Mundo de ensaio no Supabase REAL local (Auth, PostgREST, Storage e PostgreSQL 17). Só loopback; dados fictícios.
import { createClient } from '@supabase/supabase-js';
import assert from 'node:assert/strict';
import { assertLocalSupabase, fakeCnpj } from '../e2e/environment.mjs';

const URL_ = process.env.SUPABASE_URL, ANON = process.env.SUPABASE_ANON_KEY, SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
assertLocalSupabase(URL_); if (process.env.PP_E2E_ALLOW !== '1') throw new Error('Defina PP_E2E_ALLOW=1 para a stack descartável.');
const opts = { auth: { persistSession: false, autoRefreshToken: false } };
export const svc = createClient(URL_, SERVICE, opts), PASS = 'Senha-Ficticia-51!', uuid = () => crypto.randomUUID();
export const MODULES = ['visitors', 'concierge', 'incident', 'garage', 'cctv', 'access_control', 'intercom', 'remote_operations', 'analytics_ai', 'sites', 'setup_guide', 'occupancy', 'portaria_plus', 'notice_recovery', 'parcel_inventory', 'custody', 'patrol', 'unattended', 'booking', 'business', 'lodging', 'documents', 'maintenance', 'condo_finance', 'assembly', 'community', 'continuity', 'privacy_desk', 'integrations', 'biometrics',
  'batch_receipt', 'pickup_eta', 'label_check', 'pre_alert', 'shift_digest', 'my_day', 'capacity_forecast', 'arrival_guide', 'meeting_desk', 'event_planner', 'calendar_review', 'dock_queue', 'assisted_help', 'task_credential', 'rule_simulator', 'rules_assistant', 'site_survey', 'continuity_board', 'consumption_watch', 'rollout_results'];
const fail = (error, what) => { if (error) throw Object.assign(new Error(`${what}: ${error.message}`), { code: error.code }); };

export async function account(name, tag) {
  const email = `ops-${tag}-${uuid().slice(0, 8)}@lab.portariaprime.invalid`, { data, error } = await svc.auth.admin.createUser({ email, password: PASS, email_confirm: true, user_metadata: { full_name: name } }); fail(error, 'conta');
  const client = createClient(URL_, ANON, opts); let s;
  // Bancada ocupada: só o tempo esgotado do login é repetido; qualquer outro erro para o ensaio.
  for (let i = 0; i < 4; i++) { s = await client.auth.signInWithPassword({ email, password: PASS }); if (!s.error || !/timed out|timeout/i.test(s.error.message)) break; await new Promise((r) => setTimeout(r, 3000)); }
  fail(s.error, 'login');
  await svc.from('profiles').upsert({ id: data.user.id, full_name: name });
  const rpc = async (fn, args = {}) => { const r = await client.rpc(fn, args); fail(r.error, fn); return r.data; };
  return { id: data.user.id, email, name, client, rpc, token: s.data.session.access_token };
}
let owner;
export async function platform() { if (!owner) { owner = await account('Plataforma Laboratório', 'owner'); const { error } = await svc.from('platform_admins').insert({ user_id: owner.id, role: 'owner' }); fail(error, 'plataforma'); } return owner; }

/** Condomínio completo. modules: quais ficam ligados (padrão: todos). */
export async function condo({ name = 'Residencial Laboratório', modules = MODULES, units = [['A', '101'], ['A', '102'], ['B', '101']] } = {}) {
  const adm = await platform(), tag = uuid().slice(0, 6), sind = await account('Carla Síndica', 'sind'), por = await account('José Porteiro', 'por'), por2 = await account('Rita Porteira', 'por2'), mor = await account('João Morador', 'mor'), mor2 = await account('Luciana Moradora', 'mor2');
  const slug = `ops-${tag}`, r = await sind.rpc('provision_tenant', { p_request_id: uuid(), p_name: name, p_slug: slug, p_document: fakeCnpj(Math.floor(Math.random() * 1e8)), p_timezone: 'America/Sao_Paulo', p_plan_code: 'plano_100', p_cycle: 'monthly', p_contact_phone: null }), T = r.tenant_id;
  fail((await svc.from('tenant_settings').update({ resident_release_minutes: 0 }).eq('tenant_id', T)).error, 'espera');
  const ids = []; for (const [block, label] of units) { const u = await sind.client.from('units').insert({ tenant_id: T, block, label }).select('id').single(); fail(u.error, 'unidade'); ids.push(u.data.id); }
  const invite = async (who, role, unit) => { const i = await sind.rpc('create_invitation', { p_tenant: T, p_email: who.email, p_role: role, p_unit: unit, p_permissions: [] }); await who.rpc('accept_invitation', { p_token: i.token }); };
  await invite(por, 'porteiro', null); await invite(por2, 'porteiro', null); await invite(mor, 'morador', ids[0]); await invite(mor2, 'morador', ids[2] ?? ids[1]);
  // Pela regra do servidor, a base liga antes e desliga depois. Ao desligar uma base, os dependentes saem junto e voltam quando ela voltar.
  const held = new Map(), one = (m, on) => adm.rpc('platform_module_set', { p_tenant: T, p_module: m, p_enabled: on, p_reason: 'Ensaio local descartável' });
  const near = async (m, on) => { const [i] = (await adm.rpc('platform_module_plan', { p_tenant: T, p_modules: [m], p_enabled: on })).items; return (on ? i.missing : i.dependents).filter((x) => x.kind !== 'recomendada').map((x) => x.module); };
  const set = async (m, on) => { const deps = await near(m, on); for (const d of deps) await set(d, on); if (!on) held.set(m, deps); const r = await one(m, on); if (on) { for (const d of held.get(m) || []) await set(d, true); held.delete(m); } return r; };
  for (const m of modules) await set(m, true);
  const view = (who, area, args = {}) => who.rpc('ops_view', { p_tenant: T, p_area: area, p_args: args }), act = (who, area, action, data = {}, request = uuid()) => who.rpc('ops_do', { p_tenant: T, p_area: area, p_action: action, p_request: request, p_data: data });
  const w = { T, slug, sind, por, por2, mor, mor2, adm, u: { a101: ids[0], a102: ids[1], b101: ids[2] ?? ids[1] }, set, view, act };
  w.shelf = async () => { if (!w._shelf) { const { data: c } = await sind.client.from('concierge_locations').select('id').eq('tenant_id', T).limit(1).single(); const s = await sind.client.from('storage_locations').insert({ tenant_id: T, concierge_location_id: c.id, code: 'A1', capacity: 200 }).select('id').single(); fail(s.error, 'estante'); w._shelf = s.data.id; } return w._shelf; };
  w.receive = async (unit, by = por) => (await by.rpc('receive_and_store', { p_tenant: T, p_idempotency_key: uuid(), p_unit: unit, p_tracking: null, p_carrier: 'Correios', p_recipient: null, p_notes: null, p_storage_location: await w.shelf(), p_courier: 'Entregador Exemplo' })).id;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  w.file = async (pkg, kind, by = por) => { const path = `${T}/packages/${pkg}/${kind}-${uuid()}.png`, { error } = await by.client.storage.from('tenant-private').upload(path, png, { contentType: 'image/png' }); fail(error, 'arquivo'); return path; };
  w.deliver = async (pkg, { by = por, qr = null, request = uuid() } = {}) => by.rpc('deliver_package', { p_tenant: T, p_package: pkg, p_request: request, p_qr: qr, p_picked_up_by: 'João Morador', p_recipient_kind: 'morador', p_signature_path: await w.file(pkg, 'signature', by), p_item_photo_path: await w.file(pkg, 'handover', by), p_manual_reason: qr ? null : 'Morador sem celular, documento conferido' });
  return w;
}

/** Resultado de chamadas simultâneas: quantas venceram e por que as outras foram recusadas. */
export async function race(calls) { const r = await Promise.allSettled(calls.map((f) => f())); return { ok: r.filter((x) => x.status === 'fulfilled').map((x) => x.value), no: r.filter((x) => x.status === 'rejected').map((x) => x.reason.message) }; }
export { assert };
