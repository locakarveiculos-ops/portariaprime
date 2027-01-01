// Build real + navegador real; nenhum backend ou formulário enviado.
// Uso: npm run build && node tests/pwa-update.mjs
// OLD_DIST=<build da versão publicada> serve a versão anterior primeiro e troca pelo dist novo na atualização,
// depois confere uma área nova da demonstração (atualização real entre versões).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

let version = 1;
const roots = { 1: resolve(process.env.OLD_DIST || process.env.NEW_DIST || 'dist'), 2: resolve(process.env.NEW_DIST || 'dist') };
const types = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const root = roots[version];
    const file = resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`);
    if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
    let body;
    try { body = await readFile(file); } catch { body = await readFile(resolve(root, 'index.html')); }
    if (pathname === '/sw.js') body = Buffer.concat([body, Buffer.from(`\n// versão de teste ${version}\n`)]);
    res.writeHead(200, { 'Content-Type': types[extname(pathname)] || 'text/html', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch { res.writeHead(500).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const page = await browser.newPage();
  // Somente o servidor local: o build de teste aponta para um Supabase fictício.
  await page.route('**/*', (r) => (new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort()));
  await page.goto(`http://127.0.0.1:${server.address().port}/entrar`);
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.getByRole('heading', { name: 'Entrar', exact: true }).waitFor();
  const email = page.getByLabel('E-mail', { exact: true });
  await email.fill('rascunho@example.invalid');
  version = 2;
  await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update(); });
  const update = page.getByRole('button', { name: 'Atualizar aplicativo' });
  await update.waitFor({ timeout: 20000 });
  assert.equal(await email.inputValue(), 'rascunho@example.invalid', 'Atualização não pode apagar o rascunho sem confirmação');
  // Versão que já protege a digitação pergunta antes; a anterior recarrega direto.
  const loaded = page.waitForEvent('load'); await update.click();
  const ask = page.getByRole('button', { name: 'Atualizar e descartar' });
  if (await Promise.race([ask.waitFor().then(() => true, () => false), loaded.then(() => false)])) {
    await page.getByRole('button', { name: 'Voltar e terminar' }).click(); assert.equal(await email.inputValue(), 'rascunho@example.invalid', 'voltar mantém a digitação');
    await update.click(); await ask.click(); await loaded; console.log('PASS: digitação não enviada só se perde depois de confirmar.');
  } else assert.ok(process.env.OLD_DIST, 'a versão nova precisa perguntar antes de descartar');
  await page.getByRole('heading', { name: 'Entrar', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Atualizar aplicativo' }).count(), 0);
  if (process.env.OLD_DIST) {
    await page.goto(`http://127.0.0.1:${server.address().port}/c/demonstracao/cameras?perfil=porteiro`);
    await page.getByText('Entrada social', { exact: true }).waitFor({ timeout: 20000 });
    await page.reload();
    await page.getByText('Entrada social', { exact: true }).waitFor({ timeout: 20000 });
    console.log('PASS: versão anterior → nova; área Câmeras da demonstração abre e resiste à recarga.');
    await page.goto(`http://127.0.0.1:${server.address().port}/c/demonstracao/visitantes?perfil=porteiro`);
    await page.getByRole('button', { name: /^Ler convite QR/ }).waitFor({ timeout: 20000 });
    await page.reload();
    await page.getByRole('button', { name: /^Ler convite QR/ }).waitFor({ timeout: 20000 });
    console.log('PASS: versão anterior → nova; área Visitantes da demonstração abre e resiste à recarga.');
  }
  console.log('PASS: novo worker oferece atualização; preserva rascunho até o clique; clique recarrega.');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
