// Aparência medida no navegador, para os ensaios de tela.
/** Contraste do texto, altura dos alvos e rolagem indevida dentro de um seletor. */
export const audit = (p, selector) => p.evaluate(async (sel) => {
  await Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))); // mede depois das transições de cor
  const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true }), rgb = (c) => { cv.clearRect(0, 0, 1, 1); cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); const d = cv.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }, mix = (a, b) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3]));
  const back = (e) => { const st = []; for (let x = e; x; x = x.parentElement) { const c = rgb(getComputedStyle(x).backgroundColor); if (c[3]) st.push(c); if (c[3] === 1) break; } return st.reverse().reduce((b, c) => mix(c, b), [255, 255, 255]); };
  const box = document.querySelector(sel), low = [], small = [];
  for (const e of box.querySelectorAll('*')) { const r = e.getBoundingClientRect(); if (!r.width || !r.height || e.closest('[aria-hidden=true]')) continue;
    if ([...e.childNodes].some((c) => c.nodeType === 3 && c.data.trim()) && !e.closest(':disabled')) { const b = back(e), f = mix(rgb(getComputedStyle(e).color), b), [x, y] = [lum(f), lum(b)].sort((a, c) => c - a); if ((x + 0.05) / (y + 0.05) < 4.5) low.push(`${e.textContent.trim().slice(0, 30)} ${((x + 0.05) / (y + 0.05)).toFixed(2)}`); }
    if (e.matches('button, summary, select, input:not([type=checkbox])') && r.height < 43.5) small.push(`${e.textContent.trim().slice(0, 30)} ${r.height}`); if (e.matches('input[type=checkbox]') && (e.closest('label') || e.parentElement).getBoundingClientRect().height < 43.5) small.push('caixa'); }
  return { low, small, side: document.documentElement.scrollWidth - innerWidth, inner: [...document.querySelectorAll('[role=dialog] *')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === 'auto').length };
}, selector);
