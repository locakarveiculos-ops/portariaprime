// Foto na retirada no navegador (câmera FALSA, nenhuma pessoa real): só vídeo frontal sem áudio, um quadro JPEG ≤ 960 px
// sem metadados, câmera desligada após capturar, ao ocultar a aba e ao desmontar; pedido tardio é descartado; câmera
// traseira ou recusada = sem foto. Também confere, na demonstração, que a retirada convencional não pede câmera para isto.
// Executar contra Vite dev: APP=http://127.0.0.1:3021 node tests/e2e/pickup-photo-camera.mjs
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
const app = process.env.APP || 'http://127.0.0.1:3021';
const browser = await chromium.launch({ channel: 'msedge' });
const H = '/tests/e2e/fixtures/pickup-camera-harness.tsx';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  for (const [w, h, mobile] of [[1440, 900, false], [390, 844, true]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
    await ctx.route('**/*', (r) => (new URL(r.request().url()).origin === app ? r.continue() : r.abort()));
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${app}/`);

    const r = await page.evaluate(async (H) => {
      const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
      const { installFakeCamera, mount } = await import(H);
      const out = {};
      // 1) Fluxo normal.
      const log = installFakeCamera();
      const m = mount();
      for (let i = 0; i < 50 && !m.text().includes('Câmera ligada'); i++) await sleep(50);
      out.on = m.text().includes('Câmera ligada');
      await sleep(300);
      const blob = await m.ref.current.capture();
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const bmp = await createImageBitmap(blob);
      out.capture = { type: blob.type, size: blob.size, soi: bytes[0] === 0xff && bytes[1] === 0xd8, maxSide: Math.max(bmp.width, bmp.height),
        exif: new TextDecoder('latin1').decode(bytes.slice(0, 200)).includes('Exif') };
      await sleep(50);
      out.afterCapture = { stopped: log.stopped, live: log.live, text: m.text() };
      out.second = await m.ref.current.capture();
      out.constraints = log.calls[0];
      m.unmount();
      // 2) Ocultar a aba desliga.
      const log2 = installFakeCamera();
      const m2 = mount();
      for (let i = 0; i < 50 && !m2.text().includes('Câmera ligada'); i++) await sleep(50);
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      out.hidden = { live: log2.live, why: m2.why.slice() };
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      m2.unmount();
      // 3) Pedido que volta depois de desmontar: desligado sem uso.
      const log3 = installFakeCamera({ delayMs: 300 });
      const m3 = mount(); m3.unmount();
      await sleep(600);
      out.late = { live: log3.live, stopped: log3.stopped };
      // 4) Só câmera traseira / permissão negada: sem foto.
      const log4 = installFakeCamera({ facing: 'environment' });
      const m4 = mount();
      for (let i = 0; i < 40 && !m4.why.length; i++) await sleep(50);
      out.rear = { why: m4.why.slice(), live: log4.live };
      m4.unmount();
      installFakeCamera({ fail: true });
      const m5 = mount();
      for (let i = 0; i < 40 && !m5.why.length; i++) await sleep(50);
      out.denied = m5.why.slice();
      m5.unmount();
      return out;
    }, H);

    assert.equal(r.on, true, 'indicador "Câmera ligada"');
    assert.equal(r.constraints.audio, false);
    assert.deepEqual(r.constraints.video.facingMode, { ideal: 'user' });
    assert.deepEqual([r.capture.type, r.capture.soi, r.capture.exif], ['image/jpeg', true, false]);
    assert.ok(r.capture.maxSide <= 960, `lado maior ${r.capture.maxSide}`);
    assert.ok(r.capture.size > 4096 && r.capture.size < 1024 * 1024, `tamanho ${r.capture.size}`);
    assert.deepEqual([r.afterCapture.stopped, r.afterCapture.live], [1, 0], 'câmera desligada logo após o quadro');
    assert.match(r.afterCapture.text, /Câmera desligada/);
    assert.equal(r.second, null, 'um único quadro por ato');
    assert.equal(r.hidden.live, 0, 'ocultar a aba desliga');
    assert.match(r.hidden.why[0], /desligada ao sair/);
    assert.deepEqual(r.late, { live: 0, stopped: 1 }, 'pedido tardio desligado sem uso');
    assert.match(r.rear.why[0], /Sem câmera voltada/);
    assert.equal(r.rear.live, 0);
    assert.match(r.denied[0], /indisponível/);
    assert.deepEqual(errors, []);
    console.log(`OK ${w}x${h}: câmera frontal sem áudio, 1 quadro ${r.capture.size} B, lado ${r.capture.maxSide}px, tracks encerradas (captura, aba oculta, tardio, traseira, recusa).`);
    await ctx.close();
  }

  // Demonstração (módulo desligado): retirada convencional sem aviso, sem câmera desta função e sem rota de foto.
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const photoCalls = [];
  await ctx.route('**/*', (r) => { const u = new URL(r.request().url()); if (u.pathname.includes('/api/receipts/photo')) photoCalls.push(u.pathname); return u.origin === app ? r.continue() : r.abort(); });
  const page = await ctx.newPage();
  await page.addInitScript(() => { window.__gum = 0; const md = navigator.mediaDevices; if (md) { const o = md.getUserMedia?.bind(md); md.getUserMedia = (c) => { window.__gum++; return o(c); }; } });
  await page.goto(`${app}/c/demonstracao/totem-equipe?perfil=porteiro`);
  await page.getByRole('button', { name: 'Entregar ao morador' }).click();
  await page.getByRole('button', { name: 'Usar QR de exemplo' }).click();
  await page.getByLabel('Quem está retirando').fill('Retirada de teste');
  await page.getByRole('button', { name: 'Avançar' }).click();
  await page.getByRole('button', { name: 'Avançar' }).click();
  await page.getByRole('button', { name: 'Confirmar entrega' }).waitFor();
  await wait(500);
  assert.equal(await page.getByText('Foto na retirada').count(), 0, 'sem aviso de foto com o módulo desligado');
  assert.equal(await page.getByRole('button', { name: 'Assinar e confirmar com foto' }).count(), 0);
  assert.equal(await page.evaluate(() => window.__gum), 0, 'nenhum pedido de câmera por esta função');
  assert.deepEqual(photoCalls, []);
  console.log('OK demonstração: retirada sem aviso de foto, sem câmera e sem rota de foto.');
} finally { await browser.close(); }
