// Teste local no Vite: 40 quadros distintos, falha de rede na primeira tentativa da sexta foto.
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
const app = process.env.APP || 'http://127.0.0.1:3021';
const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'msedge' });
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  await ctx.route('**/*', r => new URL(r.request().url()).origin === app ? r.continue() : r.abort());
  const page = await ctx.newPage();
  await page.goto(`${app}/c/demonstracao/portaria?perfil=porteiro`);
  await page.getByRole('button', { name: 'Receber várias de uma vez (fotos)' }).click();
  await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 1280; c.height = 720;
    const g = c.getContext('2d'); let n = 0;
    setInterval(() => { g.fillStyle = 'white'; g.fillRect(0,0,1280,720); g.fillStyle = 'black'; g.font = '60px sans-serif'; g.fillText(`Etiqueta fictícia ${++n}`,30,80); }, 50);
    navigator.mediaDevices.getUserMedia = async () => c.captureStream(20);
    const { supabase } = await import('/src/lib/supabase.ts'); const bucket = supabase.storage.from('tenant-private');
    const upload = bucket.upload.bind(bucket); let requests = 0;
    bucket.upload = async (...args) => { if (++requests === 6) return {error: {message:'rede indisponível'}}; return upload(...args); };
  });
  await page.getByLabel('Entregador (obrigatório)').fill('Teste quarenta');
  await page.getByRole('button', { name: 'Fotografar etiquetas' }).click();
  await page.waitForFunction(() => document.querySelector('video')?.videoWidth >= 1200);
  const shutter = page.getByRole('button', { name: 'Capturar', exact: true });
  for (let i = 0; i < 40; i++) {
    const r = await shutter.boundingBox(); assert.ok(r && r.y >= 0 && r.y + r.height <= 844, `Capturar fora da tela: foto ${i+1}`);
    await page.touchscreen.tap(r.x+r.width/2,r.y+r.height/2);
    await page.getByRole('list', { name: 'Etiquetas do lote' }).getByRole('listitem').nth(i).waitFor({timeout:5000});
    await page.waitForTimeout(120);
  }
  await page.getByText('Enviada', {exact:true}).nth(39).waitFor();
  await page.getByRole('button',{name:'Concluir lote (40)'}).click();
  const report = page.getByRole('region',{name:'Comprovante do entregador'});
  assert.match(await report.innerText(), /40 fotos/);
  console.log('OK: 40 fotos, sexta recuperada, botão acessível e relatório com 40 itens.');
} finally { await browser.close(); }
