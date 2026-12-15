// Anexos de comunicado (/demonstracao, sem rede): síndica anexa PDF, planilha e imagem; executável é recusado;
// no histórico o PDF e a imagem abrem dentro do app (sem outra aba) e a planilha oferece baixar. Celular 390x844.
// Uso: APP=http://127.0.0.1:3017 node tests/e2e/announcement-files-demo.mjs
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const APP = process.env.APP || 'http://127.0.0.1:3017';
const browser = await chromium.launch({ channel: 'msedge' });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block', acceptDownloads: true });
const page = await ctx.newPage();
const errors = []; page.on('pageerror', (e) => errors.push(e.message));
await ctx.route('**/*', (r) => { const u = new URL(r.request().url()); return u.origin === new URL(APP).origin && !/^\/api(\/|$)/.test(u.pathname) ? r.continue() : r.abort(); });
page.on('dialog', (d) => d.accept());
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
try {
  await page.goto(`${APP}/c/demonstracao/comunicados?perfil=admin`);
  await page.getByRole('heading', { name: 'Comunicados' }).waitFor({ timeout: 15000 });
  await page.getByLabel('Título').fill('Assembleia geral');
  await page.getByLabel(/^Mensagem/).fill('Edital, prestação de contas e planta em anexo.');
  const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 600; c.height = 400; const g = c.getContext('2d');
    g.fillStyle = '#bfdbfe'; g.fillRect(0, 0, 600, 400); return c.toDataURL('image/png').split(',')[1]; });
  const input = page.getByLabel('Anexar arquivos');
  await input.setInputFiles([{ name: 'virus.exe', mimeType: 'application/x-msdownload', buffer: Buffer.from('MZ') }]);
  await page.getByText(/tipo não permitido/).waitFor();
  await input.setInputFiles([
    { name: 'Edital assembleia.pdf', mimeType: 'application/pdf', buffer: pdf },
    { name: 'Prestação de contas.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('PK\u0003\u0004planilha') },
    { name: 'Planta.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') },
  ]);
  const chosen = page.getByRole('list', { name: 'Anexos escolhidos' }).getByRole('listitem');
  await chosen.nth(2).waitFor();
  assert.equal(await chosen.count(), 3);
  await page.getByRole('radio', { name: 'Unidades' }).click();
  await page.getByLabel('Buscar unidade').fill('A 101');
  await page.getByRole('listbox', { name: 'Unidades encontradas' }).getByRole('option').first().click();
  await page.getByRole('button', { name: 'Enviar comunicado' }).click();
  await page.getByText(/Comunicado enviado para \d+ pessoa/).waitFor({ timeout: 15000 });

  const sent = page.locator('section[aria-label="Comunicados enviados"]');
  const list = sent.getByRole('list', { name: 'Anexos do comunicado' }).first();
  await list.waitFor();
  assert.deepEqual((await list.getByRole('button').allInnerTexts()).map((t) => t.split('\n')[0]), ['Edital assembleia.pdf', 'Prestação de contas.xlsx', 'Planta.jpg']);

  for (const name of ['Abrir anexo: Edital assembleia.pdf', 'Abrir anexo: Planta.jpg']) {
    await list.getByRole('button', { name }).click();
    const title = name.replace('Abrir anexo: ', '');
    const pop = page.getByRole('dialog', { name: title });
    await pop.waitFor();
    assert.equal(ctx.pages().length, 1, `${title}: não abriu outra aba`);
    for (const [w, h] of [[320, 568], [1440, 900]]) {
      await page.setViewportSize({ width: w, height: h });
      const b = await pop.boundingBox(); assert.ok(b && b.x >= 0 && b.x + b.width <= w + 1, `${title} cabe em ${w}px`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await pop.getByRole('button', { name: 'Voltar ao comunicado' }).click();
    await pop.waitFor({ state: 'detached' });
  }
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), list.getByRole('button', { name: 'Baixar anexo: Prestação de contas.xlsx' }).click()]);
  assert.ok(dl, 'planilha baixa no aparelho');
  assert.equal(ctx.pages().length, 1);

  // Vídeo: AVI recusado; MP4 aceito e assistido dentro do app (player, sem outra aba).
  await page.getByLabel('Título').fill('Obra na garagem');
  await page.getByLabel(/^Mensagem/).fill('Veja o vídeo com as orientações.');
  await input.setInputFiles([{ name: 'filme.avi', mimeType: 'video/x-msvideo', buffer: Buffer.from('RIFF') }]);
  await page.getByText(/tipo não permitido/).waitFor();
  await input.setInputFiles([{ name: 'Orientações.mp4', mimeType: 'video/mp4', buffer: Buffer.from('\u0000\u0000\u0000\u0018ftypmp42') }]);
  await page.getByRole('list', { name: 'Anexos escolhidos' }).getByText('Orientações.mp4').waitFor();
  await page.getByRole('radio', { name: 'Todos' }).click().catch(() => {});
  await page.getByRole('button', { name: 'Enviar comunicado' }).click();
  await page.getByText(/Comunicado enviado para \d+ pessoa/).last().waitFor({ timeout: 15000 });
  const vlist = sent.getByRole('list', { name: 'Anexos do comunicado' }).first();
  await vlist.getByRole('button', { name: 'Abrir anexo: Orientações.mp4' }).click();
  const vpop = page.getByRole('dialog', { name: 'Orientações.mp4' });
  await vpop.locator('video[controls]').waitFor();
  // A aba edge://downloads-hub é do download da planilha acima (do navegador), não do app.
  assert.equal(ctx.pages().filter((p) => !p.url().startsWith('edge://')).length, 1, 'vídeo não abre outra aba');
  await vpop.getByRole('button', { name: 'Voltar ao comunicado' }).click();
  assert.deepEqual(errors, [], 'sem erros de página');
  console.log('OK anexos: PDF/planilha/imagem/vídeo enviados, executável e AVI recusados, PDF, imagem e vídeo abrem no app, planilha baixa');
} finally { await browser.close(); }
