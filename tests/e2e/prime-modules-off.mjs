// V4 com os cinco módulos desligados (estado de produção), build local e Supabase SIMULADO: sessão fictícia,
// nenhuma escrita real. Síndico, porteiro e morador em 390 e 1366 px. Exige: menus sem as cinco áreas, links
// diretos e recarga mostrando "Módulo desligado", Central sem o aviso antigo, nenhum pedido de câmera/microfone,
// nenhuma conexão WebRTC e nenhuma chamada a prime_*, ticket de vídeo, ICE ou gateway.
//   VITE_SUPABASE_URL=https://e2e-teste.supabase.co VITE_SUPABASE_ANON_KEY=anon-e2e vite build --outDir /tmp/pp-dist-off
//   node tests/static-gzip-server.mjs /tmp/pp-dist-off 3048 &  APP=http://127.0.0.1:3048 node tests/e2e/prime-modules-off.mjs
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const APP = process.env.APP || 'http://127.0.0.1:3048';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(APP).hostname), 'somente servidor local');
const U = '00000000-0000-4000-8000-0000000000aa', T = '00000000-0000-4000-8000-0000000000bb', UNIT = '00000000-0000-4000-8000-000000000501';
const SLUG = 'residencial-teste';
const V4 = ['cctv', 'access_control', 'intercom', 'remote_operations', 'analytics_ai'];
const AREAS = ['cameras', 'controle-acesso', 'interfonia', 'central-remota', 'inteligencia'];
const LABELS = ['Câmeras', 'Controle de acesso', 'Interfonia', 'Central remota', 'Inteligência'];
const modules = [['parcels', true], ['concierge', true], ['visitors', false], ...V4.map((k) => [k, false])]
  .map(([key, enabled]) => ({ key, name: key, description: '', phase: 'P1', requires_hardware: false, available: true, enabled }));
const session = { access_token: 'e2e', refresh_token: 'e2e', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: { id: U, email: 'pessoa@e2e.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} } };
const PERMS = { admin: ['team', 'approve', 'billing', 'settings'], porteiro: [], morador: [] };

let step = '', current = null;
const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'msedge' });
const external = new Set();

async function open(w, role) {
  const mobile = w < 500;
  const ctx = await browser.newContext({ viewport: { width: w, height: mobile ? 844 : 900 }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
    locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' });
  await ctx.addInitScript((s) => localStorage.setItem('sb-e2e-teste-auth-token', JSON.stringify(s)), session);
  // Conta qualquer pedido de mídia ou conexão WebRTC feito pela aplicação.
  await ctx.addInitScript(() => {
    const m = (window.__media = { gum: 0, rtc: 0 });
    const md = navigator.mediaDevices;
    if (md?.getUserMedia) { const g = md.getUserMedia.bind(md); md.getUserMedia = (...a) => { m.gum++; return g(...a); }; }
    const R = window.RTCPeerConnection;
    if (R) window.RTCPeerConnection = class extends R { constructor(...a) { super(...a); m.rtc++; } };
  });
  await ctx.routeWebSocket(/.*/, (ws) => ws.close());
  const page = await ctx.newPage(); page.setDefaultTimeout(15000); current = page;
  const s = { page, ctx, errors: [], calls: [], api: [] };
  page.on('pageerror', (e) => s.errors.push(e.message));
  await page.route('**/*', async (r) => {
    const req = r.request(), u = new URL(req.url());
    if (u.origin === new URL(APP).origin && !u.pathname.startsWith('/api/')) return r.continue();
    const json = (b, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(b) });
    const name = u.pathname.match(/\/rest\/v1\/rpc\/(\w+)$/)?.[1];
    if (name) s.calls.push(name);
    if (u.pathname === '/auth/v1/token') return json(session);
    if (u.pathname.startsWith('/auth/v1/')) return json(session.user);
    if (name === 'my_context') return json({ user_id: U, email: session.user.email, email_verified: true, platform_admin: false, platform_role: null,
      tenants: [{ tenant_id: T, slug: SLUG, name: 'Residencial Teste', tenant_status: 'active', role, permissions: PERMS[role], commercial_state: 'full' }] });
    if (name === 'tenant_modules') return json(modules);
    if (name === 'resident_profile') return json({ full_name: 'Morador Teste', email: session.user.email, units: [{ id: UNIT, block: 'A', label: '101', since: '2026-01-01' }],
      contacts: [], whatsapp_available: false, email_available: true, portaria_contact: null });
    if (name === 'concierge_overview') return json({ parcels: { waiting: 2, received_today: 1, picked_today: 0 }, visitors: null, gateways: [],
      modules: { visitors: false, cctv: false, access_control: false } });
    if (['staff_package_flags', 'list_delivery_keywords', 'batch_list', 'my_notifications', 'list_packages', 'my_units', 'my_packages'].includes(name)) return json([]);
    if (name) return json(null);
    if (u.hostname === 'e2e-teste.supabase.co') {
      const table = u.pathname.split('/').pop();
      const one = /vnd\.pgrst\.object/.test(req.headers().accept || '');
      const rows = table === 'tenants' ? [{ id: T, slug: SLUG, name: 'Residencial Teste', timezone: 'America/Sao_Paulo', status: 'active' }]
        : table === 'units' ? [{ id: UNIT, block: 'A', label: '101', active: true }] : [];
      return json(one ? rows[0] ?? null : rows);
    }
    if (u.pathname.startsWith('/api/')) { s.api.push(u.pathname); return json({}); }
    external.add(u.hostname); return r.abort();
  });
  return s;
}

async function verify(s, label) {
  assert.deepEqual(s.errors, [], `${label}: erros de página`);
  assert.deepEqual(await s.page.evaluate(() => window.__media), { gum: 0, rtc: 0 }, `${label}: câmera, microfone ou WebRTC`);
  assert.deepEqual(s.calls.filter((n) => /^prime_|^gateway_/.test(n)), [], `${label}: RPC dos módulos V4`);
  assert.deepEqual(s.api.filter((p) => /media|intercom|gateway|events/.test(p)), [], `${label}: API de mídia ou gateway`);
  assert.ok((await s.page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, `${label}: rolagem horizontal`);
}

try {
  for (const w of [390, 1366]) {
    for (const role of ['admin', 'porteiro']) {
      const s = await open(w, role), p = s.page, label = `${role} ${w}`;
      await p.goto(`${APP}/c/${SLUG}/central`);
      await p.getByRole('heading', { name: 'Central da portaria' }).waitFor();
      await p.getByText('Câmeras desligadas', { exact: true }).waitFor();
      await p.getByText('Controle de acesso desligado', { exact: true }).waitFor();
      await p.getByText('Sem equipamento conectado', { exact: true }).waitFor();
      await p.getByText('Nenhum portão acionado pelo app', { exact: true }).waitFor();
      assert.equal(await p.getByText(/em desenvolvimento/i).count(), 0, `${label}: aviso antigo na Central`);
      // Menu lateral (abre no celular) sem as cinco áreas.
      if (w < 500) await p.getByRole('button', { name: 'Abrir menu' }).click();
      const nav = p.locator('nav[aria-label="Principal"]:visible');
      await nav.getByText('Encomendas', { exact: true }).waitFor(); // controle positivo: menu carregado
      for (const l of LABELS) assert.equal(await nav.getByText(l, { exact: true }).count(), 0, `${label}: menu com ${l}`);
      if (w < 500) await p.keyboard.press('Escape');
      for (const area of AREAS) {
        step = `${label} ${area}`;
        await p.goto(`${APP}/c/${SLUG}/${area}`);
        await p.getByText('Módulo desligado neste condomínio.').waitFor();
        await p.reload();
        await p.getByText('Módulo desligado neste condomínio.').waitFor();
      }
      await p.goto(`${APP}/c/${SLUG}/encomendas`);
      await p.waitForLoadState('networkidle');
      await verify(s, label);
      await s.ctx.close();
      console.log('ok', label);
    }
    const s = await open(w, 'morador'), p = s.page, label = `morador ${w}`;
    await p.goto(`${APP}/c/${SLUG}/inicio`);
    await p.waitForLoadState('networkidle');
    assert.equal(await p.getByText('Interfone', { exact: true }).count(), 0, `${label}: atalho de interfone`);
    step = `${label} interfonia`;
    await p.goto(`${APP}/c/${SLUG}/interfonia`);
    await p.getByText('Módulo desligado neste condomínio.').waitFor();
    await p.goto(`${APP}/c/${SLUG}/cameras`);
    await p.getByText(/Esta área não faz parte/).waitFor();
    await verify(s, label);
    await s.ctx.close();
    console.log('ok', label);
  }
  assert.deepEqual([...external], [], 'nenhuma requisição externa');
  console.log('OK: cinco módulos desligados, sem mídia, sem WebRTC, sem RPC V4, rotas diretas e recarga protegidas.');
} catch (e) {
  console.log('Falhou em', step, '\n', (await current?.locator('body').innerText().catch(() => ''))?.slice(0, 700));
  throw e;
} finally {
  await browser.close();
}
