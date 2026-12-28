// Admin Master › Aparelhos em comodato com o build local e Supabase simulado (sessão fictícia, nenhuma escrita real):
// lista com filtro, edição com motivo, Termo em PDF, 44 px e nenhuma rolagem horizontal em 1440 e 390.
//   VITE_SUPABASE_URL=https://e2e-teste.supabase.co VITE_SUPABASE_ANON_KEY=anon-e2e vite build --outDir /tmp/pp-dist-e2e
//   node tests/static-gzip-server.mjs /tmp/pp-dist-e2e 3018 &  APP=http://127.0.0.1:3018 node tests/e2e/comodato-admin.mjs
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const APP = process.env.APP || 'http://127.0.0.1:3018';
const U = '00000000-0000-4000-8000-0000000000aa', T = '00000000-0000-4000-8000-0000000000bb';
const device = { id: '00000000-0000-4000-8000-0000000000cc', tenant_id: T, tenant_name: 'Residencial Teste', brand: 'Samsung', model: 'Galaxy A15', imei1: '356938035643809', imei2: null,
  serial_number: 'R58X1', accessories: ['Carregador', 'Cabo USB'], market_value_cents: 129900, condition: 'Novo', status: 'entregue_ativo', shipped_at: null,
  delivered_at: '2026-12-16T15:00:00Z', returned_at: null, delivery_photos: [], return_photos: [], notes: null, term_status: 'nao_gerado',
  term_sent_at: null, term_signed_at: null, term_signed_pdf_path: null, created_at: '2026-12-16T12:00:00Z', updated_at: '2026-12-16T12:00:00Z' };
const session = { access_token: 'e2e', refresh_token: 'e2e', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: { id: U, email: 'owner@e2e.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} } };

const browser = await chromium.launch({ channel: 'msedge' });
try {
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    const mobile = w < 500;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block', acceptDownloads: true });
    await ctx.addInitScript((s) => localStorage.setItem('sb-e2e-teste-auth-token', JSON.stringify(s)), session);
    const page = await ctx.newPage(); page.setDefaultTimeout(15000);
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    const saved = [];
    await page.route('**/*', async (r) => {
      const u = new URL(r.request().url());
      if (u.origin === new URL(APP).origin && !u.pathname.startsWith('/api/')) return r.continue();
      const json = (b) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(b) });
      const rpc = u.pathname.match(/\/rest\/v1\/rpc\/(\w+)$/)?.[1];
      if (u.pathname.startsWith('/auth/v1/')) return json(session.user);
      if (rpc === 'platform_context') return json({ user_id: U, role: 'owner', capabilities: ['overview', 'tenants', 'comodato', 'comodato_manage'] });
      if (rpc === 'my_context') return json({ user_id: U, email: session.user.email, email_verified: true, platform_admin: true, tenants: [] });
      if (rpc === 'platform_comodato_list') return json([device]);
      if (rpc === 'platform_comodato_events') return json([{ action: 'created', reason: 'Cadastro', created_at: '2026-12-16T12:00:00Z', after: {} }]);
      if (rpc === 'platform_comodato_save') { saved.push(JSON.parse(r.request().postData())); return json({ ...device, status: 'em_manutencao' }); }
      if (u.pathname === '/api/billing/comodato_term_pdf') return json({ pdfBase64: Buffer.from('%PDF-1.7 e2e').toString('base64'), filename: 'termo.pdf' });
      if (rpc) return json(null);
      if (u.hostname.endsWith('supabase.co')) return json([]);
      return r.abort();
    });
    await page.goto(`${APP}/admin`); await page.getByRole('heading').first().waitFor();
    if (await page.getByRole('button', { name: 'Abrir menu' }).isVisible()) await page.getByRole('button', { name: 'Abrir menu' }).click(); // no celular o menu fica recolhido
    await page.getByRole('button', { name: 'Aparelhos em comodato' }).click();
    await page.getByText('Samsung Galaxy A15 · Residencial Teste').waitFor();
    assert.ok(await page.locator('li').getByText('Entregue e ativo').isVisible());
    await page.getByRole('button', { name: 'Abrir', exact: true }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Situação').selectOption('em_manutencao');
    await dlg.getByLabel('Motivo da alteração (auditoria)').fill('Tela com defeito de fábrica');
    await dlg.getByRole('button', { name: 'Salvar alterações' }).click();
    await dlg.getByText('Aparelho salvo e registrado no histórico.').waitFor();
    assert.equal(saved.at(-1).p_data.status, 'em_manutencao'); assert.equal(saved.at(-1).p_reason, 'Tela com defeito de fábrica');
    const dl = page.waitForEvent('download');
    await dlg.getByRole('button', { name: /Gerar Termo de Recebimento e Comodato \(PDF\)/ }).click();
    assert.equal((await dl).suggestedFilename(), 'termo.pdf');
    assert.ok(await dlg.getByRole('button', { name: /Enviar Termo para Assinatura \(Autentique\)/ }).isVisible());
    const small = await dlg.locator('button, input:not([type=checkbox]):not([type=file]), select').evaluateAll((els) => els.filter((e) => e.offsetParent)
      .filter((e) => { const r = e.getBoundingClientRect(); return r.height < 44 || r.width < 44; }).map((e) => e.textContent?.trim() || e.getAttribute('aria-label') || e.name || e.type));
    assert.deepEqual(small, [], `alvos < 44px em ${w}`);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(over <= 0, `rolagem horizontal ${over}px em ${w}`);
    await page.screenshot({ path: `tests/evidence/comodato-admin-${w}.png` });
    assert.deepEqual(errors, []);
    await ctx.close();
    console.log(`ok ${w}px`);
  }
  console.log('OK: Admin › Aparelhos em comodato (lista, edição auditada, Termo PDF) em 1440 e 390, 44 px, sem rolagem horizontal.');
} finally { await browser.close(); }
