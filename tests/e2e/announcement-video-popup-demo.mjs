// Vídeo no pop-up de comunicado do morador (/demonstracao): o player abre POR CIMA do pop-up, recebe o toque e,
// ao voltar, o pop-up continua aberto. Regressão: o visualizador nascia no body, atrás do <dialog> modal.
// Uso (Vite dev, o teste importa /src para pôr o arquivo na memória da demonstração após trocar de perfil):
//   APP=http://127.0.0.1:3021 node tests/e2e/announcement-video-popup-demo.mjs
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const APP = process.env.APP || 'http://127.0.0.1:3021';
const browser = await chromium.launch({ channel: 'msedge' });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
const page = await ctx.newPage();
const errors = []; page.on('pageerror', (e) => errors.push(e.message));
// Sem rede: só o próprio app. No Vite dev, /api/_lib/*.ts é código-fonte compartilhado (não chamada de API).
await ctx.route('**/*', (r) => { const u = new URL(r.request().url()); const api = /^\/api(\/|$)/.test(u.pathname) && !/\.tsx?$/.test(u.pathname);
  return u.origin === new URL(APP).origin && !api ? r.continue() : r.abort(); });
page.on('dialog', (d) => d.accept());
try {
  await page.goto(`${APP}/c/demonstracao/comunicados?perfil=admin`);
  await page.getByLabel('Título').waitFor({ timeout: 90000 });
  await page.getByLabel('Título').fill('Vídeo da obra');
  await page.getByLabel(/^Mensagem/).fill('Assista às orientações da obra na garagem.');
  await page.getByLabel('Anexar arquivos').setInputFiles([{ name: 'Obra.mp4', mimeType: 'video/mp4', buffer: Buffer.from('\u0000\u0000\u0000\u0018ftypmp42') }]);
  await page.getByRole('radio', { name: 'Blocos' }).click();
  await page.getByRole('group', { name: 'Blocos' }).getByRole('button', { name: 'A', exact: true }).click();
  await page.getByRole('button', { name: 'Enviar comunicado' }).click();
  await page.getByText(/Comunicado enviado para \d+ pessoa/).waitFor({ timeout: 15000 });

  await page.goto(`${APP}/c/demonstracao/inicio?perfil=morador`);
  const popup = page.getByRole('dialog', { name: 'Vídeo da obra' });
  await popup.waitFor({ timeout: 30000 });
  // A troca de perfil recarrega a página e a demonstração guarda arquivos só em memória: repõe o vídeo do comunicado.
  await page.evaluate(async () => {
    const { store } = await import('/src/demo/store.ts');
    const n = store.s.notifications.find((x) => x.title === 'Vídeo da obra');
    for (const f of n.attachments) store.files.set(f.path, new Blob([new Uint8Array([0, 0, 0, 24])], { type: 'video/mp4' }));
  });

  await popup.getByRole('button', { name: 'Abrir anexo: Obra.mp4' }).click();
  const viewer = page.getByRole('dialog', { name: 'Obra.mp4' });
  const video = viewer.locator('video[controls]');
  await video.waitFor({ timeout: 10000 });
  for (const [w, h] of [[390, 844], [320, 568], [1440, 900]]) {
    await page.setViewportSize({ width: w, height: h });
    const b = await video.boundingBox();
    assert.ok(b && b.width > 0 && b.height > 0, `vídeo visível em ${w}px`);
    // O ponto central do player é o próprio player (nada do pop-up por cima).
    const top = await page.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y); return el?.tagName; }, [b.x + b.width / 2, b.y + b.height / 2]);
    assert.equal(top, 'VIDEO', `player recebe o toque em ${w}px`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await viewer.getByRole('button', { name: 'Voltar ao comunicado' }).click();
  await viewer.waitFor({ state: 'detached' });
  assert.ok(await popup.isVisible(), 'pop-up do comunicado continua aberto');
  await popup.getByRole('button', { name: 'Marcar como lido' }).click();
  await popup.waitFor({ state: 'detached' });
  assert.deepEqual(errors, [], 'sem erros de página');
  console.log('OK vídeo no pop-up: player por cima e tocável; voltar mantém o comunicado aberto');
} finally { await browser.close(); }
