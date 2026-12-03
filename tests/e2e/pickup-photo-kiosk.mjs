// Executar contra Vite local. Foto e QR fictícios; sem serviços externos.
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
const app = process.env.APP || 'http://127.0.0.1:3021';
const browser = await chromium.launch({ channel: 'msedge' });
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await ctx.route('**/*', r => new URL(r.request().url()).origin === app ? r.continue() : r.abort());
  const page = await ctx.newPage();
  await page.goto(`${app}/c/demonstracao/totem-equipe?perfil=porteiro`);
  await page.getByRole('button', { name: 'Entregar ao morador' }).waitFor();
  await page.evaluate(async () => {
    const { store } = await import('/src/demo/store.ts');
    const { WAITING } = await import('/src/demo/rpc.ts');
    const pkg = store.s.packages.filter(p => WAITING.includes(p.status) && !p.rejected_at).sort((a,b) => a.received_at.localeCompare(b.received_at))[0];
    const canvas = document.createElement('canvas');
    const path = `demo/packages/${pkg.id}/label-test.png`;
    store.files.set(path, await new Promise(resolve => canvas.toBlob(resolve)));
    store.s.attachments.push({ package_id: pkg.id, kind: 'label_photo', position: 1, object_path: path, created_at: new Date().toISOString() });
  });
  await page.getByRole('button', { name: 'Entregar ao morador' }).click();
  await page.getByRole('button', { name: 'Usar QR de exemplo' }).click();
  await page.getByLabel('Quem está retirando').fill('Retirada de teste');
  await page.getByRole('button', { name: 'Avançar' }).click();
  await page.getByRole('button', { name: 'Avançar' }).click();
  const url = page.url();
  for (const [alt, escape] of [['Foto da etiqueta no recebimento', false], ['Foto 1 do recebimento', true]]) {
    const thumb = page.getByRole('button', { name: `Ampliar: ${alt}`, exact: true });
    await thumb.click();
    const popup = page.getByRole('dialog', { name: alt, exact: true });
    const image = popup.getByRole('img', { name: alt, exact: true });
    await image.waitFor();
    assert.ok((await image.boundingBox()).width > (await thumb.boundingBox()).width);
    assert.ok(await image.evaluate(el => el.complete && el.naturalWidth > 0));
    if (escape) await page.keyboard.press('Escape'); else await popup.getByRole('button', { name: 'Voltar à conferência' }).click();
    await popup.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Confirmar entrega' }).waitFor();
    assert.equal(ctx.pages().length, 1); assert.equal(page.url(), url);
  }
  console.log('OK: QR, duas miniaturas, ampliação e retorno na mesma etapa, sem nova aba.');
} finally { await browser.close(); }
