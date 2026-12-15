// Vite local. Simula resposta atrasada e identificação apenas pelo nome, sem dados reais nem chamadas ao Gemini.
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
const APP = process.env.APP || 'http://127.0.0.1:3021';
const browser = await chromium.launch({ channel: 'msedge' });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async r => {
    const u = new URL(r.request().url());
    if (u.origin !== new URL(APP).origin || (/^\/api\//.test(u.pathname) && !u.pathname.endsWith('.ts'))) return r.abort();
    if (u.pathname !== '/src/demo/api.ts') return r.continue();
    const res = await r.fetch();
    const source = await res.text();
    const body = source.replace(/export async function demoApi\(/, `export async function demoApi(path, body) {
      const result = await original(path, body);
      if (path !== '/api/ocr/analyze-label') return result;
      (window.ocrRetries ??= []).push(body.retry);
      if (window.holdOcr) await new Promise(resolve => { window.finishOcr = resolve; });
      if (window.nameOnly) return { ...result, block: null, unit: null, trackingCode: null, match: { ...result.match, status: 'name_only' } };
      return result;
    }\nasync function original(`);
    await r.fulfill({ response: res, body });
  });
  await page.goto(`${APP}/c/demonstracao/portaria?perfil=porteiro`);
  const btn = name => page.getByRole('button', { name });
  await btn('Receber encomenda').click({ timeout: 30000 });
  await page.getByLabel('Nome do entregador (obrigatório)').fill('Teste local');
  await btn('Avançar').click();
  const sample = btn('Usar etiqueta de exemplo');
  const modal = page.getByRole('dialog', { name: 'Confira a leitura da etiqueta' });
  await page.evaluate(() => { window.holdOcr = true; });
  await sample.click();
  await page.waitForFunction(() => !!window.finishOcr);
  await btn('Remover foto').click();
  await page.evaluate(() => { window.holdOcr = false; window.finishOcr(); });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await modal.count(), 0, 'resposta de uma foto removida não deve preencher o formulário');
  await sample.click();
  await modal.waitFor();
  await modal.getByRole('button', { name: /Confirmar/ }).click();
  await btn('Remover foto').click();
  await expect(page.getByPlaceholder('Buscar unidade')).toHaveValue('');
  await expect(page.getByLabel('Destinatário (como está na etiqueta)')).toHaveValue('');
  await page.evaluate(() => { window.nameOnly = true; });
  await sample.click();
  await modal.waitFor();
  assert.match(await modal.innerText(), /sugerida pelo nome/i);
  assert.doesNotMatch(await modal.innerText(), /Morador vinculado/);
  await modal.getByRole('button', { name: /Alterar/ }).click();
  await btn('Ler etiqueta de novo').click();
  await modal.waitFor();
  assert.deepEqual(await page.evaluate(() => window.ocrRetries), [false, false, false, true]);
  assert.deepEqual(errors, []);
  console.log('OK: troca de foto, leitura atrasada e sugestão pelo nome identificada como tal.');
} finally { await browser.close(); }
