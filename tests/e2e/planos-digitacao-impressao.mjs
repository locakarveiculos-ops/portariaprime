// /planos aceita digitação contínua e as páginas com botão de imprimir não saem em branco. Tudo simulado, nada é enviado.
//   VITE_SUPABASE_URL=https://e2e-teste.supabase.co VITE_SUPABASE_ANON_KEY=anon-e2e vite build --outDir /tmp/pp-dist-e2e
//   node tests/static-gzip-server.mjs /tmp/pp-dist-e2e 3018 &  APP=http://127.0.0.1:3018 node tests/e2e/planos-digitacao-impressao.mjs
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const APP = process.env.APP || 'http://127.0.0.1:3018', { PDFS } = process.env; if (PDFS) mkdirSync(PDFS, { recursive: true });
const plans = [{ id: 'p1', code: 'plano_100', name: 'PLANO 100', description: null, sort_order: 1, is_custom: false, published: true, sellable: true }, { id: 'p4', code: 'plano_400', name: 'PLANO 400', description: null, sort_order: 4, is_custom: false, published: true, sellable: true }];
const rest = { plans, plan_prices: plans.flatMap((p) => ['monthly', 'yearly'].map((cycle) => ({ id: p.id + cycle, plan_id: p.id, cycle, amount_cents: cycle === 'monthly' ? 29990 : 305800, version: 1, active: true }))),
  plan_entitlements: plans.map((p) => ({ plan_id: p.id, max_units: Number(p.code.slice(6)), max_concierges: 1, ocr_monthly: 1000, whatsapp_monthly: 1000, storage_mb: 5120, feature_ocr: true, feature_whatsapp: true, feature_totem: true, feature_reports_plus: true })), addon_services: [] };
const browser = await chromium.launch({ channel: 'msedge' });
try {
  for (const width of [1440, 390]) {
    const ctx = await browser.newContext({ viewport: { width, height: 844 }, isMobile: width < 500, hasTouch: width < 500, serviceWorkers: 'block' }), sent = [], errors = [];
    await ctx.addInitScript(() => { navigator.sendBeacon = () => true; });
    await ctx.route('**/*', (r) => { const u = new URL(r.request().url()); if (u.pathname.startsWith('/api/')) { sent.push(u.pathname); return r.fulfill({ contentType: 'application/json', body: '{}' }); } if (u.origin === new URL(APP).origin) return r.continue(); return r.fulfill({ contentType: 'application/json', body: JSON.stringify(rest[u.pathname.split('/').pop()] ?? null) }); });
    const page = await ctx.newPage(); page.setDefaultTimeout(15000); page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${APP}/planos`); await page.getByLabel('Contrato preenchido').waitFor(); await page.getByRole('heading', { name: /^PLANO/ }).first().waitFor();
    for (const [label, text, shown = text] of [['Nome do condomínio', 'Residencial Fictício'], ['CNPJ do condomínio (opcional)', '11444777000161', '11.444.777/0001-61'], ['Cidade (opcional)', 'São Paulo'], ['Nome completo do representante', 'Pessoa Fictícia'], ['E-mail', 'teste@exemplo.invalid'], ['Celular com DDD (opcional)', '11999990000', '(11) 99999-0000'], ['Número de unidades (opcional)', '345']]) {
      const f = page.getByLabel(label, { exact: true }); await f.click(); await page.keyboard.press('Control+A'); await page.keyboard.type(text); assert.equal(await f.inputValue(), shown, `${label} @${width}`); assert.ok(await f.evaluate((e) => e === document.activeElement), `foco em ${label}`);
    }
    const units = page.getByLabel('Número de unidades', { exact: true }); assert.equal(await units.inputValue(), '345'); await units.click(); await page.keyboard.press('Control+A'); await page.keyboard.type('301'); assert.equal(await units.inputValue(), '301');
    await page.getByText('Residencial Fictício').first().waitFor();
    for (const [path, must] of [['/planos', 'CLÁUSULA 1ª'], ['/contrato', 'CLÁUSULA 1ª'], ['/termos', ''], ['/privacidade', '']]) {
      if (path !== '/planos') { await page.goto(APP + path); await page.getByRole('button', { name: 'Imprimir ou salvar em PDF' }).waitFor(); }
      await page.emulateMedia({ media: 'print' }); const text = await page.evaluate(() => document.body.innerText); await page.emulateMedia({ media: null }); // page.pdf usa a mídia de impressão
      assert.ok(text.split(/\s+/).length > 400 && text.includes(must), `${path} imprime o texto (${text.length} letras)`); assert.doesNotMatch(text, /Imprimir ou salvar em PDF|Imprimir contrato/, `${path} sem botões na impressão`);
      const pdf = await page.pdf({ format: 'A4' }); assert.ok(pdf.length > 40000, `${path} PDF com conteúdo: ${pdf.length} bytes`); if (PDFS) writeFileSync(`${PDFS}/${path.slice(1)}-${width}.pdf`, pdf);
    }
    assert.deepEqual(sent, []); assert.deepEqual(errors, []); await ctx.close(); console.log(`ok @${width}: digitação contínua e impressão de /planos, /contrato, /termos e /privacidade`);
  }
  console.log('OK planos-digitacao-impressao');
} finally { await browser.close(); }
