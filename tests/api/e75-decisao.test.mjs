// Entrega 75 · rota pública do link de carga (S6), leitura do CSV de medidores (X5) e contrato da página.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as pub from '../../api/public/[action].ts';

const token = 'ab12'.repeat(16), hash = createHash('sha256').update(token).digest('hex'), row = { ok: true, replayed: false, place: 'Residencial Teste', timezone: 'America/Sao_Paulo', dock: 'Doca 1', cargo: 'agendada', eta_at: null, est_start: null, can_update: true, pos: 3, driver: 'Outra Pessoa', items: ['fila'] };
let ipn = 0;
function boundary(t, reply = row) {
  const saved = { ...process.env }, original = globalThis.fetch, err = console.error, calls = [], logs = []; Object.assign(process.env, { SUPABASE_URL: 'https://sb.example', SUPABASE_SERVICE_ROLE_KEY: 'test-service' });
  globalThis.fetch = async (url, init) => { const u = new URL(String(url)); assert.equal(u.origin, 'https://sb.example'); calls.push({ url: String(url), body: JSON.parse(init.body) }); return typeof reply === 'function' ? reply() : Response.json(reply); }; console.error = (...a) => logs.push(a.join(' '));
  t.after(() => { globalThis.fetch = original; console.error = err; for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }); return { calls, logs };
}
const post = (body, { type = 'application/json', ip = `10.0.0.${++ipn}` } = {}) => pub.POST(new Request('https://app.example/api/public/dock-link', { method: 'POST', headers: { 'content-type': type, 'x-forwarded-for': ip }, body: typeof body === 'string' ? body : JSON.stringify(body) }));

test('S6 · a ficha vira hash antes do banco e a resposta só traz campos permitidos', async (t) => {
  const { calls, logs } = boundary(t), r = await post({ token, action: 'peek' }); assert.equal(r.status, 200); assert.match(r.headers.get('cache-control'), /no-store/); const d = await r.json(); assert.equal(d.dock, 'Doca 1'); for (const k of ['pos', 'driver', 'items']) assert.ok(!(k in d), `campo ${k} não pode sair`);
  assert.deepEqual(calls[0].body, { p_hash: hash, p_action: 'peek', p_data: {} }); assert.ok(!JSON.stringify(calls).includes(token)); assert.deepEqual(logs, []);
});
test('S6 · previsão leva a chave de repetição; corpo inválido, outra ação ou outro formato param antes do banco', async (t) => {
  const { calls } = boundary(t), eta = { token, action: 'eta', eta_at: '2027-01-05T12:30:00.000Z', request: 'pedido-000001' }; assert.equal((await post(eta)).status, 200); assert.deepEqual(calls[0].body.p_data, { request: 'pedido-000001', eta_at: eta.eta_at }); const n = calls.length;
  for (const [b, status, o] of [[{ token: 'x', action: 'peek' }, 400], [{ token, action: 'admitir' }, 400], [{ token, action: 'cargo', cargo: 'na_doca' }, 400], [{ ...eta, request: 'x' }, 400], [{ ...eta, eta_at: 'amanhã' }, 400], [{ ...eta, eta_at: '2027-01-05T12:30' }, 400], ['{', 400], ['null', 400], [{ token, action: 'peek', pad: 'x'.repeat(2000) }, 413], [{ token, action: 'peek' }, 415, { type: 'text/plain' }]]) assert.equal((await post(b, o)).status, status, JSON.stringify(b).slice(0, 80)); assert.equal(calls.length, n);
  assert.ok(!('GET' in pub), 'abrir a prévia do link não consome nem grava');
});
test('S6 · recusa por regra explica; falha interna não vaza detalhe nem ficha; excesso é contido', async (t) => {
  let reply = () => Response.json({ code: 'P0001', message: 'A chegada desta carga já foi registrada.' }, { status: 400 }); const { logs } = boundary(t, () => reply()); let r = await post({ token, action: 'peek' }); assert.equal(r.status, 409); assert.match((await r.json()).error, /já foi registrada/);
  reply = () => Response.json({ code: 'XX000', message: `segredo interno ${token}` }, { status: 500 }); r = await post({ token, action: 'peek' }); assert.equal(r.status, 503); assert.ok(!(await r.text()).includes('segredo')); assert.ok(!logs.join().includes(token) && !logs.join().includes('segredo'));
  reply = () => Response.json(row); let last; for (let i = 0; i < 40; i++) last = await post({ token: 'cd34'.repeat(16), action: 'peek' }); assert.equal(last.status, 429, 'limite por link'); for (let i = 0; i < 70; i++) last = await post({ token: createHash('sha256').update(String(i)).digest('hex'), action: 'peek' }, { ip: '10.9.9.9' }); assert.equal(last.status, 429, 'limite por origem');
});
test('S6 · a página não põe a ficha em endereço, armazenamento nem registro', () => {
  const s = readFileSync('src/pages/CargaPage.tsx', 'utf8'); assert.match(s, /location\.hash\.slice\(1\)/); assert.ok(!/localStorage|sessionStorage|console\.|indexedDB/.test(s)); assert.ok(!/\?[a-z]*=\$\{token/.test(s)); assert.match(s, /body: JSON\.stringify\(\{ token, action/);
});
test('X5 · CSV brasileiro: data, vírgula decimal, unidade, cabeçalho e campo vazio', async () => {
  const { build } = await import('esbuild'), { createRequire } = await import('node:module'); const { outputFiles } = await build({ bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty', '.webp': 'empty' }, define: { 'import.meta.env': '{}' }, external: ['react', 'react-dom', 'react/jsx-runtime', '@supabase/supabase-js', 'qrcode', 'lucide-react'], plugins: [{ name: 'sem-rede', setup(b) { b.onResolve({ filter: /\/supabase$/ }, (a) => ({ path: a.path, namespace: 'local' })); b.onLoad({ filter: /.*/, namespace: 'local' }, () => ({ contents: 'export const supabase = {}, configError = null, supabaseUrl = "";' })); } }], stdin: { resolveDir: process.cwd(), loader: 'ts', contents: "export { meterRows } from './src/ops/e75/decisao';" } });
  const store = { getItem: () => null, setItem() {}, removeItem() {} }; for (const [k, v] of Object.entries({ localStorage: store, sessionStorage: store, location: { hash: '', search: '', pathname: '/', href: 'http://local/', origin: 'http://local' }, document: { documentElement: { style: { setProperty() {}, removeProperty() {} }, dataset: {}, classList: { toggle() {}, add() {}, remove() {} }, setAttribute() {} }, addEventListener() {}, querySelector: () => null }, matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {} })) if (!(k in globalThis) || k.endsWith('Storage')) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); globalThis.window ??= globalThis;
  const m = { exports: {} }; new Function('require', 'module', 'exports', outputFiles[0].text)(createRequire(import.meta.url), m, m.exports); const { meterRows } = m.exports, tz = 'America/Sao_Paulo';
  assert.deepEqual(meterRows('Data e hora;Leitura;Unidade;Sequência\r\n28/12/2026 14:00;1.234,56;m³;17\n2026-12-28 15:00;1235.1;m3\n"28/12/2026 16:00";;m3;19', tz), [{ at: '2026-12-28T17:00:00.000Z', value: '1234.56', unit: 'm3', seq: '17' }, { at: '2026-12-28T18:00:00.000Z', value: '1235.1', unit: 'm3' }, { at: '2026-12-28T19:00:00.000Z', value: '', unit: 'm3', seq: '19' }]); assert.throws(() => meterRows('ontem;1;m3', tz), /Linha 1/); assert.deepEqual(meterRows('\n\n', tz), []);
});
