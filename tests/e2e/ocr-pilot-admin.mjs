// Admin Master › Configurações › OCR local (piloto) com o build local e Supabase simulado (sessão fictícia, nenhuma escrita real):
// piloto único, modo efetivo, métricas sem economia anunciada, "Voltar ao Gemini" com motivo e confirmação, 44 px e sem rolagem.
//   VITE_SUPABASE_URL=https://e2e-teste.supabase.co VITE_SUPABASE_ANON_KEY=anon-e2e vite build --outDir /tmp/pp-dist-e2e
//   node tests/static-gzip-server.mjs /tmp/pp-dist-e2e 3018 &  APP=http://127.0.0.1:3018 node tests/e2e/ocr-pilot-admin.mjs
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const APP = process.env.APP || 'http://127.0.0.1:3018';
const U = '00000000-0000-4000-8000-0000000000aa', T = '00000000-0000-4000-8000-0000000000bb';
const session = { access_token: 'e2e', refresh_token: 'e2e', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: { id: U, email: 'owner@e2e.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} } };
const overview = (mode, pct) => ({ global_on: true, non_current_outside_pilot: 0,
  pilot: { tenant_id: T, name: 'Residencial Piloto Fictício', slug: 'piloto-ficticio', effective_mode: mode, effective_sample_pct: pct },
  policies: [{ tenant_id: T, tenant_name: 'Residencial Piloto Fictício', mode, shadow_sample_pct: pct, hybrid_pct: 0, hybrid_batch: false, gemini_daily_limit: 0, gemini_monthly_limit: 0 }],
  history: [{ tenant_id: T, mode_before: 'current', mode_after: 'shadow', reason: 'Ativação de teste', changed_at: '2026-12-17T12:00:00Z' }] });
const stats = { total: 12, by_status: { done: 9, queued: 1, dropped: 1, unavailable: 1 }, by_flow: { batch: 11, single: 1 }, drop_reasons: { queue_full: 1, no_photo: 1 },
  verdicts: { agree: 6, disagree: 0, abstained: 2, unverified: 1, would_call_gemini: 2 }, engine_ms: { n: 9, p50: 4200, p95: 4900 }, phone_ms: null,
  last_done_at: '2026-12-17T12:30:00Z', engine_versions: ['latin_PP-OCRv5_mobile_rec@onnxruntime'], gemini_real_calls: 0 };

const browser = await chromium.launch({ channel: 'msedge' });
try {
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    const mobile = w < 500;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
    await ctx.addInitScript((s) => localStorage.setItem('sb-e2e-teste-auth-token', JSON.stringify(s)), session);
    const page = await ctx.newPage(); page.setDefaultTimeout(15000);
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    page.on('dialog', (d) => d.accept());
    const writes = []; let mode = 'shadow';
    await page.route('**/*', async (r) => {
      const u = new URL(r.request().url());
      if (u.origin === new URL(APP).origin && !u.pathname.startsWith('/api/')) return r.continue();
      const json = (b) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(b) });
      const rpc = u.pathname.match(/\/rest\/v1\/rpc\/(\w+)$/)?.[1];
      if (u.pathname.startsWith('/auth/v1/')) return json(session.user);
      if (rpc === 'platform_context') return json({ user_id: U, role: 'owner', capabilities: ['overview', 'tenants', 'modules_manage'] });
      if (rpc === 'my_context') return json({ user_id: U, email: session.user.email, email_verified: true, platform_admin: true, tenants: [] });
      if (rpc === 'platform_ocr_policies') return json(overview(mode, mode === 'shadow' ? 10 : 0));
      if (rpc === 'platform_ocr_shadow_stats') return json(stats);
      if (rpc === 'platform_ocr_revert') { writes.push({ rpc, body: JSON.parse(r.request().postData()) }); mode = 'current'; return json({ mode: 'current', pending_dropped: 1 }); }
      if (rpc) return json(null);
      if (u.hostname.endsWith('supabase.co')) return json([]);
      return r.abort();
    });
    await page.goto(`${APP}/admin`); await page.getByRole('heading').first().waitFor();
    if (await page.getByRole('button', { name: 'Abrir menu' }).isVisible()) await page.getByRole('button', { name: 'Abrir menu' }).click(); // no celular o menu fica recolhido
    await page.getByRole('button', { name: 'Configurações' }).first().click();
    const card = page.locator('[data-tour="platform-ocr-pilot"]');
    await card.getByText('OCR local (piloto)').waitFor();
    assert.ok(await card.getByText('Residencial Piloto Fictício').first().isVisible());
    assert.ok(await card.getByText('Comparação silenciosa · 10%').isVisible());
    assert.ok(await card.getByText(/p50 4\.2 s · p95 4\.9 s/).isVisible(), 'tempo do motor');
    assert.ok(await card.getByText('No celular: não medido na comparação silenciosa').isVisible());
    assert.ok(await card.getByText(/erradas 0/).isVisible());
    assert.ok(!(await card.innerText()).match(/economizou|economia de R|R\$ ?\d/i), 'não anuncia economia');
    await card.getByRole('button', { name: 'Voltar ao Gemini' }).click();
    await card.getByText('Informe o motivo (mínimo 5 caracteres).').waitFor();
    assert.equal(writes.length, 0, 'sem motivo, nada é enviado');
    await card.getByLabel('Motivo da alteração').fill('Teste de reversão no painel');
    await card.getByRole('button', { name: 'Voltar ao Gemini' }).click();
    await card.getByText('Voltar ao Gemini: feito.').waitFor();
    assert.deepEqual(writes.map((x) => [x.rpc, x.body.p_tenant, x.body.p_reason]), [['platform_ocr_revert', T, 'Teste de reversão no painel']]);
    assert.ok(await card.getByRole('button', { name: 'Ligar comparação silenciosa' }).isVisible(), 'de volta ao atual');
    const small = await card.locator('button, input:not([type=checkbox]):not([type=file]), select').evaluateAll((els) => els.filter((e) => e.offsetParent)
      .filter((e) => { const r = e.getBoundingClientRect(); return r.height < 44; }).map((e) => e.textContent?.trim() || e.getAttribute('aria-label') || e.type));
    assert.deepEqual(small, [], `alvos < 44px em ${w}`);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(over <= 0, `rolagem horizontal ${over}px em ${w}`);
    assert.deepEqual(errors, []);
    await ctx.close();
    console.log(`ok ${w}px`);
  }
  console.log('OK: Admin › OCR local (piloto): piloto único, métricas sem economia anunciada, Voltar ao Gemini auditado, 1440 e 390.');
} finally { await browser.close(); }
