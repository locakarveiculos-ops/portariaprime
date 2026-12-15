// Leitor do QR do morador (Portaria → Entregar encomenda): QR real (biblioteca qrcode, token no formato
// de app.random_token) desenhado num quadro de câmera 1280x720 sobre fundo escuro, como o celular do morador
// em tema escuro. Cobre QR normal, invertido (modo escuro forçado pelo navegador/sistema) e invertido com
// baixo contraste (tela com brilho baixo).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import QRCode from 'qrcode';
import { decodeQrFrame } from '../src/lib/qrScan.ts';

const W = 1280, H = 720;
const TOKEN = '3f9c2a7be41d4c0e9a5b6d7e8f901234' + 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

/** Quadro RGBA: entorno `around`, área do QR com fundo `bg` (inclui a quiet zone de 4 módulos) e módulos `fg`. */
function cameraFrame({ fg, bg, around, cell = 6 }) {
  const qr = QRCode.create(TOKEN, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size, quiet = 4, side = (n + quiet * 2) * cell;
  const ox = (W - side) >> 1, oy = (H - side) >> 1;
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = around; data[i * 4 + 3] = 255; }
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const r = Math.floor(y / cell) - quiet, c = Math.floor(x / cell) - quiet;
    const v = r >= 0 && c >= 0 && r < n && c < n && qr.modules.get(r, c) ? fg : bg;
    const i = ((oy + y) * W + ox + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = v;
  }
  return { data, width: W, height: H };
}

/** Simula o leitor: cada quadro novo da câmera (getImageData devolve cópia nova), alternando a polaridade. */
function scan(spec, frames = 4) {
  for (let f = 0; f < frames; f++) {
    const text = decodeQrFrame(cameraFrame(spec), f % 2 === 1, f >= 2);
    if (text) return { text, frame: f };
  }
  return null;
}

test('QR normal (escuro sobre branco) sobre tela escura: lê no primeiro quadro, como antes', () => {
  for (const cell of [4, 6, 9, 12]) {
    const r = scan({ fg: 15, bg: 255, around: 11, cell });
    assert.equal(r?.text, TOKEN, `cell ${cell}`);
    assert.equal(r.frame, 0, 'polaridade normal continua no quadro par, sem atraso');
  }
});

test('QR invertido (claro sobre escuro, modo escuro forçado) é lido', () => {
  for (const cell of [4, 6, 9, 12]) {
    for (const [fg, bg, around] of [[240, 16, 11], [255, 15, 30], [200, 60, 30], [200, 60, 60]]) {
      assert.equal(scan({ fg, bg, around, cell })?.text, TOKEN, `cell ${cell} fg ${fg} bg ${bg} entorno ${around}`);
    }
  }
});

test('QR invertido com baixo contraste (brilho baixo), entorno no mesmo tom do fundo do QR, é lido', () => {
  // Limite do binarizador do jsQR (vale também para QR normal): baixo contraste com entorno bem mais escuro
  // que o fundo do QR só lê em algumas distâncias — não coberto aqui.
  for (const cell of [4, 6, 9]) {
    for (const [fg, bg] of [[180, 90], [160, 110]]) {
      assert.equal(scan({ fg, bg, around: bg, cell })?.text, TOKEN, `cell ${cell} fg ${fg} bg ${bg}`);
    }
  }
});

test('QR de baixo contraste com entorno bem mais escuro: normal e invertido', () => {
  for (const cell of [4, 6, 9, 12]) {
    for (const [fg, bg] of [[160, 110], [110, 160]]) {
      assert.equal(scan({ fg, bg, around: 10, cell })?.text, TOKEN, `célula ${cell}, fundo ${bg}`);
    }
  }
});

test('quadro sem QR não decodifica nada em nenhuma polaridade', () => {
  for (const v of [0, 40, 255]) {
    for (const inverted of [false, true]) {
      const data = new Uint8ClampedArray(W * H * 4).fill(v);
      assert.equal(decodeQrFrame({ data, width: W, height: H }, inverted), null);
    }
  }
});

test('QrCodeScanner usa o decodificador com polaridade alternada', () => {
  const src = readFileSync(new URL('../src/components/QrCodeScanner.tsx', import.meta.url), 'utf8');
  assert.match(src, /frameRef\.current\+\+ % 4/);
  assert.match(src, /decodeQrFrame\(imageData, pass % 2 === 1, pass >= 2\)/);
  assert.doesNotMatch(src, /from 'jsqr'/, 'o componente não chama o jsQR direto (só via decodeQrFrame)');
});
