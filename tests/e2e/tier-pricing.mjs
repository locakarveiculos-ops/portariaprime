// Landing (#planos) e /planos com o build local e catálogo simulado (sem banco real):
// simulador por unidades (360 → PLANO 300), acima de 1.000 = orçamento, quadro comparativo, adicionais,
// CTA com plano pré-selecionado, alvos ≥ 44 px e nenhuma rolagem horizontal em 1440, 1024 e 390.
//   node tests/static-gzip-server.mjs dist 3017 &  APP=http://127.0.0.1:3017 node tests/e2e/tier-pricing.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const APP = process.env.APP || 'http://127.0.0.1:3017';
const MONTHLY = [14990, 19990, 24990, 29990, 34990, 39990, 44990, 49990, 54990, 59990];
const id = (i) => `00000000-0000-4000-8000-0000000002${String(i).padStart(2, '0')}`;
const plans = [{ id: 'legado', code: 'profissional', name: 'Profissional', description: null, sort_order: 2, is_custom: false, published: true, sellable: false },
  ...MONTHLY.map((m, i) => ({ id: id(i), code: `plano_${(i + 1) * 100}`, name: `PLANO ${(i + 1) * 100}`, description: null, sort_order: 101 + i, is_custom: false, published: true, sellable: true }))];
const prices = [{ id: 'p-leg', plan_id: 'legado', cycle: 'monthly', amount_cents: 16900, version: 2, active: true },
  ...MONTHLY.flatMap((m, i) => [['monthly', m], ['quarterly', Math.floor(m * 3 * 0.95 / 100) * 100], ['yearly', Math.floor(m * 12 * 0.85 / 100) * 100]]
    .map(([cycle, amount_cents]) => ({ id: `${id(i)}-${cycle}`, plan_id: id(i), cycle, amount_cents, version: 1, active: true })))];
const ents = [{ plan_id: 'legado', max_units: 400, max_concierges: 2, ocr_monthly: 2400, whatsapp_monthly: 3000, storage_mb: 10240, feature_ocr: true, feature_whatsapp: true, feature_totem: true, feature_reports_plus: true },
  ...MONTHLY.map((_, i) => { const n = (i + 1) * 100; return { plan_id: id(i), max_units: n, max_concierges: Math.max(1, Math.floor(n / 200)), ocr_monthly: n * 10, whatsapp_monthly: n * 10, storage_mb: Math.max(5120, n * 25), feature_ocr: true, feature_whatsapp: true, feature_totem: true, feature_reports_plus: true }; })];
const addons = [
  { code: 'implantacao_inicial', name: 'Implantação inicial', description: 'Configuração assistida.', pricing: 'fixed', amount_cents: 25000, sort_order: 1 },
  { code: 'treinamento_presencial', name: 'Treinamento presencial', description: 'Treinamento no condomínio.', pricing: 'fixed', amount_cents: 25000, sort_order: 2 },
  { code: 'personalizacao_sistema', name: 'Personalização do sistema', description: null, pricing: 'quote', amount_cents: null, sort_order: 3 },
  { code: 'integracoes_externas', name: 'Integrações externas', description: null, pricing: 'quote', amount_cents: null, sort_order: 4 },
  { code: 'migracao_dados', name: 'Migração de dados', description: null, pricing: 'quote', amount_cents: null, sort_order: 5 }];
const md = readFileSync('docs/legal/contrato-saas.md', 'utf8').replace(/\r\n/g, '\n').replace(/^---[\s\S]*?---\n+/, '');
const doc = { id: 'doc', kind: 'contrato_saas', version: '1.3', content_md: md, sha256: 'a'.repeat(64), summary: null, effective_from: null, published_at: null };

const browser = await chromium.launch({ channel: 'msedge' });
try {
  for (const [w, h] of [[1440, 900], [1024, 768], [390, 844]]) {
    const mobile = w < 500;
    const page = await browser.newPage({ viewport: { width: w, height: h }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
    page.setDefaultTimeout(15000);
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', async (r) => {
      const u = new URL(r.request().url());
      if (u.origin === new URL(APP).origin) return r.continue();
      const json = (b) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(b) });
      if (u.pathname.endsWith('/rest/v1/plans')) return json(plans);
      if (u.pathname.endsWith('/rest/v1/plan_prices')) return json(prices);
      if (u.pathname.endsWith('/rest/v1/plan_entitlements')) return json(ents);
      if (u.pathname.endsWith('/rest/v1/addon_services')) return json(addons);
      if (u.pathname.endsWith('/rpc/legal_document_current')) return json(doc);
      if (u.pathname.endsWith('/rpc/quote_policy_public')) return json({ campaign_active: false, discount_pct: null, criteria_text: null });
      if (u.hostname.endsWith('supabase.co')) return json([]);
      return r.abort();
    });
    await page.goto(`${APP}/#planos`);
    const section = page.locator('#planos');
    const num = section.getByLabel('Número de unidades');
    await num.waitFor();
    await num.fill('360');
    await assert.doesNotReject(section.getByRole('heading', { name: 'PLANO 300' }).first().waitFor());
    assert.match(await section.locator('[aria-live="polite"]').innerText(), /360 unidades: PLANO 300, R\$\s?299,90 por mês/);
    assert.match(await section.innerText(), /Apenas R\$\s?0,75 por unidade\/mês/);
    assert.match(await section.innerText(), /300 a 399 unidades/);
    assert.ok(await section.getByRole('button', { name: 'Contratar PLANO 300 (Começar 1 Mês Grátis)' }).isVisible());
    assert.doesNotMatch(await section.innerText(), /Profissional|R\$\s?169/);
    // Quadro: selecionar outra faixa; acima de 1.000 = orçamento.
    await section.getByRole('button', { name: 'Selecionar PLANO 1000' }).click();
    assert.equal(await num.inputValue(), '1000');
    await num.fill('1001');
    await section.getByRole('heading', { name: /Acima de 1\.000 unidades: sob orçamento/ }).waitFor();
    for (const n of ['1', '99', '100', '101', '200', '901', '1000']) {
      await num.fill(n);
      const expected = { 1: 'PLANO 99', 99: 'PLANO 99', 100: 'PLANO 100', 101: 'PLANO 100', 200: 'PLANO 200', 901: 'PLANO 900', 1000: 'PLANO 1000' }[n];
      assert.match(await section.locator('[aria-live="polite"]').innerText(), new RegExp(`: ${expected},`), n);
    }
    assert.match(await section.innerText(), /📱 1 Celular da Portaria Prime incluso \(comodato\)/);
    assert.match(await section.innerText(), /comodato para uso exclusivo na portaria[\s\S]*valor atual de mercado/);
    assert.doesNotMatch(await page.locator('body').innerText(), /Equipamento não incluso|equipamento não está incluso/i);
    assert.match(await section.innerText(), /Serviços Adicionais \(Opcionais\)[\s\S]*Implantação inicial[\s\S]*R\$\s?250,00 · pagamento único/);
    // Alvos de toque e rolagem horizontal.
    const small = await section.locator('button, a, input').evaluateAll((els) => els.filter((e) => e.offsetParent && e.type !== 'checkbox')
      .map((e) => [e.getBoundingClientRect(), e.textContent?.trim() || e.getAttribute('aria-label') || e.id]).filter(([r]) => r.height < 44 || (r.width < 44 && r.width > 0)).map(([, t]) => t));
    assert.deepEqual(small.filter((t) => !/^(contrato|termos|privacidade|Ver demonstração|Solicitar ativação piloto|Pedir proposta)$/i.test(String(t))), [], `alvos < 44px em ${w}`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `rolagem horizontal ${overflow}px em ${w}`);
    // CTA leva ao cadastro com o plano escolhido.
    await num.fill('360');
    await section.getByRole('button', { name: 'Contratar PLANO 300 (Começar 1 Mês Grátis)' }).click();
    await page.waitForURL(/\/cadastro\?next=/);
    assert.match(decodeURIComponent(page.url()), /\/onboarding\?plano=plano_400&ciclo=monthly/);

    // /planos: simulador e contrato preenchido com a faixa.
    await page.goto(`${APP}/planos?unidades=360&ciclo=monthly`);
    await page.getByRole('heading', { name: 'PLANO 300' }).first().waitFor();
    const contract = page.getByLabel('Contrato preenchido');
    await contract.waitFor();
    const text = await contract.innerText();
    assert.match(text, /de 300 a 399 unidades/);
    assert.match(text, /R\$\s?0,75/);
    assert.match(text, /VERSÃO OFICIAL 1\.3/);
    assert.match(text, /CLÁUSULA 7ª-A – FORNECIMENTO E COMODATO/);
    const overflow2 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow2 <= 0, `rolagem horizontal em /planos ${overflow2}px em ${w}`);
    await page.screenshot({ path: `tests/evidence/faixas-planos-${w}.png`, fullPage: false });
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`ok ${w}px`);
  }
  console.log('OK: simulador, quadro, adicionais, CTA, contrato v1.3, comodato, 44 px e sem rolagem horizontal (1440/1024/390).');
} finally { await browser.close(); }
