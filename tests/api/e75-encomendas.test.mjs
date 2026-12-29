// Entrega 75 · A3: conferência da etiqueta no aparelho (funções puras, sem câmera, rede ou leitura paga).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLabelQueue, distance, findRepeat, measureLabel, modest, normCode, readCode, shapeOf } from '../../src/ops/e75/label-check.ts';

const W = 320, H = 240;
/** Etiqueta sintética: fundo escuro, papel claro com margem e linhas de "letras" que dependem da semente. */
function label({ seed = 1, margin = 24, paper = 225, w = W, h = H } = {}) {
  const g = new Float32Array(w * h).fill(70); let s = seed * 7919; const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647);
  for (let y = margin; y < h - margin; y++) for (let x = margin; x < w - margin; x++) g[y * w + x] = paper;
  const pad = margin ? 14 : 0; for (let y = margin + pad; y < h - margin - pad - 6; y += 14) for (let x = margin + pad; x < w - margin - pad - 4; ) { const run = 2 + Math.floor(rnd() * 5), gap = 2 + Math.floor(rnd() * (y % 28 ? 6 : 16)); for (let yy = y; yy < y + 8; yy++) for (let xx = x; xx < Math.min(x + run, w - margin - pad); xx++) g[yy * w + xx] = 30; x += run + gap; }
  return { g, w, h };
}
const blur = ({ g, w, h }, r) => { let a = g; for (let pass = 0; pass < 3; pass++) { const b = new Float32Array(a.length); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let t = 0, n = 0; for (let d = -r; d <= r; d++) { const xx = pass % 2 ? x : x + d, yy = pass % 2 ? y + d : y; if (xx >= 0 && xx < w && yy >= 0 && yy < h) { t += a[yy * w + xx]; n++; } } b[y * w + x] = t / n; } a = b; } return { g: a, w, h }; };
const shine = ({ g, w, h }, cx, cy, r) => { const b = Float32Array.from(g); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const d = Math.hypot(x - cx, y - cy) / r; if (d < 1.4) b[y * w + x] = Math.min(255, b[y * w + x] + 255 * Math.max(0, Math.min(1, (1.4 - d) / 0.4))); } return { g: b, w, h }; };
const shift = ({ g, w, h }, dx, k = 1) => { const b = new Float32Array(g.length); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) b[y * w + x] = Math.min(249, g[y * w + Math.max(0, Math.min(w - 1, x + dx))] * k); return { g: b, w, h }; };
const px = ({ g, w, h }) => { const data = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < g.length; i++) { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = g[i]; data[i * 4 + 3] = 255; } return { data, width: w, height: h }; };

test('A3 · etiqueta boa passa; tremida, cortada e com reflexo recebem o motivo certo', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const good = label({ seed }), ok = measureLabel(px(good)); assert.deepEqual(ok.issues, [], `boa ${seed}: ${JSON.stringify(ok)}`);
    assert.deepEqual(measureLabel(px(blur(good, 4))).issues, ['sem_nitidez'], `tremida ${seed}`);
    const cut = measureLabel(px(label({ seed, margin: 0 }))); assert.deepEqual(cut.issues, ['cortada'], `cortada ${seed}: ${JSON.stringify(cut)}`);
    const glare = measureLabel(px(shine(good, 160, 120, 40))); assert.ok(glare.issues.includes('reflexo') && glare.glare >= 3, `reflexo ${seed}: ${JSON.stringify(glare)}`);
  }
  assert.ok(measureLabel(px(label())).sharpness > 4 * measureLabel(px(blur(label(), 4))).sharpness, 'a medida separa bem os dois casos');
});
test('A3 · papel muito branco não vira reflexo; foto vazia não vira etiqueta nem repetição', () => {
  assert.equal(measureLabel(px(label({ paper: 255 }))).glare, 0); const flat = { g: new Float32Array(W * H).fill(255), w: W, h: H }, m = measureLabel(px(flat)); assert.deepEqual([m.sharpness, m.shape, m.issues], [0, null, ['sem_nitidez']]);
  assert.equal(findRepeat([{ key: 'a', shape: null, code: null }], { key: 'b', shape: null, code: null }), null, 'duas fotos vazias não são repetição');
});
test('A3 · a falta de foco aparece no recorte em tamanho original, mesmo quando a foto reduzida parece boa', () => { const small = px(label()), crop = px(blur(label({ w: 480, h: 480 }), 4)); assert.deepEqual(measureLabel(small, crop).issues, ['sem_nitidez']); assert.deepEqual(measureLabel(small, px(label({ w: 480, h: 480 }))).issues, []); });
test('A3 · repetição: a mesma etiqueta com pequeno desvio e luz diferente casa; etiquetas diferentes não; códigos diferentes vencem a imagem', () => {
  const a = shapeOf(px(label({ seed: 9 }))), again = shapeOf(px(shift(label({ seed: 9 }), 1, 1.05))), others = [1, 2, 3, 4, 5, 6, 7, 8].map((seed) => shapeOf(px(label({ seed })))); assert.match(a, /^[0-9a-f]{64}$/); assert.ok(distance(a, again) <= 16, `mesma: ${distance(a, again)}`); for (const o of others) assert.ok(distance(a, o) > 16, `diferente: ${distance(a, o)}`); assert.equal(distance(a, a), 0);
  const list = [{ key: '1', shape: a, code: 'AB12345678' }, { key: '2', shape: others[0], code: null }]; assert.equal(findRepeat(list, { key: '3', shape: others[4], code: 'AB12345678' }).key, '1'); assert.equal(findRepeat(list, { key: '3', shape: again, code: 'AB12345679' }), null, 'rastreio parecido é outro volume'); assert.equal(findRepeat(list, { key: '3', shape: again, code: null }).key, '1'); assert.equal(findRepeat(list, list[0]), null, 'não casa consigo');
  assert.equal(normCode(' ab-12.3 '), 'AB123'); assert.equal(normCode(' - '), null);
});
test('A3 · fila: uma foto por vez, erro e excesso ficam sem medida, fechar interrompe e quem captura nunca espera', async () => {
  let now = 0, top = 0; const out = [], gate = []; const q = createLabelQueue({ idle: async () => {}, max: 3, onResult: (k, r) => out.push([k, r]), analyze: async (k) => { now++; top = Math.max(top, now); await new Promise((r) => gate.push(r)); now--; if (k === 'b') throw new Error('imagem ruim'); return k.toUpperCase(); } });
  const t0 = performance.now(); for (const k of 'abcdef') q.add(k); assert.ok(performance.now() - t0 < 50); const step = async () => { await new Promise((r) => setTimeout(r, 5)); gate.shift()?.(); }; for (let i = 0; i < 8; i++) await step(); await new Promise((r) => setTimeout(r, 5));
  assert.equal(top, 1); assert.equal(out.length, 6, 'toda foto tem um desfecho'); assert.deepEqual(out.filter(([, r]) => r === null).map(([k]) => k).sort(), ['b', 'c'].sort()); q.add('z'); q.close(); await step(); assert.equal(out.length, 6);
});
test('A3 · leitor nativo só quando o aparelho confirma suporte; aparelho modesto não procura código por programa', async () => {
  const frame = () => px(label()); delete globalThis.BarcodeDetector; let frames = 0; assert.equal(await readCode(null, () => { frames++; return frame(); }, true), null); assert.equal(frames, 0); assert.equal(await readCode(null, () => { frames++; return frame(); }, false), null); assert.equal(frames, 1, 'sem leitor nativo cai no jsQR já instalado');
  globalThis.BarcodeDetector = class { static async getSupportedFormats() { return ['code_128', 'aztec']; } constructor(o) { assert.deepEqual(o.formats, ['code_128']); } async detect() { return [{ rawValue: '123' }, { rawValue: 'br 555-444' }]; } }; assert.equal(await readCode({}, frame, true), 'BR555444'); globalThis.BarcodeDetector = class { static async getSupportedFormats() { return []; } }; assert.equal(await readCode({}, frame, true), null); globalThis.BarcodeDetector = class { static async getSupportedFormats() { throw new Error('x'); } }; assert.equal(await readCode({}, frame, true), null); delete globalThis.BarcodeDetector;
  assert.equal(modest({ hardwareConcurrency: 2 }), true); assert.equal(modest({ hardwareConcurrency: 8, deviceMemory: 2 }), true); assert.equal(modest({ hardwareConcurrency: 8, deviceMemory: 8 }), false); assert.equal(modest({}), false);
});
test('A3 · custo baixo: medir foto reduzida e recorte fica muito abaixo de um quadro de espera perceptível', () => { const a = px(label()), b = px(label({ w: 480, h: 480 })); measureLabel(a, b); const t0 = performance.now(); for (let i = 0; i < 20; i++) measureLabel(a, b); const ms = (performance.now() - t0) / 20; assert.ok(ms < 60, `${ms.toFixed(1)} ms`); });
