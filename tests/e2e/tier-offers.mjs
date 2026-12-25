// Tabela PLANO 99 … PLANO 1000 nas novas contratações, do simulador à prévia do contrato, no computador e no celular.
// Tudo simulado: catálogo local, sessão fictícia, nenhum pedido, assinatura ou cobrança real.
//   VITE_SUPABASE_URL=https://e2e-teste.supabase.co VITE_SUPABASE_ANON_KEY=anon-e2e vite build --outDir /tmp/pp-dist-e2e
//   node tests/static-gzip-server.mjs /tmp/pp-dist-e2e 3018 &  APP=http://127.0.0.1:3018 node --import tsx tests/e2e/tier-offers.mjs
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { offerForUnits, OFFERS } from '../../api/_lib/commercial-tiers.ts';

const APP = process.env.APP || 'http://127.0.0.1:3018', { SHOTS } = process.env; if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const MONTHLY = [14990, 19990, 24990, 29990, 34990, 39990, 44990, 49990, 54990, 59990], CYCLES = { monthly: ['Mensal', 1], quarterly: ['Trimestral', 3], yearly: ['Anual', 12] };
const price = (code, c) => { const m = MONTHLY[Number(code.slice(6)) / 100 - 1]; return c === 'monthly' ? m : Math.floor(m * (c === 'quarterly' ? 3 * 0.95 : 12 * 0.85) / 100) * 100; };
const plans = MONTHLY.map((_, i) => ({ id: `p${i}`, code: `plano_${(i + 1) * 100}`, name: `PLANO ${(i + 1) * 100}`, description: null, sort_order: i, is_custom: false, published: true, sellable: true }));
const prices = plans.flatMap((p) => Object.keys(CYCLES).map((cycle) => ({ id: `${p.id}-${cycle}`, plan_id: p.id, cycle, amount_cents: price(p.code, cycle), version: 1, active: true })));
const ents = plans.map((p, i) => { const n = (i + 1) * 100; return { plan_id: p.id, max_units: n, max_concierges: Math.max(1, Math.floor(n / 200)), ocr_monthly: n * 10, whatsapp_monthly: n * 10, storage_mb: Math.max(5120, n * 25), feature_ocr: true, feature_whatsapp: true, feature_totem: true, feature_reports_plus: true }; });
const doc = { id: 'doc', kind: 'contrato_saas', version: '1.3', content_md: readFileSync('docs/legal/contrato-saas.md', 'utf8').replace(/\r\n/g, '\n').replace(/^---[\s\S]*?---\n+/, ''), sha256: 'a'.repeat(64), summary: null };
const brl = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/\s/g, ' '), N = (s) => s.replace(/\s+/g, ' ').trim();
const range = (o) => (o.min === o.max ? '1.000 unidades' : `${o.min} a ${o.max} unidades`), re = (s) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const user = { id: '00000000-0000-4000-8000-00000000000a', aud: 'authenticated', role: 'authenticated', email: 'teste@exemplo.invalid', email_confirmed_at: '2026-01-01T00:00:00Z', app_metadata: {}, user_metadata: {} };
const session = { access_token: 'e2e', refresh_token: 'e2e', token_type: 'bearer', expires_in: 36000, expires_at: Math.floor(Date.now() / 1000) + 36000, user };

const browser = await chromium.launch({ channel: 'msedge' });
async function open(width, { logged, rpc = {}, tables = {} } = {}) {
  const mobile = width < 500, ctx = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block', locale: 'pt-BR' });
  const s = { ctx, sent: [], errors: [], rpcs: [] };
  if (logged) await ctx.addInitScript((x) => localStorage.setItem('sb-e2e-teste-auth-token', JSON.stringify(x)), session);
  await ctx.addInitScript(() => { navigator.sendBeacon = () => true; window.__prints = 0; window.print = () => { window.__prints++; }; });
  await ctx.route('**/*', (r) => {
    const u = new URL(r.request().url()), json = (b) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(b) }), body = () => JSON.parse(r.request().postData() || 'null');
    if (u.pathname.startsWith('/api/')) { const b = body(); s.sent.push([u.pathname, b]); const o = offerForUnits(b?.units || b?.simulatedUnits || 0); return json({ ok: true, protocol: 'PC-TESTE', plan: o?.name, cycle: b?.cycle, amount_cents: b?.plan ? price(b.plan, b.cycle) : 0 }); }
    if (u.origin === new URL(APP).origin) return r.continue();
    if (!u.hostname.endsWith('supabase.co')) return r.abort();
    if (u.pathname.startsWith('/auth/v1/')) return json(user);
    const name = u.pathname.split('/').pop(); if (u.pathname.includes('/rpc/')) { s.rpcs.push([name, body()]); return json(name === 'legal_document_current' ? doc : typeof rpc[name] === 'function' ? rpc[name](body()) : rpc[name] ?? null); }
    return json({ plans, plan_prices: prices, plan_entitlements: ents, addon_services: [], ...tables }[name] ?? []);
  });
  s.page = await ctx.newPage(); s.page.setDefaultTimeout(15000); s.page.on('pageerror', (e) => s.errors.push(e.message));
  s.done = async () => { assert.deepEqual(s.errors, []); await ctx.close(); }; return s;
}
const noOverflow = async (page, what) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `rolagem lateral ${what}`);
const EDGES = [...new Set(OFFERS.flatMap((o) => [o.min, o.max]).concat(120, 301))].sort((a, b) => a - b);

try {
  for (const width of [1440, 390]) {
    const s = await open(width), { page } = s; await page.goto(`${APP}/planos`);
    const sim = page.locator('section[aria-labelledby="etapa-1"]'), num = sim.getByLabel('Número de unidades'), slider = sim.getByRole('slider'), group = sim.getByRole('group', { name: 'Escolher faixa de unidades' }), live = sim.locator('[aria-live="polite"]'), contract = page.getByLabel('Contrato preenchido'); await contract.waitFor();
    assert.deepEqual((await group.getByRole('button').allInnerTexts()), ['99', '100', '200', '300', '400', '500', '600', '700', '800', '900', '1.000', '1.000+']);
    // Tudo que mostra a faixa, conferido junto para uma quantidade e um ciclo.
    const check = async (u, cycle, full) => {
      const o = offerForUnits(u), total = price(o.code, cycle), [label, months] = CYCLES[cycle], m = price(o.code, 'monthly'), what = `${u} ${cycle} @${width}`, unit = brl(Math.round(m / o.max));
      assert.equal(await num.inputValue(), String(u), what); assert.equal(await slider.inputValue(), String(u), what); assert.equal(await sim.getByRole('radio', { name: label }).getAttribute('aria-checked'), 'true');
      assert.equal(N(await live.innerText()), `${u.toLocaleString('pt-BR')} unidades: ${o.name}, ${brl(m)} por mês, apenas ${unit} por unidade no teto da faixa.`, what);
      const on = group.locator('[aria-pressed="true"]'); assert.equal(await on.count(), 1, what); assert.equal(await on.getAttribute('aria-label'), `${o.number.toLocaleString('pt-BR')}: ${o.name}, ${range(o)}`, what);
      const card = N(await sim.locator('.border-champagne').first().innerText()); for (const t of [o.name, range(o), `${brl(cycle === 'monthly' ? total : Math.round(total / months))} /mês`, `Apenas ${unit} por unidade/mês`, `(${o.max.toLocaleString('pt-BR')} unidades)`, `Até ${o.max} unidades`, `Contratar ${o.name} (Começar 1 Mês Grátis)`]) assert.match(card, re(t), what); if (months > 1) assert.match(card, re(`${brl(total)} a cada ${months} meses`), what);
      const row = sim.locator('tr[aria-current="true"]'); assert.equal(await row.count(), 1, what); assert.equal(await row.locator('th').innerText(), o.name); assert.equal(await row.locator('td').first().innerText(), o.min === o.max ? '1.000' : `${o.min}–${o.max}`); assert.match(N(await row.innerText()), re(brl(m)));
      if (full) { const c = N(await contract.innerText()); for (const t of [`Plano Escolhido: ${o.name} (${label.toLowerCase()})`, `Faixa de Unidades: ${o.min < o.max ? 'de ' : ''}${range(o)}`, `até ${o.max} unidades e`, `${unit} por unidade/mês`]) assert.match(c, re(t), what); assert.match(N(await page.locator('section[aria-labelledby="etapa-4"]').innerText()), re(`contratação do plano ${o.name} (${label.toLowerCase()})`), what); }
    };
    for (const cycle of Object.keys(CYCLES)) { await sim.getByRole('radio', { name: CYCLES[cycle][0] }).click(); for (const u of EDGES) { await num.fill(String(u)); await check(u, cycle, [1, 99, 100, 301, 999, 1000].includes(u)); } }
    // Trocar o ciclo mantém a quantidade digitada; atalhos e quadro selecionam a faixa certa.
    await num.fill('345'); for (const c of ['monthly', 'yearly', 'quarterly', 'monthly']) { await sim.getByRole('radio', { name: CYCLES[c][0] }).click(); await check(345, c); }
    for (const o of OFFERS) { await group.getByRole('button', { name: `${o.number.toLocaleString('pt-BR')}: ${o.name},` }).click(); await check(o.number, 'monthly'); await num.fill('5'); await sim.getByRole('button', { name: `Selecionar ${o.name}`, exact: true }).click(); await check(o.number, 'monthly'); }
    await slider.focus(); await group.getByRole('button', { name: /^300:/ }).click(); await slider.focus(); await page.keyboard.press('ArrowLeft'); await page.waitForTimeout(80); await check(299, 'monthly'); await page.keyboard.press('ArrowRight'); await page.waitForTimeout(80); await check(300, 'monthly');
    // Acima de 1.000: orçamento. Zero, negativo, fração e vazio: nenhuma faixa.
    for (const u of ['1001', '5000']) { await num.fill(u); await sim.getByRole('heading', { name: 'Acima de 1.000 unidades: sob orçamento' }).waitFor(); assert.equal(await sim.locator('tr[aria-current="true"]').count(), 0); assert.equal(await group.locator('[aria-pressed="true"]').innerText(), '1.000+'); }
    for (const bad of ['0', '-5', '99.5', '']) { await num.fill(bad); await sim.getByText('Informe um número inteiro de unidades, a partir de 1, para ver').waitFor(); assert.equal(await num.inputValue(), bad); assert.equal(await num.getAttribute('aria-invalid'), 'true'); assert.equal(await sim.locator('[aria-current="true"], .border-champagne h3').count(), 0, bad); assert.equal(await group.locator('[aria-pressed="true"]').count(), 0); assert.equal(await sim.getByRole('button', { name: /^Contratar/ }).count(), 0); assert.ok(await page.getByRole('button', { name: 'Enviar pedido de contratação' }).isDisabled()); }
    await num.fill('301'); await check(301, 'monthly', true); await noOverflow(page, `/planos ${width}`); if (SHOTS) { await sim.screenshot({ path: `${SHOTS}/simulador-301-${width}.png` }); }
    // Pedido: campo opcional preservado, corpo com o identificador interno e resultado igual ao da tela.
    const st = page.locator('section[aria-labelledby="etapa-2"]'); assert.equal(await st.getByLabel('Número de unidades (opcional)').inputValue(), '301');
    await st.getByLabel('Número de unidades (opcional)').fill('400'); await check(400, 'monthly', true); await st.getByLabel('Número de unidades (opcional)').fill(''); await check(400, 'monthly'); await st.getByLabel('Número de unidades (opcional)').fill('301');
    await st.getByLabel('Nome do condomínio').click(); await page.keyboard.type('Condomínio Fictício'); assert.equal(await st.getByLabel('Nome do condomínio').inputValue(), 'Condomínio Fictício', 'digitação contínua, sem perder o foco'); await num.click(); await page.keyboard.press('Control+A'); await page.keyboard.type('412'); await check(412, 'monthly'); await num.fill('301'); await st.getByLabel('Nome completo do representante').fill('Pessoa Fictícia'); await st.getByLabel('E-mail').fill('teste@exemplo.invalid'); await page.getByRole('checkbox').check();
    if (SHOTS) { await contract.evaluate((e) => { const h = [...e.querySelectorAll('p, li')].find((x) => /Plano Escolhido/.test(x.textContent)); e.scrollTop = h.offsetTop - e.offsetTop - 40; }); await contract.screenshot({ path: `${SHOTS}/contrato-301-${width}.png` }); await contract.evaluate((e) => { e.scrollTop = e.querySelector('table').offsetTop - e.offsetTop - 40; }); await contract.screenshot({ path: `${SHOTS}/contrato-anexo-${width}.png` }); }
    await page.getByRole('button', { name: 'Imprimir contrato' }).click(); assert.equal(await page.evaluate(() => window.__prints), 1);
    await page.emulateMedia({ media: 'print' }); assert.match(N(await contract.innerText()), /Plano Escolhido: PLANO 300 \(mensal\).*Faixa de Unidades: de 300 a 399 unidades/); await page.emulateMedia({ media: 'screen' });
    await page.getByRole('button', { name: 'Enviar pedido de contratação' }).click(); await page.getByText('PC-TESTE').waitFor(); const [path, b] = s.sent.find((x) => x[0] === '/api/plan-request'); assert.equal(path, '/api/plan-request'); assert.deepEqual([b.plan, b.cycle, b.units, b.simulatedUnits], ['plano_400', 'monthly', 301, 301]);
    assert.match(N(await page.locator('section[aria-labelledby="etapa-4"]').innerText()), /PC-TESTE recebido: PLANO 300, mensal, R\$ 299,90 por ciclo/);
    await page.getByRole('button', { name: 'Ativar o mês grátis com este plano' }).click(); await page.waitForURL(/\/cadastro/); assert.equal(decodeURIComponent(new URL(page.url()).search), '?next=/onboarding?plano=plano_400&ciclo=monthly&unidades=301'); assert.deepEqual(s.errors, []);
    // Links: quantidade manda; identificador antigo sem quantidade abre a mesma linha de preço.
    for (const [q, u] of [['?unidades=301', '301'], ['?plano=plano_400', '300'], ['?plano=plano_100', '99'], ['?plano=plano_1000', '900'], ['?plano=plano_1000&unidades=1000', '1000'], ['?unidades=99.5', '120'], ['', '120']]) { await page.goto(`${APP}/planos${q}`); await num.waitFor(); assert.equal(await num.inputValue(), u, q); }
    await s.done(); console.log(`ok /planos @${width}: ${EDGES.length} quantidades × 3 ciclos, atalhos, quadro, controle, inválidos, contrato, impressão e pedido simulado`);
  }

  // Cadastro e prévia final do contrato (sessão e servidor simulados; respostas do servidor conferidas em tests/db).
  for (const width of [1440, 390]) {
    const T = '00000000-0000-4000-8000-0000000000aa'; let tenant = null, draft = { step: 2, request_id: '00000000-0000-4000-8000-0000000000bb', updated_at: '2026-12-23T00:00:00Z', data: { name: 'Condomínio Fictício', slug: 'cond-ficticio', document: '11444777000161' } };
    const s = await open(width, { logged: true, rpc: { my_context: { user_id: user.id, email: user.email, email_verified: true, platform_admin: false, tenants: tenant ? [] : [{ tenant_id: T, slug: 'cond-ficticio', name: 'Condomínio Fictício', role: 'admin', status: 'active', tenant_status: 'active', permissions: ['billing', 'settings'] }] },
      onboarding_state: () => ({ draft, tenant, now: '2026-12-23T00:00:00Z', trial_end_preview: '2027-01-23T00:00:00Z' }), slug_available: true, onboarding_reset: null,
      onboarding_save: (b) => { draft = { ...draft, step: b.p_step, data: b.p_data }; return draft; },
      provision_tenant: (b) => { const o = offerForUnits(Number(draft.data.units)); tenant = { tenant_id: T, slug: 'cond-ficticio', name: 'Condomínio Fictício', plan: o.name, cycle: b.p_cycle, status: 'trialing', trial_started_at: '2026-12-23T00:00:00Z', trial_ends_at: '2027-01-23T00:00:00Z' }; return { tenant_id: T, slug: 'cond-ficticio', replayed: false }; },
      contract_quote: (b) => { const o = offerForUnits(301); return { terms: { source: 'catalog', plan_name: o.name, plan_code: b.p_plan_code, cycle: b.p_cycle, amount_cents: price(b.p_plan_code, b.p_cycle), limits: { max_units: o.max, min_units: o.min, max_concierges: 2 }, trial_ends_at: null }, document: doc, contractor: { name: 'Condomínio Fictício', document: null }, subscription: null, active: null }; } } }), { page } = s;
    await page.goto(`${APP}/onboarding?plano=plano_400&ciclo=monthly&unidades=301`); const units = page.getByLabel('Número de unidades do condomínio'); await units.waitFor(); const main = page.locator('main');
    for (const u of EDGES) { await units.fill(String(u)); const o = offerForUnits(u), t = N(await main.innerText()); assert.match(t, re(`Plano indicado: ${o.name} (${range(o)}) — ${brl(price(o.code, 'monthly'))} por mês`), `${u}`); assert.match(t, re(`${o.name} · Mensal ${range(o)}`)); assert.match(t, re(`Até ${o.max} unidades`)); }
    await units.fill('0'); assert.doesNotMatch(await main.innerText(), /Plano indicado/); assert.ok(await page.getByRole('button', { name: 'Revisar e ativar' }).isDisabled()); await units.fill('1001'); await page.getByText('Acima de 1.000 unidades o plano é').waitFor();
    await page.getByRole('group', { name: 'Escolher faixa de unidades' }).getByRole('button', { name: /^300:/ }).click(); assert.equal(await units.inputValue(), '300'); await units.fill('301'); await noOverflow(page, `cadastro ${width}`); if (SHOTS) await page.screenshot({ path: `${SHOTS}/cadastro-301-${width}.png`, fullPage: true });
    await page.getByRole('button', { name: 'Revisar e ativar' }).click(); await page.getByRole('heading', { name: 'Revise e ative o mês grátis' }).waitFor(); assert.match(N(await main.innerText()), /Plano PLANO 300 \(300 a 399 unidades\) Unidades informadas 301/); await page.getByRole('checkbox').check(); await page.getByRole('button', { name: 'Confirmar e ativar mês grátis' }).click(); await page.getByRole('heading', { name: 'Seu condomínio está pronto!' }).waitFor(); assert.match(N(await main.innerText()), /Plano após o teste PLANO 300 · Mensal/);
    const saved = s.rpcs.find((x) => x[0] === 'onboarding_save')[1].p_data, prov = s.rpcs.find((x) => x[0] === 'provision_tenant')[1]; assert.equal(saved.units, '301'); assert.equal(prov.p_plan_code, 'plano_400'); assert.equal(prov.p_request_id, draft.request_id);
    for (const cycle of Object.keys(CYCLES)) { await page.goto(`${APP}/contratar?plano=plano_400&ciclo=${cycle}`); const c = page.getByLabel('Texto completo do contrato'); await c.waitFor(); const t = N(await c.innerText()); assert.match(t, /Plano Escolhido: PLANO 300/); assert.match(t, /Faixa de Unidades: de 300 a 399 unidades/); assert.match(t, /PLANO 300 300 a 399 R\$ 299,90 R\$ 0,75/); const top = N(await main.innerText()); assert.match(top, re(`PLANO 300 · ${CYCLES[cycle][0]} ${brl(price('plano_400', cycle))} por ciclo`)); assert.match(top, /Unidades: 399/); }
    await noOverflow(page, `contratar ${width}`); assert.deepEqual(s.sent.filter((x) => !/funnel/.test(x[0])), [], 'nenhum envio'); await s.done(); console.log(`ok cadastro e /contratar @${width}: mesma faixa, preço e identificador`);
  }
  // Plano e assinatura: quem contratou pela tabela nova vê os nomes dela; os demais continuam com a leitura original.
  for (const width of [1440, 390]) for (const [offer_units, name, options, suggested] of [[399, 'PLANO 300', ['PLANO 99 — 1 a 99 unidades', 'PLANO 300 — 300 a 399 unidades', 'PLANO 900 — 900 a 999 unidades'], 'PLANO 300'], [1000, 'PLANO 1000', ['PLANO 1000 — 1.000 unidades'], 'PLANO 300'], [null, 'PLANO 400', ['PLANO 100 — 1 a 100 unidades', 'PLANO 400 — 301 a 400 unidades', 'PLANO 1000 — 901 a 1.000 unidades'], 'PLANO 400']]) {
    const T = '00000000-0000-4000-8000-0000000000aa', code = offer_units === 1000 ? 'plano_1000' : 'plano_400', at = '2027-01-23T00:00:00Z';
    const s = await open(width, { logged: true, tables: { tenants: { id: T, slug: 'cond-ficticio', name: 'Condomínio Fictício', status: 'active', timezone: 'America/Sao_Paulo' } }, rpc: { my_context: { user_id: user.id, email: user.email, email_verified: true, platform_admin: false, tenants: [{ tenant_id: T, slug: 'cond-ficticio', name: 'Condomínio Fictício', role: 'admin', status: 'active', tenant_status: 'active', commercial_state: 'full', permissions: ['billing', 'settings', 'team', 'approve'] }] }, tenant_modules: [], staff_package_flags: [], access_requests_pending_count: 0,
      subscription_overview: { status: 'trialing', commercial_state: 'full', now: '2026-12-26T00:00:00Z', trial_started_at: '2026-12-23T00:00:00Z', trial_ends_at: at, plan: { code, name }, offer_units, cycle: 'monthly', price_cents: price(code, 'monthly'), next_plan: null, usage: { units: 301, concierges: 1, ocr: 0, whatsapp: 0 }, entitlements: { max_units: 400, max_concierges: 2, ocr_monthly: 4000, whatsapp_monthly: 4000, feature_ocr: true, feature_whatsapp: true } }, contract_overview: { state: 'none', acceptances: [], can_manage: true } } }), { page } = s;
    await page.goto(`${APP}/c/cond-ficticio/configuracoes?m=plano`); const main = page.locator('main').last(); await main.getByText('Trocar de plano').waitFor(); const list = page.getByLabel('Plano', { exact: true }); await list.waitFor();
    const all = (await list.locator('option').allInnerTexts()).map(N); for (const o of options) assert.ok(all.includes(o), `${o} em ${all}`); assert.equal(all.length, 10); assert.equal(N(await list.locator('option:checked').innerText()).split(' — ')[0], name); const t = N(await main.innerText()); assert.match(t, re(`${name} · Mensal`)); assert.match(t, re(`a faixa indicada é ${suggested}.`)); await noOverflow(page, `assinatura ${width}`); await s.done();
  }
  console.log('ok plano e assinatura: contratação nova e anterior, 1440 e 390');
  console.log('OK tier-offers');
} finally { await browser.close(); }
