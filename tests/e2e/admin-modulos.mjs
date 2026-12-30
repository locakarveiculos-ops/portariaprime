// Super Admin › Condomínio › Módulos: selecionar um, alguns ou todos, com explicação de cada um. Sessão e servidor simulados, dados fictícios, rede externa bloqueada.
//   VITE_SUPABASE_URL=https://e2e-teste.supabase.co VITE_SUPABASE_ANON_KEY=anon-e2e vite build --outDir <pasta>
//   node tests/static-gzip-server.mjs <pasta> 3018 &  APP=http://127.0.0.1:3018 [SHOTS=<pasta>] node tests/e2e/admin-modulos.mjs
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const APP = process.env.APP || 'http://127.0.0.1:3018', { SHOTS } = process.env; if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const dir = new URL('../../supabase/migrations/', import.meta.url), sql = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(new URL(f, dir), 'utf8')).join('\n');
const CATALOG = [...new Map([...sql.matchAll(/insert into public\.module_catalog[^;]*?values([\s\S]*?);/g)].flatMap((m) => [...m[1].matchAll(/\('([a-z_]+)', '([^']+)', '[^']+', '(P\d)'/g)]).map((m) => [m[1], { key: m[1], name: m[2], phase: m[3] }])).values()];
assert.equal(CATALOG.length, 51);
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, AT = '2026-12-20T12:00:00Z', NAME = 'Residencial Fictício das Palmeiras';
const user = { id: id(1), email: 'pessoa@e2e.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, factors: [] };
const session = { access_token: 'e2e', refresh_token: 'e2e', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 36000, user };
const tenant = { id: id(10), tenant_id: id(10), name: NAME, slug: 'palmeiras', status: 'active', plan_code: 'plano_400', subscription_status: 'active', commercial_state: 'full', trial_state: null, trial_ends_at: null, period_end: null, created_at: AT };
const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'msedge' });
let n = 0;

async function open({ w = 1366, theme = 'dark', manage = true, on = [], dated = {}, fail = () => null, delay = 0, unavailable = [] } = {}) {
  const live = new Map(CATALOG.map((m) => [m.key, m.key === 'parcels' || on.includes(m.key)])), calls = [], bad = [], audit = [];
  const ctx = await browser.newContext({ viewport: { width: w, height: w < 800 ? 844 : 900 }, isMobile: w < 800, hasTouch: w < 800, serviceWorkers: 'block', locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' });
  await ctx.addInitScript(([s, t]) => { localStorage.setItem('sb-e2e-teste-auth-token', JSON.stringify(s)); localStorage.setItem('portaria-prime:super-admin:theme:v1', t); }, [session, theme]);
  const p = await ctx.newPage(); p.setDefaultTimeout(15000); p.on('pageerror', (e) => bad.push(e.message));
  const RPC = {
    my_context: () => ({ user_id: id(1), email: user.email, email_verified: true, platform_admin: true, tenants: [] }),
    platform_context: () => ({ user_id: id(1), role: 'owner', capabilities: ['tenants', 'overview', ...(manage ? ['modules_manage'] : [])] }),
    platform_overview: () => ({ tenants_total: 1, tenants_active: 1, trial_active: 0, trial_expired: 0, paid_cents: 0, orders_pending: 0, incidents_open: 0, jobs_failed: 0, contacts_total: 0 }),
    platform_list: (a) => ({ rows: a.p_section === 'tenants' ? [tenant] : [], total: a.p_section === 'tenants' ? 1 : 0 }), funnel_summary: () => [],
    platform_tenant_detail: () => ({ tenant, subscription: { status: 'active', plan_code: 'plano_400' }, counts: { members: 1, units: 400, concierges: 1 }, courtesies: [] }),
    platform_tenant_modules: () => ({ modules: CATALOG.map((m) => ({ ...m, available: !unavailable.includes(m.key), requires_hardware: m.key === 'cctv', enabled: live.get(m.key), explicit: false, version: null, valid_until: dated[m.key] || null, reason: null, updated_at: null })), audit: [...audit].reverse().slice(0, 30) }),
    platform_meta_channel: () => ({ active: false }), platform_package_mandates: () => ({ admins: [], mandates: [] }),
  };
  await p.route('**/*', async (r) => {
    const u = new URL(r.request().url()); if (['data:', 'blob:'].includes(u.protocol) || (u.origin === new URL(APP).origin && !u.pathname.startsWith('/api/'))) return r.continue();
    const json = (b, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(b) }), fn = u.pathname.match(/\/rest\/v1\/rpc\/(\w+)$/)?.[1];
    if (u.pathname.startsWith('/auth/v1/')) return json({ ...session, ...user });
    if (fn === 'platform_module_set') {
      const a = JSON.parse(r.request().postData()); calls.push(a); if (delay) await new Promise((ok) => setTimeout(ok, delay)); const why = fail(a, calls.length); if (why) return json({ code: 'P0001', message: why }, 400);
      live.set(a.p_module, a.p_enabled); audit.push({ module: a.p_module, enabled: a.p_enabled, reason: a.p_reason, at: AT }); return json({ module: a.p_module, enabled: a.p_enabled, version: 1, changed: true });
    }
    if (fn) return json(RPC[fn] ? RPC[fn](JSON.parse(r.request().postData() || '{}')) : null);
    return u.hostname.endsWith('supabase.co') ? json([]) : r.abort();
  });
  await p.goto(`${APP}/admin`); await p.getByRole('heading', { name: 'Administração global' }).waitFor();
  if (w < 1024) await p.getByRole('button', { name: 'Abrir menu' }).click();
  await p.locator('nav[aria-label="Áreas da administração global"] button').filter({ hasText: /^Condomínios/ }).click();
  const detail = p.getByRole('button', { name: 'Ver detalhes' }).first();
  await detail.click(); const box = p.getByRole('region', { name: 'Módulos contratados' }); await box.getByText(/de 51 ligados/).waitFor();
  return { p, box, calls, live, audit, bar: box.getByRole('group', { name: 'Módulos selecionados' }), form: box.getByRole('form', { name: 'Confirmar mudança' }), done: async (t) => { await ctx.close(); assert.deepEqual(bad, []); n++; console.log('OK', t); } };
}
const all = (b) => b.getByRole('checkbox', { name: 'Selecionar todos os módulos' }), group = (b, t) => b.getByRole('button', { name: new RegExp(`^${t}`) }), item = (b, t) => b.getByRole('checkbox', { name: `Selecionar ${t}`, exact: true });
const confirm = async (s, why = 'Contrato fictício assinado') => { await s.form.getByLabel(/Justificativa/).fill(why); await s.form.getByRole('button', { name: /^(Ligar|Desligar) \d+ m/ }).click(); };

{ // todos: 50 selecionados de uma vez, uma justificativa, base antes de quem depende, Encomendas intocada
  const s = await open({ delay: 15 }); assert.equal(await s.bar.count(), 0, 'nada marcado ao abrir'); await all(s.box).check(); await s.bar.getByText('50 selecionados').waitFor(); assert.equal(s.calls.length, 0, 'marcar não grava');
  assert.ok(await s.bar.getByRole('button', { name: 'Desligar 0' }).isDisabled()); await s.bar.getByRole('button', { name: 'Ligar 50' }).click(); await s.form.getByText(`Ligar 50 módulos em ${NAME}`).waitFor(); assert.equal(s.calls.length, 0, 'abrir a confirmação não grava');
  assert.equal(await s.form.getByText(/Faltam módulos/).count(), 0); const go = s.form.getByRole('button', { name: 'Ligar 50 módulos' }); assert.ok(await go.isDisabled(), 'sem justificativa não confirma'); await s.form.getByLabel(/Justificativa/).fill('abc'); assert.ok(await go.isDisabled());
  await s.form.getByLabel(/Justificativa/).fill('Contrato fictício completo'); await go.dblclick(); await s.form.getByRole('status').getByText(/de 50:/).waitFor(); await s.box.getByText('50 módulos ligados.').waitFor(); await s.box.getByText('51 de 51 ligados', { exact: true }).waitFor();
  const keys = s.calls.map((c) => c.p_module); assert.equal(keys.length, 50, 'clique duplo não repete'); assert.equal(new Set(keys).size, 50); assert.ok(!keys.includes('parcels')); assert.ok(s.calls.every((c) => c.p_enabled === true && c.p_tenant === id(10) && c.p_reason === 'Contrato fictício completo' && Object.keys(c).length === 4));
  for (const [a, b] of [['concierge', 'cctv'], ['visitors', 'portaria_plus'], ['portaria_plus', 'shift_digest'], ['continuity', 'unattended'], ['unattended', 'assisted_help'], ['booking', 'dock_queue']]) assert.ok(keys.indexOf(a) < keys.indexOf(b), `${a} antes de ${b}`);
  assert.equal(await s.bar.count(), 0, 'seleção limpa depois de confirmar'); await s.done('todos: 50 de uma vez, em ordem, com uma justificativa'); }

{ // alguns: por grupo e avulsos; dependência avisada, incluída só quando a pessoa escolhe
  const s = await open(); await s.box.getByRole('checkbox', { name: 'Selecionar grupo Gestão do condomínio' }).check(); await s.bar.getByText('10 selecionados').waitFor(); await s.bar.getByRole('button', { name: 'Limpar' }).click();
  await group(s.box, 'Portaria e visitas').click(); await item(s.box, 'Resumo do turno').check(); const g = s.box.getByRole('checkbox', { name: 'Selecionar grupo Portaria e visitas' }); assert.ok(await g.evaluate((e) => e.indeterminate && !e.checked)); assert.ok(await all(s.box).evaluate((e) => e.indeterminate));
  await s.bar.getByRole('button', { name: 'Ligar 1' }).click(); await s.form.getByText(/Faltam módulos/).waitFor(); for (const t of ['Portaria avançada', 'Portaria', 'Visitantes']) await s.form.getByRole('listitem').getByText(t, { exact: true }).or(s.form.getByRole('listitem').filter({ hasText: new RegExp(`^${t}$`) })).first().waitFor();
  assert.equal(s.calls.length, 0); await s.form.getByRole('button', { name: 'Incluir estes 3 também' }).click(); await s.form.getByText(`Ligar 4 módulos em ${NAME}`).waitFor(); assert.equal(await s.form.getByText(/Faltam módulos/).count(), 0); await confirm(s); await s.box.getByText('4 módulos ligados.').waitFor(); assert.equal(s.calls.at(-1).p_module, 'shift_digest');
  await s.done('alguns: grupo, seleção parcial e dependências incluídas por escolha'); }

{ // um só: liga e desliga; quem depende é avisado
  const s = await open({ on: ['booking', 'dock_queue'], dated: { booking: '2027-01-31T12:00:00Z' } }); await group(s.box, 'Moradores e agenda').click(); await item(s.box, 'Agenda e reservas').check(); assert.ok(await s.bar.getByRole('button', { name: 'Ligar 0' }).isDisabled()); await s.bar.getByRole('button', { name: 'Desligar 1' }).click();
  await s.form.getByText(/dependem do que será desligado/).waitFor(); await s.form.getByText('Fila de docas').waitFor(); await s.form.getByText(/nada é apagado/).waitFor(); await s.form.getByText(/data de validade registrada será retirada/).waitFor(); await s.form.getByRole('button', { name: 'Voltar à seleção' }).click(); assert.equal(s.calls.length, 0); await s.bar.getByRole('button', { name: 'Desligar 1' }).click();
  await confirm(s, 'Encerramento fictício'); await s.box.getByText('1 módulo desligado.').waitFor(); assert.deepEqual(s.calls.map((c) => [c.p_module, c.p_enabled]), [['booking', false]]); await s.box.getByText('Histórico (1)').click(); await s.box.getByText(/Agenda e reservas: desligado · Encerramento fictício/).waitFor(); await s.done('um: desliga só o escolhido, com aviso de dependência e histórico pelo nome'); }

{ // falha parcial: mostra quem falhou e repete só esses
  const broken = new Set(['documents', 'assembly']), s = await open({ fail: (a) => broken.has(a.p_module) && 'Falha simulada do servidor.' }); await s.box.getByRole('checkbox', { name: 'Selecionar grupo Gestão do condomínio' }).check(); await s.bar.getByRole('button', { name: 'Ligar 10' }).click(); await s.form.getByText(/Faltam módulos/).waitFor({ state: 'detached' }).catch(() => {}); await confirm(s);
  await s.box.getByText('8 módulos ligados.').waitFor(); await s.box.getByText('Documentos: Falha simulada do servidor.').waitFor(); await s.box.getByText('Assembleias e enquetes: Falha simulada do servidor.').waitFor(); await s.bar.getByText('2 selecionados').waitFor(); assert.equal(s.calls.length, 10); broken.clear();
  await s.box.getByRole('button', { name: 'Tentar de novo só estes 2' }).click(); await s.box.getByText('2 módulos ligados.').waitFor(); assert.deepEqual(s.calls.slice(10).map((c) => c.p_module).sort(), ['assembly', 'documents']); assert.equal([...s.live.values()].filter(Boolean).length, 11); await s.done('falha parcial: repete só o que faltou'); }

{ // contrato registrado que não muda a situação (pausado pelo síndico ou condomínio suspenso)
  const s = await open(); await group(s.box, 'Gestão do condomínio').click(); await item(s.box, 'Documentos').check(); await s.p.evaluate(() => 0); s.live.set = () => s.live; await s.bar.getByRole('button', { name: 'Ligar 1' }).click(); await confirm(s); await s.box.getByText(/a situação não mudou em: Documentos/).waitFor(); await s.done('contrato sem efeito é avisado, não dado como ligado'); }

{ // sem permissão e módulo em desenvolvimento
  let s = await open({ manage: false }); assert.equal(await s.box.getByRole('checkbox').count(), 0); await s.box.getByRole('button', { name: 'Abrir grupos' }).click(); assert.equal(await s.box.getByRole('checkbox').count(), 0); await s.box.getByText('Ver explicação', { exact: true }).first().click(); await s.box.getByText(/Quem usa:/).first().waitFor(); await s.done('sem permissão: consulta e explicação, sem seleção');
  s = await open({ unavailable: ['biometrics'] }); await all(s.box).check(); await s.bar.getByText('49 selecionados').waitFor(); await group(s.box, 'Segurança e equipamentos').click(); await s.box.locator('[data-module=biometrics]').getByText('Em desenvolvimento', { exact: true }).waitFor(); assert.equal(await item(s.box, 'Biometria opcional').count(), 0); await group(s.box, 'Encomendas').click(); await s.box.locator('[data-module=parcels]').getByText('Sempre ligado', { exact: true }).waitFor(); assert.equal(await item(s.box, 'Encomendas').count(), 0); await s.done('em desenvolvimento e Encomendas ficam fora da seleção'); }

{ // busca, filtro, explicação de todos os 51
  const s = await open({ on: ['visitors'] }); await s.box.getByRole('button', { name: 'Abrir grupos' }).click(); assert.equal(await s.box.locator('[data-module]').count(), 51);
  for (const m of CATALOG) { const row = s.box.locator(`[data-module="${m.key}"]`), sum = row.locator('summary'); await sum.click(); const t = await row.innerText(); for (const x of ['Como funciona', 'Quem usa:', 'Limite:', m.key]) assert.ok(t.includes(x), `${m.key}: sem ${x}`); await sum.click(); }
  await s.box.getByLabel('Buscar módulo').fill('camera'); await s.box.locator('[data-module=cctv]').waitFor(); assert.ok(await s.box.locator('[data-module]').count() < 10); await s.box.getByRole('checkbox', { name: 'Selecionar todos os exibidos' }).check(); const some = Number((await s.bar.innerText()).match(/(\d+) selec/)[1]); assert.ok(some > 0 && some < 10);
  await s.box.getByLabel('Buscar módulo').fill('zzzz'); await s.box.getByText('Nenhum módulo com esse filtro.').waitFor(); assert.match(await s.bar.innerText(), new RegExp(`${some} fora do filtro`)); await s.box.getByLabel('Buscar módulo').fill(''); await s.box.getByLabel('Mostrar').selectOption('ligados'); assert.equal(await s.box.locator('[data-module]').count(), 2); await s.box.getByLabel('Mostrar').selectOption('marcados'); assert.equal(await s.box.locator('[data-module]').count(), some); assert.equal(s.calls.length, 0); await s.done('busca, filtro e explicação dos 51 módulos'); }

const audit = (p) => p.evaluate(() => {
  const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true }), rgb = (c) => { cv.clearRect(0, 0, 1, 1); cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); const d = cv.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }, mix = (a, b) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3]));
  const back = (e) => { const st = []; for (let x = e; x; x = x.parentElement) { const c = rgb(getComputedStyle(x).backgroundColor); if (c[3]) st.push(c); if (c[3] === 1) break; } return st.reverse().reduce((b, c) => mix(c, b), [255, 255, 255]); };
  const box = document.querySelector('section[aria-label="Módulos contratados"]'), low = [], small = [];
  for (const e of box.querySelectorAll('*')) { const r = e.getBoundingClientRect(); if (!r.width || !r.height || e.closest('[aria-hidden=true]')) continue;
    if ([...e.childNodes].some((c) => c.nodeType === 3 && c.data.trim()) && !e.closest(':disabled')) { const b = back(e), f = mix(rgb(getComputedStyle(e).color), b), [x, y] = [lum(f), lum(b)].sort((a, c) => c - a); if ((x + 0.05) / (y + 0.05) < 4.5) low.push(`${e.textContent.trim().slice(0, 30)} ${((x + 0.05) / (y + 0.05)).toFixed(2)}`); }
    if (e.matches('button, summary, select, input:not([type=checkbox])') && r.height < 43.5) small.push(`${e.textContent.trim().slice(0, 30)} ${r.height}`); if (e.matches('input[type=checkbox]') && e.parentElement.getBoundingClientRect().height < 43.5) small.push('caixa'); }
  return { low, small, side: document.documentElement.scrollWidth - innerWidth, inner: [...document.querySelectorAll('[role=dialog] *')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === 'auto').length };
});
for (const w of [320, 390, 1366]) for (const theme of ['light', 'dark']) { // aparência nos dois temas
  const s = await open({ w, theme, on: ['visitors', 'concierge'] }), look = async (k) => { const a = await audit(s.p); assert.deepEqual(a.low, [], `${k} contraste`); assert.deepEqual(a.small, [], `${k} alvo`); assert.ok(a.side <= 0, `${k} rolagem lateral`); assert.equal(a.inner, 0, `${k} rolagem interna`); if (SHOTS) await s.p.screenshot({ path: `${SHOTS}/modulos-${w}-${theme}-${k}.png` }); };
  await s.box.scrollIntoViewIfNeeded(); await s.box.evaluate((e) => e.scrollIntoView({ block: 'start' })); await look('fechado'); await group(s.box, 'Segurança e equipamentos').click(); await item(s.box, 'Câmeras').check(); await item(s.box, 'Biometria opcional').check(); await s.box.locator('[data-module=cctv] summary').click(); await s.box.locator('[data-module=cctv]').evaluate((e) => e.scrollIntoView({ block: 'start' })); await look('explicacao');
  await s.bar.getByRole('button', { name: 'Ligar 2' }).click(); await s.form.waitFor(); await s.form.evaluate((e) => e.scrollIntoView({ block: 'start' })); await look('confirmar'); assert.equal(s.calls.length, 0); await s.done(`aparência ${w}px ${theme}`); }

{ // teclado: marca com espaço, confirma com Enter; Esc não perde a seleção de imediato
  const s = await open(); const a = all(s.box); await a.focus(); await s.p.keyboard.press('Space'); await s.bar.getByText('50 selecionados').waitFor(); await s.p.keyboard.press('Escape'); await s.p.getByText(/Pressione Esc de novo/).waitFor(); assert.ok(await s.box.isVisible()); await s.bar.getByRole('button', { name: 'Limpar' }).click(); await group(s.box, 'Gestão do condomínio').focus(); await s.p.keyboard.press('Enter'); await item(s.box, 'Documentos').focus(); await s.p.keyboard.press('Space'); await s.bar.getByRole('button', { name: 'Ligar 1' }).focus(); await s.p.keyboard.press('Enter'); await s.form.getByLabel(/Justificativa/).focus(); await s.p.keyboard.type('Pelo teclado'); await s.p.keyboard.press('Enter'); await s.box.getByText('1 módulo ligado.').waitFor(); assert.deepEqual(s.calls.map((c) => c.p_module), ['documents']); await s.done('teclado'); }

await browser.close(); console.log(`${n} percursos aprovados`);
