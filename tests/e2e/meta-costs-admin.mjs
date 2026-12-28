// Admin Master › Custos › WhatsApp oficial, com build local e Supabase simulado (dados fictícios, nenhuma escrita).
//   VITE_SUPABASE_URL=https://e2e-teste.supabase.co VITE_SUPABASE_ANON_KEY=anon-e2e vite build --outDir /tmp/pp-dist-e2e
//   node tests/static-gzip-server.mjs /tmp/pp-dist-e2e 3018 &  APP=http://127.0.0.1:3018 node tests/e2e/meta-costs-admin.mjs
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const APP = process.env.APP || 'http://127.0.0.1:3018', SHOT = process.env.SHOT;
const U = '00000000-0000-4000-8000-0000000000aa';
const session = { access_token: 'e2e', refresh_token: 'e2e', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: { id: U, email: 'owner@e2e.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} } };
const row = (d, volume, cost, category = 'UTILITY', type = 'REGULAR') => ({ day: `2026-12-${d}`, category, type, volume, cost, currency: 'BRL' });
const base = { channel_active: true, phone: '+55 11 3000-0000', synced_at: '2026-12-23T12:00:00Z', error: null, previous: null, events: {} };
const data = (month) => ({ month, today: '2026-12-23', without_channel: 1, tenants: month !== '2026-12-01' ? [] : [
  { ...base, id: '1', name: 'Residencial Fictício das Palmeiras', slug: 'palmeiras', quota_limit: 8000, quota_used: 6800,
    rows: [row(15, 574, 20.09), row(16, 356, 12.46), row(17, 481, 16.84), row(18, 393, 13.76), row(19, 405, 14.18), row(20, 307, 10.75), row(21, 394, 13.79), row(22, 163, 5.71), row(23, 40, 1.4), row(22, 60, 0, 'SERVICE', 'FREE_CUSTOMER_SERVICE')],
    events: { package_received: { sent: 1100, delivered: 1080, failed: 12 }, package_picked_up: { sent: 1130, delivered: 1110, failed: 14 }, package_reminder: { sent: 780, delivered: 760, failed: 7 } } },
  { ...base, id: '2', name: 'Condomínio Teste Sem Consulta', slug: 'sem-consulta', synced_at: null, error: 'A Meta recusou a operação (HTTP 403, código 200).', quota_limit: 2000, quota_used: 2000, rows: [] }] });

const browser = await chromium.launch({ channel: 'msedge' });
try {
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    const mobile = w < 500;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
    await ctx.addInitScript((s) => localStorage.setItem('sb-e2e-teste-auth-token', JSON.stringify(s)), session);
    const page = await ctx.newPage(); page.setDefaultTimeout(15000);
    await page.clock.setFixedTime(new Date('2026-12-23T13:00:00Z'));
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', async (r) => {
      const u = new URL(r.request().url());
      if (u.origin === new URL(APP).origin && !u.pathname.startsWith('/api/')) return r.continue();
      const json = (b) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(b) });
      const rpc = u.pathname.match(/\/rest\/v1\/rpc\/(\w+)$/)?.[1];
      if (u.pathname.startsWith('/auth/v1/')) return json({ ...session, ...session.user });
      if (rpc === 'platform_context') return json({ user_id: U, role: 'finance', capabilities: ['overview', 'costs'] });
      if (rpc === 'my_context') return json({ user_id: U, email: session.user.email, email_verified: true, platform_admin: true, tenants: [] });
      if (rpc === 'platform_meta_costs') return json(data(JSON.parse(r.request().postData()).p_month));
      if (rpc === 'commercial_overview') return json({ costs: [], missing: [], policy: { discount_pct: 0, campaign_active: false, criteria_text: null, updated_at: '' }, drafts: [], plans: [] });
      if (rpc) return json(null);
      if (u.hostname.endsWith('supabase.co')) return json([]);
      return r.abort();
    });
    await page.goto(`${APP}/admin`); await page.getByRole('heading').first().waitFor();
    if (await page.getByRole('button', { name: 'Abrir menu' }).isVisible()) await page.getByRole('button', { name: 'Abrir menu' }).click(); // no celular o menu fica recolhido
    await page.getByRole('button', { name: 'Custos e viabilidade' }).first().click();
    const panel = page.locator('[data-tour="platform-meta-costs"]');
    await panel.getByText('Residencial Fictício das Palmeiras').waitFor();
    const text = (await panel.innerText()).replace(/\u00a0/g, ' ');
    assert.match(text, /R\$ 108,98/, 'total e condomínio'); assert.match(text, /Perto do limite/); assert.match(text, /Esgotada: envio parado/);
    assert.match(text, /HTTP 403/); assert.match(text, /R\$ 0,0350/, 'média por mensagem');
    const failed = (await panel.locator('[data-tenant="sem-consulta"]').innerText()).replace(/\u00a0/g, ' ');
    assert.doesNotMatch(failed, /R\$ 0,00|0 \/ 0/, 'sem consulta não vira custo zero');
    const card = panel.locator('[data-tenant="palmeiras"]');
    await card.getByText('Ver onde está o gasto').click();
    await card.getByText('Confirmação de retirada').waitFor();
    const chart = card.getByRole('group', { name: /Custo por dia/ });
    await chart.focus(); await page.mouse.move(0, 0); await page.keyboard.press('ArrowLeft');
    assert.match((await card.innerText()).replace(/\u00a0/g, ' '), /22\/12: R\$ 5,71 · 223 mensagens/);
    if (SHOT) await panel.screenshot({ path: `${SHOT}-${w}.png` });
    const small = await panel.locator('button, select, summary').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height < 44).map((e) => e.textContent));
    assert.deepEqual(small, [], `alvos < 44px em ${w}`);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(over <= 0, `rolagem horizontal ${over}px em ${w}`);
    await panel.getByLabel('Mês').selectOption('2026-11-01');
    await panel.getByText('Nenhum condomínio com WhatsApp oficial neste mês.').waitFor();
    assert.deepEqual(errors, []);
    await ctx.close(); console.log(`ok ${w}px`);
  }
} finally { await browser.close(); }
