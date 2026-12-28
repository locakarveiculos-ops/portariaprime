// Correção de encomendas pelo síndico designado + designação pela plataforma, com build local e Supabase SIMULADO
// (sessão fictícia, dados fictícios, nenhuma escrita real, nenhum aviso enviado). 1440 e 390 px.
// Cobre: designação sem escolha automática, senha recente (useSensitive), revogação; correção com original × proposta,
// motivo obrigatório, confirmação específica da troca de unidade e do aviso, mesma chave na nova tentativa, clique duplo;
// retificação de finalizada sem aviso; recusa do servidor mantém só o rastreio legado; porteiro sem acesso.
//   VITE_SUPABASE_URL=https://e2e-teste.supabase.co VITE_SUPABASE_ANON_KEY=anon-e2e vite build --outDir /tmp/pp-dist-corr
//   node tests/static-gzip-server.mjs /tmp/pp-dist-corr 3047 &  APP=http://127.0.0.1:3047 node tests/e2e/package-corrections.mjs
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const APP = process.env.APP || 'http://127.0.0.1:3047';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(APP).hostname), 'somente servidor local');
const SHOTS = process.env.SHOTS || tmpdir();
const U = '00000000-0000-4000-8000-0000000000aa', T = '00000000-0000-4000-8000-0000000000bb';
const ANA = '00000000-0000-4000-8000-0000000000a1', BRUNO = '00000000-0000-4000-8000-0000000000a2';
const U5 = '00000000-0000-4000-8000-000000000501', U15 = '00000000-0000-4000-8000-000000001501';
const P_OPEN = '00000000-0000-4000-8000-0000000000c1', P_DONE = '00000000-0000-4000-8000-0000000000d2', P_DENY = '00000000-0000-4000-8000-0000000000e3';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const session = { access_token: 'e2e', refresh_token: 'e2e', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: { id: U, email: 'sindico@e2e.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} } };
const units = [{ id: U5, block: '5', label: '101', active: true }, { id: U15, block: '15', label: '101', active: true }];
const pkg = (id, extra) => ({ id, status: 'AGUARDANDO_RETIRADA', tracking_code: null, carrier: 'Correios', recipient_name: 'Maria Teste', notes: null, registered_via: 'portaria',
  unit_id: U5, unit_block: '5', unit_label: '101', storage_location_id: null, storage_code: null, received_at: '2026-12-19T13:00:00Z', stored_at: null, notified_at: '2026-12-19T13:01:00Z',
  picked_up_at: null, picked_up_by_name: null, pickup_method: null, resolution_reason: null, courier_name: null, received_by_name: 'Porteiro Teste', protocol: null, ...extra });
const packages = [pkg(P_OPEN, { tracking_code: 'BR111' }), pkg(P_DONE, { tracking_code: 'BR222', status: 'RETIRADA', picked_up_at: '2026-12-19T18:00:00Z', picked_up_by_name: 'Maria Teste' }),
  pkg(P_DENY, { tracking_code: 'BR333', carrier: 'Jadlog' })];
const ctxOf = (p) => ({ version: `v-${p.id.slice(-2)}`, finalized: p.status === 'RETIRADA', unit_id: p.unit_id, recipient_name: p.recipient_name, tracking_code: p.tracking_code, carrier: p.carrier,
  units: units.map(({ id, block, label }) => ({ id, block, label })),
  history: p.id === P_DONE ? [{ at: '2026-12-19T19:00:00Z', kind: 'rectified', reason: 'Transportadora digitada errada', before: { carrier: 'Loggi' }, after: { carrier: 'Correios' } }] : [] });

const browser = await chromium.launch({ channel: 'msedge' });
const external = new Set();
const opened = [];

async function open(w, h, { role = 'admin', platform = false, admins = [{ user_id: ANA, name: 'Ana Síndica' }, { user_id: BRUNO, name: 'Bruno Admin' }] } = {}) {
  const mobile = w < 500;
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block', locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' });
  await ctx.addInitScript((s) => localStorage.setItem('sb-e2e-teste-auth-token', JSON.stringify(s)), session);
  await ctx.routeWebSocket(/.*/, (ws) => ws.close()); // tempo real desligado: nenhuma conexão sai da máquina
  const page = await ctx.newPage(); page.setDefaultTimeout(15000);
  const s = { page, ctx, errors: [], calls: [], mandates: [], mandateFail: 1, correctFail: 1, admins };
  page.on('pageerror', (e) => s.errors.push(e.message));
  opened.push(s);
  await page.route('**/*', async (r) => {
    const req = r.request(), u = new URL(req.url());
    if (u.origin === new URL(APP).origin && !u.pathname.startsWith('/api/')) return r.continue();
    const json = (b, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(b) });
    const name = u.pathname.match(/\/rest\/v1\/rpc\/(\w+)$/)?.[1];
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    if (name) s.calls.push({ name, body });
    if (u.pathname === '/auth/v1/token') return json(session);
    if (u.pathname.startsWith('/auth/v1/')) return json(session.user);
    if (name === 'my_context') return json({ user_id: U, email: session.user.email, email_verified: true, platform_admin: platform, platform_role: platform ? 'owner' : null,
      tenants: [{ tenant_id: T, slug: 'residencial-teste', name: 'Residencial Teste', tenant_status: 'active', role, permissions: role === 'admin' ? ['team', 'approve', 'billing', 'settings'] : [], commercial_state: 'full' }] });
    if (name === 'platform_context') return platform ? json({ user_id: U, role: 'owner', capabilities: ['overview', 'tenants'] }) : json(null);
    if (name === 'platform_list') return json({ rows: [{ id: T, name: 'Residencial Teste', slug: 'residencial-teste', status: 'active' }], total: 1 });
    if (name === 'platform_tenant_detail') return json({ tenant: { id: T, name: 'Residencial Teste', slug: 'residencial-teste', status: 'active' }, subscription: {}, counts: {}, courtesies: [] });
    if (name === 'platform_package_mandates') return json({ admins: s.admins, mandates: s.mandates });
    if (name === 'platform_package_mandate_set') {
      if (s.mandateFail-- > 0) return json({ message: 'Confirme sua senha para continuar.', code: 'P0001' }, 400);
      const who = s.admins.find((a) => a.user_id === body.p_user);
      s.mandates = body.p_until ? [{ user_id: body.p_user, name: who.name, starts_at: new Date().toISOString(), ends_at: body.p_until, revoked_at: null }]
        : s.mandates.map((m) => ({ ...m, revoked_at: new Date().toISOString() }));
      return json(null);
    }
    if (name === 'report_filter_options') return json({ blocks: ['5', '15'], units: units.map(({ id, block, label }) => ({ id, block, label })), carriers: ['Correios', 'Jadlog'], operators: [] });
    if (name === 'report_packages') return json(packages);
    if (name === 'report_packages_summary') return json({ total: 3, pending: 2, picked: 1, exceptions: 0, avg_pickup_h: null, by_carrier: [], top_units: [] });
    if (name === 'list_packages') return json(body.p_status === 'PENDENTES' ? packages.filter((p) => p.status !== 'RETIRADA') : packages);
    if (name === 'package_correction_context') {
      if (role !== 'admin' || body.p_package === P_DENY) return json({ message: 'Somente o síndico designado pode corrigir encomendas.', code: '42501' }, 403);
      return json(ctxOf(packages.find((p) => p.id === body.p_package)));
    }
    if (name === 'package_correct') {
      if (s.correctFail-- > 0) return json({ message: 'Tempo esgotado ao gravar. Tente de novo.', code: '57014' }, 400);
      return json({ kind: packages.find((p) => p.id === body.p_package).status === 'RETIRADA' ? 'rectified' : 'corrected' });
    }
    if (name === 'package_edit_tracking') return json(body.p_tracking || null);
    if (['staff_package_flags', 'list_delivery_keywords', 'tenant_modules', 'batch_list', 'my_notifications'].includes(name)) return json([]);
    if (name) return json(null);
    if (u.hostname === 'e2e-teste.supabase.co') {
      const table = u.pathname.split('/').pop();
      const one = /vnd\.pgrst\.object/.test(req.headers().accept || '');
      const rows = table === 'tenants' ? [{ id: T, slug: 'residencial-teste', name: 'Residencial Teste', timezone: 'America/Sao_Paulo', status: 'active' }] : table === 'units' ? units : [];
      return json(one ? rows[0] ?? null : rows);
    }
    if (u.pathname.startsWith('/api/')) return json({});
    external.add(u.hostname); return r.abort();
  });
  return s;
}

async function checkLayout(s, w, label) {
  const dlg = s.page.getByRole('dialog').last();
  const small = await dlg.locator('button, input:not([type=checkbox]):not([type=file]), select, textarea, summary').evaluateAll((els) => els.filter((e) => e.offsetParent)
    .filter((e) => { const r = e.getBoundingClientRect(); return r.height < 44 || r.width < 44; }).map((e) => e.textContent?.trim() || e.getAttribute('aria-label') || e.name || e.type));
  assert.deepEqual(small, [], `alvos < 44px (${label}) em ${w}`);
  const over = await s.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(over <= 0, `rolagem horizontal ${over}px (${label}) em ${w}`);
}
const rpcs = (s, name) => s.calls.filter((c) => c.name === name);

try {
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    // 1) Plataforma: designação explícita com senha recente e revogação.
    let s = await open(w, h, { platform: true });
    await s.page.goto(`${APP}/admin`); await s.page.getByRole('heading').first().waitFor();
    if (await s.page.getByRole('button', { name: 'Abrir menu' }).isVisible()) await s.page.getByRole('button', { name: 'Abrir menu' }).click(); // no celular o menu fica recolhido
    await s.page.getByRole('button', { name: 'Condomínios', exact: true }).click();
    await s.page.getByRole('button', { name: 'Ver detalhes' }).click();
    let dlg = s.page.getByRole('dialog');
    const sec = dlg.getByRole('region', { name: 'Síndico designado para correções' });
    await sec.getByText('Nenhum síndico designado.').waitFor();
    const admin = sec.getByLabel('Administrador ativo');
    assert.equal(await admin.inputValue(), '', 'nenhuma conta escolhida automaticamente');
    assert.ok(await sec.getByRole('button', { name: 'Revisar designação' }).isDisabled());
    await admin.selectOption(ANA);
    const until = new Date(Date.now() + 30 * 86400000).toLocaleDateString('en-CA');
    await sec.getByLabel('Vigente até').fill(until);
    await sec.getByLabel('Motivo da designação (auditoria)').fill('Ata da assembleia de dezembro');
    await sec.getByRole('button', { name: 'Revisar designação' }).click();
    await sec.getByText(/Designar Ana Síndica para corrigir encomendas de Residencial Teste/).waitFor();
    await checkLayout(s, w, 'designação');
    await sec.getByRole('button', { name: 'Confirmar designação' }).click();
    const reauth = s.page.getByRole('dialog', { name: 'Confirme sua senha' });
    await reauth.getByLabel('Senha').fill('senha-ficticia');
    await reauth.getByRole('button', { name: 'Confirmar' }).click();
    await sec.getByText(/Ana Síndica designado\(a\) até/).waitFor();
    const sets = rpcs(s, 'platform_package_mandate_set');
    assert.equal(sets.length, 2, 'repetida uma vez após a senha');
    assert.deepEqual(sets[1].body, sets[0].body);
    assert.equal(sets[1].body.p_user, ANA); assert.equal(sets[1].body.p_reason, 'Ata da assembleia de dezembro');
    assert.ok(new Date(sets[1].body.p_until) > new Date(), 'vigência futura');
    await sec.locator('li').getByText('Vigente').waitFor();
    s.mandateFail = 0;
    await sec.getByRole('button', { name: 'Revogar' }).click();
    assert.ok(await sec.getByRole('button', { name: 'Confirmar revogação' }).isDisabled(), 'revogação exige motivo');
    await sec.getByLabel('Motivo da revogação (auditoria)').fill('Mandato encerrado em assembleia');
    await sec.getByRole('button', { name: 'Confirmar revogação' }).click();
    await sec.locator('li').getByText('Revogado').waitFor();
    assert.deepEqual(rpcs(s, 'platform_package_mandate_set').at(-1).body, { p_tenant: T, p_user: ANA, p_until: null, p_reason: 'Mandato encerrado em assembleia' });
    await checkLayout(s, w, 'detalhe do condomínio');
    await s.page.screenshot({ path: join(SHOTS, `package-mandates-${w}.png`) });
    assert.deepEqual(s.errors, []); await s.ctx.close();

    // 1b) Sem administrador identificado: opção visível, nada escolhido.
    s = await open(w, h, { platform: true, admins: [] });
    await s.page.goto(`${APP}/admin`); await s.page.getByRole('heading').first().waitFor();
    if (await s.page.getByRole('button', { name: 'Abrir menu' }).isVisible()) await s.page.getByRole('button', { name: 'Abrir menu' }).click(); // no celular o menu fica recolhido
    await s.page.getByRole('button', { name: 'Condomínios', exact: true }).click();
    await s.page.getByRole('button', { name: 'Ver detalhes' }).click();
    await s.page.getByText(/Nenhum administrador ativo identificado/).waitFor();
    assert.ok(await s.page.getByLabel('Administrador ativo').isDisabled());
    assert.ok(await s.page.getByRole('button', { name: 'Revisar designação' }).isDisabled());
    assert.equal(rpcs(s, 'platform_package_mandate_set').length, 0);
    assert.deepEqual(s.errors, []); await s.ctx.close();

    // 2) Relatórios: síndico designado troca a unidade de encomenda em aberto.
    s = await open(w, h);
    await s.page.goto(`${APP}/c/residencial-teste/relatorios`);
    await s.page.locator('tr', { hasText: 'BR111' }).getByRole('button', { name: 'Foto e rastreio' }).click();
    dlg = s.page.getByRole('dialog', { name: 'Foto e rastreio' });
    await dlg.getByRole('button', { name: 'Corrigir registro' }).click();
    dlg = s.page.getByRole('dialog', { name: 'Corrigir registro' });
    const review = dlg.getByRole('button', { name: 'Revisar correção' });
    assert.ok(await review.isDisabled(), 'sem alteração e sem motivo');
    await dlg.getByLabel('Unidade').selectOption(U15);
    await dlg.getByLabel('Motivo da correção (obrigatório)').fill('Curto');
    assert.ok(await review.isDisabled(), 'motivo curto');
    await dlg.getByLabel('Motivo da correção (obrigatório)').fill('Etiqueta indica bloco 15, não 5');
    await checkLayout(s, w, 'edição');
    await review.click();
    const dl = await dlg.getByRole('definition').allInnerTexts();
    assert.ok(dl.some((t) => /Original:.*5/.test(t)) && dl.some((t) => /Proposta:.*15/.test(t)), `original × proposta: ${dl}`);
    await dlg.getByText(/Os moradores da nova unidade recebem o aviso pelos canais habilitados/).waitFor();
    const go = dlg.getByRole('button', { name: 'Confirmar correção' });
    assert.ok(await go.isDisabled(), 'troca de unidade exige confirmação específica');
    await dlg.getByLabel('Confirmo a troca de unidade e o aviso aos moradores da nova unidade').check();
    await checkLayout(s, w, 'confirmação');
    await s.page.screenshot({ path: join(SHOTS, `package-correction-confirm-${w}.png`) });
    await go.click();
    await dlg.getByText('Tempo esgotado ao gravar. Tente de novo.').waitFor();
    await go.dblclick();
    await s.page.getByText('Registro corrigido. A nova unidade será avisada pelos canais habilitados.').waitFor();
    const fixes = rpcs(s, 'package_correct');
    assert.equal(fixes.length, 2, `uma falha + uma gravação (clique duplo não repete): ${fixes.length}`);
    assert.equal(fixes[0].body.p_request, fixes[1].body.p_request, 'mesma chave de idempotência na nova tentativa');
    assert.match(fixes[1].body.p_request, UUID);
    assert.deepEqual({ ...fixes[1].body, p_request: 'x' }, { p_tenant: T, p_package: P_OPEN, p_version: 'v-c1', p_request: 'x', p_reason: 'Etiqueta indica bloco 15, não 5',
      p_unit: U15, p_recipient: 'Maria Teste', p_tracking: 'BR111', p_carrier: 'Correios', p_notify: true });
    assert.equal(await s.page.getByRole('dialog').count(), 0, 'pop-up fechado após corrigir');

    // 3) Finalizada: retificação no histórico, sem aviso, sem confirmação de troca.
    await s.page.locator('tr', { hasText: 'BR222' }).getByRole('button', { name: 'Foto e rastreio' }).click();
    dlg = s.page.getByRole('dialog', { name: 'Foto e rastreio' });
    await dlg.getByText('Histórico de correções (1)').click();
    await dlg.getByText('Motivo: Transportadora digitada errada').waitFor();
    await checkLayout(s, w, 'foto e rastreio');
    await dlg.getByRole('button', { name: 'Retificar registro' }).click();
    dlg = s.page.getByRole('dialog', { name: 'Retificar registro' });
    await dlg.getByText(/Baixa, assinatura, fotos, PDF e comprovante não mudam/).waitFor();
    await dlg.getByLabel('Código de rastreio').fill('BR222X');
    await dlg.getByLabel('Motivo da retificação (obrigatório)').fill('Rastreio com dígito faltando');
    await dlg.getByRole('button', { name: 'Revisar retificação' }).click();
    assert.equal(await dlg.getByRole('checkbox').count(), 0);
    await dlg.getByRole('button', { name: 'Confirmar retificação' }).click();
    await s.page.getByText('Retificação registrada no histórico. Baixa e comprovante preservados.').waitFor();
    const rect = rpcs(s, 'package_correct').at(-1).body;
    assert.deepEqual([rect.p_package, rect.p_notify, rect.p_unit, rect.p_tracking, rect.p_version], [P_DONE, false, U5, 'BR222X', 'v-d2']);

    // 4) Servidor recusa a correção: só o rastreio legado, que continua funcionando.
    await s.page.locator('tr', { hasText: 'BR333' }).getByRole('button', { name: 'Foto e rastreio' }).click();
    dlg = s.page.getByRole('dialog', { name: 'Foto e rastreio' });
    await dlg.getByLabel('Código de rastreio').waitFor();
    await s.page.waitForTimeout(300);
    assert.equal(await dlg.getByRole('button', { name: /Corrigir registro|Retificar registro/ }).count(), 0, 'sem mandato: sem correção');
    await dlg.getByLabel('Código de rastreio').fill('BR333Y');
    await dlg.getByRole('button', { name: 'Salvar rastreio' }).click();
    await s.page.getByText('Rastreio atualizado.').waitFor();
    assert.deepEqual(rpcs(s, 'package_edit_tracking').at(-1).body, { p_tenant: T, p_package: P_DENY, p_expected: 'BR333', p_tracking: 'BR333Y' });
    assert.equal(rpcs(s, 'package_correct').length, 3);
    await s.page.screenshot({ path: join(SHOTS, `package-corrections-${w}.png`) });
    assert.deepEqual(s.errors, []); await s.ctx.close();

    // 5) Histórico da portaria: mesma entrada para o administrador.
    s = await open(w, h);
    await s.page.goto(`${APP}/c/residencial-teste/portaria`);
    await s.page.getByRole('tab', { name: 'Histórico' }).click();
    await s.page.getByLabel('Histórico completo').fill('BR');
    await s.page.getByRole('button', { name: 'Buscar' }).click();
    await s.page.locator('li', { hasText: 'BR222' }).getByRole('button', { name: 'Foto e rastreio' }).click();
    await s.page.getByRole('dialog', { name: 'Foto e rastreio' }).getByRole('button', { name: 'Retificar registro' }).waitFor();
    await checkLayout(s, w, 'histórico da portaria');
    assert.deepEqual(s.errors, []); await s.ctx.close();
    console.log(`ok ${w}px`);
  }

  // 6) Porteiro: sem entrada de correção no histórico e sem consulta ao contexto.
  const s = await open(1440, 900, { role: 'porteiro' });
  await s.page.goto(`${APP}/c/residencial-teste/portaria`);
  await s.page.getByRole('tab', { name: 'Histórico' }).click();
  await s.page.getByLabel('Histórico completo').fill('BR');
  await s.page.getByRole('button', { name: 'Buscar' }).click();
  await s.page.locator('li', { hasText: 'BR222' }).first().waitFor();
  assert.equal(await s.page.getByRole('button', { name: 'Foto e rastreio' }).count(), 0);
  assert.equal(rpcs(s, 'package_correction_context').length, 0);
  assert.deepEqual(s.errors, []); await s.ctx.close();
  console.log(`OK: designação e correção de encomendas (simulado) em 1440 e 390; hosts externos bloqueados: ${[...external].join(', ') || 'nenhum'}.`);
} catch (e) {
  // Diagnóstico: texto visível e erros da última tela antes de culpar a interface.
  const s = opened.at(-1);
  if (s) console.error('TELA:', (await s.page.innerText('body').catch(() => '')).slice(0, 1500), '\nERROS:', s.errors, '\nRPC:', s.calls.map((c) => c.name).join(','));
  throw e;
} finally { await browser.close(); }
