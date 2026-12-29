// Painel do síndico › visual Atlântico (claro/escuro): demonstração e Supabase simulado, dados fictícios, nenhuma escrita.
//   VITE_SUPABASE_URL=https://e2e-teste.supabase.co VITE_SUPABASE_ANON_KEY=anon-e2e vite build --outDir /tmp/pp-dist-e2e
//   node tests/static-gzip-server.mjs /tmp/pp-dist-e2e 3018 &  APP=http://127.0.0.1:3018 node tests/e2e/sindico-atlantico.mjs
// Opcionais: BEFORE=http://... (build da estreia do tema, para as etapas 1, 2 e 6; a organização por tarefa é comparada em ux-atlantico.mjs), SHOTS=<pasta>, SO=<números das etapas>.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { openGroups } from './fixtures/menu.mjs';

const APP = process.env.APP || 'http://127.0.0.1:3018', { BEFORE, SHOTS, SO } = process.env;
const KEY = 'portaria-prime:sindico:theme:v1', NOW = new Date('2026-12-23T13:20:00Z');
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const run = (n) => !SO || SO.split(',').includes(String(n));
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const step = (s) => console.log(`ok ${s}`);
const slugify = (s) => s.normalize('NFD').replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase();

/** Áreas dos módulos opcionais (V4/V5): só na varredura de temas, pois não existem na versão de comparação. */
const NEW_AREAS = ['cameras', 'controle-acesso', 'interfonia', 'central-remota', 'inteligencia'];
const AREAS = ['painel', 'central', 'portaria', 'totem-equipe', 'visitantes', 'pessoas', 'pessoas?aba=moradores', 'pessoas?aba=solicitacoes', 'comunicados', 'conversas', 'relatorios', 'entregadores', 'auditoria-portaria', 'configuracoes', 'suporte', 'ajuda', 'avisos', 'aplicativo'];
const MODULES = ['condominio', 'identidade', 'portal', 'operacao', 'equipe', 'visitantes', 'comunicacoes', 'integracoes', 'encomendas', 'comprovantes', 'totens', 'dispositivos', 'plano', 'privacidade', 'seguranca'].map((m) => `configuracoes?m=${m}`);

const browser = await chromium.launch({ channel: 'msedge' });
async function context({ width = 1440, height = 900, theme, blocked, init, appearance } = {}) {
  const mobile = width < 600;
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block', locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' });
  await ctx.addInitScript(([k, t, b, a, extra]) => {
    if (!sessionStorage.getItem('e2e')) { sessionStorage.setItem('e2e', '1'); if (t) localStorage.setItem(k, t); if (a) localStorage.setItem('pp_appearance', JSON.stringify(a)); for (const [x, y] of Object.entries(extra || {})) localStorage.setItem(x, y); }
    if (b) for (const m of ['getItem', 'setItem']) { const o = Storage.prototype[m]; Storage.prototype[m] = function (key, ...r) { if (key === k) throw new DOMException('bloqueado', 'SecurityError'); return o.call(this, key, ...r); }; }
  }, [KEY, theme, blocked, appearance, init]);
  const page = await ctx.newPage(); page.setDefaultTimeout(12000); await page.clock.setFixedTime(NOW);
  const errors = [], requests = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('request', (r) => { if (!/^(data|blob):/.test(r.url())) requests.push(r.url()); });
  return { ctx, page, errors, requests, done: async () => { assert.deepEqual(errors, []); await ctx.close(); } };
}
/** Espera a tela parar de mudar: mesmo conteúdo por 150 ms sem carregamento, ou por 3 s com ele (telas que a demonstração não atende). */
const settle = async (page) => {
  let last = null, same = 0, busy = true;
  for (let i = 0; i < 400 && same < (busy ? 60 : 3); i++) { const now = await page.evaluate(() => [!!document.querySelector('.animate-spin, .animate-pulse'), document.body.textContent]); busy = now[0]; same = now[1] === last ? same + 1 : 0; last = now[1]; await page.waitForTimeout(50); }
  assert.ok(same >= 3, `tela não estabilizou: ${page.url()}`);
};
const demo = async (app, opts = {}) => { const s = await context(opts); s.go = async (path, perfil = 'admin') => { await s.page.goto(`${app}/c/demonstracao/${path}${path.includes('?') ? '&' : '?'}perfil=${perfil}`); await s.page.locator('main').first().waitFor(); await settle(s.page); }; return s; };

// Dois condomínios com permissões, módulos, contrato e capacidade diferentes.
const session = { access_token: 'e2e', refresh_token: 'e2e', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 360000,
  user: { id: id(1), email: 'sindico@e2e.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} } };
const LONG = 'Condomínio Residencial das Palmeiras Imperiais do Setor Habitacional Norte';
const TENANTS = {
  completo: { id: id(10), name: LONG, permissions: ['team', 'approve', 'billing', 'settings'], modules: ['visitors', 'concierge', 'incident'], feature: true, contract: null },
  basico: { id: id(20), name: 'Vila Sol', permissions: ['approve'], modules: [], feature: false, contract: '1.2' },
};
const attention = { access_requests: 0, stale_packages: 48, near_capacity: 0, notification_failures: 1495, receipt_failures: 0, preregistered: 0 };
const recent = [['picked', 'B-302', 'Outra', '2026-12-23T13:15:00Z'], ['picked', 'C-205', 'Shopee', '2026-12-22T12:42:00Z'], ['received', null, 'Transportadora de Nome Extenso Ltda', '2026-12-20T12:21:00Z']].map(([kind, unit, carrier, at], i) => ({ id: id(900 + i), kind, unit, carrier, at }));
const OP = { waiting_now: 114, unstored_now: 114, stale_hours: 72, stale_now: 48, received_today: 12, picked_today: 12, occupancy: { used: 0, capacity: 0 }, attention, locations: [], recent, timezone: 'America/Sao_Paulo', as_of: '2026-12-23T13:20:00Z' };
const ZERO = { ...OP, waiting_now: 0, unstored_now: 0, stale_now: 0, received_today: 0, picked_today: 0, recent: [], attention: Object.fromEntries(Object.keys(attention).map((k) => [k, 0])) };
const FULL = { ...OP, waiting_now: 1234567, attention: { access_requests: 3, stale_packages: 48, near_capacity: 2, notification_failures: 1495, receipt_failures: 4, preregistered: 5 }, occupancy: { used: 90, capacity: 100 }, locations: [{ id: 'l1', code: 'A1', rack: 'Estante A', shelf: 'Prateleira 1', used: 12, capacity: 12, is_contingency: false }, { id: 'l2', code: 'B1', rack: 'Estante B', shelf: null, used: 9, capacity: 10, is_contingency: true }] };

async function mocked(app, slug, { op = OP, flags = [], state = 'full', contract, role = 'admin', opError, branding = null, hold, ...opts } = {}) {
  const t = TENANTS[slug], s = await context({ ...opts, init: { 'sb-e2e-teste-auth-token': JSON.stringify(session), ...opts.init } }), log = [], writes = [];
  const links = Object.entries(TENANTS).map(([k, x]) => ({ tenant_id: x.id, slug: k, name: x.name, tenant_status: 'active', role, permissions: x.permissions, commercial_state: state }));
  const signed = contract === undefined ? t.contract : contract;
  const RPC = {
    my_context: () => ({ user_id: id(1), email: session.user.email, email_verified: true, platform_admin: false, tenants: links }), platform_context: () => ({ role: null, capabilities: [] }),
    tenant_modules: () => ['visitors', 'concierge', 'incident'].map((key) => ({ key, enabled: t.modules.includes(key) })),
    subscription_overview: () => ({ status: 'active', commercial_state: state, entitlements: { feature_whatsapp: t.feature }, plan_code: 'plano_400' }),
    dashboard_operation: () => op, staff_package_flags: () => flags, access_requests_pending_count: () => op.attention.access_requests,
    concierge_kpis: () => ({ visits: 4, by_method: { qr: 1, manual: 3 }, denied: 0, passes_created: 2, avg_stay_minutes: null, open_incidents: 1 }),
    contract_overview: () => ({ state: 'x', current_version: '1.2', can_manage: true, acceptances: signed ? [{ status: 'active', document_version: signed }] : [] }),
    my_notifications: () => ({ unread: 2, items: [{ id: id(700), kind: 'ops_alert', title: 'Aviso fictício', body: 'Texto do aviso', created_at: NOW.toISOString(), read_at: null }] }),
    report_filter_options: () => ({ carriers: [], units: [], statuses: [], blocks: [] }), support_my_tickets: () => [], list_members: () => [],
  };
  await s.page.route('**/*', async (r) => {
    const u = new URL(r.request().url()); if (u.origin === new URL(app).origin && !u.pathname.startsWith('/api/')) return r.continue();
    const json = (b, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(b) }), fn = u.pathname.match(/\/rest\/v1\/rpc\/(\w+)$/)?.[1];
    if (u.pathname.startsWith('/auth/v1/')) return json({ ...session, ...session.user });
    if (!u.hostname.endsWith('supabase.co')) return r.abort();
    log.push(`${r.request().method()} ${u.pathname}${u.search} ${r.request().postData() || ''}`);
    if (fn) {
      if (/_(save|set|update|delete|create|send|publish|open|reply|close|decide|cancel|register)$|^(register|cancel|change|decide|deliver|receive)_/.test(fn)) writes.push(fn);
      if (/^dashboard_(executive|unit_ranking)$/.test(fn) || (fn === 'dashboard_operation' && opError)) return json({ message: 'Falha simulada', code: 'P0001' }, 400);
      if (fn === 'dashboard_operation' && hold) return; // fica carregando
      return json(RPC[fn] ? RPC[fn]() : []);
    }
    const one = /object/.test(r.request().headers().accept || '');
    if (u.pathname.endsWith('/tenants')) return json({ id: t.id, slug, name: t.name, timezone: 'America/Sao_Paulo', status: 'active' });
    if (u.pathname.endsWith('/tenant_branding')) return json(branding ? (one ? branding : [branding]) : one ? { display_name: null } : []);
    if (r.request().method() !== 'GET' && r.request().method() !== 'HEAD') writes.push(`${r.request().method()} ${u.pathname}`);
    return json(one ? {} : []);
  });
  s.log = log; s.go = async (path) => { await s.page.goto(`${app}/c/${slug}/${path}`); await s.page.locator('main').first().waitFor(); if (!hold) await settle(s.page); };
  const done = s.done; s.done = async () => { assert.deepEqual(writes, [], 'nenhuma escrita'); await done(); };
  return s;
}

/** Textos e ações da tela (conteúdo + cabeçalho), sem a lateral. */
const inventory = (page) => page.evaluate(() => {
  const roots = [...document.querySelectorAll('main, header')].filter((e) => !e.parentElement.closest('main, header')), words = new Set(), actions = [];
  for (const r of roots) {
    const w = document.createTreeWalker(r, NodeFilter.SHOW_TEXT); while (w.nextNode()) for (const x of w.currentNode.data.split(/\s+/)) if (x) words.add(x.replaceAll(location.host, 'HOST').replaceAll(encodeURIComponent(location.host), 'HOST'));
    for (const e of r.querySelectorAll('a, button, input, select, textarea, summary, [role="tab"]')) {
      const name = (e.getAttribute('aria-label') || (e.matches('input, select, textarea') ? document.querySelector(`label[for="${e.id}"]`)?.textContent || e.closest('label')?.textContent || e.placeholder : e.textContent) || '').replace(/\s+/g, ' ').trim();
      actions.push(`${e.tagName}${e.type ? `:${e.type}` : ''} ${name}${e.getAttribute('href') ? ` → ${e.getAttribute('href')}` : ''}${e.disabled ? ' [desabilitado]' : ''}`.replaceAll(location.host, 'HOST').replaceAll(encodeURIComponent(location.host), 'HOST'));
    }
  }
  return { words: [...words], actions: actions.sort(), tours: [...document.querySelectorAll('[data-tour]')].map((e) => e.dataset.tour).sort(), nav: [...document.querySelectorAll('nav[aria-label="Principal"] a')].map((a) => `${a.textContent.trim()} → ${a.getAttribute('href')} ${a.getAttribute('aria-current') || ''}`),
    outside: [...document.querySelectorAll('aside button')].map((b) => b.textContent.trim()) };
});
const minus = (a, b) => { const c = [...b]; return a.filter((x) => { const i = c.indexOf(x); if (i < 0) return true; c.splice(i, 1); return false; }); };
/** Aparência completa de uma tela: usada para provar que os demais perfis não mudaram. */
const look = (page) => page.evaluate(() => [...document.querySelectorAll('html, body, #root *')].filter((e) => !e.closest('.animate-spin')).map((e) => { const c = getComputedStyle(e), r = e.getBoundingClientRect(); return [e.tagName, e.className?.baseVal ?? e.className, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height), c.color, c.backgroundColor, c.borderColor, c.fontSize, c.fontFamily, c.fontWeight, c.display, c.position, c.colorScheme].join('|'); }));
const noSideScroll = async (page, what) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, `rolagem horizontal: ${what}`);
const shot = async (page, name, full) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: !!full }); };
const root = (page) => page.locator('.pp-sindico');
/** Texto visível com contraste abaixo de 4,5:1 (3:1 para texto grande) contra o fundo real; no gradiente, confere todas as pontas. */
const lowContrast = (page) => page.evaluate(() => {
  const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const rgb = (c) => { cv.clearRect(0, 0, 1, 1); cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); const d = cv.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const out = [];
  for (const e of document.querySelectorAll('.pp-sindico *')) {
    if (!e.getClientRects().length || e.closest(':disabled, [aria-hidden="true"]') || ![...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) continue;
    const s = getComputedStyle(e); if (s.clipPath !== 'none' || s.clip !== 'auto' || s.visibility === 'hidden') continue;
    let ends = [[255, 255, 255]], opacity = 1; const stack = [];
    for (let p = e; p; p = p.parentElement) { const c = getComputedStyle(p); opacity *= Number(c.opacity); const g = c.backgroundImage.startsWith('linear') && c.backgroundImage.match(/rgb\([^)]+\)/g); if (g) { ends = g.map((x) => rgb(x).slice(0, 3)); break; } const b = rgb(c.backgroundColor); if (b[3] > 0) stack.unshift(b); if (b[3] === 1) break; }
    const px = parseFloat(s.fontSize), need = px >= 24 || (px >= 18.6 && Number(s.fontWeight) >= 700) ? 3 : 4.5;
    for (let bg of ends) { for (const c of stack) bg = bg.map((v, i) => v * (1 - c[3]) + c[i] * c[3]); const f = rgb(s.color), a = f[3] * opacity, fg = f.slice(0, 3).map((v, i) => v * a + bg[i] * (1 - a)), r = ratio(fg, bg); if (r < need) out.push(`${e.textContent.trim().slice(0, 40)} ${r.toFixed(2)}`); }
  }
  return [...new Set(out)];
});

try {
  // 1. Antes × depois na demonstração: textos, ações, alvos do tutorial e menu de cada tela do síndico.
  if (BEFORE && run(1)) {
    const a = await demo(BEFORE), b = await demo(APP), notes = [];
    for (const path of [...AREAS, ...MODULES]) {
      await a.go(path); await b.go(path);
      const x = await inventory(a.page), y = await inventory(b.page), side = await b.page.evaluate(() => document.querySelector('.at-side').textContent);
      const lost = x.words.filter((w) => !y.words.includes(w) && !side.includes(w));
      // Só na visão geral: "detalhados abaixo" sai porque o detalhe agora fica ao lado do total.
      assert.deepEqual(lost.filter((w) => !(path === 'painel' && /^(tipo\(s\),|detalhados|abaixo)$/.test(w))), [], `texto perdido em ${path}`);
      const gone = minus(x.actions, y.actions).filter((n) => !/BUTTON:submit (Fazer o tutorial|Agora não|Aparência|Notificações|Conta)/.test(n)).filter((n) => !y.actions.includes(n.replace('BUTTON:submit', 'BUTTON:button')));
      assert.deepEqual(gone, [], `ação perdida em ${path}`);
      const extra = minus(y.actions, x.actions).filter((n) => !/Abrir menu/.test(n)); if (extra.length) notes.push(`${path}: ${extra.join(' | ')}`);
      if (/Fazer o tutorial/.test(x.actions.join())) assert.ok(y.outside.includes('Fazer o tutorial') && y.outside.includes('Agora não'), `tutorial em ${path}`);
      assert.deepEqual(y.tours, x.tours, `alvos do tutorial em ${path}`); assert.deepEqual(y.nav, x.nav, `menu em ${path}`);
      assert.equal(await b.page.locator('h1:visible').count(), await a.page.locator('h1:visible').count(), `título único em ${path}`);
    }
    assert.deepEqual(notes, ['aplicativo: BUTTON:button Claro | BUTTON:button Escuro'], 'única ação nova: o seletor de tema'); await a.done(); await b.done(); step(`${AREAS.length + MODULES.length} telas: textos, ações, alvos e menu preservados`);
  }

  // 2. Antes × depois com dois condomínios: menu, permissões, contrato, estados e chamadas ao servidor.
  if (BEFORE && run(2)) {
    for (const slug of Object.keys(TENANTS)) {
      const a = await mocked(BEFORE, slug), b = await mocked(APP, slug);
      for (const path of ['painel', 'portaria', 'pessoas', 'comunicados', 'relatorios', 'configuracoes', 'suporte', 'ajuda']) {
        for (const s of [a, b]) { s.log.length = 0; await s.go(path); }
        const x = await inventory(a.page), y = await inventory(b.page); assert.deepEqual(y.nav, x.nav, `menu ${slug} › ${path}`); assert.deepEqual([...b.log].sort(), [...a.log].sort(), `chamadas ${slug} › ${path}`);
        assert.deepEqual(minus(x.actions, y.actions).filter((n) => !/BUTTON:submit (Fazer o tutorial|Agora não)/.test(n)).filter((n) => !y.actions.includes(n.replace('BUTTON:submit', 'BUTTON:button'))), [], `ações ${slug} › ${path}`);
      }
      const nav = (await inventory(b.page)).nav.join(); assert.equal(/Visitantes/.test(nav), slug === 'completo'); assert.equal(/Conversas/.test(nav), slug === 'completo'); await a.done(); await b.done();
    }
    step('dois condomínios: menu por módulo e permissão, ações e chamadas idênticos');
  }

  // 3. Estados da visão geral.
  if (run(3)) {
    const open = async (slug, o) => { const s = await mocked(APP, slug, o); await s.go('painel'); return [s, async () => (await s.page.locator('.pp-sindico').innerText()).replace(/\u00a0/g, ' ')]; };
    let [s, text] = await open('completo'); let t = await text();
    for (const v of ['1.543', '1.495', '48', 'Capacidade não definida', '114 sem local de guarda', 'versão 1.2', 'Revisar e assinar', 'Nenhum local de guarda', 'Transportadora de Nome Extenso Ltda', '20/12/2026, 09:21']) assert.ok(t.includes(v), v);
    assert.ok(t.includes(LONG), 'nome extenso inteiro'); assert.equal(await s.page.getByRole('link', { name: 'Diagnóstico' }).getAttribute('href'), '/c/completo/configuracoes?m=integracoes'); assert.equal(await s.page.getByRole('link', { name: 'Ver lista' }).getAttribute('href'), '/c/completo/relatorios?status=PENDENTES&antigas=1&horas=72&em=2026-12-23T13%3A20%3A00Z', 'E1: prazo e instante do cartão vão para a lista'); await s.done();
    [s, text] = await open('basico'); t = await text(); assert.doesNotMatch(t, /Revisar e assinar|Visitas \(30 dias\)/); await s.done();
    [s, text] = await open('completo', { contract: '1.2' }); assert.doesNotMatch(await text(), /Revisar e assinar/); await s.done();
    [s, text] = await open('completo', { contract: '1.1' }); assert.match(await text(), /está na versão 1\.1/); await s.done();
    [s, text] = await open('completo', { op: ZERO, contract: '1.2' }); t = await text(); assert.match(t, /Nada pendente agora\.[\s\S]*Nenhuma movimentação ainda\./); assert.equal(await s.page.locator('.at-hero-number').innerText(), '0'); await shot(s.page, 'claro-1440-sem-pendencias'); await s.done();
    [s, text] = await open('completo', { op: FULL, flags: [{ rejected_at: 'x', unidentified_reason: null }, { rejected_at: null, unidentified_reason: 'x' }], width: 390, height: 844 }); t = await text();
    assert.equal(await s.page.locator('.at-hero li').count(), 8, 'todas as categorias'); for (const v of ['1.234.567', '90%', '90 de 100 vagas', 'Estante A › Prateleira 1', '(contingência)', 'Encomendas recusadas pelo morador — devolver']) assert.ok(t.includes(v), v);
    await noSideScroll(s.page, 'valores grandes'); await shot(s.page, 'claro-390-todas-as-pendencias', true); await s.done();
    [s, text] = await open('completo', { opError: true }); t = await text(); assert.match(t, /Falha simulada|Tentar novamente/); assert.equal(await s.page.locator('.at-hero').count(), 0, 'erro não vira zero'); await s.done();
    [s] = await open('completo', { hold: true }); await s.page.getByText('Carregando…').waitFor(); assert.equal(await s.page.locator('.at-hero').count(), 0); await s.ctx.close();
    for (const [state, re] of [['restricted', /Assinatura inativa[\s\S]*Regularizar/], ['grace', /Período de carência[\s\S]*Pagar assinatura/]]) { [s, text] = await open('completo', { state }); assert.match(await text(), re); await s.done(); }
    step('contrato, capacidade, zero, vazio, erro, carregamento, assinatura e nome extenso');
  }

  // 4. Trocar o tema não remonta, não consulta, não envia, não rola e não perde nada.
  if (run(4)) {
    const s = await demo(APP), { page } = s; await s.go('painel'); assert.equal(await root(page).getAttribute('data-theme'), 'light', 'segue o padrão do condomínio');
    await page.getByRole('tab', { name: 'Análise' }).click(); await settle(page); await page.getByLabel('Período').selectOption('7'); await settle(page); await page.getByLabel('Situação').selectOption({ index: 1 }); await settle(page);
    await page.evaluate(() => { document.querySelectorAll('.pp-sindico *').forEach((e) => { e.__m = 1; }); window.__s = 0; document.addEventListener('submit', () => window.__s++, true); });
    const palette = page.getByRole('button', { name: 'Aparência: tema e cores' }); await palette.click(); const dialog = page.getByRole('dialog', { name: 'Aparência' });
    await page.evaluate(() => scrollTo(0, 600)); // com o pop-up aberto: na demonstração a faixa fixa cobre o cabeçalho rolado
    const before = await page.evaluate(() => [scrollY, location.href]), status = await page.getByLabel('Situação').inputValue(); s.requests.length = 0;
    assert.ok(await dialog.evaluate((d) => !!d.closest('.pp-sindico')), 'pop-up dentro do tema'); await dialog.getByRole('button', { name: 'Escuro' }).click();
    assert.equal(await dialog.getByRole('button', { name: 'Escuro' }).getAttribute('aria-pressed'), 'true'); await page.waitForTimeout(250); assert.equal(await dialog.evaluate((d) => getComputedStyle(d).backgroundColor), 'rgb(18, 35, 58)'); await shot(page, 'escuro-1440-aparencia');
    assert.deepEqual(await lowContrast(page), [], 'contraste do pop-up'); await dialog.getByRole('button', { name: 'Fechar' }).click();
    assert.equal(await page.getByLabel('Período').inputValue(), '7'); assert.equal(await page.getByLabel('Situação').inputValue(), status); assert.equal(await page.getByRole('tab', { name: 'Análise' }).getAttribute('aria-selected'), 'true');
    assert.deepEqual(await page.evaluate(() => [scrollY, location.href]), before, 'posição e URL'); assert.ok(await page.evaluate(() => ['main', '[data-tour="painel-filtros"]', '[data-tour="painel-filtros"] select', 'main svg'].every((q) => document.querySelector(q).__m)), 'sem remontar');
    assert.equal(await page.evaluate(() => window.__s), 0); assert.deepEqual(s.requests, [], 'nenhuma requisição');
    await page.reload(); await settle(page); assert.equal(await root(page).getAttribute('data-theme'), 'dark', 'preferência mantida');
    assert.deepEqual(await page.evaluate(() => [localStorage.getItem('portaria-prime:super-admin:theme:v1'), localStorage.getItem('pp_appearance'), document.documentElement.dataset.theme]), [null, null, 'light'], 'tema geral e Super Admin intocados');
    await s.go('comunicados'); await page.getByLabel('Título').fill('Rascunho não enviado'); await page.getByLabel('Mensagem').fill('Texto parcial'); await palette.click(); await dialog.getByRole('button', { name: 'Claro' }).click(); await dialog.getByRole('button', { name: 'Fechar' }).click();
    for (const w of [1024, 390, 1440]) { await page.setViewportSize({ width: w, height: 900 }); await page.waitForTimeout(60); }
    assert.equal(await page.getByLabel('Título').inputValue(), 'Rascunho não enviado'); assert.equal(await page.getByLabel('Mensagem').inputValue(), 'Texto parcial'); await s.done();
    // Troca com servidor simulado: nenhuma chamada, e o convite de notificações não é consultado de novo ao mudar de aba.
    const m = await mocked(APP, 'completo'); await m.go('painel'); const push = m.page.getByRole('region', { name: 'Notificações neste aparelho' }); await push.waitFor(); assert.equal(await push.count(), 1); assert.ok(await push.evaluate((e) => { e.__m = 1; return !!e.closest('.at-secondary'); }), 'convite na coluna lateral');
    m.log.length = 0; m.requests.length = 0; await m.page.getByRole('button', { name: 'Aparência: tema e cores' }).click(); await m.page.getByRole('button', { name: 'Escuro' }).click(); await m.page.getByRole('button', { name: 'Fechar' }).click(); await m.page.waitForTimeout(300); assert.deepEqual(m.requests, []);
    await m.page.getByRole('tab', { name: 'Análise' }).click(); await m.page.waitForTimeout(300); assert.equal(await push.count(), 1); assert.ok(await push.evaluate((e) => e.__m === 1), 'convite não remonta'); assert.ok(!m.log.some((l) => /push/.test(l)), 'sem nova consulta de push'); await m.ctx.close();
    step('tema: estado, posição e formulário preservados, zero requisições, preferência isolada');
  }
  if (run(5)) {
    let s = await demo(APP, { blocked: true }); await s.go('painel'); await s.page.getByRole('button', { name: 'Aparência: tema e cores' }).click(); await s.page.getByRole('button', { name: 'Escuro' }).click(); await s.page.getByRole('button', { name: 'Fechar' }).click();
    await s.page.getByRole('link', { name: 'Encomendas' }).first().click(); await settle(s.page); assert.equal(await root(s.page).getAttribute('data-theme'), 'dark', 'vale em memória'); await s.done();
    // Opções gerais continuam funcionando: sem escolha própria o painel acompanha o tema geral; a paleta pessoal vale nas ações; texto maior escala.
    s = await demo(APP, { appearance: { mode: 'dark', palette: 'oceano', text: 'large' } }); await s.go('painel'); assert.equal(await root(s.page).getAttribute('data-theme'), 'dark'); assert.equal(await s.page.evaluate(() => getComputedStyle(document.querySelector('.pp-sindico')).getPropertyValue('--c-primary').trim()), '#BAE6FD');
    assert.ok(await s.page.locator('.at-slot h1').evaluate((e) => parseFloat(getComputedStyle(e).fontSize)) > 32, 'texto maior'); await noSideScroll(s.page, 'texto maior'); assert.deepEqual(await lowContrast(s.page), []); await s.done();
    // Prévia ao vivo da marca continua visível no cartão.
    s = await demo(APP); await s.go('configuracoes?m=identidade'); const card = s.page.locator('[data-tour="config-marca"]'); await card.getByRole('button', { name: /Vinho/ }).click(); await s.page.waitForTimeout(250);
    assert.equal(await card.getByText('Prévia do cabeçalho e botões').evaluate((e) => getComputedStyle(e.parentElement).backgroundColor), 'rgb(74, 21, 37)'); await s.done();
    step('armazenamento bloqueado, paleta pessoal, texto maior e prévia da marca');
  }

  // 6. Demais perfis e áreas: aparência idêntica elemento a elemento, com o síndico em escuro neste navegador.
  if (BEFORE && run(6)) {
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      const a = await demo(BEFORE, { width: w, height: h }), b = await demo(APP, { width: w, height: h, theme: 'dark' });
      for (const [perfil, paths] of [['porteiro', ['portaria', 'central', 'visitantes', 'suporte', 'ajuda', 'avisos', 'aplicativo', 'totem-equipe']], ['morador', ['inicio', 'historico', 'notificacoes', 'conta', 'ajuda', 'visitantes']], ['totem', ['totem-equipe']]])
        for (const p of paths) { await a.go(p, perfil); await b.go(p, perfil); assert.equal(await b.page.locator('.pp-sindico').count(), 0); const [x, y] = [await look(a.page), await look(b.page)]; const i = x.findIndex((v, k) => v !== y[k]); assert.ok(i < 0 && x.length === y.length, `${perfil} › ${p} @${w}: ${x[i]} ≠ ${y[i]}`); }
      for (const p of ['/', '/entrar', '/planos', '/termos']) {
        let diff = ['?']; // sem rede o catálogo público oscila entre carregando e erro: compara de novo antes de reprovar
        for (let k = 0; k < 4 && diff.length; k++) {
          for (const s of [a, b]) { await s.page.goto((s === a ? BEFORE : APP) + p); await s.page.waitForLoadState('load'); await s.page.waitForTimeout(2500); }
          const [x, y] = [await look(a.page), await look(b.page)]; diff = x.length !== y.length ? [`${x.length} ≠ ${y.length}`] : y.filter((v, n) => v !== x[n]).slice(0, 2);
        }
        assert.deepEqual(diff, [], p);
      }
      await a.done(); await b.done();
    }
    const [a, b] = [await mocked(BEFORE, 'completo', { role: 'porteiro' }), await mocked(APP, 'completo', { role: 'porteiro', theme: 'dark' })]; for (const s of [a, b]) await s.go('portaria'); assert.deepEqual(await look(b.page), await look(a.page)); assert.deepEqual([...b.log].sort(), [...a.log].sort()); await a.done(); await b.done();
    step('porteiro, morador, totem, login e site idênticos');
  }

  // 7. Larguras do aceite (e zoom de 200%), nos dois temas.
  if (run(7)) for (const theme of ['light', 'dark']) for (const [w, h] of [[1440, 900], [1366, 768], [1024, 768], [768, 1024], [390, 844], [360, 800], [720, 450], [320, 640]]) {
    const s = await mocked(APP, 'completo', { width: w, height: h, theme }), { page } = s, tag = `${theme === 'dark' ? 'escuro' : 'claro'}-${w}`; await s.go('painel'); await noSideScroll(page, tag); assert.deepEqual(await lowContrast(page), [], `contraste ${tag}`); await shot(page, `${tag}-visao-geral`, true);
    const box = async (q) => page.locator(q).first().boundingBox(), [k, today, act, places, hero] = [await box('.at-kpis'), await box('.at-today'), await box('.at-activity'), await box('.at-places'), await box('.at-hero')];
    if (w >= 1240) { assert.ok(Math.abs(k.y - today.y) < 2 && Math.abs(k.width / (k.width + today.width) - 0.64) < 0.01, 'grade 64/36'); assert.equal((await box('.at-top')).height, 66); assert.equal((await box('.at-side')).width, 232); }
    else assert.ok(hero.y < k.y && k.y < today.y && today.y < act.y && act.y < places.y, `ordem ${tag}`);
    if (w < 1024) { const small = await root(page).evaluate((r) => [...r.querySelectorAll('button, a')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < 44).map((e) => e.textContent || e.getAttribute('aria-label'))); assert.deepEqual(small, [], `alvos ${tag}`); }
    await s.done();
  }
  if (run(7)) step('dois temas em 8 larguras: grade, ordem, alvos, contraste e sem rolagem lateral');

  // 8. Todas as telas internas nos dois temas, computador e celular.
  if (run(8)) for (const theme of ['light', 'dark']) for (const w of [1440, 390]) {
    const s = await demo(APP, { theme, width: w, height: w === 390 ? 844 : 900 }), bad = [];
    for (const path of [...AREAS, ...MODULES, ...NEW_AREAS]) {
      await s.go(path); const tag = `${theme === 'dark' ? 'escuro' : 'claro'}-${w}-${slugify(path)}`; await noSideScroll(s.page, tag); bad.push(...(await lowContrast(s.page)).map((x) => `${path}: ${x}`)); await shot(s.page, `telas/${tag}`);
      if (w === 390) bad.push(...(await root(s.page).evaluate((r) => [...r.querySelectorAll('main button, main select, main input:not([type=checkbox]):not([type=radio]):not([type=file]), header button')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < 44).map((e) => (e.textContent || e.getAttribute('aria-label') || e.type).slice(0, 40)))).map((x) => `${path}: alvo < 44 px ${x}`));
    }
    await s.go('painel?aba=analise'); await noSideScroll(s.page, 'análise'); bad.push(...(await lowContrast(s.page)).map((x) => `análise: ${x}`)); await shot(s.page, `${theme === 'dark' ? 'escuro' : 'claro'}-${w}-analise`, true);
    assert.deepEqual([...new Set(bad)], [], `${theme} ${w}`); await s.done();
  }
  if (run(8)) step('todas as telas internas nos dois temas, 1440 e 390');

  // 9. Lateral, gaveta, menus, tutorial e teclado.
  if (run(9)) for (const theme of ['light', 'dark']) {
    const tag = theme === 'dark' ? 'escuro' : 'claro', s = await demo(APP, { theme }), { page } = s; await s.go('painel');
    const tutorial = page.locator('.at-side').getByRole('button', { name: 'Fazer o tutorial' }); const tb = await tutorial.boundingBox(); assert.ok(tb.y + tb.height <= 960, 'tutorial à vista');
    await page.getByRole('button', { name: 'Recolher menu' }).click(); assert.equal((await page.locator('.at-side').boundingBox()).width, 80); assert.equal(await page.locator('nav[aria-label="Principal"] a[aria-label]').count(), await page.locator('nav[aria-label="Principal"] a').count(), 'nomes acessíveis'); assert.deepEqual(await lowContrast(page), []); await shot(page, `${tag}-1440-menu-recolhido`);
    await page.reload(); await settle(page); await page.getByRole('button', { name: 'Expandir menu' }).click(); // recolhimento continua lembrado
    await page.getByRole('button', { name: 'Conta' }).click(); assert.equal(await page.getByRole('menu').evaluate((e) => getComputedStyle(e).backgroundColor), theme === 'dark' ? 'rgb(18, 35, 58)' : 'rgb(255, 255, 255)'); await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Notificações/ }).click(); await page.getByRole('dialog', { name: 'Notificações' }).waitFor(); await shot(page, `${tag}-1440-notificacoes`); await page.keyboard.press('Escape');
    await tutorial.click(); const tip = page.getByRole('dialog', { name: /Tutorial/ }); await tip.waitFor(); await page.waitForTimeout(500); assert.equal(await tip.evaluate((e) => getComputedStyle(e).backgroundColor), theme === 'dark' ? 'rgb(18, 35, 58)' : 'rgb(255, 255, 255)', 'tutorial no tema'); await shot(page, `${tag}-1440-tutorial`);
    for (let i = 0; i < 3; i++) { await tip.getByRole('button', { name: 'Próximo' }).click(); await page.waitForTimeout(1200); } assert.match(await tip.innerText(), /passo 4 de/); assert.ok(await page.evaluate(() => { const r = document.querySelector('.ring-accent').getBoundingClientRect(), t = document.querySelector('[data-tour="painel-abas"]').getBoundingClientRect(); return Math.abs(r.x + 6 - t.x) < 3 && Math.abs(r.y + 6 - t.y) < 3; }), 'destaque nas abas do cabeçalho'); await page.keyboard.press('Escape'); await s.done();

    const m = await demo(APP, { theme, width: 390, height: 844 }), p = m.page; await m.go('painel'); const opener = p.getByRole('button', { name: 'Mais: abrir menu' }), drawer = p.getByRole('dialog', { name: 'Menu' });
    await opener.click(); await drawer.waitFor(); await p.waitForTimeout(220); const b = await drawer.locator('aside').boundingBox(); assert.ok(b.width <= 314 && b.x === 0); assert.equal(await p.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Fechar menu'); assert.deepEqual(await lowContrast(p), []); await shot(p, `${tag}-390-menu-aberto`);
    for (let i = 0; i < 26; i++) { await p.keyboard.press('Tab'); assert.ok(await p.evaluate(() => !document.activeElement.closest('.at-page')), 'foco fora da página atrás'); }
    // A quantidade de itens varia com os módulos: volta à gaveta para não terminar na barra da demonstração.
    await drawer.getByRole('button', { name: 'Fechar menu' }).focus();
    const focused = async () => { await p.waitForTimeout(80); return p.evaluate(() => document.activeElement.getAttribute('aria-label')); }; await p.keyboard.press('Escape'); await drawer.waitFor({ state: 'detached' }); assert.equal(await focused(), 'Mais: abrir menu');
    await opener.click(); await p.getByRole('button', { name: 'Fechar menu' }).click(); await drawer.waitFor({ state: 'detached' }); assert.equal(await focused(), 'Mais: abrir menu'); await opener.click(); await p.waitForTimeout(220); await p.touchscreen.tap(375, 500); await drawer.waitFor({ state: 'detached' }); assert.equal(await focused(), 'Mais: abrir menu');
    await opener.click(); await openGroups(drawer); await drawer.getByRole('link', { name: 'Relatórios' }).click(); await drawer.waitFor({ state: 'detached' }); await p.waitForURL(/relatorios/); await p.goBack(); await p.waitForURL(/painel/); await settle(p);
    await opener.click(); await drawer.getByRole('button', { name: 'Agora não' }).click(); assert.equal(await drawer.getByRole('button', { name: 'Fazer o tutorial' }).count(), 0, 'dispensar continua valendo'); await m.done();
  }
  if (run(9)) step('lateral, gaveta, menus, tutorial, voltar e foco');

  // 10. Diálogo, tabela e calendário nos dois temas.
  if (run(10)) for (const theme of ['light', 'dark']) {
    const tag = theme === 'dark' ? 'escuro' : 'claro', s = await demo(APP, { theme }), { page } = s;
    await s.go('pessoas?aba=unidades'); await page.getByRole('button', { name: 'Nova unidade' }).click(); await page.getByRole('dialog').waitFor(); assert.deepEqual(await lowContrast(page), [], 'contraste do diálogo'); await shot(page, `${tag}-1440-dialogo`); await page.keyboard.press('Escape');
    await s.go('relatorios'); await page.waitForTimeout(400); await shot(page, `${tag}-1440-tabela`); assert.equal(await page.locator('input[type="date"]').first().evaluate((e) => getComputedStyle(e).colorScheme), theme, 'calendário no tema'); await s.done();
  }
  if (run(10)) step('diálogo, tabela e calendário');
  console.log('OK sindico-atlantico');
} finally { await browser.close(); }
