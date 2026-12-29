// Contrato entre as telas da entrega 51 e o banco: área, módulo, papel, ação, ajuda e conversões de data e dinheiro.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { build } from 'esbuild';
import { createRequire } from 'node:module';

// As telas são empacotadas em memória para inspecionar a descrição real (sem servidor, sem navegador).
const { outputFiles } = await build({ bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty', '.webp': 'empty', '.jpg': 'empty', '.mp4': 'empty' }, define: { 'import.meta.env': '{}' }, external: ['react', 'react-dom', 'react/jsx-runtime', '@supabase/supabase-js', 'qrcode', 'lucide-react', 'hls.js'],
  // Sem cliente de rede: estas verificações só leem a descrição das telas.
  plugins: [{ name: 'sem-rede', setup(b) { b.onResolve({ filter: /\/supabase$/ }, (a) => ({ path: a.path, namespace: 'local' })); b.onLoad({ filter: /.*/, namespace: 'local' }, () => ({ contents: 'export const supabase = {}, configError = null, supabaseUrl = "";' })); } }],
  stdin: { resolveDir: process.cwd(), loader: 'ts', contents: "export { AREAS } from './src/ops/index'; export { MENU, AREA_LINKS, NAV_GROUPS } from './src/ops/menu'; export { RELATED } from './src/ops/Related'; export { toInstant, toLocal, cents, encode } from './src/ops/kit'; export { NOTE_KINDS } from './src/ops/offline'; export { parseRows } from './src/ops/gestao'; export { OPS_CATALOG } from './src/demo/rpc-ops';" } });
const m = { exports: {} }; const store = { getItem: () => null, setItem() {}, removeItem() {} }; for (const [k, v] of Object.entries({ localStorage: store, sessionStorage: store, location: { hash: '', search: '', pathname: '/', href: 'http://local/', origin: 'http://local' }, document: { documentElement: { style: { setProperty() {}, removeProperty() {} }, dataset: {}, classList: { toggle() {}, add() {}, remove() {} }, setAttribute() {}, removeAttribute() {} }, addEventListener() {}, querySelector: () => null }, matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {}, history: { replaceState() {} } })) if (!(k in globalThis) || k.endsWith('Storage')) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); globalThis.window ??= globalThis; new Function('require', 'module', 'exports', outputFiles[0].text)(createRequire(import.meta.url), m, m.exports);
const { RELATED, AREAS, MENU, AREA_LINKS, NAV_GROUPS, toInstant, toLocal, cents, encode, NOTE_KINDS, parseRows, OPS_CATALOG } = m.exports;
const sql = readdirSync('supabase/migrations').filter((f) => /^202612(28|30)/.test(f)).map((f) => readFileSync(`supabase/migrations/${f}`, 'utf8')).join('\n');
const server = Object.fromEntries([...sql.matchAll(/insert into app\.ops_areas values (.+);/g)].flatMap((x) => [...x[1].matchAll(/\('([a-z_]+)', '([a-z_]+)', '(admin|staff|member)'/g)]).map((x) => [x[1], { module: x[2], audience: x[3] }]));
const body = (area) => sql.match(new RegExp(`create function app\\.${area}_do\\([\\s\\S]*?\\n(?:end )?\\$\\$;|create function app\\.${area}_do\\([^\\n]*\\$\\$;`))?.[0] || '';

test('PP-01 PP-05 · cada tela aponta para área, módulo e público que existem no banco', () => {
  assert.equal(new Set(AREAS.map((a) => a.key)).size, AREAS.length); assert.ok(AREAS.length >= 36);
  for (const a of AREAS) { const s = server[a.area]; assert.ok(s, `${a.key}: área ${a.area} não existe`); assert.equal(s.module, a.module, a.key); if (a.who.includes('morador')) assert.equal(s.audience, 'member', `${a.key}: morador sem permissão no banco`); if (a.who.includes('porteiro')) assert.notEqual(s.audience, 'admin', `${a.key}: porteiro sem permissão no banco`); }
  for (const s of Object.keys(server)) assert.ok(AREAS.some((a) => a.area === s) || s === 'setup', `área ${s} sem tela`);
});
test('PP-01 · o item de menu só aparece para quem tem ao menos uma área do módulo', () => {
  const want = {}; for (const a of AREAS) for (const w of a.who) (want[a.module] ??= new Set()).add(w[0]);
  assert.deepEqual(Object.fromEntries(Object.entries(MENU).map(([k, v]) => [k, [...v].sort().join('')]).sort()), Object.fromEntries(Object.entries(want).map(([k, v]) => [k, [...v].sort().join('')]).sort()));
});
test('PP-14 · atalhos das telas antigas levam a áreas reais, com o mesmo módulo, papel e nome', () => { for (const [k, [m, r, t]] of Object.entries(RELATED)) { const a = AREAS.find((x) => x.key === k); assert.ok(a, k); assert.equal(a.module, m); assert.equal(a.title, t); assert.deepEqual([...r].sort(), a.who.map((w) => w[0]).sort(), k); } });
test('PP-06 · todo recurso tem passo a passo, exemplo e treinamento', () => { for (const a of AREAS) { assert.ok(a.help.how.length >= 2 && a.help.example.length > 20 && a.help.train.length >= 1, a.key); assert.ok(a.info.length > 20, a.key); assert.ok(!/—/.test(JSON.stringify([a.title, a.info, a.help])), `${a.key}: travessão no texto`); } });
test('PP-05 · toda ação oferecida na tela é tratada pelo banco na área certa', () => {
  for (const a of AREAS) for (const l of a.lists || []) for (const x of [...(l.actions || []), ...(l.add || [])]) { const area = x.area || a.area, code = body(area); assert.ok(code, `sem código da área ${area}`); assert.ok(code.includes(`'${x.a}'`), `${a.key}/${l.k}: ação ${x.a} não existe em ${area}_do`); }
});
test('PP-43 · só entram na fila offline os tipos que o banco aceita; nada de abertura, pagamento, voto ou QR', () => { const kinds = NOTE_KINDS.map(([k]) => k); for (const k of kinds) assert.ok(body('contingency').includes(`'${k}'`)); assert.ok(!kinds.some((k) => /abr|pag|vot|qr|liber/.test(k))); });
test('PP-13 PP-37 · data e hora no fuso do condomínio, com virada do dia e horário de verão', () => {
  assert.equal(toInstant('2027-01-05T23:30', 'America/Sao_Paulo'), '2027-01-06T02:30:00.000Z'); assert.equal(toInstant('2027-01-05T23:30', 'America/Manaus'), '2027-01-06T03:30:00.000Z'); assert.equal(toLocal('2027-01-06T02:30:00Z', 'America/Sao_Paulo'), '2027-01-05T23:30'); assert.equal(toInstant('2026-07-01T12:00', 'America/New_York'), '2026-07-01T16:00:00.000Z'); assert.equal(toInstant('2026-12-01T12:00', 'America/New_York'), '2026-12-01T17:00:00.000Z'); assert.equal(toInstant('texto', 'America/Sao_Paulo'), '');
});
test('PP-39 PP-40 · dinheiro sempre em centavos exatos; linha incompleta é apontada', () => {
  assert.equal(cents('1.234,56'), 123456); assert.equal(cents('0,10'), 10); assert.equal(cents('19,99'), 1999); assert.ok(Number.isNaN(cents('abc'))); assert.deepEqual(encode([{ n: 'v', l: 'Valor', t: 'money' }], { v: '10,00' }, 'America/Sao_Paulo'), { v: 1000 }); assert.throws(() => encode([{ n: 'v', l: 'Valor', t: 'money' }], { v: 'x' }, 'America/Sao_Paulo'), /Valor inválido/); assert.throws(() => encode([{ n: 'v', l: 'Motivo', r: true }], {}, 'America/Sao_Paulo'), /Preencha: Motivo/);
  assert.deepEqual(parseRows(['A;101;B1;2027-01;2027-01-10;84,25'], ['block', 'unit', 'external_ref', 'competence', 'due_on', 'amount']), [{ block: 'A', unit: '101', external_ref: 'B1', competence: '2027-01', due_on: '2027-01-10', amount_cents: '8425' }]); assert.throws(() => parseRows(['A;101', 'x'], ['a', 'b'], { b: 'a unidade' }), /Linha 2: falta a unidade/);
});
test('PP-05 PP-37 · editar um registro começa com o que já está salvo: nenhum campo volta em branco e apaga dado', () => {
  const lost = []; let forms = 0; for (const s of AREAS) for (const l of s.lists || []) for (const a of l.actions || []) if ((l.add || []).some((x) => x.a === a.a)) { forms++; for (const f of a.f || []) if (f.t !== 'files' && f.d === undefined) lost.push(`${s.key}.${a.a}.${f.n}`); }
  assert.ok(forms >= 4, 'formulários de edição não encontrados'); assert.deepEqual(lost, []);
});
test('demonstração traz todos os módulos novos', () => { const keys = [...sql.matchAll(/^\s*\('([a-z_]+)', '[^']+', '[^']+', 'P[123]', (?:true|false), false, true, \d+\)/gm)].map((x) => x[1]); assert.ok(keys.length >= 21); assert.deepEqual(OPS_CATALOG.map((c) => c[0]).sort(), keys.sort()); });

test('menu por tarefa: catálogo leve igual ao índice das telas, sem ampliar público nem permissão', () => {
  const who = { admin: 'a', porteiro: 'p', morador: 'm' }, groups = NAV_GROUPS.map(([id]) => id);
  assert.deepEqual(AREA_LINKS.map((l) => l.key).sort(), AREAS.map((a) => a.key).sort());
  for (const a of AREAS) { const l = AREA_LINKS.find((x) => x.key === a.key); assert.deepEqual([l.module, l.title, l.perm, [...l.who].sort().join('')], [a.module, a.title, a.perm, a.who.map((r) => who[r]).sort().join('')], a.key); assert.ok(groups.includes(l.group), a.key); }
});
