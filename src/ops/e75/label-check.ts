/**
 * Etiqueta conferida antes do envio (A3), em observação: mede nitidez, corte, reflexo e repetição provável no aparelho.
 * Funções puras (sem React, sem rede). Nada aqui barra a foto, muda a leitura oficial ou deduz destino pelo código.
 */
export interface Pixels { data: Uint8ClampedArray; width: number; height: number }
export type Issue = 'sem_nitidez' | 'cortada' | 'reflexo' | 'repetida';
export interface LabelMeasure { sharpness: number; glare: number; cut: number; issues: Issue[]; shape: string | null }

/** Limiares iniciais, calibrados com etiquetas sintéticas. A medição em campo decide se mudam. */
export const LIMITS = { sharpness: 120, glare: 3, cut: 60, repeatBits: 16, contrast: 30 };

const grayOf = ({ data, width, height }: Pixels) => { const g = new Uint8Array(width * height); for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8; return g; };
const histogram = (g: Uint8Array) => { const h = new Uint32Array(256); for (const v of g) h[v]++; return h; };
const quantile = (h: Uint32Array, total: number, q: number) => { let n = 0; for (let i = 0; i < h.length; i++) { n += h[i]; if (n >= total * q) return i; } return h.length - 1; };

/** Degrau mais forte entre pontos vizinhos, em relação ao contraste da imagem. Letra nítida muda em 1 ou 2 pontos; tremida, em muitos. */
function sharpnessOf(p: Pixels) {
  const g = grayOf(p), h = histogram(g), range = quantile(h, g.length, 0.99) - quantile(h, g.length, 0.01);
  if (range < LIMITS.contrast) return 0;
  const steps = new Uint32Array(256), { width: w, height: hgt } = p; let n = 0;
  for (let y = 0; y < hgt - 1; y++) for (let x = 0; x < w - 1; x++) { const i = y * w + x; steps[Math.max(Math.abs(g[i + 1] - g[i]), Math.abs(g[i + w] - g[i]))]++; n++; }
  // Só os degraus que importam (acima do ruído): o 90º por cento deles mostra a borda típica das letras.
  const noise = Math.max(6, Math.round(range * 0.04)); let edges = 0; for (let i = 0; i < noise; i++) steps[i] = 0; for (const v of steps) edges += v;
  if (edges < n * 0.002) return 0;
  return Math.min(1000, Math.round((quantile(steps, edges, 0.9) / range) * 1000));
}

/** Clarão: área estourada quando o papel em volta não está estourado. Papel todo branco não é reflexo. */
function glareOf(g: Uint8Array) {
  const h = histogram(g), mid = (quantile(h, g.length, 0.05) + quantile(h, g.length, 0.95)) / 2;
  let burnt = 0, paper = 0; for (let i = 250; i < 256; i++) burnt += h[i]; for (let i = Math.ceil(mid); i < 250; i++) paper += h[i];
  if (paper < g.length * 0.15 || burnt < g.length * 0.01) return 0;
  let n = 0, level = 249; for (let i = Math.ceil(mid); i < 250; i++) { n += h[i]; if (n >= paper / 2) { level = i; break; } }
  return level > 238 ? 0 : Math.round((burnt / g.length) * 100);
}

/** Corte: papel encostando na margem da foto com texto ou barras em cima dela. */
function cutOf(g: Uint8Array, w: number, h: number) {
  const hist = histogram(g), lo = quantile(hist, g.length, 0.05), hi = quantile(hist, g.length, 0.95), range = hi - lo;
  if (range < LIMITS.contrast) return 0;
  const strong = (x: number, y: number) => { const i = y * w + x; return Math.abs(g[i + 1] - g[i]) + Math.abs(g[i + w] - g[i]) > range * 0.3 ? 1 : 0; }, bright = (x: number, y: number) => (g[y * w + x] > lo + range * 0.6 ? 1 : 0);
  const area = (x0: number, x1: number, y0: number, y1: number) => { let ink = 0, paper = 0, n = 0; for (let y = y0; y < Math.min(y1, h - 1); y++) for (let x = x0; x < Math.min(x1, w - 1); x++) { ink += strong(x, y); paper += bright(x, y); n++; } return { ink: ink / (n || 1), paper: paper / (n || 1) }; };
  const inner = area(Math.round(w * 0.1), Math.round(w * 0.9), Math.round(h * 0.1), Math.round(h * 0.9)).ink, t = Math.max(3, Math.round(Math.min(w, h) * 0.02));
  if (inner < 0.01) return 0;
  const sides = [area(0, t, 0, h), area(w - t - 1, w - 1, 0, h), area(0, w, 0, t), area(0, w, h - t - 1, h - 1)];
  return Math.round(100 * Math.max(...sides.map((s) => (s.paper >= 0.35 ? Math.min(1, s.ink / inner) : 0))));
}

/** Desenho de claro e escuro em 16 × 16 (256 bits). Serve só para comparar fotos entre si; não reconstrói a etiqueta. */
export function shapeOf(p: Pixels): string | null {
  const g = grayOf(p), h = histogram(g), range = quantile(h, g.length, 0.99) - quantile(h, g.length, 0.01); if (range < LIMITS.contrast) return null;
  // Cada quadro é comparado com a média em volta dele: tremor pequeno e luz diferente mudam poucos bits.
  const w = p.width, hgt = p.height, sum = new Float64Array((w + 1) * (hgt + 1)); for (let y = 0; y < hgt; y++) { let row = 0; for (let x = 0; x < w; x++) { row += g[y * w + x]; sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + row; } }
  const mean = (cx: number, cy: number, k: number) => { const x0 = Math.max(0, Math.round(cx - (w / 16) * k)), x1 = Math.min(w, Math.round(cx + (w / 16) * k)), y0 = Math.max(0, Math.round(cy - (hgt / 16) * k)), y1 = Math.min(hgt, Math.round(cy + (hgt / 16) * k)); return (sum[y1 * (w + 1) + x1] - sum[y0 * (w + 1) + x1] - sum[y1 * (w + 1) + x0] + sum[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0)); };
  let out = '', nib = 0, k = 0;
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const cx = ((x + 0.5) * w) / 16, cy = ((y + 0.5) * hgt) / 16; nib = (nib << 1) | (mean(cx, cy, 1) > mean(cx, cy, 3) ? 1 : 0); if (++k % 4 === 0) { out += nib.toString(16); nib = 0; } }
  return out;
}
export function distance(a: string, b: string) { let n = 0; for (let i = 0; i < 64; i++) { let x = parseInt(a[i], 16) ^ parseInt(b[i], 16); while (x) { n += x & 1; x >>= 1; } } return n; }

/** small: a foto inteira reduzida (até 320 px). crop: recorte do meio no tamanho original, onde a falta de foco aparece. */
export function measureLabel(small: Pixels, crop: Pixels = small): LabelMeasure {
  const g = grayOf(small), sharpness = sharpnessOf(crop), glare = glareOf(g), cut = cutOf(g, small.width, small.height), issues: Issue[] = [];
  if (sharpness < LIMITS.sharpness) issues.push('sem_nitidez');
  if (cut >= LIMITS.cut) issues.push('cortada');
  if (glare >= LIMITS.glare) issues.push('reflexo');
  return { sharpness, glare, cut, issues, shape: shapeOf(small) };
}

export const normCode = (s?: string | null) => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '') || null;
export interface Seen { key: string; shape: string | null; code: string | null }
/** Foto anterior provavelmente do mesmo volume: código igual, ou imagem quase igual quando não há dois códigos para comparar. */
export function findRepeat(list: Seen[], x: Seen): Seen | null {
  return list.find((s) => s.key !== x.key && !!s.code && s.code === x.code) || list.find((s) => s.key !== x.key && !(s.code && x.code) && !!s.shape && !!x.shape && distance(s.shape, x.shape) <= LIMITS.repeatBits) || null;
}

/** Aparelho modesto: mede menos (imagem menor, sem procurar código por programa). */
export const modest = (nav: { hardwareConcurrency?: number; deviceMemory?: number } = globalThis.navigator as any) => (nav?.hardwareConcurrency ?? 4) <= 2 || (nav?.deviceMemory ?? 4) <= 2;

/**
 * Fila de conferência: uma foto por vez, só quando o aparelho está livre, fora do caminho da câmera e do envio.
 * Fila cheia ou erro deixa a foto sem medida: a captura nunca espera.
 */
export function createLabelQueue<T>({ analyze, onResult, idle = whenIdle, max = 40 }: { analyze: (key: string) => Promise<T>; onResult: (key: string, r: T | null) => void; idle?: () => Promise<void>; max?: number }) {
  const waiting: string[] = []; let busy = false, closed = false;
  const run = async () => {
    if (busy) return; busy = true;
    while (waiting.length && !closed) { const key = waiting.shift()!; let r: T | null = null; try { await idle(); r = closed ? null : await analyze(key); } catch { r = null; } if (!closed) onResult(key, r); }
    busy = false;
  };
  return { add(key: string) { if (closed) return; if (waiting.length >= max) onResult(waiting.shift()!, null); waiting.push(key); void run(); }, close() { closed = true; waiting.length = 0; } };
}
export const whenIdle = () => new Promise<void>((ok) => { const f = (globalThis as any).requestIdleCallback; if (f) f(() => ok(), { timeout: 1500 }); else setTimeout(ok, 80); });

/* Navegador ---------------------------------------------------------------------------------------------------------- */
const FORMATS = ['qr_code', 'data_matrix', 'pdf417', 'code_128', 'code_39', 'code_93', 'ean_13', 'itf', 'codabar'];
/** Leitor nativo quando o aparelho tem; senão, QR pelo jsQR que o aplicativo já usa. O código só serve para comparar fotos. */
export async function readCode(image: unknown, frame: () => Pixels, weak: boolean): Promise<string | null> {
  const BD = (globalThis as any).BarcodeDetector;
  if (BD) try {
    const known: string[] = (await BD.getSupportedFormats?.()) || [], formats = FORMATS.filter((f) => known.includes(f));
    if (formats.length) { const found: { rawValue?: string }[] = await new BD({ formats }).detect(image); return normCode(found.map((x) => x.rawValue || '').sort((a, b) => b.length - a.length || a.localeCompare(b))[0])?.slice(0, 400) || null; }
  } catch { /* sem leitor nativo utilizável: tenta o QR */ }
  if (weak) return null;
  const { decodeQrFrame } = await import('../../lib/qrScan');
  return normCode(decodeQrFrame(frame(), false))?.slice(0, 400) || null;
}
export interface Checked extends LabelMeasure { code: string | null; ms: number }
export async function checkPhoto(blob: Blob): Promise<Checked> {
  const t0 = performance.now(), weak = modest(), img = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const draw = (w: number, h: number, sx = 0, sy = 0, sw = img.width, sh = img.height): Pixels => { canvas.width = w; canvas.height = h; ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h); return ctx.getImageData(0, 0, w, h); };
    const fit = (max: number) => { const k = Math.min(1, max / Math.max(img.width, img.height)); return draw(Math.max(17, Math.round(img.width * k)), Math.max(17, Math.round(img.height * k))); };
    const side = weak ? 320 : 480, cw = Math.min(side, img.width), ch = Math.min(side, img.height), crop = draw(cw, ch, Math.round((img.width - cw) / 2), Math.round((img.height - ch) / 2), cw, ch), m = measureLabel(fit(weak ? 200 : 320), crop);
    return { ...m, code: await readCode(img, () => fit(640), weak), ms: Math.round(performance.now() - t0) };
  } finally { img.close?.(); }
}
