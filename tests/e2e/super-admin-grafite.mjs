// Super Admin › visual Grafite (claro/escuro) com build local e Supabase simulado: dados fictícios, nenhuma escrita.
//   VITE_SUPABASE_URL=https://e2e-teste.supabase.co VITE_SUPABASE_ANON_KEY=anon-e2e vite build --outDir /tmp/pp-dist-e2e
//   node tests/static-gzip-server.mjs /tmp/pp-dist-e2e 3018 &  APP=http://127.0.0.1:3018 node tests/e2e/super-admin-grafite.mjs
// Opcionais: BEFORE=http://... (build anterior: compara menus, textos e chamadas por papel) e SHOTS=<pasta>.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from '@playwright/test';

const APP = process.env.APP || 'http://127.0.0.1:3018', { BEFORE, SHOTS } = process.env;
const KEY = 'portaria-prime:super-admin:theme:v1';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AT = '2026-12-20T12:00:00Z', NAME = 'Residencial Fictício das Palmeiras Imperiais do Setor Norte';
const session = { access_token: 'e2e', refresh_token: 'e2e', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 36000,
  user: { id: id(1), email: 'pessoa@e2e.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, factors: [] } };
// Mesmas capacidades de public.platform_context().
const CAPS = {
  owner: 'tenants users team notifications orders incidents audit contacts plans trial_extend tenant_status membership_status team_role incident_resolve notification_retry plan_limits plan_publish plan_price contact_status courtesy_grant courtesy_revoke password_reset quotes quote_manage costs costs_manage legal legal_manage support support_manage organizations organizations_manage modules_manage devices devices_release billing_providers_manage comodato comodato_manage overview trials'.split(' '),
  support: 'tenants users notifications contacts membership_status notification_retry contact_status password_reset support support_manage quotes devices comodato overview trials'.split(' '),
  finance: 'tenants orders incidents contacts plans trial_extend incident_resolve contact_status courtesy_grant courtesy_revoke quotes quote_manage costs costs_manage legal organizations billing_providers_manage comodato comodato_manage overview trials'.split(' '),
  auditor: 'tenants users team notifications orders incidents audit contacts plans quotes costs legal support organizations devices comodato overview trials'.split(' '),
};
const base = { id: id(10), tenant_id: id(10), name: NAME, slug: 'palmeiras-imperiais', status: 'active', plan_code: 'plano_400', subscription_status: 'trialing', commercial_state: 'full',
  trial_state: 'active', trial_ends_at: '2027-01-20T12:00:00Z', period_end: null, created_at: AT };
const LISTS = {
  tenants: Array.from({ length: 25 }, (_, i) => ({ ...base, id: id(10 + i), name: i ? `Condomínio Teste ${i}` : NAME })), trials: [base],
  plans: [{ id: id(50), name: 'PLANO 400', code: 'plano_400', published: true, prices: [{ cycle: 'monthly', amount_cents: 129900 }], entitlements: { max_units: 400, whatsapp_monthly: 8000, feature_ocr: true } }],
  orders: [{ id: id(60), tenant_id: id(10), status: 'pending', amount_cents: 123456789, cycle: 'yearly', kind: 'renewal', paid_at: null, created_at: AT }],
  incidents: [{ id: id(61), order_id: id(60), kind: 'amount_mismatch', resolved_at: null, created_at: AT }],
  users: [{ id: id(70), user_id: id(70), full_name: 'Pessoa Fictícia', email: 'p***@e2e.invalid', tenant_id: id(10), role: 'admin', status: 'active' }],
  team: [{ id: id(71), user_id: id(71), full_name: 'Equipe Fictícia', email: 'e***@e2e.invalid', role: 'support', active: true }],
  notifications: [{ id: id(80), tenant_id: id(10), event: 'package_received', channel: 'email', recipient: 'p***@e2e.invalid', status: 'failed', retryable: true, attempts: 5, next_attempt_at: null }],
  contacts: [{ id: id(81), name: 'Contato Fictício', email: 'c***@e2e.invalid', phone: null, source: 'landing', status: 'novo', created_at: AT, message: 'Mensagem de teste' }], audit: [],
};
const OVERVIEW = { tenants_total: 4, tenants_active: 4, trial_active: 2, trial_expired: 2, paid_cents: 0, orders_pending: 1, incidents_open: 2, jobs_failed: 1497, contacts_total: 1 };
const RPC = {
  my_context: () => ({ user_id: id(1), email: session.user.email, email_verified: true, platform_admin: true,
    tenants: [{ tenant_id: id(10), slug: 'palmeiras-imperiais', name: NAME, role: 'admin', tenant_status: 'active', permissions: [], timezone: 'America/Sao_Paulo' }] }),
  platform_list: (a) => ({ rows: LISTS[a.p_section] || [], total: a.p_section === 'tenants' ? 60 : (LISTS[a.p_section] || []).length }),
  funnel_summary: () => [['landing_view', 289], ['pricing_view', 6], ['cta_trial_click', 4], ['signup_started', 35], ['signup_completed', 16]].map(([event, visitors]) => ({ event, visitors })),
  platform_tenant_detail: () => ({ tenant: base, subscription: { status: 'trialing', plan_code: 'plano_400', trial_ends_at: base.trial_ends_at }, counts: { members: 12, units: 400, concierges: 1 }, courtesies: [] }),
  platform_tenant_modules: () => ({ modules: [{ key: 'visitors', name: 'Visitantes', phase: '1', available: true, requires_hardware: false, enabled: false, explicit: false, version: null, reason: null, updated_at: null }], audit: [] }),
  platform_health: () => ({ as_of: AT, hours: [], items: [{ key: 'banco', label: 'Banco de dados', source: 'Conexões e transações do PostgreSQL', at: AT, state: 'normal', oldest: null, errors: null, ms: null, metrics: { conexoes: 9 }, cause: null, next: null, view: null }, { key: 'avisos', label: 'Fila de avisos', source: 'Avisos aguardando envio', at: AT, state: 'degradado', oldest: AT, errors: 2, ms: null, metrics: {}, cause: 'Causa fictícia.', next: 'Passo fictício.', view: 'avisos' }] }),
  platform_continuity: () => ({ as_of: AT, items: [] }),
  platform_meta_channel: () => ({ active: false }), platform_package_mandates: () => ({ admins: [], mandates: [] }),
  org_platform_list: () => [{ id: id(90), name: 'Administradora Fictícia', status: 'active', document: '11222333000181', members_active: 2, created_at: AT, links: [{ id: id(91), tenant_name: NAME, status: 'active', source: 'platform' }] }],
  platform_devices: () => ({ release: null, tenants: [{ tenant_id: id(10), tenant_name: NAME, total: 1, unmanaged: 0, by_state: { active: 1 } }] }),
  platform_comodato_list: () => [],
  commercial_overview: () => ({ costs: [{ key: 'whatsapp', label: 'WhatsApp por aviso', unit: 'cents', value: 3.5, source: 'Meta', updated_at: AT, updated_by: null }], missing: ['ocr'],
    policy: { discount_pct: 5, campaign_active: false, criteria_text: null, updated_at: AT }, drafts: [], plans: [{ code: 'plano_400', name: 'PLANO 400', is_custom: false, price_month_cents: 129900, typical: null, high: null }] }),
  platform_meta_costs: (a) => ({ month: a.p_month, today: '2026-12-23', without_channel: 3, tenants: [] }),
  quote_list: () => ({ total: 40, rows: [{ id: id(95), protocol: 'ORC-0001', org_name: 'Organização Fictícia de Nome Bastante Longo Ltda', has_attachment: true, units: 1200, budget_cents: 987654321, budget_cycle: 'yearly', status: 'recebida', created_at: AT }] }),
  legal_entity_status: () => ({ complete: false, missing: ['legal_name'], entity: {} }), platform_legal_docs: () => [], platform_privacy_terms: () => [], platform_contract_signatures: () => [],
  platform_contract_acceptances: () => [{ id: id(96), tenant_name: NAME, kind: 'contrato', status: 'accepted', document_version: '1.2', plan: 'plano_400', cycle: 'monthly', amount_cents: 129900,
    representative: 'P*** F***', representative_email: 'p***@e2e.invalid', ip: '10.0.*.*', accepted_at: AT, email_verified_at: null }],
  support_admin_list: () => ({ total: 1, rows: [{ id: id(97), protocol: 'SUP-0001', subject: 'Chamado fictício', awaiting_team: true, tenant_name: NAME, category: 'outro', kind: 'duvida', created_at: AT, priority: 'urgente', status: 'aberto' }] }),
  support_metrics: () => ({ opened: 3, first_response: { median_h: 2, avg_h: 3, n: 3 }, resolution: { median_h: 5, avg_h: 30, n: 2 }, backlog: {}, by_category: [] }), support_settings_get: () => null,
  billing_provider_config: () => ({ enabled: ['asaas'], default: 'asaas' }),
  platform_ocr_policies: () => ({ global_on: false, pilot: null, non_current_outside_pilot: 0, policies: [], history: [] }),
};

const browser = await chromium.launch({ channel: 'msedge' });
async function open(app, { role = 'owner', width = 1440, height = 900, path = '/admin', overview = OVERVIEW, theme, blocked, reduced, ready = true } = {}) {
  const mobile = width < 600;
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block', locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', reducedMotion: reduced ? 'reduce' : 'no-preference' });
  await ctx.addInitScript(([s, k, t, b]) => {
    localStorage.setItem('sb-e2e-teste-auth-token', JSON.stringify(s));
    if (t && !sessionStorage.getItem('e2e')) { localStorage.setItem(k, t); sessionStorage.setItem('e2e', '1'); }
    if (b) for (const m of ['getItem', 'setItem']) { const o = Storage.prototype[m]; Storage.prototype[m] = function (key, ...r) { if (key === k) throw new DOMException('bloqueado', 'SecurityError'); return o.call(this, key, ...r); }; }
  }, [session, KEY, theme, blocked]);
  const page = await ctx.newPage(); page.setDefaultTimeout(12000);
  await page.clock.setFixedTime(new Date('2026-12-23T13:00:00Z'));
  const log = [], requests = [], errors = [], writes = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => { if (!r.url().startsWith('data:')) requests.push(r.url()); });
  await page.route('**/*', async (r) => {
    const u = new URL(r.request().url());
    if (u.origin === new URL(app).origin && !u.pathname.startsWith('/api/')) return r.continue();
    const json = (b) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(b) });
    const fn = u.pathname.match(/\/rest\/v1\/rpc\/(\w+)$/)?.[1];
    if (u.pathname.startsWith('/auth/v1/')) return json({ ...session, ...session.user });
    if (fn) {
      const args = JSON.parse(r.request().postData() || '{}'); log.push(`${fn} ${JSON.stringify(args)}`);
      if (/_(action|save|set|publish|release|transition|link|reply|revert)$|platform_change_plan/.test(fn)) writes.push(fn);
      if (fn === 'platform_context') return json({ user_id: id(1), role: CAPS[role] ? role : null, capabilities: CAPS[role] || [] });
      if (fn === 'platform_overview') return json(overview);
      return json(RPC[fn] ? RPC[fn](args) : null);
    }
    if (u.hostname.endsWith('supabase.co')) return json([]);
    return r.abort();
  });
  await page.goto(app + path);
  if (ready) { await page.getByRole('heading', { name: 'Administração global' }).waitFor(); await settle(page); }
  return { ctx, page, log, requests, errors, writes, done: async () => { assert.deepEqual(errors, []); assert.deepEqual(writes, [], 'nenhuma escrita'); await ctx.close(); } };
}
/** Espera a tela parar de mudar (sem indicador de carregamento e com o mesmo conteúdo por 150 ms). */
const settle = async (page) => {
  let last = null, same = 0;
  for (let i = 0; i < 200 && same < 3; i++) { const now = await page.evaluate(() => document.querySelector('.animate-spin') ? null : document.body.textContent); same = now !== null && now === last ? same + 1 : 0; last = now; await page.waitForTimeout(50); }
  assert.ok(same >= 3, 'tela não estabilizou');
};
const NAV = 'nav[aria-label="Áreas da administração global"]';
const menu = (page) => page.locator(`${NAV} button`).evaluateAll((b) => b.map((x) => x.textContent.trim()));
const words = (page) => page.evaluate(() => {
  const m = document.querySelector('main').cloneNode(true); m.querySelectorAll('nav, header, script').forEach((e) => e.remove());
  const w = [], walk = document.createTreeWalker(m, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) w.push(...walk.currentNode.data.split(/\s+/).filter(Boolean));
  return w.sort();
});
const shot = async (page, name, full) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: !!full }); };
const noSideScroll = async (page, what) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, `rolagem horizontal: ${what}`);
const step = (s) => console.log(`ok ${s}`);
const root = (page) => page.locator('.pp-super-admin');

/** Texto visível com contraste abaixo de 4,5:1 contra o fundo real (gradiente: confere todas as pontas). */
const lowContrast = (page) => page.evaluate(() => {
  const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const rgb = (c) => { cv.clearRect(0, 0, 1, 1); cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); const d = cv.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const out = [];
  for (const e of document.querySelectorAll('.pp-super-admin *')) {
    if (!e.getClientRects().length || e.closest(':disabled') || ![...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) continue;
    let ends = [[255, 255, 255]]; const stack = [];
    for (let p = e; p; p = p.parentElement) {
      const s = getComputedStyle(p), g = s.backgroundImage.match(/rgb\([^)]+\)/g);
      if (g) { ends = g.map((x) => rgb(x).slice(0, 3)); break; }
      const c = rgb(s.backgroundColor); if (c[3] > 0) stack.unshift(c); if (c[3] === 1) break;
    }
    for (let bg of ends) {
      for (const c of stack) bg = bg.map((v, i) => v * (1 - c[3]) + c[i] * c[3]);
      const r = ratio(rgb(getComputedStyle(e).color).slice(0, 3), bg); if (r < 4.5) out.push(`${e.textContent.trim().slice(0, 40)} ${r.toFixed(2)}`);
    }
  }
  return [...new Set(out)];
});

try {
  // 1. Antes × depois: destinos, permissões, textos e chamadas ao servidor, por papel e por seção.
  if (BEFORE) for (const role of [...Object.keys(CAPS), 'sem-papel']) {
    if (role === 'sem-papel') {
      for (const app of [BEFORE, APP]) {
        const s = await open(app, { role, ready: false }); await s.page.getByText('Sua conta não tem acesso global à plataforma.').waitFor();
        assert.equal(await s.page.locator(NAV).count(), 0); await s.done();
      }
      step('sem papel global: continua bloqueado'); continue;
    }
    const a = await open(BEFORE, { role }), b = await open(APP, { role });
    const ma = await menu(a.page), mb = await menu(b.page);
    assert.deepEqual([...mb].sort(), [...ma].sort(), `menu de ${role}`);
    // Começa pela segunda área: na versão anterior, tocar na área já aberta esvaziava a tela (ver o caso próprio abaixo).
    for (const label of [...ma.slice(1), ma[0]]) {
      for (const s of [a, b]) { s.log.length = 0; await s.page.locator(NAV).getByRole('button', { name: label, exact: true }).click(); await settle(s.page); }
      assert.deepEqual(b.log, a.log, `chamadas em ${role} › ${label}`);
      const extra = await words(b.page), missing = [];
      for (const w of await words(a.page)) { const i = extra.indexOf(w); if (i < 0) missing.push(w); else extra.splice(i, 1); }
      assert.deepEqual(missing, [], `texto perdido em ${role} › ${label}`);
      assert.deepEqual(extra, label === 'Visão geral' ? ['Operação'] : [], `texto novo em ${role} › ${label}`);
      await noSideScroll(b.page, `${role} › ${label}`);
    }
    await a.done(); await b.done(); step(`${role}: ${ma.length} destinos, textos e chamadas idênticos`);
  }

  // 2. Nulo continua fora da tela; zero e valores enormes aparecem inteiros.
  {
    const s = await open(APP, { width: 360, height: 800, overview: { tenants_total: 1234567, tenants_active: 0, trial_active: null, trial_expired: 0, paid_cents: 98765432109, jobs_failed: 0, incidents_open: null, orders_pending: 123456789, contacts_total: 7 } });
    const t = (await s.page.locator('[data-tour="platform-results"]').innerText()).replace(/\u00a0/g, ' ');
    for (const v of ['1234567', 'R$ 987.654.321,09', '123456789', 'Testes expirados']) assert.ok(t.includes(v), v);
    assert.doesNotMatch(t, /Testes ativos|Incidentes abertos|null/);
    const cut = await s.page.locator('.sa-value').evaluateAll((e) => e.filter((x) => x.scrollWidth > x.clientWidth + 1).map((x) => x.textContent)); assert.deepEqual(cut, [], 'valor cortado');
    await noSideScroll(s.page, 'valores grandes'); await shot(s.page, 'valores-grandes-360', true); await s.done(); step('zeros, nulos e valores longos');
  }

  // 3. Trocar tema, recolher e mudar a largura não remonta, não consulta, não envia e não perde nada.
  {
    const s = await open(APP), { page } = s;
    assert.equal(await root(page).getAttribute('data-theme'), 'dark', 'primeira visita escura');
    await page.locator(NAV).getByRole('button', { name: 'Condomínios', exact: true }).click(); await settle(page);
    await page.getByLabel('Busca').fill('rascunho não enviado'); await page.getByLabel('De (UTC)').fill('2026-12-01'); await page.getByLabel('Até (UTC, inclusivo)').fill('2026-12-10');
    await page.getByRole('button', { name: 'Próxima página' }).click(); await settle(page);
    await page.getByRole('button', { name: 'Alterar situação' }).first().click();
    const dialog = page.getByRole('dialog'); await dialog.getByLabel('Nova situação').selectOption('suspended'); await dialog.getByLabel(/Justificativa/).fill('Formulário preenchido e não salvo');
    await shot(page, 'escuro-desktop-modal');
    const url = page.url(); s.log.length = 0; s.requests.length = 0;
    await page.evaluate(() => { document.querySelectorAll('.pp-super-admin, .pp-super-admin *').forEach((e) => { e.__mark = 1; }); window.__submits = 0; document.addEventListener('submit', () => window.__submits++, true); });
    const surface = () => page.evaluate(() => getComputedStyle(document.querySelector('[role="dialog"]')).backgroundColor);
    assert.equal(await surface(), 'rgb(25, 28, 40)');
    // O cabeçalho está sob o pop-up: aciona os controles visuais direto no elemento.
    await page.locator('.sa-theme button', { hasText: 'Claro' }).evaluate((b) => b.click()); await page.waitForTimeout(250); assert.equal(await surface(), 'rgb(255, 255, 255)');
    await shot(page, 'claro-desktop-modal');
    await page.getByRole('button', { name: 'Recolher menu' }).evaluate((b) => b.click()); await page.getByRole('button', { name: 'Expandir menu' }).waitFor();
    for (const w of [1024, 390, 1440]) { await page.setViewportSize({ width: w, height: 900 }); await page.waitForTimeout(80); }
    assert.equal(await dialog.getByLabel('Nova situação').inputValue(), 'suspended'); assert.equal(await dialog.getByLabel(/Justificativa/).inputValue(), 'Formulário preenchido e não salvo');
    await dialog.getByRole('button', { name: 'Fechar' }).click();
    assert.equal(await page.getByLabel('Busca').inputValue(), 'rascunho não enviado'); assert.equal(await page.getByLabel('De (UTC)').inputValue(), '2026-12-01');
    assert.match(await page.getByRole('status').filter({ hasText: 'registro(s)' }).innerText(), /página 2 de 3/);
    assert.equal(await page.locator(`${NAV} [aria-current="page"]`).textContent(), 'Condomínios');
    const kept = await page.evaluate(() => ['main', '[data-tour="platform-filters"] form', '[data-tour="platform-results"]', '[data-tour="platform-filters"] input'].every((q) => document.querySelector(q).__mark));
    assert.ok(kept, 'mesmos elementos, sem remontar'); assert.equal(await page.evaluate(() => window.__submits), 0); assert.equal(page.url(), url);
    assert.deepEqual(s.log, [], 'nenhuma consulta'); assert.deepEqual(s.requests, [], 'nenhuma requisição');
    await page.reload(); await page.getByRole('heading', { name: 'Administração global' }).waitFor(); await settle(page);
    assert.equal(await root(page).getAttribute('data-theme'), 'light', 'preferência mantida ao recarregar');
    assert.deepEqual(await page.evaluate(() => [document.documentElement.getAttribute('style') || '', document.body.getAttribute('style') || '']), ['', ''], 'html e body intactos');
    await s.done(); step('estado preservado, zero requisições, preferência gravada');
  }
  {
    const s = await open(APP, { blocked: true }); await s.page.getByRole('button', { name: 'Claro' }).click(); assert.equal(await root(s.page).getAttribute('data-theme'), 'light');
    await s.page.locator(NAV).getByRole('button', { name: 'Ajuda' }).click(); assert.equal(await root(s.page).getAttribute('data-theme'), 'light');
    await s.done(); step('armazenamento bloqueado: escolha vale em memória');
  }

  // 4. Outra área não herda o tema.
  if (BEFORE) {
    const look = async (app, theme) => {
      const s = await open(app, { path: '/app', theme, ready: false }); await s.page.getByRole('heading', { name: 'Escolha o condomínio' }).waitFor(); await settle(s.page);
      const v = await s.page.evaluate(() => [...document.querySelectorAll('html, body, main, main *')].map((e) => { const c = getComputedStyle(e); return [e.tagName, c.color, c.backgroundColor, c.borderColor, c.fontFamily, c.fontSize, c.colorScheme].join('|'); }));
      await s.done(); return v;
    };
    const ref = await look(BEFORE); for (const t of ['dark', 'light']) assert.deepEqual(await look(APP, t), ref);
    // Entrar no Super Admin escuro e voltar pela navegação interna também não deixa resto de tema.
    const s = await open(APP, { theme: 'dark' }); await s.page.getByRole('link', { name: 'Voltar aos condomínios' }).click(); await s.page.getByRole('heading', { name: 'Escolha o condomínio' }).waitFor();
    assert.equal(await s.page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(247, 245, 240)'); await s.done(); step('outra área idêntica com qualquer tema do Super Admin');
  }

  // 5. Fundo certo antes do JavaScript.
  for (const [theme, color] of [['dark', 'rgb(14, 16, 24)'], ['light', 'rgb(244, 245, 250)']]) {
    const s = await open(APP, { theme, ready: false, path: '/termos' });
    await s.page.route('**/assets/index-*.js', (r) => r.abort()); await s.page.goto(`${APP}/admin`, { waitUntil: 'domcontentloaded' });
    assert.equal(await s.page.evaluate(() => getComputedStyle(document.getElementById('root')).backgroundColor), color); await s.ctx.close();
  }
  step('sem clarão antes do JavaScript');

  // 6. Larguras do aceite (zoom de 200% = metade da área útil), nos dois temas.
  for (const theme of ['dark', 'light']) for (const [w, h] of [[1440, 900], [1366, 768], [1024, 768], [390, 844], [360, 800], [720, 450], [683, 384], [320, 640]]) {
    const s = await open(APP, { width: w, height: h, theme }), { page } = s, tag = `${theme === 'dark' ? 'escuro' : 'claro'}-${w}x${h}`;
    await noSideScroll(page, tag); await shot(page, `${tag}-visao-geral`, true);
    const small = await root(page).evaluate((r, touch) => [...r.querySelectorAll('button, a, select, input')].filter((e) => e.getClientRects().length && !e.closest('[inert]'))
      .filter((e) => e.getBoundingClientRect().height < (touch || !e.closest('.sa-nav') ? 44 : 38)).map((e) => e.textContent || e.name), w < 900);
    assert.deepEqual(small, [], `alvos pequenos em ${tag}`);
    const [op, hero] = await Promise.all(['.sa-operation', '.sa-hero'].map((q) => page.locator(q).boundingBox()));
    if (w < 900) assert.ok(op.y < hero.y, 'celular: Operação primeiro');
    else assert.ok(op.x > hero.x && Math.abs(op.y - hero.y) < 2 && Math.abs(hero.width / (hero.width + op.width) - 0.6) < 0.01, 'grade 60/40');
    assert.deepEqual(await lowContrast(page), [], `contraste em ${tag}`);
    // O estilo isolado precisa vencer os utilitários também no CSS de compatibilidade.
    const h2 = await page.locator('.sa-title > h2').evaluate((e) => parseFloat(getComputedStyle(e).fontSize)); assert.ok(w >= 1200 ? h2 >= 32 && h2 <= 38 : h2 >= 26 && h2 <= 38, `título ${h2}px em ${tag}`);
    if (w >= 1200) assert.deepEqual(await page.locator('.sa-side').evaluate((e) => { const c = getComputedStyle(e), r = e.getBoundingClientRect(); return [r.x, r.y, r.width, c.borderRadius]; }), [12, 12, 264, '18px']);
    await s.done();
  }
  step('dois temas em 8 tamanhos: sem rolagem lateral, alvos, grade e contraste');

  // 7. Lateral: recolhida com dicas, sobreposta entre 900 e 1199 e gaveta no celular.
  for (const theme of ['dark', 'light']) {
    const tag = theme === 'dark' ? 'escuro' : 'claro', s = await open(APP, { theme, height: 768, width: 1366 }), { page } = s;
    await page.locator(NAV).getByRole('button', { name: 'Ajuda' }).scrollIntoViewIfNeeded(); assert.equal(await page.evaluate(() => scrollY), 0, 'só a lateral rola');
    await page.getByRole('button', { name: 'Recolher menu' }).click(); assert.equal(Math.round((await page.locator('.sa-side').boundingBox()).width), 76);
    assert.equal(await page.locator(NAV).getByRole('button').count(), 21); // 20 áreas anteriores e Saúde do sistema
    await page.locator(NAV).getByRole('button', { name: 'Dispositivos' }).focus(); await page.locator('.sa-tip', { hasText: 'Dispositivos' }).waitFor();
    await page.locator(NAV).getByRole('button', { name: 'Planos' }).hover(); await page.locator('.sa-tip', { hasText: 'Planos' }).waitFor();
    await shot(page, `${tag}-desktop-barra-recolhida`);
    await page.setViewportSize({ width: 1024, height: 768 }); await page.getByRole('button', { name: 'Expandir menu' }).waitFor();
    const x = (await page.locator('main').boundingBox()).x; await page.getByRole('button', { name: 'Expandir menu' }).click(); await page.getByRole('button', { name: 'Recolher menu' }).waitFor();
    assert.equal(Math.round((await page.locator('.sa-side').boundingBox()).width), 264); assert.equal((await page.locator('main').boundingBox()).x, x, 'conteúdo não se move');
    await shot(page, `${tag}-1024-menu-sobreposto`); await page.keyboard.press('Escape'); await page.getByRole('button', { name: 'Expandir menu' }).click(); await page.mouse.click(800, 400); await page.getByRole('button', { name: 'Expandir menu' }).waitFor(); await s.done();

    const m = await open(APP, { theme, width: 390, height: 844 }), p = m.page, opener = p.getByRole('button', { name: 'Abrir menu' });
    assert.equal(await p.getByRole('dialog').count(), 0); await opener.click(); const drawer = p.getByRole('dialog', { name: 'Menu da administração global' }); await drawer.waitFor(); await p.waitForTimeout(260);
    const box = await drawer.boundingBox(); assert.ok(box.width <= 316 && Math.round(box.x) === 0); await shot(p, `${tag}-390-menu-aberto`);
    assert.equal(await p.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Fechar menu'); assert.ok(await p.locator('.sa-page').evaluate((e) => e.inert));
    assert.deepEqual(await lowContrast(p), [], 'contraste do menu');
    for (let i = 0; i < 24; i++) { await p.keyboard.press('Tab'); assert.ok(await p.evaluate(() => document.activeElement === document.body || !!document.activeElement.closest('.sa-side')), 'foco preso no menu'); }
    const closed = async () => { await drawer.waitFor({ state: 'hidden' }); await p.waitForFunction(() => document.activeElement?.classList.contains('sa-menu')); await p.waitForTimeout(220); };
    await p.keyboard.press('Escape'); await closed(); await opener.click(); await p.getByRole('button', { name: 'Fechar menu' }).click(); await closed();
    await opener.click(); await p.waitForTimeout(260); await p.touchscreen.tap(370, 500); await closed();
    await opener.click(); await drawer.getByRole('button', { name: 'Orçamentos e propostas' }).click(); await closed(); await settle(p); await p.getByRole('heading', { name: 'Orçamentos e propostas' }).waitFor();
    assert.ok(await p.locator('main .overflow-x-auto').evaluate((e) => e.scrollWidth > e.clientWidth), 'tabela rola no próprio contêiner'); await noSideScroll(p, 'tabela'); await shot(p, `${tag}-390-tabela`);
    await p.getByRole('button', { name: theme === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro' }).click(); assert.equal(await root(p).getAttribute('data-theme'), theme === 'dark' ? 'light' : 'dark'); await m.done();
  }
  step('lateral recolhida, sobreposta e gaveta: dicas, foco, Escape, toque fora e X');

  // 8. Filtros, limpar, tour e retorno.
  for (const width of [1440, 390]) {
    const s = await open(APP, { width, height: 844 }), { page } = s;
    s.log.length = 0; await page.getByLabel('De (UTC)').fill('2026-12-01'); await page.getByLabel('Até (UTC, inclusivo)').fill('2026-12-10'); await page.getByRole('button', { name: 'Aplicar filtros' }).click(); await settle(page);
    assert.deepEqual([...s.log].sort(), ['funnel_summary {"p_from":"2026-12-01","p_to":"2026-12-10"}', 'platform_overview {"p_from":"2026-12-01","p_to":"2026-12-10"}']);
    await page.getByRole('button', { name: 'Limpar' }).click(); await settle(page); assert.equal(await page.getByLabel('De (UTC)').inputValue(), '');
    await page.getByRole('button', { name: 'Iniciar tour opcional' }).click(); const d = page.getByRole('dialog'); await d.getByText('1/7 · Painel global').waitFor(); await page.locator('.ring-accent').first().waitFor();
    assert.deepEqual(await page.locator('.ring-accent').evaluateAll((e) => e.map((x) => [x.tagName, x.dataset.tour, x.getClientRects().length > 0])), [[width > 900 ? 'NAV' : 'BUTTON', 'platform-navigation', true]], 'tour destaca um alvo visível');
    await shot(page, `escuro-${width}-tour`);
    await page.keyboard.press('ArrowRight'); await d.getByText('2/7').waitFor(); await page.waitForFunction(() => document.querySelector('[data-tour="platform-filters"]')?.classList.contains('ring-accent'));
    await page.keyboard.press('ArrowLeft'); await d.getByText('1/7').waitFor(); await page.keyboard.press('Escape'); await d.waitFor({ state: 'hidden' }); assert.equal(await page.locator('.ring-accent').count(), 0);
    await page.getByRole('link', { name: 'Voltar aos condomínios' }).click(); await page.getByRole('heading', { name: 'Escolha o condomínio' }).waitFor(); await s.done();
  }
  step('filtros, limpar, tour e retorno');

  // Tocar na área já aberta (e o primeiro passo do tour, que navega para ela) recarrega uma vez, sem esvaziar a tela.
  {
    const s = await open(APP), { page } = s, item = (n) => page.locator(NAV).getByRole('button', { name: n, exact: true });
    s.log.length = 0; await item('Visão geral').click(); await settle(page); await page.getByText('Avisos com falha').waitFor(); assert.deepEqual(s.log.filter((l) => l.startsWith('platform_overview')).length, 1);
    await item('Condomínios').click(); await settle(page); s.log.length = 0; await item('Condomínios').click(); await settle(page);
    await page.getByText('60 registro(s)').waitFor(); assert.equal(s.log.length, 1, 'uma consulta'); assert.equal(await page.getByText('não está autorizada').count(), 0);
    s.log.length = 0; await item('Planos').click(); await settle(page); assert.equal(s.log.length, 1, 'trocar de área continua com uma consulta');
    await item('Visão geral').click(); await settle(page); await page.getByRole('button', { name: 'Iniciar tour opcional' }).click(); await page.getByText('1/7 · Painel global').waitFor(); await settle(page);
    await page.getByText('Avisos com falha').waitFor(); await s.done();
  }
  step('área já aberta e início do tour recarregam em vez de esvaziar');

  // 9. Detalhe do condomínio e demais seções nos dois temas.
  for (const theme of ['dark', 'light']) {
    const tag = theme === 'dark' ? 'escuro' : 'claro', s = await open(APP, { theme }), { page } = s;
    const go = async (n) => { await page.locator(NAV).getByRole('button', { name: n, exact: true }).click(); await settle(page); };
    await go('Condomínios'); await shot(page, `${tag}-desktop-condominios`); await page.getByRole('button', { name: 'Ver detalhes' }).first().click(); await page.getByRole('dialog').getByText('Assinatura atual').waitFor(); await settle(page);
    assert.deepEqual(await lowContrast(page), [], 'contraste do detalhe'); await shot(page, `${tag}-desktop-detalhes`); await page.keyboard.press('Escape');
    for (const n of await menu(page)) { await go(n); await noSideScroll(page, n); assert.deepEqual(await lowContrast(page), [], `contraste em ${tag} › ${n}`); await shot(page, `${tag}-desktop-secao-${n.normalize('NFD').replace(/[^a-zA-Z ]/g, '').trim().replace(/ +/g, '-').toLowerCase()}`); }
    await s.done();
  }
  {
    const s = await open(APP, { reduced: true, width: 390, height: 844 }); await s.page.getByRole('button', { name: 'Abrir menu' }).click();
    assert.equal(await s.page.locator('.sa-side').evaluate((e) => getComputedStyle(e).transitionProperty), 'none'); await s.done();
  }
  step('modais, todas as seções com contraste e redução de movimento');
  console.log('OK super-admin-grafite');
} finally { await browser.close(); }
