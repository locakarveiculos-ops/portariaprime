import jsQR from 'jsqr';

type Frame = { data: Uint8ClampedArray; width: number; height: number };

// Mede o contraste no centro da mira, sem misturar a borda preta do aparelho com o fundo do QR.
function centerRange({ data, width, height }: Frame) {
  let min = 255, max = 0;
  const half = Math.min(50, Math.floor(Math.min(width, height) / 4));
  const cx = Math.floor(width / 2), cy = Math.floor(height / 2);
  for (let y = cy - half; y < cy + half; y += 2) {
    for (let x = cx - half; x < cx + half; x += 2) {
      const i = (y * width + x) * 4;
      const v = (data[i] + 2 * data[i + 1] + data[i + 2]) >> 2;
      min = Math.min(min, v); max = Math.max(max, v);
    }
  }
  return { min, range: max - min };
}

/** Um jsQR por quadro. A inversão precisa acontecer antes da binarização para telas com brilho baixo.
 * Apenas a cópia descartável de getImageData é alterada; a prévia da câmera não muda. */
export function decodeQrFrame(frame: Frame, inverted: boolean, enhance = false): string | null {
  const { data, width, height } = frame;
  const { min, range } = enhance ? centerRange(frame) : { min: 0, range: 255 };
  const stretch = range > 15 && range < 100;
  if (inverted || stretch) {
    const lut = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) {
      const v = stretch ? (i - min) * 255 / range : i;
      lut[i] = inverted ? 255 - v : v;
    }
    for (let i = 0; i < data.length; i += 4) {
      data[i] = lut[data[i]];
      data[i + 1] = lut[data[i + 1]];
      data[i + 2] = lut[data[i + 2]];
    }
  }
  return jsQR(data, width, height, { inversionAttempts: 'dontInvert' })?.data || null;
}
