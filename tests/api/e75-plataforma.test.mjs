// Entrega 75 · E4, X3 e X6: revisão gravada no build, textos de versão, arquivos baixados e destinos dos 18 percursos.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { buildRevision } from '../../scripts/build-revision.mjs';

const { outputFiles } = await build({ bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty', '.webp': 'empty', '.jpg': 'empty', '.mp4': 'empty' }, define: { 'import.meta.env': '{}' }, external: ['react', 'react-dom', 'react/jsx-runtime', '@supabase/supabase-js', 'qrcode', 'lucide-react', 'hls.js'],
  plugins: [{ name: 'sem-rede', setup(b) { b.onResolve({ filter: /\/supabase$/ }, (a) => ({ path: a.path, namespace: 'local' })); b.onLoad({ filter: /.*/, namespace: 'local' }, () => ({ contents: 'export const supabase = {}, configError = null, supabaseUrl = "";' })); } }],
  stdin: { resolveDir: process.cwd(), loader: 'ts', contents: "export { AREAS } from './src/ops/index'; export { SEGMENTS, tourHref } from './src/ops/e75/percursos'; export { versions, database, BUILD } from './src/ops/e75/build'; export { releaseCsv } from './src/ops/e75/conferencia'; export { surveyCsv } from './src/ops/e75/laudo'; export { resultCsv } from './src/ops/e75/resultado'; export { signalText } from './src/ops/e75/painel'; export { tools } from './src/ops/kit'; export { OPS_CATALOG } from './src/demo/rpc-ops';" } });
const m = { exports: {} }, store = { getItem: () => null, setItem() {}, removeItem() {} };
for (const [k, v] of Object.entries({ localStorage: store, sessionStorage: store, location: { hash: '', search: '', pathname: '/', href: 'http://local/', origin: 'http://local' }, document: { documentElement: { style: { setProperty() {}, removeProperty() {} }, dataset: {}, classList: { toggle() {}, add() {}, remove() {} }, setAttribute() {}, removeAttribute() {} }, addEventListener() {}, querySelector: () => null }, matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {}, history: { replaceState() {} } })) if (!(k in globalThis) || k.endsWith('Storage')) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
globalThis.window ??= globalThis; new Function('require', 'module', 'exports', outputFiles[0].text)(createRequire(import.meta.url), m, m.exports);
const { AREAS, SEGMENTS, tourHref, versions, database, BUILD, releaseCsv, surveyCsv, resultCsv, signalText, tools, OPS_CATALOG } = m.exports, x = tools('America/Sao_Paulo');

test('E4 · a revisão vem da Vercel ou do Git; sem nenhum dos dois o build segue e o valor é nulo', () => {
  const sha = 'ABCDEF0123456789abcdef0123456789abcdef01', none = () => { throw new Error('sem git'); };
  assert.deepEqual(buildRevision(process.cwd(), { VERCEL_GIT_COMMIT_SHA: sha, VERCEL_ENV: 'production' }, none).origin, 'publicada'); assert.equal(buildRevision(process.cwd(), { VERCEL_GIT_COMMIT_SHA: sha, VERCEL_ENV: 'preview' }, none).origin, 'previa');
  const git = (dirty) => (a) => (a[0] === 'rev-parse' ? '8398964ba791' : dirty ? ' M x' : ''); assert.deepEqual([buildRevision(process.cwd(), {}, git(true)).dirty, buildRevision(process.cwd(), {}, git(false)).dirty], [true, false]); assert.match(buildRevision(process.cwd(), {}, none).database, /^\d{14}$/);
  const dir = mkdtempSync(join(tmpdir(), 'pp-sem-git-')); try { assert.deepEqual(buildRevision(dir, {}), { revision: null, origin: 'desconhecida', dirty: false, database: null }, 'pasta sem Git e sem migrations'); assert.deepEqual(buildRevision(dir, { VERCEL_GIT_COMMIT_SHA: 'segredo-no-lugar-errado' }).revision, null); } finally { rmSync(dir, { recursive: true, force: true }); }
  const secret = JSON.stringify(buildRevision(process.cwd(), { VERCEL_GIT_COMMIT_SHA: sha, SUPABASE_SERVICE_ROLE_KEY: 'chave-secreta', VERCEL_GIT_COMMIT_AUTHOR_NAME: 'Pessoa' }, none)); assert.doesNotMatch(secret, /chave-secreta|Pessoa/); assert.match(readFileSync('vite.config.ts', 'utf8'), /__PP_BUILD__: JSON\.stringify\(buildRevision\(__dirname\)\)/);
});
test('E4 · versão local e publicada não se confundem; banco atrás, igual, à frente ou desconhecido', () => {
  const b = (o) => ({ revision: '8398964ba791', origin: 'local', dirty: false, database: '20261230000600', ...o });
  assert.deepEqual(versions(b({})), { local: '8398964ba791', published: 'Desconhecida' }); assert.match(versions(b({ dirty: true })).local, /alterações não registradas/); assert.equal(versions(b({ origin: 'publicada' })).published, '8398964ba791'); assert.deepEqual(versions(b({ revision: null, origin: 'desconhecida' })), { local: 'Desconhecida', published: 'Desconhecida' }); assert.equal(versions(b({ origin: 'previa' })).published, 'Desconhecida');
  assert.equal(database(b({}), { known: false, version: null }).text, 'Desconhecida'); assert.equal(database(b({}), null).text, 'Desconhecida'); assert.match(database(b({}), { known: true, version: '20261229000200' }).text, /não ative recurso novo/); assert.equal(database(b({}), { known: true, version: '20261230000600' }).tone, 'success'); assert.match(database(b({}), { known: true, version: '20270101000000' }).text, /mais nova/); assert.equal(BUILD.origin, 'desconhecida', 'sem define, nada é inventado');
});
test('E4 X3 X6 · arquivos baixados: comercial sem coluna interna, sintético identificado, dado ausente escrito e célula neutralizada', () => {
  const com = releaseCsv({ level: 'comercial', db: { known: false }, modules: [{ name: '=cmd()', contracted: true, configured: true, homologated: 'desconhecido', active: true, test: null, needs: [], owner: 'Portaria', manual: 'Livro.' }] }, x); assert.doesNotMatch(com, /Pausada|sem acesso|Retorno/); assert.match(com, /"'=cmd\(\)"/); assert.match(com, /Desconhecido: nenhum ensaio/); assert.match(com, /"Versão publicada";"Desconhecida"/);
  const words = { fns: { ao_vivo: 'Ao vivo' }, kinds: { camera: 'Câmera' } }, doc = (kind) => surveyCsv({ kind, number: 1, words, doc: { items: [{ number: 1, label: 'Hall', kind: 'camera', vendor: 'M', model: 'X', firmware: '1', rows: [{ fn: 'ao_vivo', channel: 1, status: 'ok', origin: 'sintetico' }] }] } }); assert.match(doc('comercial'), /"Equipamento 1".*"Ensaio sintético"/); assert.doesNotMatch(doc('comercial'), /Hall/); assert.match(doc('tecnico'), /Hall/);
  assert.match(resultCsv({ month: '2026-10', partial: false, export: [{ group: 'custo', item: 'por mil', value: null, unit: 'BRL', sample: 0, state: 'desconhecido' }, { group: 'antes e depois', item: 'espera', value: -60, unit: '%', sample: 30, state: 'comparavel' }] }), /"sem dado".*"desconhecido"[\s\S]*"-60"/);
  assert.equal(signalText({ key: 'imagem', state: 'incerto', value: null, at: '2026-12-01T12:00:00Z' }, x), 'Último sinal em 01/12/2026, 09:00'); assert.equal(signalText({ key: 'fila', state: 'incerto', value: null, at: null }, x), 'Sem informação');
});
test('X6 · seis segmentos, três percursos cada, um por papel: todo destino existe e o papel pode abrir', () => {
  assert.deepEqual(SEGMENTS.map((s) => s.key), ['residencial_vertical', 'casas_loteamentos', 'comercial', 'uso_misto', 'temporada', 'industrial_logistico']); assert.equal(SEGMENTS.flatMap((s) => s.tours).length, 18); const demo = new Set([...OPS_CATALOG.map((c) => c[0]), 'visitors', 'concierge', 'incident', 'garage', 'cctv', 'access_control', 'intercom', 'remote_operations', 'analytics_ai']);
  const app = readFileSync('src/App.tsx', 'utf8'), seen = new Set();
  for (const s of SEGMENTS) { assert.deepEqual(s.tours.map((t) => t.role), ['admin', 'porteiro', 'morador'], s.key); for (const t of s.tours) { assert.ok(t.steps.length >= 3 && t.title && t.who); seen.add(t.steps.map((q) => q.to).join()); for (const q of t.steps) {
    const key = /^areas\?a=(.+)$/.exec(q.to)?.[1]; if (key) { const a = AREAS.find((y) => y.key === key); assert.ok(a, `${s.key}: ${key} não existe`); assert.ok(a.who.includes(t.role), `${key} fechada para ${t.role}`); assert.ok(demo.has(a.module), `${a.module} fora da demonstração`); } else assert.ok(t.role === 'morador' ? new RegExp(`\\b${q.to}: <R`).test(app) : app.includes(`route.area === '${q.to}'`), q.to);
    assert.match(tourHref(q, t.role), new RegExp(`^/c/demonstracao/.+[?&]perfil=${t.role}$`)); assert.doesNotMatch(JSON.stringify(q), /—|garant|econom|R\$/); } } }
  assert.ok(seen.size >= 16, 'percursos realmente diferentes');
});
