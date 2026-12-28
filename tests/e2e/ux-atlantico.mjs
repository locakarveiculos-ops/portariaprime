// Interface por tarefa da portaria e do síndico: navegação, saída de visitante, estados, diálogos e paridade com a versão anterior.
// Supabase simulado e demonstração, só dados fictícios. Conta cada chamada de escrita: abrir, filtrar, trocar de seção, voltar e cancelar não gravam.
//   VITE_SUPABASE_URL=https://e2e-teste.supabase.co VITE_SUPABASE_ANON_KEY=anon-e2e vite build --outDir /tmp/pp-dist-e2e
//   node tests/static-gzip-server.mjs /tmp/pp-dist-e2e 3018 &  APP=http://127.0.0.1:3018 node tests/e2e/ux-atlantico.mjs
// Opcionais: BEFORE=http://... (build da versão anterior: chamadas, destinos e telas do morador), SHOTS=<pasta>, SO=<números das etapas>.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { openFromMenu, openGroups } from './fixtures/menu.mjs';

const APP = process.env.APP || 'http://127.0.0.1:3018', { BEFORE, SHOTS, SO } = process.env;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const run = (n) => !SO || SO.split(',').includes(String(n));
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const step = (s) => console.log(`ok ${s}`);
const NOW = new Date('2026-12-28T17:20:00Z');
const MODULES = ['visitors', 'concierge', 'incident', 'cctv', 'access_control', 'intercom', 'remote_operations', 'analytics_ai', 'portaria_plus', 'garage', 'parcel_inventory', 'notice_recovery', 'unattended', 'patrol', 'custody', 'continuity', 'biometrics', 'booking', 'occupancy', 'business', 'lodging', 'community', 'documents', 'maintenance', 'condo_finance', 'assembly', 'privacy_desk', 'setup_guide', 'sites', 'integrations'];
const LONG = 'Condomínio Residencial das Palmeiras Imperiais do Setor Habitacional Norte';
const TENANTS = { completo: { id: id(10), name: LONG, modules: MODULES }, atendimento: { id: id(20), name: 'Vila Sol', modules: ['visitors', 'concierge', 'incident'] }, minimo: { id: id(30), name: 'Vila Lua', modules: [] } };
const session = { access_token: 'e2e', refresh_token: 'e2e', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 360000, user: { id: id(1), email: 'equipe@e2e.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} } };
const visit = (n, o = {}) => ({ id: id(600 + n), unit: 'A-101', visitor_name: 'Ana Souza', kind: 'visita', method: 'manual', checked_in_at: '2026-12-28T16:00:00Z', checked_out_at: null, authorized_by_name: 'Morador', channel: 'interfone', ...o });
/** Homônimos em unidades diferentes, zero à esquerda, acento, prestador e entregador. */
const VISITS = [visit(1), visit(2, { unit: 'B-0101', checked_in_at: '2026-12-28T15:10:00Z' }), visit(3, { unit: 'B-1012', visitor_name: 'José da Conceição Albuquerque de Vasconcelos Cavalcanti Neto', kind: 'prestador' }), visit(4, { unit: 'C-7', visitor_name: 'Rapidez Entregas', kind: 'entrega', method: 'qr' }), visit(5, { visitor_name: 'Já Saiu', checked_out_at: '2026-12-28T16:30:00Z' })];
const pass = (n, o = {}) => ({ id: id(650 + n), unit_id: id(31), unit: 'A-101', visitor_name: `Convidada ${n}`, kind: 'visita', notes: null, valid_from: '2026-12-28T10:00:00Z', valid_until: '2026-12-29T10:00:00Z', uses: 0, max_uses: 1, status: 'active', ...o });
const PASSES = [pass(1), pass(2, { status: 'used', uses: 1 }), pass(3, { status: 'expired' }), pass(4, { valid_from: '2026-12-29T08:00:00Z' })];
/** Amostras fictícias oficiais da demonstração, por área e papel. */
const SAMPLE = JSON.parse(readFileSync(new URL('../../src/demo/ops-samples.json', import.meta.url), 'utf8'));
const WRITE = /_(save|set|update|delete|create|send|publish|open|reply|close|decide|cancel|register|mark|entry|check_out|revoke|do|start|ack|block|link)$|^(register|cancel|change|decide|deliver|receive|confirm|move|resolve|ops_do)/;

const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'msedge' });
const settle = async (page) => {
  let last = null, same = 0, busy = true;
  for (let i = 0; i < 400 && same < (busy ? 60 : 3); i++) { const now = await page.evaluate(() => [!!document.querySelector('.animate-spin, .animate-pulse'), document.body.textContent]); busy = now[0]; same = now[1] === last ? same + 1 : 0; last = now[1]; await page.waitForTimeout(50); }
};
async function context({ width = 1352, height = 696, theme = 'light', init } = {}) {
  const touch = width < 600, ctx = await browser.newContext({ viewport: { width, height }, isMobile: touch, hasTouch: touch, serviceWorkers: 'block', locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' });
  await ctx.addInitScript(([t, extra]) => { if (sessionStorage.getItem('e2e')) return; sessionStorage.setItem('e2e', '1'); localStorage.setItem('pp_appearance', JSON.stringify({ mode: t, palette: 'condo', text: 'normal' })); localStorage.setItem('portaria-prime:sindico:theme:v1', t); for (const [k, v] of Object.entries(extra || {})) localStorage.setItem(k, v); }, [theme, init]);
  const page = await ctx.newPage(); page.setDefaultTimeout(15000); await page.clock.setFixedTime(NOW);
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  return { ctx, page, errors };
}
/** Sessão simulada. `on`: respostas por RPC (função do corpo); 'falha' devolve erro; 'espera' nunca responde. */
async function mocked(app, slug, role = 'porteiro', { on = {}, permissions = ['team', 'approve', 'billing', 'settings'], ...opts } = {}) {
  const s = await context({ ...opts, init: { 'sb-e2e-teste-auth-token': JSON.stringify(session) } }), log = [], writes = [], state = { on };
  const links = Object.entries(TENANTS).map(([k, x]) => ({ tenant_id: x.id, slug: k, name: x.name, tenant_status: 'active', role, permissions: role === 'admin' ? permissions : [], commercial_state: 'full' }));
  const RPC = {
    my_context: () => ({ user_id: id(1), email: session.user.email, email_verified: true, platform_admin: false, tenants: links }), platform_context: () => ({ role: null, capabilities: [] }),
    tenant_modules: (b) => MODULES.map((key) => ({ key, enabled: Object.values(TENANTS).find((x) => x.id === b.p_tenant)?.modules.includes(key) ?? false })),
    subscription_overview: () => ({ status: 'active', commercial_state: 'full', entitlements: { feature_whatsapp: true }, plan_code: 'plano_400' }), porter_my_shift: () => ({ enrolled: true, server_now: NOW.toISOString(), shift: { expires_at: '2026-12-29T02:20:00Z', ended_at: null } }),
    my_notifications: () => ({ unread: 0, items: [] }), access_requests_pending_count: () => 0, contract_overview: () => ({ state: 'x', current_version: '1.2', can_manage: true, acceptances: [{ status: 'active', document_version: '1.2' }] }),
    visitor_list: (b) => (b.p_tenant === TENANTS.minimo.id ? { passes: [], visits: [] } : { passes: PASSES, visits: VISITS }), report_filter_options: () => ({ carriers: [], units: [], blocks: [], operators: [] }), support_settings_get: () => null,
    ops_view: (b) => { const v = SAMPLE.views[b.p_area]?.[role]; if (typeof v !== 'object') throw new Error(v || 'Sem permissão para esta área.'); return v; }, module_diagnostics: () => SAMPLE.diagnostics, tenant_access_view: () => SAMPLE.access,
    prime_board: () => ({ manage: role === 'admin', items: [], team: [] }), prime_ringing: () => false, prime_analytics: () => ({ days: Array.from({ length: 8 }, (_, i) => ({ received: 20 + i, picked: 18, day: `2026-12-${21 + i}`, exceptions: 0 })), baseline: 22, active_days: 7, alerts: { peak: false, exceptions: false, backlog: 0 } }),
    dashboard_operation: () => ({ waiting_now: 3, unstored_now: 0, stale_hours: 72, stale_now: 1, received_today: 1, picked_today: 2, occupancy: { used: 0, capacity: 0 }, attention: { access_requests: 0, stale_packages: 1, near_capacity: 0, notification_failures: 0, receipt_failures: 0, preregistered: 0 }, locations: [], recent: [], timezone: 'America/Sao_Paulo', as_of: NOW.toISOString() }),
    porter_audit: () => ({ porters: [], attempts: [], shifts: [] }), porter_audit_overview: () => ({ porters: [], attempts: [], shifts: [] }),
    concierge_overview: () => ({ parcels: { waiting: 3, received_today: 1, picked_today: 2 }, visitors: { expected_today: 1, inside: 4 }, gateways: [], modules: { visitors: true, cctv: false, access_control: false } }),
    resident_profile: () => ({ full_name: 'Pessoa Fictícia', email: session.user.email, units: [{ id: id(31), block: 'A', label: '101' }], contacts: [], whatsapp_available: false, email_available: true, portaria_contact: null }),
    resident_home: () => ({ name: 'Pessoa Fictícia', waiting: [], recent: [], unread: 0, channels: { push_devices: 0, whatsapp: false, email: false, push_enabled: true } }), my_privacy_notices: () => ({ notices: [] }), resident_pending_announcement: () => null,
  };
  await s.page.route('**/*', async (r) => {
    const u = new URL(r.request().url()); if (u.origin === new URL(app).origin && !u.pathname.startsWith('/api/')) return r.continue();
    const json = (b, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(b ?? null) }).catch(() => {}), fn = u.pathname.match(/\/rest\/v1\/rpc\/(\w+)$/)?.[1], method = r.request().method();
    if (u.pathname.startsWith('/auth/v1/')) return json({ ...session, ...session.user });
    if (!u.hostname.endsWith('supabase.co')) return r.abort();
    const raw = r.request().postData() || ''; log.push(`${method} ${u.pathname}${u.search} ${raw}`);
    if (fn) {
      const body = raw ? JSON.parse(raw) : {}; if (WRITE.test(fn)) writes.push(`${fn} ${JSON.stringify(body)}`);
      const h = state.on[fn]; if (h === 'espera') return; if (h === 'falha') return json({ message: 'Falha simulada', code: 'P0001' }, 400);
      try { return json(h ? await h(body) : RPC[fn] ? RPC[fn](body) : []); } catch (e) { return json({ message: e.message, code: 'P0001' }, 400); }
    }
    const one = /object/.test(r.request().headers().accept || ''), t = Object.entries(TENANTS).find(([k, x]) => u.search.includes(k) || u.search.includes(x.id)) || ['completo', TENANTS.completo];
    if (u.pathname.endsWith('/tenants')) return json({ id: t[1].id, slug: t[0], name: t[1].name, timezone: 'America/Sao_Paulo', status: 'active' });
    if (u.pathname.endsWith('/tenant_branding')) return json(one ? { display_name: null } : []);
    if (u.pathname.endsWith('/units')) return json([{ id: id(31), block: 'A', label: '101', active: true }, { id: id(32), block: 'B', label: '0101', active: true }]);
    if (method !== 'GET' && method !== 'HEAD') writes.push(`${method} ${u.pathname}`);
    return json(one ? {} : []);
  });
  const go = async (path, at = slug) => { await s.page.goto(`${app}/c/${at}/${path}`); await s.page.locator('main').first().waitFor(); await settle(s.page); };
  return { ...s, log, writes, state, go, done: async (expected = []) => { assert.deepEqual(writes.map((w) => w.split(' ')[0]), expected, 'escritas esperadas'); assert.deepEqual(s.errors, []); await s.ctx.close(); } };
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const heading = (page) => page.locator('main h1:visible').innerText();
const active = (page) => page.locator('nav[aria-label="Principal"] [aria-current="page"]:visible').allInnerTexts();
const noSideScroll = async (page, what) => { const over = await page.evaluate(() => (document.documentElement.scrollWidth <= innerWidth ? [] : [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 0.5).map((e) => `${e.tagName}.${e.className?.baseVal ?? e.className}`).slice(0, 5))); assert.deepEqual(over, [], `rolagem horizontal: ${what}`); };
const small = (page) => page.evaluate(() => [...document.querySelectorAll('main button, main select, main input:not([type=checkbox]):not([type=radio]):not([type=file]), header button, nav a, [role=dialog] button')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < 43.5).map((e) => (e.textContent || e.getAttribute('aria-label') || e.type).trim().slice(0, 40)));

try {
  // 1. Endereço, conteúdo, título e item ativo andam juntos; voltar, avançar e recarregar não gravam nem repetem nada.
  if (run(1)) {
    for (const role of ['porteiro', 'admin']) {
      const s = await mocked(APP, 'atendimento', role), { page } = s; await s.go('visitantes'); await page.getByRole('button', { name: /^Ler convite QR/ }).waitFor();
      const route = [['Convites', 'convites'], ['Ocorrências', 'ocorrencias'], ['Histórico de acessos', 'historico'], ['Portões e câmeras', 'acessos'], ...(role === 'admin' ? [['Pessoas bloqueadas', 'bloqueios']] : [])];
      for (const [name, aba] of route) {
        await openFromMenu(page, name); assert.equal(new URL(page.url()).searchParams.get('aba'), aba); assert.deepEqual(await active(page), [name], 'um só item ativo');
        assert.equal(await page.getByRole('button', { name: /^(Ler convite QR|Sem convite|Entregador)/ }).count(), 0, `chegada só no atendimento (${name})`); assert.equal(await page.locator('main h1').count(), 1);
      }
      for (const [name] of route.slice(0, -1).reverse()) { await page.goBack(); await page.getByRole('heading', { level: 1, name, exact: true }).waitFor(); assert.deepEqual(await active(page), [name]); }
      await page.goForward(); await page.getByRole('heading', { level: 1, name: route[1][0], exact: true }).waitFor(); await page.reload(); await settle(page); assert.equal(await heading(page), route[1][0]);
      // Endereços antigos continuam valendo.
      for (const [path, name] of [['visitantes?aba=agora', 'Visitantes'], ['visitantes?aba=inexistente', 'Visitantes'], ['portaria?antigas=1', 'Encomendas'], ['totem-equipe', 'Totem da portaria'], ['central', 'Central da portaria']]) { await s.go(path); assert.equal(await heading(page), name, path); }
      for (const [aba, name] of [['receber', 'Receber encomenda'], ['lote', 'Receber várias encomendas'], ['entregar', 'Entregar encomenda']]) { await s.go(`portaria?aba=${aba}`); await page.getByRole('dialog', { name }).waitFor(); await page.keyboard.press('Escape'); }
      await s.done();
    }
    // Sem permissão ou sem módulo: a seção não monta nem consulta o servidor, mesmo pelo endereço direto.
    let s = await mocked(APP, 'atendimento', 'porteiro'); await s.go('visitantes?aba=bloqueios'); assert.equal(await heading(s.page), 'Visitantes'); assert.ok(!s.log.some((l) => /block/.test(l))); await s.done();
    s = await mocked(APP, 'minimo', 'porteiro'); await s.go('portaria'); assert.deepEqual((await s.page.locator('nav[aria-label="Principal"] a').allInnerTexts()).map((x) => x.trim()), ['Encomendas', 'Suporte', 'Ajuda'], 'contrato mínimo'); s.log.length = 0;
    for (const p of ['visitantes', 'visitantes?aba=ocorrencias', 'central', 'cameras', 'controle-acesso', 'interfonia', 'areas?a=plantao']) { await s.go(p); assert.equal(await s.page.locator('.dk-action').count(), 0, `${p} não abre sem o módulo`); }
    assert.deepEqual(s.log.filter((l) => /rpc\/(visitor_|concierge_|incident|ops_|cctv|prime_)/.test(l)), [], 'sem consulta de módulo desligado'); await s.done();
    step('endereço, título e item ativo; voltar, avançar e recarregar; links antigos; seções sem acesso não consultam nada');
  }

  // 2. Saída: busca, homônimos, uma confirmação, um registro.
  if (run(2)) for (const [width, height] of [[1352, 696], [390, 844]]) {
    let open = [...VISITS], calls = 0; const late = [];
    const s = await mocked(APP, 'atendimento', 'porteiro', { width, height, on: { visitor_list: () => ({ passes: PASSES, visits: open }), visitor_check_out: async (b) => { calls++; if (late.length) await late[0]; open = open.map((v) => (v.id === b.p_visit ? { ...v, checked_out_at: NOW.toISOString() } : v)); return { id: b.p_visit, checked_out_at: NOW.toISOString() }; } } }), { page } = s;
    await s.go('visitantes'); const list = page.getByRole('list', { name: 'Visitantes no condomínio' }), search = page.getByLabel('Buscar por nome ou unidade'), panel = page.getByRole('region', { name: 'Visitas em andamento' });
    assert.equal(await list.getByRole('listitem').count(), 4, 'quem já saiu não aparece'); await panel.getByText('4', { exact: true }).waitFor();
    const names = async () => (await list.getByRole('listitem').count());
    for (const [q, n] of [['conceicao', 1], ['b0101', 1], ['B-0101', 1], ['b 101', 1], ['ana', 2], ['a101', 1]]) { await search.fill(q); assert.equal(await names(), n, `busca ${q}`); }
    await search.fill('ana'); await panel.getByText('2 de 4').waitFor(); await search.fill('ninguém assim'); await page.getByText('Nenhum resultado').waitFor(); await page.getByRole('button', { name: 'Limpar filtros' }).click(); assert.equal(await names(), 4);
    await page.getByLabel('Filtrar por tipo').selectOption('prestador'); assert.equal(await names(), 1); await noSideScroll(page, 'nome extenso'); await page.getByLabel('Filtrar por tipo').selectOption('');
    // Homônimos: o botão diz a unidade, e o pop-up confirma nome, unidade e entrada.
    const out = page.getByRole('button', { name: 'Registrar saída de Ana Souza, B-0101' }), dlg = page.getByRole('dialog', { name: 'Registrar saída?' });
    await out.click(); await dlg.getByText('B-0101').waitFor(); await dlg.getByText('28/12/2026, 12:10').waitFor(); await shot(page, `saida-${width}`);
    await dlg.getByRole('button', { name: 'Voltar' }).click(); await dlg.waitFor({ state: 'detached' }); assert.equal(calls, 0, 'Voltar não grava'); await page.waitForTimeout(80); assert.ok(await out.evaluate((e) => e === document.activeElement), 'foco volta ao botão da linha');
    await out.click(); await page.keyboard.press('Escape'); await dlg.waitFor({ state: 'detached' }); assert.equal(calls, 0, 'Escape não grava');
    // Clique duplo com resposta lenta: um registro, e nada de sucesso antes da resposta.
    let free; late.push(new Promise((r) => { free = r; })); await out.click(); const ok = dlg.getByRole('button', { name: 'Confirmar saída' }); await ok.dblclick(); await ok.click({ force: true, timeout: 1000 }).catch(() => {}); await page.waitForTimeout(300);
    assert.equal(calls, 1); assert.equal(await page.getByText('Saída registrada.').count(), 0, 'sem sucesso antes da resposta'); assert.ok(await dlg.isVisible()); free(); await page.getByText('Saída registrada.').waitFor(); await dlg.waitFor({ state: 'detached' });
    assert.equal(calls, 1); assert.equal(await names(), 3); await page.getByRole('button', { name: 'Registrar saída de Ana Souza, A-101' }).waitFor();
    assert.match(s.writes[0], new RegExp(id(602)), 'saiu a pessoa certa'); await s.done(['visitor_check_out']);
  }
  if (run(2)) {
    // Falha e tempo esgotado: erro no pop-up, sem sucesso, com nova tentativa segura.
    let n = 0; let s = await mocked(APP, 'atendimento', 'porteiro', { on: { visitor_check_out: () => { throw new Error('nunca'); } } }); s.state.on.visitor_check_out = 'falha'; await s.go('visitantes'); const name = 'Registrar saída de Ana Souza, A-101'; let dlg = s.page.getByRole('dialog', { name: 'Registrar saída?' });
    await s.page.getByRole('button', { name }).click(); await dlg.getByRole('button', { name: 'Confirmar saída' }).click(); await dlg.getByText('Falha simulada').waitFor(); assert.equal(await s.page.getByText('Saída registrada.').count(), 0);
    s.state.on.visitor_check_out = (b) => { n++; return { id: b.p_visit, checked_out_at: '2026-12-28T17:05:00Z', replayed: true }; }; await dlg.getByRole('button', { name: 'Confirmar saída' }).click(); await s.page.getByText(/A saída de Ana Souza já tinha sido registrada em 28\/12\/2026, 14:05/).waitFor(); assert.equal(n, 1); await s.done(['visitor_check_out', 'visitor_check_out']);
    // Outra guarita encerra a visita com o pop-up aberto: a lista atualiza e a confirmação trava.
    let open = [...VISITS]; s = await mocked(APP, 'atendimento', 'porteiro', { on: { visitor_list: () => ({ passes: [], visits: open }), visitor_check_out: 'falha' } }); await s.go('visitantes'); dlg = s.page.getByRole('dialog', { name: 'Registrar saída?' }); await s.page.getByRole('button', { name }).click();
    open = open.map((v) => (v.id === id(601) ? { ...v, checked_out_at: NOW.toISOString() } : v)); await dlg.getByRole('button', { name: 'Confirmar saída' }).click(); await dlg.getByText('A saída desta pessoa já está registrada. A lista foi atualizada.').waitFor(); assert.ok(await dlg.getByRole('button', { name: 'Confirmar saída' }).isDisabled()); await s.done(['visitor_check_out']);
    step('saída: busca sem acento, homônimos, X de Y, Voltar e Escape sem gravar, clique duplo único, erro, repetição e outra guarita');
  }

  // 3. Estados diferentes: carregando, vazio, sem resultado, erro com nova tentativa.
  if (run(3)) {
    let s = await mocked(APP, 'atendimento', 'porteiro', { on: { visitor_list: 'espera' } }); await s.page.goto(`${APP}/c/atendimento/visitantes`); await s.page.getByText('Carregando…').waitFor(); assert.equal(await s.page.getByText('Nenhum visitante no condomínio').count(), 0, 'carregando não vira vazio'); await s.ctx.close();
    s = await mocked(APP, 'atendimento', 'porteiro', { on: { visitor_list: 'falha' } }); await s.go('visitantes'); await s.page.getByText(/Falha simulada/).waitFor(); assert.equal(await s.page.getByText('Nenhum visitante no condomínio').count(), 0, 'erro não vira vazio'); assert.ok(await s.page.getByRole('button', { name: /^Sem convite/ }).isEnabled(), 'atendimento continua possível');
    s.state.on.visitor_list = () => ({ passes: [], visits: [] }); await s.page.getByRole('button', { name: 'Tentar novamente' }).click(); await s.page.getByText('Nenhum visitante no condomínio').waitFor(); await s.page.getByRole('button', { name: 'Consultar convites' }).click(); await s.page.getByRole('heading', { level: 1, name: 'Convites' }).waitFor(); await s.page.getByText('Nenhum convite').first().waitFor(); await s.done();
    s = await mocked(APP, 'atendimento', 'porteiro'); await s.go('visitantes?aba=convites'); for (const x of ['Válido', 'Usado', 'Vencido', 'Agendado']) await s.page.getByRole('list', { name: 'Convites' }).getByText(x, { exact: true }).waitFor(); assert.equal(await s.page.getByRole('button', { name: /^Cancelar convite de/ }).count(), 2, 'só o convite aberto pode ser cancelado');
    await s.page.getByRole('button', { name: 'Cancelar convite de Convidada 1' }).click(); await s.page.getByRole('dialog', { name: 'Cancelar convite?' }).getByRole('button', { name: 'Voltar' }).click(); await s.done();
    step('carregando, erro com nova tentativa, vazio e situações do convite');
  }

  // 4. Troca de condomínio: nada do anterior fica na tela, inclusive com nomes iguais.
  if (run(4)) {
    const s = await mocked(APP, 'atendimento', 'porteiro', { on: { visitor_list: (b) => (b.p_tenant === TENANTS.completo.id ? { passes: [], visits: [visit(9, { unit: 'Z-9' })] } : { passes: PASSES, visits: VISITS }) } }), { page } = s;
    await s.go('visitantes'); await page.getByLabel('Buscar por nome ou unidade').fill('ana'); await page.getByRole('button', { name: 'Registrar saída de Ana Souza, A-101' }).click();
    await page.evaluate(() => { history.pushState(null, '', '/c/completo/visitantes'); dispatchEvent(new PopStateEvent('popstate')); }); await page.getByRole('button', { name: 'Registrar saída de Ana Souza, Z-9' }).waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0, 'pop-up do condomínio anterior fecha'); assert.equal(await page.getByLabel('Buscar por nome ou unidade').inputValue(), '', 'filtro anterior some'); assert.equal(await page.getByText('A-101').count(), 0); await s.done(); step('troca de condomínio sem dado, filtro ou pop-up do anterior');
  }

  // 5. Diálogos: foco, Escape, toque fora com formulário preenchido, câmera e microfone só no toque.
  if (run(5)) for (const [width, height] of [[1352, 696], [390, 844]]) {
    const s = await mocked(APP, 'atendimento', 'porteiro', { width, height }), { page } = s; await page.addInitScript(() => { window.__media = 0; if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => { window.__media++; return Promise.reject(new DOMException('negado', 'NotAllowedError')); }; });
    await s.go('visitantes'); const qr = page.getByRole('button', { name: /^Ler convite QR/ }); await qr.click(); let d = page.getByRole('dialog', { name: 'Ler convite QR' }); await d.waitFor(); await page.waitForTimeout(200); assert.equal(await page.evaluate(() => document.activeElement.closest('[role="dialog"]') && document.activeElement.tagName), 'INPUT', 'leitor USB já digita no campo'); assert.equal(await page.evaluate(() => window.__media), 0, 'câmera desligada ao abrir');
    for (let i = 0; i < 12; i++) { await page.keyboard.press('Tab'); assert.ok(await page.evaluate(() => !!document.activeElement.closest('[role="dialog"]')), 'foco preso no pop-up'); } await page.keyboard.press('Escape'); await d.waitFor({ state: 'detached' }); await page.waitForTimeout(80); assert.ok(await qr.evaluate((e) => e === document.activeElement), 'foco volta');
    await page.getByRole('button', { name: /^Sem convite/ }).click(); d = page.getByRole('dialog', { name: 'Registrar entrada' }); await d.getByLabel('Nome', { exact: true }).fill('Pessoa Digitada'); await page.mouse.click(4, 4); await page.waitForTimeout(150); assert.equal(await d.getByLabel('Nome', { exact: true }).inputValue(), 'Pessoa Digitada', 'toque fora não perde o que foi digitado'); await page.keyboard.press('Escape'); await page.getByText('Há dados preenchidos. Pressione Esc de novo para descartar.').waitFor(); assert.equal(await d.getByLabel('Nome', { exact: true }).inputValue(), 'Pessoa Digitada', 'o primeiro Esc só avisa');
    const foot = await d.getByRole('button', { name: 'Registrar entrada' }).boundingBox(); assert.ok(foot.y + foot.height <= height + 1, 'ação final à vista'); assert.deepEqual(await small(page), [], `alvos ${width}`); await d.getByRole('button', { name: 'Fechar' }).click(); await d.waitFor({ state: 'detached' }); await s.done();
  }
  if (run(5)) for (const role of ['morador', 'porteiro', 'admin']) { // o fundo do pop-up cobre a tela inteira: nada atrás recebe toque
    const s = await mocked(APP, 'atendimento', role, { width: 1440, height: 900 }), { page } = s; await s.go('visitantes'); const b = page.getByRole('button', { name: 'Novo convite' }).first(); await b.click(); await page.getByRole('dialog', { name: 'Novo convite' }).waitFor();
    assert.deepEqual(await b.evaluate((e) => { const r = e.getBoundingClientRect(), f = document.querySelector('.fixed.inset-0.z-50').getBoundingClientRect(); return [f.width, f.height, !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2).closest('main button')]; }), [1440, 900, false], role); await s.done();
  }
  if (run(5)) step('foco inicial, preso e devolvido; Escape; toque fora com formulário; câmera só no toque; ação final à vista');

  // 6. Todas as larguras do aceite, dois temas: ações e começo da fila sem rolar, alvos e nada cortado; zoom de 200%.
  if (run(6)) for (const theme of ['light', 'dark']) for (const [w, h] of [[320, 640], [360, 800], [390, 844], [676, 348], [768, 1024], [1024, 768], [1352, 696], [1366, 768], [1440, 900], [1920, 1080]]) for (const role of ['porteiro', 'admin']) {
    const s = await mocked(APP, 'completo', role, { width: w, height: h, theme }), { page } = s, tag = `${role}-${theme}-${w}`;
    for (const path of ['visitantes', 'visitantes?aba=convites', 'visitantes?aba=historico', 'portaria', 'central']) { await s.go(path); await noSideScroll(page, `${tag} ${path}`); if (w < 1024) assert.deepEqual(await small(page), [], `alvos ${tag} ${path}`); assert.equal(await page.locator('main h1:visible').count(), 1); if (path === 'visitantes') { await shot(page, `visitantes-${tag}`);
      if (w === 1352) { const first = await page.getByRole('list', { name: 'Visitantes no condomínio' }).getByRole('listitem').first().boundingBox(); assert.ok(first.y + first.height <= h, `começo da fila à vista: ${JSON.stringify(first)}`); }
      if (w < 640) { const [a, b, c] = await page.locator('.dk-action').evaluateAll((x) => x.map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width]; })); assert.ok(a[1] < b[1] && Math.abs(b[1] - c[1]) < 2 && a[2] > b[2] * 1.8, 'QR na primeira linha, os outros lado a lado'); } } }
    if (await page.getByRole('button', { name: 'Mais: abrir menu' }).isVisible()) { assert.ok((await page.locator('nav[aria-label="Atalhos"] > *').count()) <= 5, 'até quatro destinos e Mais'); assert.deepEqual(await page.locator('nav[aria-label="Atalhos"] > *').evaluateAll((x) => x.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent)), [], `rótulo da barra encavalado ${tag}`); await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight)); await page.getByRole('button', { name: 'Mais: abrir menu' }).click(); await openGroups(page.getByRole('dialog', { name: 'Menu', exact: true })); await page.getByRole('dialog', { name: 'Menu', exact: true }).getByRole('link', { name: 'Ajuda', exact: true }).scrollIntoViewIfNeeded(); }
    await s.done();
  }
  if (run(6)) step('10 larguras, dois temas e dois perfis: sem rolagem lateral, alvos de 44 px, fila à vista e menu inteiro alcançável');

  // 7. Nada escreve por abrir: todas as telas da equipe, com todos os módulos ligados.
  if (run(7)) for (const role of ['porteiro', 'admin']) {
    const s = await mocked(APP, 'completo', role), { page } = s; await s.go('visitantes'); await openGroups(page); const main = await page.locator('nav[aria-label="Principal"] a').evaluateAll((x) => x.map((e) => e.getAttribute('href')));
    const seen = new Set(main); for (const g of ['atendimento', 'plantao', 'seguranca', 'comunidade', 'gestao', 'apoio']) { await s.go(`areas?grupo=${g}`); for (const h of await page.locator('main a[href*="areas?a="]').evaluateAll((x) => x.map((e) => e.getAttribute('href')))) seen.add(h); }
    await s.go('areas'); const hub = await page.locator('main a[href*="areas?a="]').evaluateAll((x) => x.map((e) => e.getAttribute('href'))); assert.ok(hub.every((h) => seen.has(h)), 'toda área também se alcança pelo grupo'); assert.ok(main.length <= 34, `menu compacto: ${main.length}`);
    const bad = []; for (const h of seen) { await page.goto(APP + h); if (await page.locator('main').first().waitFor({ timeout: 20000 }).then(() => false, () => true)) { bad.push(`não abriu: ${h}`); continue; } await settle(page); const n = await page.locator('main h1:visible').count(); if (n !== 1) bad.push(`${n} títulos: ${h}`); }
    assert.deepEqual(bad, [], role);
    console.log(`   ${role}: ${seen.size} destinos abertos`); await s.done();
  }
  if (run(7)) step('abrir cada destino não grava nada e cada tela tem um título');

  // 8. Paridade com a versão anterior: chamadas por tela, destinos do menu e telas do morador, totem e site sem diferença.
  if (BEFORE && run(8)) {
    if (process.env.SO_TELAS !== '1') {
    const calls = (log) => [...new Set(log.map((l) => l.replace(/"p_idempotency_key":"[^"]+"/g, '')))].sort();
    for (const slug of ['atendimento', 'minimo']) for (const role of ['porteiro', 'admin']) {
      const a = await mocked(BEFORE, slug, role), b = await mocked(APP, slug, role);
      for (const path of ['portaria', 'central', 'visitantes', 'visitantes?aba=convites', 'visitantes?aba=ocorrencias', 'visitantes?aba=historico', 'visitantes?aba=acessos', 'suporte', 'ajuda', 'avisos', 'aplicativo', 'totem-equipe', ...(role === 'admin' ? ['painel', 'pessoas', 'comunicados', 'relatorios', 'entregadores', 'conversas', 'auditoria-portaria', 'configuracoes'] : [])]) {
        for (const s of [a, b]) { s.log.length = 0; await s.go(path); }
        const [x, y] = [calls(a.log), calls(b.log)]; assert.deepEqual(y.filter((l) => !x.includes(l)), [], `chamada nova em ${slug} › ${role} › ${path}`); const less = x.filter((l) => !y.includes(l)); if (less.length) console.log(`   ${slug} ${role} ${path}: deixou de buscar ${less.map((l) => l.split(' ')[1].split('/').pop()).join(', ')}`);
      }
      const nav = async (s) => { await s.go('portaria'); await openGroups(s.page); return s.page.locator('nav[aria-label="Principal"] a').evaluateAll((x) => x.map((e) => e.getAttribute('href'))); }, [m, n] = [await nav(a), await nav(b)]; assert.deepEqual(m.filter((h) => !n.includes(h)), [], `destino que saiu do menu ${slug} ${role}`); await a.done(); await b.done();
    }
    }
    const look = (page) => page.evaluate(() => [...document.querySelectorAll('body, #root *')].filter((e) => !e.closest('.animate-spin')).map((e) => { const c = getComputedStyle(e), r = e.getBoundingClientRect(); return [e.tagName, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height), c.color, c.backgroundColor, c.borderColor, c.fontSize, c.fontFamily, c.fontWeight, c.display].join('|'); }));
    for (const [width, height, theme] of [[1440, 900, 'light'], [390, 844, 'dark']]) {
      const open = async (app) => { const s = await context({ width, height, theme }); await s.page.emulateMedia({ reducedMotion: 'reduce' }); s.go = async (p, perfil) => { await s.page.goto(perfil ? `${app}/c/demonstracao/${p}${p.includes('?') ? '&' : '?'}perfil=${perfil}` : app + p); await s.page.waitForLoadState('load'); await settle(s.page); }; return s; }, a = await open(BEFORE), b = await open(APP);
      for (const [p, perfil] of [...['inicio', 'historico', 'visitantes', 'notificacoes', 'conta', 'ajuda'].map((x) => [x, 'morador']), ['/entrar'], ['/termos']]) { for (const s of [a, b]) await s.go(p, perfil); const [x, y] = [await look(a.page), await look(b.page)], i = x.findIndex((v, k) => v !== y[k]); assert.ok(i < 0 && x.length === y.length, `${p} @${width}: ${x[i]} ≠ ${y[i]}`); }
      await a.ctx.close(); await b.ctx.close();
    }
    step('chamadas sem acréscimo, destinos preservados; início, histórico, visitas, notificações, conta e ajuda do morador e páginas públicas idênticos (Serviços e Interfone usam as mesmas peças das áreas)');
  }
  console.log('OK ux-atlantico');
} finally { await browser.close(); }
