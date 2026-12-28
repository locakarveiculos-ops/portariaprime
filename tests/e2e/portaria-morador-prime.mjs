// Portaria e aplicativo do morador › visual Prime (claro/escuro): demonstração e Supabase simulado, só dados fictícios.
//   VITE_SUPABASE_URL=https://e2e-teste.supabase.co VITE_SUPABASE_ANON_KEY=anon-e2e vite build --outDir /tmp/pp-dist-e2e
//   node tests/static-gzip-server.mjs /tmp/pp-dist-e2e 3018 &  APP=http://127.0.0.1:3018 node tests/e2e/portaria-morador-prime.mjs
// Opcionais: BEFORE=http://... (build da estreia do tema, para as etapas 1, 2, 6 e 11; a organização por tarefa é comparada em ux-atlantico.mjs), SHOTS=<pasta>, SO=<números das etapas>.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { openGroups } from './fixtures/menu.mjs';

const APP = process.env.APP || 'http://127.0.0.1:3018', { BEFORE, SHOTS, SO } = process.env;
const NOW = new Date('2026-12-23T13:20:00Z');
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const run = (n) => !SO || SO.split(',').includes(String(n));
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const step = (s) => console.log(`ok ${s}`);
const slugify = (s) => s.normalize('NFD').replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase();
const pt = (theme) => (theme === 'dark' ? 'escuro' : 'claro');

/** Áreas dos módulos opcionais (V4/V5): só na varredura de temas, pois não existem na versão de comparação. */
const NEW_PAGES = { porteiro: ['cameras', 'controle-acesso', 'interfonia', 'central-remota'], morador: ['interfonia'] };
const PAGES = {
  porteiro: ['portaria', 'central', 'visitantes', 'visitantes?aba=convites', 'visitantes?aba=ocorrencias', 'visitantes?aba=historico', 'visitantes?aba=acessos', 'suporte', 'ajuda', 'ajuda?artigo=receber-encomenda', 'avisos', 'aplicativo', 'totem-equipe'],
  morador: ['inicio', 'historico', 'visitantes', 'notificacoes', 'conta', 'ajuda', 'ajuda?artigo=morador-retirar', `encomenda?p=${id(101)}`, `encomenda?p=${id(111)}`],
};

const browser = await chromium.launch({ channel: 'msedge' });
async function context({ width = 1440, height = 900, theme, appearance, init, scheme, live, touch = width < 600 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: touch, hasTouch: touch, serviceWorkers: 'block', locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', colorScheme: scheme });
  const prefs = appearance || (theme && { mode: theme, palette: 'condo', text: 'normal' });
  await ctx.addInitScript(([a, extra]) => {
    if (sessionStorage.getItem('e2e')) return; sessionStorage.setItem('e2e', '1');
    if (a) localStorage.setItem('pp_appearance', JSON.stringify(a)); for (const [x, y] of Object.entries(extra || {})) localStorage.setItem(x, y);
  }, [prefs, init]);
  const page = await ctx.newPage(); page.setDefaultTimeout(12000); if (live) await page.clock.install(); else await page.clock.setFixedTime(NOW);
  const errors = [], requests = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('request', (r) => { if (!/^(data|blob):/.test(r.url())) requests.push(r.url()); });
  return { ctx, page, errors, requests, done: async () => { assert.deepEqual(errors, []); await ctx.close(); } };
}
/** Espera a tela parar de mudar: mesmo conteúdo por 150 ms sem carregamento, ou por 3 s com ele (telas que a demonstração não atende). */
const settle = async (page) => {
  let last = null, same = 0, busy = true;
  for (let i = 0; i < 400 && same < (busy ? 60 : 3); i++) { const now = await page.evaluate(() => [!!document.querySelector('.animate-spin, .animate-pulse'), document.body.textContent]); busy = now[0]; same = now[1] === last ? same + 1 : 0; last = now[1]; await page.waitForTimeout(50); }
  assert.ok(same >= 3, `tela não estabilizou: ${page.url()}`);
};
const demo = async (app, opts = {}) => { const s = await context(opts); s.go = async (path, perfil) => { await s.page.goto(`${app}/c/demonstracao/${path}${path.includes('?') ? '&' : '?'}perfil=${perfil}`); await s.page.locator('main').first().waitFor(); await settle(s.page); }; return s; };

// Dois condomínios com módulos, marca, unidades e nomes diferentes.
const session = { access_token: 'e2e', refresh_token: 'e2e', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 360000,
  user: { id: id(1), email: 'pessoa.de.teste.com.endereco.extenso@e2e.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} } };
const LONG = 'Condomínio Residencial das Palmeiras Imperiais do Setor Habitacional Norte', PERSON = 'Maximiliana Albuquerque de Vasconcelos Cavalcanti';
const TENANTS = {
  completo: { id: id(10), name: LONG, modules: ['visitors', 'concierge', 'incident'], units: [{ id: id(31), block: 'Torre das Acácias', label: '1204' }, { id: id(32), block: 'A', label: '101' }], branding: { display_name: null, color_primary: '#7A1F5C', theme: 'light' } },
  basico: { id: id(20), name: 'Vila Sol', modules: [], units: [{ id: id(41), block: 'Quadra B', label: 'Lote 15' }], branding: null },
};
const pack = (i, o = {}) => ({ id: id(500 + i), ref: `TS-${1000 + i}`, status: 'ARMAZENADA', tracking_code: `TS4829${10 + i}BR`, carrier: 'Correios', recipient_name: 'Pessoa Fictícia', notes: null, registered_via: 'staff', unit_id: id(31), unit_block: 'A', unit_label: `${101 + i}`,
  storage_location_id: null, storage_code: 'A1', received_at: '2026-12-22T17:55:00Z', stored_at: null, notified_at: null, picked_up_at: null, picked_up_by_name: null, resolved_at: null, courier_name: null, concierge_name: 'Portaria principal', receipt: null, ...o });
const WAITING = [pack(1), pack(2, { carrier: 'Transportadora de Nome Extenso Ltda', recipient_name: PERSON, unit_block: 'Torre das Acácias', unit_label: '1204', storage_code: 'Estante Norte A1', tracking_code: 'RASTREIO-MUITO-EXTENSO-0123456789-ABCDEFGH' }), pack(3, { storage_code: null, tracking_code: null, recipient_name: null, carrier: 'Outra' })];
const FLAGS = [{ id: WAITING[1].id, rejected_at: '2026-12-23T10:00:00Z', rejection_reason: 'other', rejection_note: 'Compra que ninguém da unidade reconhece', unidentified_reason: null }, { id: WAITING[2].id, rejected_at: null, rejection_reason: null, rejection_note: null, unidentified_reason: 'unregistered_resident' }];

async function mocked(app, slug, role, { waiting = WAITING, recent = [], flags = FLAGS, state = 'full', fail = [], hold = [], brand, notice = null, unread = 128, ...opts } = {}) {
  const t = TENANTS[slug], s = await context({ ...opts, init: { 'sb-e2e-teste-auth-token': JSON.stringify(session), ...opts.init } }), log = [], writes = [];
  const links = Object.entries(TENANTS).map(([k, x]) => ({ tenant_id: x.id, slug: k, name: x.name, tenant_status: 'active', role, permissions: [], commercial_state: state }));
  const branding = brand === undefined ? t.branding : brand;
  const RPC = {
    my_context: () => ({ user_id: id(1), email: session.user.email, email_verified: true, platform_admin: false, tenants: links }), platform_context: () => ({ role: null, capabilities: [] }),
    tenant_modules: () => ['visitors', 'concierge', 'incident'].map((key) => ({ key, enabled: t.modules.includes(key) })),
    subscription_overview: () => ({ status: 'active', commercial_state: state, entitlements: {}, plan_code: 'plano_400' }), porter_my_shift: () => ({ enrolled: true, server_now: NOW.toISOString(), shift: { expires_at: '2026-12-23T22:20:00Z', ended_at: null } }),
    list_packages: () => waiting, staff_package_flags: () => flags, my_notifications: () => ({ unread, items: [{ id: id(700), kind: 'package_received', title: 'Aviso fictício', body: 'Texto do aviso', package_id: id(501), package_status: 'ARMAZENADA', created_at: NOW.toISOString(), read_at: null }] }),
    resident_profile: () => ({ full_name: PERSON, email: session.user.email, units: t.units, contacts: [], whatsapp_available: false, email_available: true, portaria_contact: null }),
    resident_home: () => ({ name: PERSON, waiting, recent, unread, channels: { push_devices: 0, whatsapp: false, email: false, push_enabled: true } }),
    resident_history: () => recent, resident_package: () => waiting[0], resident_pending_announcement: () => notice, my_privacy_notices: () => ({ notices: [] }), support_settings_get: () => null,
    issue_pickup_token: () => ({ token: `PPTESTE.${id(9)}`, expires_at: '2026-12-25T13:20:00Z' }),
    concierge_overview: () => ({ parcels: { waiting: 3, received_today: 1, picked_today: 2 }, visitors: { expected_today: 1, inside: 0 }, gateways: [], modules: { visitors: true, cctv: false, access_control: false } }), visitor_list: () => ({ passes: [], visits: [] }),
  };
  await s.page.route('**/*', async (r) => {
    const u = new URL(r.request().url()); if (u.origin === new URL(app).origin && !u.pathname.startsWith('/api/')) return r.continue();
    const json = (b, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(b) }), fn = u.pathname.match(/\/rest\/v1\/rpc\/(\w+)$/)?.[1];
    if (u.pathname.startsWith('/auth/v1/')) return json({ ...session, ...session.user });
    if (!u.hostname.endsWith('supabase.co')) return r.abort();
    log.push(`${r.request().method()} ${u.pathname}${u.search} ${r.request().postData() || ''}`);
    if (fn) {
      if (/_(save|set|update|delete|create|send|open|reply|close|decide|cancel|register|mark|entry|check_out|revoke)$|^(register|cancel|deliver|receive|confirm|move|resolve)_|reject_package/.test(fn)) writes.push(fn);
      if (fail.includes(fn)) return json({ message: 'Falha simulada', code: 'P0001' }, 400);
      if (hold.includes(fn)) return; // fica carregando
      return json(RPC[fn] ? RPC[fn]() : []);
    }
    const one = /object/.test(r.request().headers().accept || '');
    if (u.pathname.endsWith('/tenants')) return json({ id: t.id, slug, name: t.name, timezone: 'America/Sao_Paulo', status: 'active' });
    if (u.pathname.endsWith('/tenant_branding')) return json(branding ? (one ? branding : [branding]) : one ? { display_name: null } : []);
    if (u.pathname.endsWith('/units')) return json(t.units.map((x) => ({ ...x, active: true })));
    if (r.request().method() !== 'GET' && r.request().method() !== 'HEAD') writes.push(`${r.request().method()} ${u.pathname}`);
    return json(one ? {} : []);
  });
  s.log = log; s.go = async (path) => { await s.page.goto(`${app}/c/${slug}/${path}`); await s.page.locator('main').first().waitFor(); if (!hold.length) await settle(s.page); };
  const done = s.done; s.done = async () => { assert.deepEqual(writes, [], 'nenhuma escrita'); await done(); };
  return s;
}

/** Textos e ações da tela (conteúdo + cabeçalho), sem a navegação. */
const inventory = (page) => page.evaluate(() => {
  const roots = [...document.querySelectorAll('main, header')].filter((e) => !e.parentElement.closest('main, header')), words = new Set(), found = new Set(), actions = [];
  const fix = (x) => x.replaceAll(location.host, 'HOST').replaceAll(encodeURIComponent(location.host), 'HOST');
  for (const r of roots) {
    const w = document.createTreeWalker(r, NodeFilter.SHOW_TEXT); while (w.nextNode()) for (const x of w.currentNode.data.split(/\s+/)) if (x) words.add(fix(x));
    // Onde procurar: texto de cada elemento (palavras divididas em partes) e nomes acessíveis (rótulos que viraram ícone).
    for (const e of r.querySelectorAll('*')) for (const x of `${e.textContent.length < 300 ? e.textContent : ''} ${e.getAttribute('aria-label') || ''}`.split(/\s+/)) if (x) found.add(fix(x));
    for (const e of r.querySelectorAll('a, button, input, select, textarea, summary, [role="tab"]')) {
      const name = (e.getAttribute('aria-label') || (e.matches('input, select, textarea') ? document.querySelector(`label[for="${e.id}"]`)?.textContent || e.closest('label')?.textContent || e.placeholder : e.textContent) || '').replace(/\s+/g, ' ').trim();
      actions.push(fix(`${e.tagName}${e.matches('input') ? `:${e.type}` : ''} ${name}${e.getAttribute('href') ? ` → ${e.getAttribute('href')}` : ''}${e.disabled ? ' [desabilitado]' : ''}`));
    }
  }
  return { words: [...words], found: [...words, ...found], actions: actions.sort(), tours: [...new Set([...document.querySelectorAll('[data-tour]')].map((e) => e.dataset.tour))].sort(), nav: [...new Set([...document.querySelectorAll('aside a, nav[aria-label="Principal"] a')].map((a) => `${a.textContent.replace(/^\d+\+?|\d+\+?$/g, '').trim()} → ${a.getAttribute('href')} ${a.getAttribute('aria-current') || ''} ${a.getAttribute('aria-label') || ''}`.trim()))].sort(),
    h1: [...document.querySelectorAll('h1')].filter((e) => e.getClientRects().length).map((e) => e.textContent) };
});
const minus = (a, b) => { const c = [...b]; return a.filter((x) => { const i = c.indexOf(x); if (i < 0) return true; c.splice(i, 1); return false; }); };
/** Aparência completa de uma tela: usada para provar que os demais perfis não mudaram. */
const look = (page) => page.evaluate(() => [...document.querySelectorAll('html, body, #root *')].filter((e) => !e.closest('.animate-spin')).map((e) => { const c = getComputedStyle(e), r = e.getBoundingClientRect(); return [e.tagName, e.className?.baseVal ?? e.className, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height), c.color, c.backgroundColor, c.borderColor, c.fontSize, c.fontFamily, c.fontWeight, c.display, c.position, c.colorScheme].join('|'); }));
const noSideScroll = async (page, what) => { const over = await page.evaluate(() => (document.documentElement.scrollWidth - innerWidth <= 0 ? [] : [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 0.5).map((e) => `${e.tagName}.${e.className?.baseVal ?? e.className} ${e.getBoundingClientRect().right}`).slice(0, 6))); assert.deepEqual(over, [], `rolagem horizontal: ${what}`); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, what); };
const shot = async (page, name, full) => { if (SHOTS) { mkdirSync(`${SHOTS}/${name}`.replace(/\/[^/]+$/, ''), { recursive: true }); await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: !!full }); } };
/** Texto visível com contraste abaixo de 4,5:1 (3:1 para texto grande) contra o fundo real; no gradiente, confere todas as pontas. */
const lowContrast = (page) => page.evaluate(() => {
  const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const rgb = (c) => { cv.clearRect(0, 0, 1, 1); cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); const d = cv.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const out = [];
  for (const e of document.querySelectorAll('.pp-prime *')) {
    if (!e.getClientRects().length || e.closest(':disabled, [aria-hidden="true"]') || ![...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) continue;
    const s = getComputedStyle(e); if (s.clipPath !== 'none' || s.clip !== 'auto' || s.visibility === 'hidden') continue;
    let ends = [[255, 255, 255]], opacity = 1; const stack = [];
    for (let p = e; p; p = p.parentElement) { const c = getComputedStyle(p); opacity *= Number(c.opacity); const g = c.backgroundImage.startsWith('linear') && c.backgroundImage.match(/rgb\([^)]+\)/g); if (g) { ends = g.map((x) => rgb(x).slice(0, 3)); break; } const b = rgb(c.backgroundColor); if (b[3] > 0) stack.unshift(b); if (b[3] === 1) break; }
    const px = parseFloat(s.fontSize), need = px >= 24 || (px >= 18.6 && Number(s.fontWeight) >= 700) ? 3 : 4.5;
    for (let bg of ends) { for (const c of stack) bg = bg.map((v, i) => v * (1 - c[3]) + c[i] * c[3]); const f = rgb(s.color), a = f[3] * opacity, fg = f.slice(0, 3).map((v, i) => v * a + bg[i] * (1 - a)), r = ratio(fg, bg); if (r < need) out.push(`${e.textContent.trim().slice(0, 40)} ${r.toFixed(2)}`); }
  }
  return [...new Set(out)];
});
/** Linhas de "Aguardando retirada" na portaria. */
const rows = (page) => page.getByRole('list', { name: 'Aguardando retirada' }).locator('> li');
/** Superfície do porteiro (padrão Atlântico); o morador mantém a dele. */
const DESK = 'rgb(18, 35, 58)';
const smallTargets = (page) => page.evaluate(() => [...document.querySelectorAll('.pp-prime button, .pp-prime nav a, .pp-prime header a, .pp-prime select, .pp-prime input:not([type=checkbox]):not([type=radio]):not([type=file])')]
  .filter((e) => e.getClientRects().length && !e.closest('.pr-context') && !e.disabled && e.getBoundingClientRect().height < 43.5).map((e) => (e.textContent || e.getAttribute('aria-label') || e.type).trim().slice(0, 40)));
/** Texto cortado sem reticências planejadas (nomes longos). */
const clipped = (page) => page.evaluate(() => [...document.querySelectorAll('.pr-label, .pr-hero h1, .pr-hero button, .pr-card *, .dk-rows *, .dk-action *, .dk-head h1, .pr-quick *')].filter((e) => e.getClientRects().length && !e.matches('.pr-emoji, i') && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').map((e) => `${e.className} ${e.textContent.slice(0, 40)}`));
const switchTheme = async (page, name) => { await page.getByRole('button', { name: 'Aparência: tema e cores' }).click(); const d = page.getByRole('dialog', { name: 'Aparência' }); await d.getByRole('radio', { name, exact: true }).click(); assert.equal(await d.getByRole('radio', { name, exact: true }).getAttribute('aria-checked'), 'true'); await page.waitForTimeout(260); return d; };

try {
  // 1. Antes × depois na demonstração: textos, ações, alvos do tutorial, títulos e menu de cada tela dos dois perfis.
  if (BEFORE && run(1)) {
    const a = await demo(BEFORE), b = await demo(APP), notes = [];
    for (const [perfil, paths] of Object.entries(PAGES)) for (const path of paths) {
      await a.go(path, perfil); await b.go(path, perfil); const x = await inventory(a.page), y = await inventory(b.page);
      assert.deepEqual(x.words.filter((w) => !y.found.includes(w)), [], `texto perdido em ${path}`);
      const gone = minus(x.actions, y.actions).filter((n) => !/Vai receber visita|^BUTTON Abrir menu$/.test(n)); assert.deepEqual(gone, [], `ação perdida em ${path}`);
      const extra = minus(y.actions, x.actions); if (extra.length) notes.push(`${path}: ${extra.join(' | ')}`);
      assert.deepEqual(y.tours, x.tours, `alvos do tutorial em ${path}`); assert.deepEqual(y.nav, x.nav, `menu em ${path}`); assert.deepEqual(y.h1, x.h1, `título em ${path}`);
      assert.equal(await b.page.locator('.pp-prime').count(), 1); assert.equal(await b.page.locator('.pp-sindico, .pp-super-admin').count(), 0);
    }
    assert.deepEqual(notes, ['inicio: A Convites de visitaVai receber visita ou prestador? Crie um convite com QR. → /c/demonstracao/visitantes | A Notificações2 não lidas → /c/demonstracao/notificacoes'], 'só o atalho visual para Notificações');
    await a.done(); await b.done(); step(`${PAGES.porteiro.length + PAGES.morador.length} telas: textos, ações, alvos, títulos e menu preservados`);
  }

  // 2. Antes × depois com dois condomínios: menu por módulo, ações e chamadas ao servidor, uma a uma.
  if (BEFORE && run(2)) {
    for (const slug of Object.keys(TENANTS)) for (const [role, paths] of [['porteiro', ['portaria', 'central', 'visitantes', 'suporte', 'ajuda', 'avisos', 'aplicativo', 'totem-equipe', 'configuracoes', 'painel']], ['morador', ['inicio', 'historico', 'visitantes', 'notificacoes', 'conta', `encomenda?p=${id(501)}`]]]) {
      const a = await mocked(BEFORE, slug, role), b = await mocked(APP, slug, role);
      for (const path of paths) {
        for (const s of [a, b]) { s.log.length = 0; await s.go(path); }
        const x = await inventory(a.page), y = await inventory(b.page); assert.deepEqual(y.nav, x.nav, `menu ${slug} › ${path}`); assert.deepEqual([...b.log].sort(), [...a.log].sort(), `chamadas ${slug} › ${role} › ${path}`);
        assert.deepEqual(minus(x.actions, y.actions).filter((n) => !/Vai receber visita|^BUTTON Abrir menu$/.test(n)), [], `ações ${slug} › ${path}`); assert.deepEqual(x.words.filter((w) => !y.found.includes(w)), [], `textos ${slug} › ${path}`);
        assert.ok(!/de exemplo|Trocar perfil|Restaurar|Demonstração/i.test(await b.page.evaluate(() => document.body.textContent)), `controle de demonstração em sessão normal: ${path}`);
      }
      const nav = (await inventory(b.page)).nav.join(); assert.equal(/Visita/.test(nav), slug === 'completo'); await a.done(); await b.done();
    }
    step('dois condomínios: menu por módulo, ações, textos e chamadas idênticos; nenhum controle de demonstração');
  }

  // 3. Estados: carregando, erro, vazio, singular/plural, muitos itens, recusa, nomes extensos, assinatura.
  if (run(3)) {
    const open = async (slug, role, path, o) => { const s = await mocked(APP, slug, role, o); await s.go(path); return [s, async () => (await s.page.locator('.pp-prime').innerText()).replace(/\u00a0/g, ' ')]; };
    const h1 = (s) => s.page.locator('h1').first().innerText();
    let [s, text] = await open('basico', 'morador', 'inicio', { waiting: [WAITING[0]] }); assert.equal((await h1(s)).replace(/\s+/g, ' '), 'Você tem 1 encomenda para retirar'); assert.match(await text(), /Portaria principal/); await s.done();
    [s, text] = await open('basico', 'morador', 'inicio'); assert.equal((await h1(s)).replace(/\s+/g, ' '), 'Você tem 3 encomendas para retirar'); await s.done();
    [s, text] = await open('basico', 'morador', 'inicio', { waiting: [] }); assert.equal(await h1(s), 'Nenhuma encomenda aguardando retirada'); let t = await text(); assert.match(t, /Suas próximas encomendas aparecerão aqui/); assert.doesNotMatch(t, /Portaria principal/, 'sem local quando não há encomenda'); await shot(s.page, 'estados/morador-vazio', true); await s.done();
    [s, text] = await open('basico', 'morador', 'inicio', { fail: ['resident_home'] }); assert.match(await text(), /Não conseguimos verificar suas encomendas agora/); assert.equal(await s.page.locator('.pr-hero').count(), 0, 'erro não vira zero'); await shot(s.page, 'estados/morador-erro'); await s.done();
    s = await mocked(APP, 'basico', 'morador', { hold: ['resident_home'] }); await s.go('inicio'); await s.page.getByText('Verificando suas encomendas…').waitFor(); assert.equal(await s.page.locator('.pr-hero').count(), 0, 'carregando não vira zero'); await s.ctx.close();
    [s, text] = await open('completo', 'porteiro', 'portaria'); t = await text(); for (const v of ['Morador não identificado', '🚫 Recusada pelo morador: outro motivo — Compra que ninguém da unidade reconhece.', 'Resolver recusa', 'sem rastreio', 'Turno 09:00:00', PERSON, '22/12/2026']) assert.ok(t.includes(v), v);
    assert.ok(await rows(s.page).first().evaluate((e) => 'rejected' in e.dataset), 'recusada primeiro'); assert.deepEqual(await clipped(s.page), []); await shot(s.page, 'estados/portaria-recusa', true); await s.done();
    [s] = await open('basico', 'porteiro', 'portaria', { waiting: [] }); await s.page.getByText('Nada aguardando retirada').waitFor(); await shot(s.page, 'estados/portaria-vazia'); await s.done();
    s = await mocked(APP, 'basico', 'porteiro', { hold: ['list_packages'] }); await s.go('portaria'); await s.page.getByText('Carregando…').first().waitFor(); assert.equal(await s.page.locator('.dk-tabs .dk-count').evaluate((e) => getComputedStyle(e).opacity), '0', 'contador some enquanto carrega'); await s.ctx.close();
    [s, text] = await open('basico', 'porteiro', 'portaria', { fail: ['list_packages'] }); assert.match(await text(), /Falha simulada/); await s.done();
    const many = Array.from({ length: 300 }, (_, i) => pack(i)); [s] = await open('basico', 'porteiro', 'portaria', { waiting: many, flags: [], width: 390, height: 844 }); assert.equal(await rows(s.page).count(), 300); await s.page.getByLabel('Buscar por unidade, rastreio ou nome').fill('ts48297'); assert.equal(await rows(s.page).count(), many.filter((p) => `${p.unit_block} ${p.unit_label} ${p.tracking_code} ${p.recipient_name}`.toLowerCase().includes('ts48297')).length); await noSideScroll(s.page, 'muitos'); await s.done();
    for (const [state, re] of [['restricted', /Assinatura inativa/]]) { [s, text] = await open('basico', 'porteiro', 'portaria', { state }); assert.match(await text(), re); await s.done(); }
    for (const width of [360, 1440]) { [s] = await open('completo', 'morador', 'inicio', { width, height: 800 }); assert.deepEqual(await clipped(s.page), [], `cortes ${width}`); await noSideScroll(s.page, `nomes extensos ${width}`); await shot(s.page, `estados/morador-nomes-extensos-${width}`, true); await s.done(); [s] = await open('completo', 'porteiro', 'portaria', { width, height: 800 }); assert.deepEqual(await clipped(s.page), [], `cortes ${width}`); await noSideScroll(s.page, `nomes extensos ${width}`); await shot(s.page, `estados/portaria-nomes-extensos-${width}`, true); await s.done(); }
    // Comunicado pendente: abre no tema e não cobre o QR.
    [s] = await open('basico', 'morador', 'inicio', { notice: { id: id(800), title: 'Comunicado fictício', body: 'Texto do comunicado de teste.', created_at: NOW.toISOString(), image_path: null }, theme: 'dark', width: 390, height: 844 }); const d = s.page.getByRole('dialog').filter({ hasText: 'Comunicado fictício' }); await d.waitFor(); assert.equal(await d.evaluate((e) => getComputedStyle(e).backgroundColor), 'rgb(16, 26, 40)'); assert.deepEqual(await lowContrast(s.page), []); await shot(s.page, 'popups/escuro-390-comunicado'); await s.done();
    step('carregando, erro, vazio, singular, plural, 300 itens, recusa, nomes extensos, assinatura e comunicado');
  }

  // 4. Trocar o tema não remonta, não consulta, não rola e não perde nada — inclusive dentro do passo a passo.
  if (run(4)) {
    let s = await demo(APP, { height: 700 }), { page } = s; await s.go('portaria', 'porteiro'); await page.getByLabel('Buscar por unidade, rastreio ou nome').fill('A 1'); const mark = () => page.evaluate(() => document.querySelectorAll('.pp-prime *').forEach((e) => { e.__m = 1; })), kept = (q) => page.evaluate((x) => [...document.querySelectorAll(x)].every((e) => e.__m), q);
    await mark(); await page.getByRole('button', { name: 'Aparência: tema e cores' }).click(); await page.evaluate(() => scrollTo(0, 260)); const before = await page.evaluate(() => [scrollY, location.href]); s.requests.length = 0;
    const d = page.getByRole('dialog', { name: 'Aparência' }); assert.ok(await d.evaluate((e) => !!e.closest('.pp-prime')), 'pop-up dentro do tema'); assert.equal(await d.getByRole('radio', { name: 'Claro', exact: true }).count(), 1, 'um só seletor');
    await d.getByRole('radio', { name: 'Escuro', exact: true }).click(); await page.waitForTimeout(260); assert.equal(await d.evaluate((e) => getComputedStyle(e).backgroundColor), DESK); assert.deepEqual(await lowContrast(page), []); await shot(page, 'popups/escuro-1440-aparencia'); await page.keyboard.press('Escape');
    assert.deepEqual(await page.evaluate(() => [scrollY, location.href]), before, 'posição e URL'); assert.ok(await kept('main, .dk-parcels, .dk-parcels input, .dk-rows li, .dk-action'), 'sem remontar'); assert.equal(await page.getByLabel('Buscar por unidade, rastreio ou nome').inputValue(), 'A 1'); assert.deepEqual(s.requests, [], 'nenhuma requisição');
    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter((k) => /theme/.test(k))), [], 'sem chave nova'); await page.reload(); await settle(page); assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.pp-prime')).backgroundColor), 'rgb(9, 22, 40)', 'preferência mantida'); await s.done();

    // Com o passo a passo aberto: a preferência "Seguir o aparelho" muda de claro para escuro no meio do preenchimento, da assinatura e do QR.
    s = await demo(APP, { appearance: { mode: 'system', palette: 'condo', text: 'normal' }, scheme: 'light' }); page = s.page; await s.go('portaria?aba=receber', 'porteiro'); let m = page.getByRole('dialog', { name: 'Receber encomenda' }); await m.getByLabel('Nome do entregador (obrigatório)').fill('Marcos de Teste'); await m.getByRole('button', { name: 'Avançar' }).click(); await m.getByPlaceholder('Buscar unidade').fill('A 10'); await m.getByLabel('Rastreio').fill('PARCIAL-1'); await m.getByLabel('Rastreio').focus();
    const bg = () => page.evaluate(() => getComputedStyle(document.querySelector('.bg-black\\/50 > [role="dialog"]')).backgroundColor); assert.equal(await bg(), 'rgb(255, 255, 255)'); s.requests.length = 0; await page.emulateMedia({ colorScheme: 'dark' }); await page.waitForTimeout(260); assert.equal(await bg(), DESK);
    assert.equal(await m.getByPlaceholder('Buscar unidade').inputValue(), 'A 10'); assert.equal(await m.getByLabel('Rastreio').inputValue(), 'PARCIAL-1'); assert.match(await m.innerText(), /Etapa 2 de 3 · Encomenda/); assert.equal(await page.evaluate(() => document.activeElement.value), 'PARCIAL-1', 'foco mantido'); assert.deepEqual(s.requests, []);
    await page.emulateMedia({ colorScheme: 'light' }); await s.go('portaria?aba=entregar', 'porteiro'); m = page.getByRole('dialog', { name: 'Entregar encomenda' }); await m.getByRole('button', { name: 'Usar QR de exemplo' }).click(); await m.getByText('QR Code válido').waitFor(); await m.getByLabel('Quem está retirando').fill('João Silva'); await m.getByRole('button', { name: 'Avançar' }).click(); await m.getByRole('button', { name: 'Avançar' }).click();
    const cv = m.locator('canvas').first(); await cv.scrollIntoViewIfNeeded(); const box = await cv.boundingBox(); await page.mouse.move(box.x + 30, box.y + 40); await page.mouse.down(); await page.mouse.move(box.x + 160, box.y + 90, { steps: 8 }); await page.mouse.up(); const ink = () => cv.evaluate((c) => [c.width, c.height, c.toDataURL()].join('|')), drawn = await ink();
    await page.emulateMedia({ colorScheme: 'dark' }); await page.waitForTimeout(260); assert.equal(await ink(), drawn, 'traço da assinatura intacto'); assert.match(await m.innerText(), /Etapa 3 de 3/); await s.done();
    s = await demo(APP, { appearance: { mode: 'system', palette: 'condo', text: 'normal' }, scheme: 'light', width: 390, height: 844 }); page = s.page; await s.go('inicio', 'morador'); await page.getByRole('button', { name: 'Mostrar QR de retirada' }).first().click(); await page.locator('[data-qr] svg').waitFor(); const code = await page.locator('[data-qr]').innerHTML(); await page.emulateMedia({ colorScheme: 'dark' }); await page.waitForTimeout(260); assert.equal(await page.locator('[data-qr]').innerHTML(), code, 'mesmo QR'); await s.done();
    // Servidor simulado: nenhuma chamada ao trocar.
    s = await mocked(APP, 'basico', 'morador'); await s.go('inicio'); s.requests.length = 0; await switchTheme(s.page, 'Escuro'); await s.page.keyboard.press('Escape'); await s.page.waitForTimeout(200); assert.deepEqual(s.requests, []); await s.done();
    step('tema: tela, busca, etapa, foco, assinatura e QR preservados; zero requisições; nenhuma chave nova');
  }

  // 5. Preferências e marca do condomínio.
  if (run(5)) {
    const vars = (page) => page.evaluate(() => { const c = getComputedStyle(document.querySelector('.pp-prime')); return ['--c-primary', '--c-bg', '--pr-hi'].map((k) => c.getPropertyValue(k).trim().toUpperCase()); });
    let s = await mocked(APP, 'completo', 'porteiro'); await s.go('portaria'); let v = await vars(s.page); assert.equal(v[0], '#7A1F5C', 'cor do condomínio nas ações'); assert.equal(v[1], '#F2F5FA'); assert.deepEqual(await lowContrast(s.page), []); assert.equal(await s.page.locator('.dk-action[data-lead]').evaluate((e) => getComputedStyle(e).color), 'rgb(255, 255, 255)', 'texto do atalho principal legível'); await shot(s.page, 'marca/portaria-cor-do-condominio'); await s.done();
    s = await mocked(APP, 'completo', 'porteiro', { theme: 'dark' }); await s.go('portaria'); assert.equal((await vars(s.page))[0], '#75E1C5'); await s.done();
    s = await mocked(APP, 'basico', 'morador', { brand: { display_name: 'Nome Fantasia do Condomínio', color_primary: '#101F30', color_secondary: '#126B61', color_accent: '#C8AB78', theme: 'dark' } }); await s.go('inicio'); v = await vars(s.page); assert.deepEqual(v.slice(0, 2), ['#5DE5CB', '#090F18'], 'padrão escuro do condomínio'); await s.page.locator('header').getByText('Nome Fantasia do Condomínio').waitFor(); await s.done();
    for (const mode of ['light', 'dark']) for (const [perfil, path] of [['porteiro', 'portaria'], ['morador', 'inicio']]) { s = await demo(APP, { appearance: { mode, palette: 'oceano', text: 'large' }, width: 390, height: 844 }); await s.go(path, perfil); assert.equal((await vars(s.page))[0], mode === 'dark' ? '#BAE6FD' : '#0B3D5C', 'paleta pessoal'); assert.ok(await s.page.locator('.pr-main').evaluate((e) => parseFloat(getComputedStyle(e).fontSize)) >= 18, 'texto maior'); await noSideScroll(s.page, `texto maior ${perfil}`); assert.deepEqual(await lowContrast(s.page), [], `paleta ${mode} ${perfil}`); await shot(s.page, `marca/${perfil}-${pt(mode)}-oceano-texto-maior`); await s.done(); }
    step('cor e nome do condomínio, padrão escuro, paleta pessoal e texto maior');
  }

  // 6. Demais perfis e áreas: aparência idêntica elemento a elemento.
  if (BEFORE && run(6)) {
    for (const [w, h] of [[1440, 900], [390, 844]]) for (const theme of ['light', 'dark']) {
      const a = await demo(BEFORE, { width: w, height: h, theme }), b = await demo(APP, { width: w, height: h, theme }), same = async (what) => { const [x, y] = [await look(a.page), await look(b.page)], i = x.findIndex((v, k) => v !== y[k]); assert.ok(i < 0 && x.length === y.length, `${what} @${w} ${theme}: ${x[i]} ≠ ${y[i]}`); };
      for (const p of ['painel', 'central', 'portaria', 'totem-equipe', 'visitantes', 'pessoas', 'relatorios', 'comunicados', 'configuracoes', 'suporte', 'ajuda', 'avisos', 'aplicativo']) { await a.go(p, 'admin'); await b.go(p, 'admin'); assert.equal(await b.page.locator('.pp-prime').count(), 0); await same(`síndico › ${p}`); }
      for (const s of [a, b]) { await s.go('portaria?aba=receber', 'admin'); await s.page.waitForTimeout(300); } await same('síndico › passo a passo'); for (const s of [a, b]) { await s.page.keyboard.press('Escape'); await s.page.getByRole('tab', { name: 'Histórico' }).click(); await s.page.getByRole('button', { name: 'Buscar', exact: true }).click(); await settle(s.page); } await same('síndico › histórico');
      if (theme === 'light') for (const p of ['/', '/entrar', '/planos', '/termos', '/c/vila-sol/totem']) {
        let diff = ['?']; // sem rede o catálogo público oscila entre carregando e erro: compara de novo antes de reprovar
        for (let k = 0; k < 4 && diff.length; k++) { for (const s of [a, b]) { await s.page.goto((s === a ? BEFORE : APP) + p); await s.page.waitForLoadState('load'); await s.page.waitForTimeout(2500); } const [x, y] = [await look(a.page), await look(b.page)]; diff = x.length !== y.length ? [`${x.length} ≠ ${y.length}`] : y.filter((v, n) => v !== x[n]).slice(0, 2); }
        assert.deepEqual(diff, [], p);
      }
      await a.ctx.close(); await b.ctx.close();
    }
    step('síndico, login, site e totem independente idênticos nos dois temas, 1440 e 390');
  }

  // 7. Tamanhos do aceite, zoom e celular deitado, nos dois temas e perfis.
  if (run(7)) for (const theme of ['light', 'dark']) for (const [w, h] of [[1920, 1080], [1440, 900], [1366, 768], [1080, 800], [1024, 768], [800, 1280], [768, 1024], [700, 900], [560, 900], [390, 844], [360, 800], [844, 390], [640, 360], [320, 640]]) for (const [role, path] of [['porteiro', 'portaria'], ['morador', 'inicio']]) {
    const s = await mocked(APP, 'basico', role, { width: w, height: h, theme, waiting: role === 'morador' ? WAITING.slice(0, 2) : WAITING, recent: [pack(9, { status: 'RETIRADA', picked_up_at: '2026-12-21T17:58:00Z', picked_up_by_name: 'Pessoa Fictícia', receipt: { protocol: 'P-1', pdf_status: 'ready' } })] }), { page } = s, tag = `${role}-${pt(theme)}-${w}x${h}`; await s.go(path);
    await noSideScroll(page, tag); assert.deepEqual(await lowContrast(page), [], `contraste ${tag}`); assert.deepEqual(await smallTargets(page), [], `alvos ${tag}`); assert.deepEqual(await clipped(page), [], `cortes ${tag}`); await shot(page, `telas/${tag}`, true);
    const box = (q) => page.locator(q).first().boundingBox(), staff = role === 'porteiro';
    if (staff) { // Atendimento primeiro: as três ações à vista, sem encavalar, e o começo da fila sem rolar na tela da guarita.
      const acts = await page.locator('.dk-action').evaluateAll((x) => x.map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.right, r.bottom]; })); assert.equal(acts.length, 3); assert.ok(acts.every((a, i) => acts.every((b, j) => i === j || a[2] <= b[0] + 1 || b[2] <= a[0] + 1 || a[3] <= b[1] + 1 || b[3] <= a[1] + 1)), `ações sem sobreposição ${tag}`);
      if (h >= 768) assert.ok((await rows(page).first().boundingBox()).y < h, `fila à vista ${tag}`);
    } else { const hero = await box('.pr-hero'), art = await box('.pr-hero-art'); assert.ok(Math.abs(art.width / art.height - 1.5) < 0.02, `proporção da arte ${tag}`); assert.ok(art.width <= 358.5 && art.width <= hero.width * 0.402, `arte até 40% ${tag}`); assert.ok(await page.locator('.pr-hero-art').evaluate((e) => e.alt === '' && e.getAttribute('aria-hidden') === 'true' && getComputedStyle(e).pointerEvents === 'none' && e.naturalWidth > 0)); if (w >= 1080) assert.ok(hero.height >= 205 && hero.height <= 232, `altura da faixa ${tag}: ${hero.height}`); }
    if (w >= 1080) { assert.equal((await box('.pr-side')).width, staff ? 232 : 226); assert.equal((await box('.pr-top')).height, staff ? 66 : 80); }
    else if (w >= 768) assert.equal((await box('.pr-side')).width, 92); else { assert.equal(await page.locator('.pp-prime > .pr-side').isVisible(), false); const bar = await box('.pr-tabs'); if (h > 430) assert.ok(Math.abs(bar.y + bar.height - h) < 1, 'barra na base'); }
    if (role === 'morador') { const [c1, c2] = [await page.locator('.pr-card').nth(0).boundingBox(), await page.locator('.pr-card').nth(1).boundingBox()]; assert.equal(Math.abs(c1.y - c2.y) < 2, w >= 900, `cartões por linha ${tag}`); const q = await box('.pr-qr'); assert.ok(q.x >= c1.x && q.x + q.width <= c1.x + c1.width, 'QR cabe no cartão'); assert.equal(await page.getByRole('button', { name: 'Recusar encomenda' }).first().isVisible(), true, 'recusa visível'); }
    // O fim da página rola acima da barra.
    if (w < 768 && h > 430) { await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(60); const end = await page.evaluate(() => Math.max(...[...document.querySelectorAll('.pr-main > *, .pr-home > *')].filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect().bottom)) - document.querySelector('.pr-tabs').getBoundingClientRect().top); assert.ok(end <= 0, `conteúdo sob a barra ${tag}: ${end}`); }
    await s.done();
  }
  if (run(7)) step('dois perfis e dois temas em 14 tamanhos: faixa, arte, lateral, barra, cartões, alvos, contraste e sem rolagem lateral');

  // 8. Todas as telas internas dos dois perfis.
  if (run(8)) for (const theme of ['light', 'dark']) for (const w of [1440, 768, 390]) {
    const s = await demo(APP, { theme, width: w, height: w === 390 ? 844 : w === 768 ? 1024 : 900 }), bad = [];
    for (const [perfil, paths] of Object.entries(PAGES)) for (const path of [...paths, ...NEW_PAGES[perfil]]) { await s.go(path, perfil); await noSideScroll(s.page, `${path} ${w}`); bad.push(...(await s.page.evaluate(() => [...document.querySelectorAll('.pp-prime svg.absolute')].filter((e) => { const i = e.parentElement.querySelector('input'); if (!i) return false; const a = e.getBoundingClientRect(), b = i.getBoundingClientRect(); return Math.abs(a.top + a.height / 2 - b.top - b.height / 2) > 1; }).length ? ['ícone da busca fora do centro'] : [])).map((x) => `${path}: ${x}`), ...(await lowContrast(s.page)).map((x) => `${path}: ${x}`), ...(w < 1000 ? await smallTargets(s.page) : []).map((x) => `${path}: alvo < 44 px ${x}`)); await shot(s.page, `internas/${perfil}-${slugify(path)}-${pt(theme)}-${w}`, true); }
    assert.deepEqual([...new Set(bad)], [], `${theme} ${w}`); await s.done();
  }
  if (run(8)) step('todas as telas internas dos dois perfis nos dois temas, 1440, 768 e 390');

  // 9. Lateral, gaveta, barra inferior, menus, tutorial e teclado.
  if (run(9)) for (const theme of ['light', 'dark']) {
    const s = await demo(APP, { theme }), { page } = s; const surface = theme === 'dark' ? DESK : 'rgb(255, 255, 255)';
    for (const [perfil, path] of [['porteiro', 'portaria'], ['morador', 'inicio']]) { await s.go(path, perfil); await page.getByRole('button', { name: 'Recolher menu' }).click(); await page.waitForTimeout(60); assert.equal((await page.locator('.pr-side').boundingBox()).width, 92); assert.deepEqual(await lowContrast(page), []); assert.deepEqual(await clipped(page), []); await shot(page, `navegacao/${perfil}-${pt(theme)}-recolhido`); await page.reload(); await settle(page); await page.getByRole('button', { name: 'Expandir menu' }).click(); assert.equal((await page.locator('.pr-side').boundingBox()).width, perfil === 'porteiro' ? 232 : 226); }
    await s.go('portaria', 'porteiro'); await page.getByRole('button', { name: 'Conta' }).click(); assert.equal(await page.getByRole('menu').evaluate((e) => getComputedStyle(e).backgroundColor), surface); await page.waitForTimeout(100); assert.deepEqual(await lowContrast(page), []); await shot(page, `navegacao/porteiro-${pt(theme)}-conta`); await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Notificações/ }).click(); await page.getByRole('dialog', { name: 'Notificações' }).waitFor(); await shot(page, `navegacao/porteiro-${pt(theme)}-notificacoes`); await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Fazer o tutorial' }).click(); const tip = page.getByRole('dialog', { name: /Tutorial/ }); await tip.waitFor(); await page.waitForTimeout(1200); assert.equal(await tip.evaluate((e) => getComputedStyle(e).backgroundColor), surface, 'tutorial no tema');
    assert.ok(await page.evaluate(() => { const r = document.querySelector('.ring-accent').getBoundingClientRect(), t = document.querySelector('[data-tour="portaria-abas"]').getBoundingClientRect(); return Math.abs(r.x + 6 - t.x) < 3 && Math.abs(r.y + 6 - t.y) < 3; }), 'destaque nas ações do atendimento'); await shot(page, `navegacao/porteiro-${pt(theme)}-tutorial`); await page.keyboard.press('Escape'); await tip.waitFor({ state: 'detached' });
    // Teclado: foco visível em toda a sequência.
    await s.go('portaria', 'porteiro'); for (let i = 0; i < 30; i++) { await page.keyboard.press('Tab'); assert.ok(await page.evaluate(() => { const e = document.activeElement; if (e === document.body || !e.closest('.pp-prime')) return true; const c = getComputedStyle(e); return (c.outlineStyle !== 'none' && parseFloat(c.outlineWidth) >= 2) || c.boxShadow !== 'none'; }), 'foco visível'); } await s.done();

    const m = await demo(APP, { theme, width: 390, height: 844 }), p = m.page; await m.go('portaria', 'porteiro'); const opener = p.getByRole('button', { name: 'Mais: abrir menu' }), drawer = p.getByRole('dialog', { name: 'Menu', exact: true }), focused = async () => { await p.waitForTimeout(80); return p.evaluate(() => document.activeElement.getAttribute('aria-label')); };
    assert.deepEqual(await p.locator('.pr-tabs > *').allInnerTexts(), ['Central da portaria', 'Encomendas', 'Visitantes', 'Convites', 'Mais']); await opener.click(); await drawer.waitFor(); await p.waitForTimeout(240); assert.equal(await focused(), 'Fechar menu'); assert.deepEqual(await lowContrast(p), []); assert.deepEqual(await smallTargets(p), []); await shot(p, `navegacao/porteiro-${pt(theme)}-390-menu`);
    for (let i = 0; i < 40; i++) { await p.keyboard.press('Tab'); assert.ok(await p.evaluate(() => !document.activeElement.closest('.pr-page')), 'foco fora da página atrás'); if (i >= 15 && await focused() === 'Fechar menu') break; } assert.equal(await focused(), 'Fechar menu', 'o Tab dá a volta e retorna à gaveta');
    await p.keyboard.press('Escape'); await drawer.waitFor({ state: 'detached' }); assert.equal(await focused(), 'Mais: abrir menu'); await opener.click(); await p.getByRole('button', { name: 'Fechar menu' }).click(); await drawer.waitFor({ state: 'detached' }); assert.equal(await focused(), 'Mais: abrir menu');
    await opener.click(); await openGroups(drawer); await drawer.getByRole('link', { name: 'Ajuda' }).click(); await drawer.waitFor({ state: 'detached' }); await p.waitForURL(/ajuda/); await p.goBack(); await p.waitForURL(/portaria/); await p.locator('.pr-tabs').getByRole('link', { name: 'Visitantes' }).click(); await p.waitForURL(/visitantes/); assert.equal(await p.locator('.pr-tabs [aria-current]').innerText(), 'Visitantes');
    await m.go('inicio', 'morador'); assert.deepEqual((await p.locator('.pr-tabs a .pr-label').allInnerTexts()), ['Início', 'Histórico', 'Visitas', 'Serviços', 'Notificações', 'Minha conta']); // Com Serviços ligado, o interfone fica dentro dele: a barra comporta seis.
    await m.go('areas', 'morador'); await p.getByRole('link', { name: /Interfone/ }).first().click(); await p.waitForURL(/interfonia/); await m.done();
  }
  if (run(9)) step('lateral, gaveta, barra inferior, conta, notificações, tutorial, voltar e foco');

  // 10. Fluxos completos na demonstração, com os pop-ups nos dois temas e tamanhos.
  if (run(10)) for (const theme of ['light', 'dark']) for (const w of [1440, 390]) {
    const s = await demo(APP, { theme, width: w, height: w === 390 ? 844 : 900, live: true }), { page } = s, tag = `${pt(theme)}-${w}`; page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'Motivo de teste' : undefined));
    const dialog = (name) => page.getByRole('dialog', { name, exact: true });
    const check = async (d, name) => {
      await page.waitForTimeout(320); const b = await d.boundingBox(), vh = w === 390 ? 844 : 900; assert.deepEqual(await lowContrast(page), [], `contraste ${tag} ${name}`); if (w === 390) { assert.ok(Math.abs(b.y + b.height - vh) < 1.5 && b.height <= vh * 0.945 && Math.round(b.width) === 390, `painel inferior ${name}: ${JSON.stringify(b)}`); assert.deepEqual(await smallTargets(page), [], `alvos ${name}`); } else assert.ok([492, 784].includes(Math.round(b.width)) && b.y >= 0 && b.y + b.height <= vh, `largura ${name}: ${b.width}`);
      await noSideScroll(page, name); assert.ok(await d.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), `sobra lateral ${name}`); const foot = d.locator('> .border-t'); if (await foot.count()) { const f = await foot.boundingBox(); assert.ok(f.y + f.height <= vh + 1, `ações visíveis ${name}`); } await shot(page, `popups/${tag}-${name}`);
    };
    const bars = (d) => d.locator('.pr-steps span').evaluateAll((x) => [x.filter((e) => 'on' in e.dataset).length, x.length]);
    const count = async () => { await s.go('inicio', 'morador'); const h = await page.locator('h1').first().innerText(); return Number(h.match(/\d+/)?.[0] || 0); };
    const mine = await count(); assert.equal(mine, 2);

    // Recebimento individual com leitura de exemplo.
    await s.go('portaria', 'porteiro'); await page.getByRole('button', { name: 'Receber encomenda' }).click(); let d = dialog('Receber encomenda'); await check(d, 'receber-1'); assert.deepEqual(await bars(d), [1, 3]); await d.getByLabel('Nome do entregador (obrigatório)').fill('Marcos (Correios)'); await d.getByRole('button', { name: 'Avançar' }).click(); assert.deepEqual(await bars(d), [2, 3]); await d.getByRole('button', { name: 'Usar etiqueta de exemplo' }).click();
    const ocr = dialog('Confira a leitura da etiqueta'); await ocr.waitFor(); await check(ocr, 'leitura'); await ocr.getByRole('button', { name: /Confirmar/ }).click(); await check(d, 'receber-2'); await d.getByText('Guardei fisicamente em').click(); await d.getByRole('button', { name: 'Salvar e avançar' }).click(); await d.getByText('Encomenda registrada para').waitFor(); assert.deepEqual(await bars(d), [3, 3]); await check(d, 'receber-3'); await d.getByRole('button', { name: 'Encerrar recebimento' }).click(); await d.getByText('1 encomenda(s) recebida(s)').waitFor(); await d.getByRole('button', { name: 'Finalizar' }).click(); await d.waitFor({ state: 'detached' });
    // Em lote.
    await page.getByRole('button', { name: 'Receber várias de uma vez (fotos)' }).click(); d = dialog('Receber várias encomendas'); await d.getByLabel('Entregador (obrigatório)').fill('Marcos'); await check(d, 'lote-1'); await d.getByRole('button', { name: 'Usar 6 etiquetas de exemplo' }).click(); await d.getByText('Enviada').nth(5).waitFor(); await check(d, 'lote-2'); await d.getByRole('button', { name: 'Concluir lote (6)' }).click(); await d.getByRole('region', { name: 'Comprovante do entregador' }).waitFor(); await check(d, 'lote-relatorio'); await d.getByRole('button', { name: 'Fechar' }).first().click();
    // Busca e menu de três pontos.
    await s.go('portaria', 'porteiro'); await page.getByLabel('Buscar por unidade, rastreio ou nome').fill('DM482984BR'); assert.equal(await rows(page).count(), 1); await page.getByRole('button', { name: /^Mais ações de/ }).click(); d = page.locator('.bg-black\\/50 > [role="dialog"]'); await check(d, 'mais-acoes'); assert.deepEqual((await d.locator('.overflow-y-auto button').allInnerTexts()).map((x) => x.trim()), ['Mover de local', 'Registrar exceção (devolução, extravio…)']); await d.getByRole('button', { name: /Mover/ }).click(); await check(dialog('Mover encomenda'), 'mover'); await page.keyboard.press('Escape');
    // Tocar na linha não entrega nada.
    await page.locator('.dk-parcels .dk-to').first().click(); await page.waitForTimeout(100); assert.equal(await page.getByRole('dialog').count(), 0, 'linha não abre entrega');
    // Entrega manual (sem QR): justificativa, foto, assinatura e comprovante.
    await rows(page).first().getByRole('button', { name: /^Entregar encomenda de/ }).click(); d = dialog('Entregar encomenda'); await d.getByText('Retirada sem QR Code').waitFor(); await d.getByLabel('Quem está retirando').fill('Rafael Lima'); await check(d, 'entregar-1'); assert.deepEqual(await bars(d), [1, 3]); await d.getByRole('button', { name: 'Avançar' }).click(); await d.getByLabel('Justificativa').fill('Documento conferido na portaria'); await check(d, 'entregar-2'); await d.getByRole('button', { name: 'Avançar' }).click(); assert.ok(await d.getByRole('button', { name: 'Confirmar entrega' }).isDisabled(), 'só confirma com foto e assinatura');
    const sign = async () => { await d.getByRole('button', { name: 'Usar foto de exemplo' }).click(); await d.getByAltText('Foto do item entregue').waitFor(); const cv = d.locator('canvas').first(); await cv.scrollIntoViewIfNeeded(); const b = await cv.boundingBox(); await page.mouse.move(b.x + 20, b.y + 30); await page.mouse.down(); await page.mouse.move(b.x + 120, b.y + 70, { steps: 8 }); await page.mouse.move(b.x + 200, b.y + 40, { steps: 8 }); await page.mouse.up(); };
    await sign(); await check(d, 'entregar-3'); await d.getByRole('button', { name: 'Confirmar entrega' }).click(); await d.getByText('Entrega registrada.').waitFor(); await check(d, 'entregar-resumo'); await d.getByRole('button', { name: 'Ver comprovante' }).click(); await page.getByText(/DEMO-/).last().waitFor(); await page.waitForTimeout(500); assert.deepEqual(await lowContrast(page), [], `comprovante ${tag}`); await shot(page, `popups/${tag}-comprovante`);
    // Histórico completo mostra a retirada.
    await s.go('portaria', 'porteiro'); await page.getByRole('tab', { name: 'Histórico' }).click(); await page.getByLabel('Histórico completo').fill('DM482984BR'); await page.getByRole('button', { name: 'Buscar', exact: true }).click(); await page.getByRole('button', { name: 'Comprovante' }).waitFor(); await noSideScroll(page, 'histórico'); assert.deepEqual(await lowContrast(page), []); await shot(page, `popups/${tag}-historico-portaria`);

    // Morador: chegou a nova encomenda, QR, recusa, convite e palavra-chave.
    assert.equal(await count(), mine, 'liberação ao morador continua respeitando a espera do condomínio'); await page.clock.fastForward('01:05:00'); assert.equal(await count(), mine + 1, 'encomenda recebida aparece para o destinatário'); assert.ok(!(await page.locator('main').innerText()).includes('Rafael Lima'), 'nada de outra unidade'); await page.getByRole('button', { name: 'Mostrar QR de retirada' }).first().click(); d = dialog('QR de retirada'); await d.locator('[data-qr] svg').waitFor(); await check(d, 'qr');
    const qr = await d.locator('[data-qr]').evaluate((e) => { const v = e.querySelector('svg'), r = v.getBoundingClientRect(), c = getComputedStyle(v.parentElement); let bad = []; for (let p = v; p && !p.matches('.pp-prime'); p = p.parentElement) { const s = getComputedStyle(p); if (s.filter !== 'none' || s.transform !== 'none' || Number(s.opacity) !== 1 || (s.animationName !== 'none')) bad.push(p.className + s.animationName); } return { w: r.width, h: r.height, bg: c.backgroundColor, left: r.left - v.parentElement.getBoundingClientRect().left, rect: v.querySelector('rect').getAttribute('fill'), bad }; });
    assert.ok(Math.abs(qr.w - qr.h) < 0.5 && qr.w >= 200 && qr.bg === 'rgb(255, 255, 255)' && qr.rect === '#FFFFFF' && qr.left >= 12, JSON.stringify(qr)); assert.deepEqual(qr.bad, [], 'QR sem filtro, animação ou inversão'); await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Recusar encomenda' }).first().click(); d = dialog('Recusar encomenda'); assert.ok(await d.getByRole('button', { name: 'Confirmar recusa' }).isDisabled()); await d.getByRole('radio').last().check(); await d.getByLabel('Descreva o motivo').fill('Não comprei isso'); await check(d, 'recusar'); await d.getByRole('button', { name: 'Confirmar recusa' }).click(); await page.getByText(/Você recusou esta encomenda/).waitFor(); assert.equal(await page.getByRole('button', { name: 'Mostrar QR de retirada' }).count(), mine, 'QR some só da recusada'); await shot(page, `popups/${tag}-recusada`, true);
    await page.getByRole('button', { name: 'Informar palavra-chave de entrega' }).click(); d = dialog('Informar palavra-chave de entrega'); await d.getByLabel('Palavra-chave').fill('GIRASSOL 42'); await check(d, 'palavra-chave'); await d.getByRole('button', { name: 'Salvar palavra-chave' }).click(); await page.getByRole('region', { name: 'Palavra-chave de entrega' }).getByText('GIRASSOL 42').waitFor(); await page.waitForTimeout(200); assert.deepEqual(await lowContrast(page), []); await shot(page, `popups/${tag}-inicio-com-palavra-chave`, true);
    await s.go('visitantes', 'morador'); await page.getByRole('button', { name: 'Novo convite' }).click(); d = dialog('Novo convite'); await d.getByLabel('Nome do visitante').fill('Visita Fictícia'); await check(d, 'convite'); await d.getByRole('button', { name: 'Gerar convite' }).click(); d = dialog('Convite criado'); await d.locator('svg rect').first().waitFor(); await check(d, 'convite-qr'); await page.keyboard.press('Escape');
    await s.go(`encomenda?p=${id(111)}`, 'morador'); await page.getByRole('button', { name: 'Ver comprovante' }).waitFor(); await s.go('historico', 'morador'); await page.getByRole('button', { name: /^Filtros/ }).click(); await check(dialog('Filtros'), 'filtros'); await page.keyboard.press('Escape');

    // De volta à portaria: recusa em destaque, palavra-chave e entrega por QR.
    await s.go('portaria', 'porteiro'); await page.getByText(/Recusada pelo morador: outro motivo — Não comprei isso/).waitFor(); await page.getByRole('region', { name: 'Palavras-chave dos moradores' }).getByText('GIRASSOL 42').waitFor(); await noSideScroll(page, 'recusa'); assert.deepEqual(await lowContrast(page), []); await shot(page, `popups/${tag}-portaria-com-recusa`, true); await page.getByRole('button', { name: 'Resolver recusa' }).click(); await check(dialog('Resolver recusa do morador'), 'resolver-recusa'); await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Entregar ao morador' }).click(); d = dialog('Entregar encomenda'); await check(d, 'entregar-qr'); await d.getByRole('button', { name: 'Usar QR de exemplo' }).click(); await d.getByText('QR Code válido').waitFor(); await d.getByLabel('Quem está retirando').fill('Pessoa de Teste'); await d.getByRole('button', { name: 'Avançar' }).click(); assert.ok(await d.getByRole('checkbox').first().isChecked()); await d.getByRole('button', { name: 'Avançar' }).click(); await sign(); await d.getByRole('button', { name: 'Confirmar entrega' }).click(); await d.getByText('Entrega registrada.').waitFor(); await d.getByRole('button', { name: 'Encerrar entrega' }).click(); await d.waitFor({ state: 'detached' }); await s.done();
  }
  if (run(10)) step('recebimento, lote, busca, entrega manual e por QR, assinatura, comprovante, recusa, convite e palavra-chave nos dois temas, 1440 e 390');

  // 11. Assinatura e câmera: mesma área e resolução de antes; movimento reduzido; sem a arte tudo funciona.
  if (run(11)) {
    if (BEFORE) for (const [w, h] of [[1440, 900], [768, 1024], [390, 844], [360, 800]]) { const size = []; for (const app of [BEFORE, APP]) { const s = await demo(app, { width: w, height: h }), { page } = s; await s.go('portaria?aba=entregar', 'porteiro'); const d = page.getByRole('dialog', { name: 'Entregar encomenda' }); await d.getByRole('button', { name: 'Usar QR de exemplo' }).click(); await d.getByText('QR Code válido').waitFor(); await d.getByLabel('Quem está retirando').fill('Pessoa'); await d.getByRole('button', { name: 'Avançar' }).click(); await d.getByRole('button', { name: 'Avançar' }).click(); size.push(await d.locator('canvas').first().evaluate((c) => `${c.width}x${c.height} ${c.style.width}x${c.style.height}`)); await s.done(); } assert.equal(size[1], size[0], `assinatura ${w}`); }
    let s = await demo(APP); await s.page.emulateMedia({ reducedMotion: 'reduce' }); await s.go('portaria?aba=receber', 'porteiro'); assert.deepEqual(await s.page.evaluate(() => ['.bg-black\\/50', '.bg-black\\/50 > [role="dialog"]'].map((q) => getComputedStyle(document.querySelector(q)).animationName)), ['none', 'none']); await s.go('inicio', 'morador'); assert.equal(await s.page.locator('.pr-hero-art').evaluate((e) => getComputedStyle(e).animationName), 'none'); await s.done();
    s = await demo(APP, { width: 390, height: 844 }); await s.page.route(/encomendas-prime/, (r) => r.abort()); await s.go('inicio', 'morador'); const before = await s.page.locator('.pr-hero').boundingBox(); assert.ok(before.height > 120); await s.go('portaria', 'porteiro'); await s.page.getByRole('button', { name: 'Receber encomenda' }).click(); await s.page.getByRole('dialog', { name: 'Receber encomenda' }).waitFor(); await s.done();
    // Celular deitado com o teclado aberto: o campo e as ações continuam alcançáveis.
    s = await demo(APP, { width: 844, height: 300, touch: true }); await s.go('portaria?aba=receber', 'porteiro'); const d = s.page.getByRole('dialog', { name: 'Receber encomenda' }); await d.getByLabel('Recebido por (porteiro, obrigatório)').scrollIntoViewIfNeeded(); const go = await d.getByRole('button', { name: 'Avançar' }).boundingBox(); assert.ok(go.y + go.height <= 300, 'ação visível com o teclado aberto'); await s.done();
    step('assinatura com a mesma resolução, movimento reduzido, sem a arte e com teclado aberto');
  }
  console.log('OK portaria-morador-prime');
} finally { await browser.close(); }
