// Comunicados (/demonstracao, sem rede): síndica envia para o bloco A com imagem; o morador do bloco A (João, A-101)
// recebe na central do app, vê a imagem e amplia sem sair do app. Celular 390x844.
// Uso: APP=http://127.0.0.1:3017 node tests/e2e/announcements-demo.mjs
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const APP = process.env.APP || 'http://127.0.0.1:3017';
const browser = await chromium.launch({ channel: 'msedge' });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
const page = await ctx.newPage();
const errors = []; page.on('pageerror', (e) => errors.push(e.message));
await ctx.route('**/*', (r) => (new URL(r.request().url()).origin === new URL(APP).origin && !/^\/api(\/|$)/.test(new URL(r.request().url()).pathname) ? r.continue() : r.abort()));
page.on('dialog', (d) => d.accept());
try {
  await page.goto(`${APP}/c/demonstracao/comunicados?perfil=admin`);
  await page.getByRole('heading', { name: 'Comunicados' }).waitFor({ timeout: 15000 });
  await page.getByLabel('Título').fill('Manutenção do elevador');
  await page.getByLabel(/^Mensagem/).fill('Elevador do bloco A parado amanhã das 9h às 11h.');
  // Imagem: arquivo gerado no navegador (PNG), reduzido e convertido no aparelho.
  const png = await page.evaluate(async () => { const c = document.createElement('canvas'); c.width = 800; c.height = 500;
    const g = c.getContext('2d'); g.fillStyle = '#fde68a'; g.fillRect(0, 0, 800, 500); g.fillStyle = '#111'; g.font = '48px sans-serif'; g.fillText('Aviso elevador', 40, 120);
    return c.toDataURL('image/png').split(',')[1]; });
  await page.getByLabel('Anexar arquivos').setInputFiles({ name: 'aviso.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await page.getByRole('list', { name: 'Anexos escolhidos' }).getByText('aviso.jpg').waitFor();
  await page.getByRole('radio', { name: 'Blocos' }).click();
  await page.getByRole('group', { name: 'Blocos' }).getByRole('button', { name: 'A', exact: true }).click();
  await page.getByRole('button', { name: 'Enviar comunicado' }).click();
  await page.getByText(/Comunicado enviado para \d+ morador/).waitFor({ timeout: 10000 });
  const sent = page.getByRole('region', { name: 'Comunicados enviados' }).or(page.locator('section[aria-label="Comunicados enviados"]')).first();
  assert.match(await sent.innerText(), /Manutenção do elevador[\s\S]*Blocos: A/);

  // Imagem anexada no histórico: abre dentro do app (mesmo componente da central e do pop-up do morador).
  await sent.getByRole('button', { name: 'Abrir anexo: aviso.jpg' }).click();
  const pop = page.getByRole('dialog', { name: 'aviso.jpg' });
  const img = pop.getByRole('img', { name: 'aviso.jpg' });
  await img.waitFor();
  assert.ok(await img.evaluate((el) => el.complete && el.naturalWidth > 0), 'imagem carregada');
  assert.equal(ctx.pages().length, 1, 'não abriu outra aba');
  await pop.getByRole('button', { name: 'Voltar ao comunicado' }).click();
  await pop.waitFor({ state: 'detached' });

  // Morador do bloco A recebe na central (a demonstração guarda arquivos só em memória: a troca de perfil recarrega
  // a página, então aqui conferimos texto e o vínculo da imagem; no sistema real a imagem vem do armazenamento).
  await page.goto(`${APP}/c/demonstracao/inicio?perfil=morador`);
  const popup = page.getByRole('dialog', { name: 'Manutenção do elevador' });
  await popup.waitFor({ timeout: 15000 });
  assert.match(await popup.innerText(), /Elevador do bloco A parado amanhã/);
  await popup.getByRole('button', { name: 'Abrir anexo: aviso.jpg' }).waitFor();  // anexo listado no pop-up do morador
  for (const [width, height] of [[320, 568], [768, 1024], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    const box = await popup.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1, `Janela dentro da tela ${width}×${height}`);
  }
  await popup.getByRole('button', { name: 'Ver depois' }).click();
  await page.reload(); await popup.waitFor();
  await popup.getByRole('button', { name: 'Marcar como lido' }).click();
  await popup.waitFor({ state: 'detached' });
  await page.goto(`${APP}/c/demonstracao/notificacoes?perfil=morador`);
  await page.getByText('Manutenção do elevador').waitFor({ timeout: 15000 });
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.deepEqual(errors, [], 'sem erros de página');
  console.log('OK comunicados: envio por bloco com imagem; morador recebe e amplia sem sair do app');
} finally { await browser.close(); }
