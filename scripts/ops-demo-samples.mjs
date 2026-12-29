/**
 * Gera src/demo/ops-samples.json: respostas reais de ops_view num banco descartável em memória (PGlite), com o cenário
 * fictício de tests/lab/ops-seed.mjs. A demonstração nunca consulta serviço; só mostra estas amostras com a data ajustada.
 * Uso: node scripts/ops-demo-samples.mjs
 */
import { writeFileSync } from 'node:fs';
import { gateway, parcels, uuid, world } from '../tests/db/ops-fixture.mjs';
import { seedOps } from '../tests/lab/ops-seed.mjs';
import { seed75 } from '../tests/lab/e75/index.mjs';

const w = await world(), { db, A } = w;
const people = { sind: ['sindA', 'Carla Mendes', '00000000-0000-4000-8000-000000000010'], por: ['porA', 'José Santos', '00000000-0000-4000-8000-000000000011'], por2: ['porA2', 'Rita Nunes', null], mor: ['morA', 'João Silva', '00000000-0000-4000-8000-000000000020'], mor2: ['morA2', 'Luciana Prado', null] };
for (const [k, n] of Object.values(people)) await db.sql('insert into profiles (id, full_name) values ($1,$2) on conflict (id) do update set full_name = excluded.full_name', [w[k], n]);
await db.sql("update tenants set name = 'Residencial Demonstração' where id = $1", [A]);
const id = (k) => w[people[k][0]], act = (who, area, action, data) => w.act(id(who), area, action, data), recent = (who, area, action, data) => w.recent(id(who), area, action, data);
const g = await gateway(w), cams = [];
const camera = async (name) => { const d = uuid(); cams.push(g.cam(d, { name })); await g.hb(cams); await g.field(d); await g.sync({ telemetry: [{ id: d, archive: [[20, 9], [8.5, 0.2]].map(([a, b]) => ({ from: new Date(Date.now() - a * 3600e3).toISOString(), until: new Date(Date.now() - b * 3600e3).toISOString() })), rtsp_ok: true, decoded_at: new Date().toISOString(), bitrate_kbps: 1400, latency_ms: 180, power: 'rede', battery_pct: 96, storage_pct: 41, sampled_at: new Date().toISOString() }] }); return d; };
const ctx = { act, recent, view: (who, area, args) => w.view(id(who), area, args), u: { a101: w.uA, a102: w.uA3, b101: w.uA2 }, p: Object.fromEntries(Object.keys(people).map((k) => [k, id(k)])), emails: { mor: 'ma@pm.invalid', mor2: 'ma2@pm.invalid' }, parcels: await parcels(w), camera, db };
const { failed, out: done } = await seedOps(ctx); ctx.done = done;
await seed75(ctx, async (name, fn) => { try { ctx.done[name] = await fn(); } catch (e) { failed.push(`${name}: ${e.message}`); } });
if (failed.length) { console.error(failed.join('\n')); if (process.argv[2] !== '--parcial') process.exit(1); }
await w.tick();

const areas = (await db.sql('select area, audience from app.ops_areas order by area')), views = {};
for (const { area } of areas) for (const [role, who] of [['admin', 'sind'], ['porteiro', 'por'], ['morador', 'mor']]) {
  try { (views[area] ??= {})[role] = await w.view(id(who), area); } catch (e) { views[area][role] = e.message; }
}
const sites = {}; for (const [k, u] of [['a101', w.uA], ['a102', w.uA3], ['b101', w.uA2]]) sites[k] = await w.view(id('por'), 'sites', { unit_id: u });
const diagnostics = await db.rpc(w.sindA, 'module_diagnostics', { p_tenant: A }), access = await db.rpc(w.sindA, 'tenant_access_view', { p_tenant: A }), release = await db.rpc(w.sindA, 'release_check', { p_tenant: A });
let text = JSON.stringify({ at: new Date().toISOString(), views, sites, diagnostics, access, release });
// Os ids de unidade e de pessoa passam a ser os da demonstração; os demais são aleatórios e valem só aqui.
for (const [from, to] of [[A, '00000000-0000-4000-8000-000000000001'], [w.uA, '00000000-0000-4000-8000-000000000001'], [w.uA3, '00000000-0000-4000-8000-000000000002'], [w.uA2, '00000000-0000-4000-8000-000000000005'], ...Object.values(people).filter((x) => x[2]).map(([k, , t]) => [w[k], t])]) text = text.split(from).join(to);
if (/pm\.invalid|pp\.invalid/.test(text)) console.warn('Aviso: e-mail de laboratório na amostra.');
writeFileSync(process.env.OPS_SAMPLES_OUT || new URL('../src/demo/ops-samples.json', import.meta.url), text + '\n');       // OPS_SAMPLES_OUT: ensaio sem tocar no arquivo do app
console.log(`${Object.keys(views).length} áreas, ${Math.round(text.length / 1024)} KiB`);
process.exit(0);
