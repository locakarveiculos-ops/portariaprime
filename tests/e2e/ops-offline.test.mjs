// Contingência (PP-43) e troca de conta (PP-05) no aplicativo compilado, com service worker e Supabase real local.
//   PP_E2E_ALLOW=1 APP2=http://127.0.0.1:3018 node --env-file=.env.stack.local --test tests/e2e/ops-offline.test.mjs
import { after, before, test } from 'node:test';
import { assert, condo, svc } from '../lab/stack-world.mjs';
import { area, act, launch, login, see, tab } from '../lab/ui.mjs';

const APP = process.env.APP2 || 'http://127.0.0.1:3018'; let w, browser, ctx, page;
before(async () => { w = await condo({ name: 'Residencial Sem Rede' }); await w.act(w.sind, 'patrol', 'procedure_save', { kind: 'incendio', title: 'Princípio de incêndio', steps: 'Acione o alarme local e ligue 193.' }); await w.act(w.sind, 'alerts', 'duty_add', { user_id: w.por.id, position: 1, phone: '11900000011' }); browser = await launch(); ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }); page = await ctx.newPage(); });
after(async () => { await browser?.close(); });
const kept = () => page.evaluate(async () => { const open = () => new Promise((ok, no) => { const r = indexedDB.open('pp-contingencia'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); const db = await open(); if (!db.objectStoreNames.contains('dados')) { db.close(); return null; } const all = await new Promise((ok) => { const r = db.transaction('dados').objectStore('dados').getAll(); r.onsuccess = () => ok(r.result); }); db.close(); return all.map((x) => (x.data ? { cifrado: x.data.byteLength, texto: new TextDecoder().decode(x.data) } : x)); });
const notes = async () => (await svc.from('offline_notes').select('id,body,state,kind').eq('tenant_id', w.T)).data;

test('PP-43 · sem internet: duas pendências anotadas, reinício do aparelho, envio único e conciliação', async () => {
  await login(page, APP, w.por); await area(page, APP, w, 'contingencia', 'Contingência'); await see(page, 'Anotar sem internet'); await page.evaluate(() => navigator.serviceWorker.ready); await page.waitForTimeout(1500); await page.reload(); await see(page, 'Anotar sem internet'); await page.waitForTimeout(800);
  // Folha da guarita: impressa enquanto há internet, só com o que serve no papel.
  await page.evaluate(() => { window.print = () => { window.__printed = (window.__printed || 0) + 1; }; }); await tab(page, 'Procedimentos'); await page.getByRole('button', { name: 'Imprimir para a guarita' }).click(); assert.equal(await page.evaluate(() => window.__printed), 1); await page.emulateMedia({ media: 'print' }); const sheet = page.locator('.print-area'); assert.ok(await sheet.isVisible()); const paper = await sheet.innerText(); for (const t of ['Princípio de incêndio', '11900000011', 'Anotações à mão']) assert.ok(paper.includes(t), t); assert.equal(await page.getByRole('button', { name: 'Imprimir para a guarita' }).isVisible(), false, 'menu não sai no papel'); await page.emulateMedia({ media: 'screen' }); await tab(page, 'Anotar');
  await ctx.setOffline(true);
  const note = async (text) => { await page.getByLabel('O que aconteceu').fill(text); await page.getByRole('button', { name: 'Guardar anotação' }).click(); await page.getByText('Anotação guardada neste aparelho.').waitFor(); };
  await note('Portão social ficou aberto na queda'); await note('Visitante sem cadastro aguardou na guarita');
  // Reinício sem rede: o aplicativo instalado abre a mesa local, com procedimentos e as duas anotações.
  await page.reload({ waitUntil: 'domcontentloaded' }); await page.getByRole('heading', { name: 'Modo de contingência' }).waitFor({ timeout: 40000 }); await page.getByText('Neste aparelho (2)').waitFor(); await page.getByText('Princípio de incêndio').waitFor(); await page.getByText('11900000011').waitFor();
  for (const proibido of [/abrir port/i, /liberar/i, /votar/i, /pagar/i, /ler convite/i]) assert.equal(await page.getByRole('button', { name: proibido }).count(), 0, `ação física ou financeira offline: ${proibido}`);
  const raw = await kept(); assert.ok(raw.some((x) => x.cifrado)); assert.ok(!raw.some((x) => x.texto?.includes('Portão social')), 'anotação legível no aparelho'); assert.equal((await notes()).length, 0);
  // Volta a rede: a primeira tentativa cai no meio (resposta perdida); reenviar não duplica.
  let lost = 0; await ctx.route('**/rest/v1/rpc/ops_do', async (r) => { if (r.request().postData()?.includes('"sync"') && lost++ === 0) { await r.fetch(); return r.abort(); } return r.continue(); });
  await ctx.setOffline(false); await page.goto(`${APP}/c/${w.slug}/areas?a=contingencia`); await see(page, 'Anotar sem internet'); await page.waitForTimeout(1500); if (await page.getByRole('button', { name: 'Enviar agora' }).count()) await page.getByRole('button', { name: 'Enviar agora' }).click(); await page.getByText('Neste aparelho (0)').waitFor({ timeout: 30000 });
  assert.ok(lost >= 2, 'a resposta perdida não foi exercitada'); const got = await notes(); assert.equal(got.length, 2, JSON.stringify(got)); assert.ok(got.every((n) => n.state === 'conferir'));
  await tab(page, 'Conferir'); await act(page, 'Conferir', { Resultado: 'Lançar no sistema' }, { card: 'Portão social', button: 'Conferir' }); await act(page, 'Conferir', { Resultado: 'Descartar', 'Como conferiu': 'Já resolvido no local' }, { card: 'Visitante sem cadastro', button: 'Conferir' });
  assert.deepEqual((await notes()).map((n) => n.state).sort(), ['conciliada', 'descartada']); const { count } = await svc.from('access_commands').select('*', { count: 'exact', head: true }).eq('tenant_id', w.T); assert.equal(count ?? 0, 0, 'nenhum comando físico saiu da fila');
});
test('PP-43 PP-05 · sair apaga a cópia local e a próxima conta não vê dados da anterior', async () => {
  // Porteiro de dois condomínios: a anotação esquecida no primeiro precisa ser avisada mesmo depois de abrir a mesa do segundo.
  const w2 = await condo({ name: 'Segundo Posto' }), inv = await w2.sind.rpc('create_invitation', { p_tenant: w2.T, p_email: w.por.email, p_role: 'porteiro', p_unit: null, p_permissions: [] }); await w.por.rpc('accept_invitation', { p_token: inv.token });
  await ctx.route('**/rest/v1/rpc/ops_do', (r) => (r.request().postData()?.includes('"sync"') ? r.abort() : r.continue())); await tab(page, 'Anotar'); await page.getByLabel('O que aconteceu').fill('Anotação esquecida no primeiro'); await page.getByRole('button', { name: 'Guardar anotação' }).click(); await page.getByText('Neste aparelho (1)').waitFor(); await area(page, APP, w2, 'contingencia', 'Contingência'); await see(page, 'Neste aparelho (0)'); await page.waitForTimeout(800);
  const asked = []; page.on('dialog', (d) => { asked.push(d.message()); void d.accept(); }); await page.getByRole('button', { name: 'Conta' }).click(); await page.getByRole('menuitem', { name: 'Sair' }).click(); await page.waitForURL(/\/entrar/); assert.match(asked[0] || '', /Há 1 anotação/, 'saiu sem avisar'); assert.ok(!(await kept())?.length, 'cópia local ficou após sair');
  await login(page, APP, w.mor); await page.goto(`${APP}/c/${w.slug}/areas?a=contingencia`); await see(page, /Área desligada|fora do seu acesso/); assert.equal(await page.getByText('Princípio de incêndio').count(), 0); assert.equal(await page.getByText('11900000011').count(), 0);
  await ctx.setOffline(true); await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {}); await page.waitForTimeout(2500); assert.equal(await page.getByRole('heading', { name: 'Modo de contingência' }).count(), 0, 'morador não abre a mesa da portaria'); await ctx.setOffline(false);
});
