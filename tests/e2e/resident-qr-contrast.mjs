// QR do morador: mede a cor efetiva da tela como o leitor da portaria vê (sem nova aba, sem serviços externos).
// Cenários: tema claro/escuro, modo escuro forçado do Android e comunicado chegando com o QR aberto.
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
const app = process.env.APP || 'http://127.0.0.1:3027';
const only = process.env.CASE;

async function measure(page) {
  const box = await page.locator('[data-qr] svg').boundingBox();
  const shot = await page.screenshot({ clip: box });
  return page.evaluate(async (b64) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let dark = 255, light = 0;
    for (let i = 0; i < d.length; i += 4) { const y = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; dark = Math.min(dark, y); light = Math.max(light, y); }
    return { dark: Math.round(dark), light: Math.round(light) };
  }, shot.toString('base64'));
}

async function openQr(browser, { scheme = 'light', announce = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', colorScheme: scheme });
  await ctx.route('**/*', r => new URL(r.request().url()).origin === app ? r.continue() : r.abort());
  const page = await ctx.newPage();
  await page.clock.install();
  await page.goto(`${app}/c/demonstracao/inicio?perfil=morador`);
  const later = page.getByRole('button', { name: 'Ver depois' });
  if (await later.isVisible({ timeout: 3000 }).catch(() => false)) await later.click();
  await page.getByRole('button', { name: /QR/ }).first().click();
  await page.locator('[data-qr] svg').waitFor();
  if (announce) {
    // Comunicado novo chega com o QR já aberto (consulta periódica de 30 s).
    await page.evaluate(async () => {
      const { store, IDS } = await import('/src/demo/store.ts');
      store.s.notifications.unshift({ id: crypto.randomUUID(), user_id: IDS.MORADOR, kind: 'announcement', title: 'Aviso novo', body: 'Teste', package_id: null, read_at: null, created_at: new Date().toISOString() });
      store.changed('notifications');
    });
    await page.clock.fastForward(31000);
    await page.waitForTimeout(500);
  }
  return { ctx, page };
}

const results = {};
const browser = await chromium.launch({ channel: 'msedge' });
try {
  for (const scheme of ['light', 'dark']) {
    if (only && only !== scheme) continue;
    const { ctx, page } = await openQr(browser, { scheme });
    results[scheme] = await measure(page); await ctx.close();
  }
  if (!only || only === 'announce') {
    const { ctx, page } = await openQr(browser, { announce: true });
    // Comunicado não pode cobrir nem escurecer o QR aberto na portaria.
    assert.equal(await page.locator('dialog[open]').count(), 0, 'comunicado não abre sobre o QR');
    results.announce = await measure(page);
    // Fechado o QR, o comunicado aparece na próxima consulta.
    await page.getByRole('dialog', { name: 'QR de retirada' }).getByRole('button', { name: 'Fechar' }).click();
    await page.clock.fastForward(31000);
    await page.getByRole('heading', { name: 'Aviso novo' }).waitFor({ timeout: 5000 });
    await ctx.close();
  }
} finally { await browser.close(); }
if (!only || only === 'forcedark') {
  const forced = await chromium.launch({ channel: 'msedge', args: ['--enable-features=WebContentsForceDark'] });
  try { const { ctx, page } = await openQr(forced); results.forcedark = await measure(page); await ctx.close(); }
  finally { await forced.close(); }
}
console.log(results);
for (const [k, v] of Object.entries(results)) if (v && typeof v === 'object') {
  assert.ok(v.dark <= 40, `${k}: módulos escuros (${v.dark})`);
  assert.ok(v.light >= 245, `${k}: fundo branco (${v.light})`);
}
console.log('OK: QR preto no branco em todos os cenários.');
