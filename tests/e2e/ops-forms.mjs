// Varredura dos formulários no sistema real local: abre cada ação visível, preenche todos os campos e envia.
// Regra de negócio pode recusar; o que não pode é o servidor não reconhecer campo, opção ou ação que a tela oferece.
//   PP_E2E_ALLOW=1 APP=http://127.0.0.1:3017 node --env-file=.env.stack.local tests/e2e/ops-forms.mjs
import { condo, svc } from '../lab/stack-world.mjs';
import { area, launch, login } from '../lab/ui.mjs';
import { DAY, seedOps } from '../lab/ops-seed.mjs';

const APP = process.env.APP || 'http://127.0.0.1:3017', only = process.env.ONLY?.split(','), local = (h) => new Date(Date.now() + h * 3600e3 - 3 * 3600e3).toISOString().slice(0, 16);
const w = await condo({ name: 'Varredura Lab' }), who = { sind: w.sind, por: w.por, por2: w.por2, mor: w.mor, mor2: w.mor2 };
await w.shelf(); const parcels = { shelf: w._shelf, receive: w.receive };
const { failed } = await seedOps({ act: (k, a, x, d) => w.act(who[k], a, x, d), u: w.u, p: Object.fromEntries(Object.entries(who).map(([k, v]) => [k, v.id])), emails: { mor2: w.mor2.email }, parcels }); if (failed.length) console.log('cenário:', failed.join(' | '));
{ const { data } = await svc.from('tenant_memberships').select('id,user_id').eq('tenant_id', w.T).in('user_id', [w.por.id, w.por2.id]); for (const x of data) await w.sind.rpc('prime_operator_set', { p_tenant: w.T, p_member: x.id, p_enabled: true }); const id = await w.sind.rpc('prime_task', { p_tenant: w.T, p_module: 'remote_operations', p_action: 'create', p_id: crypto.randomUUID(), p_text: 'Conferir interfone', p_urgent: false }); await w.por.rpc('prime_task', { p_tenant: w.T, p_module: 'remote_operations', p_action: 'claim', p_id: id, p_text: '', p_urgent: false }); }
const browser = await launch(), out = [], suspicious = /fora do permitido|Opção inválida|inválid[ao] em|null value|Ação indisponível|violates|column|syntax|undefined|Preencha:|Preencha os campos|obrigatóri[ao] em|Requisição inválida|does not exist|Área desconhecida/i;
const T = 'Teste automático do formulário com texto suficiente';
async function fill(d) {
  for (let pass = 0; pass < 2; pass++) for (const f of await d.locator('input, select, textarea').all()) {
    if (!(await f.isVisible().catch(() => false))) continue; const { tag, type, value, label } = await f.evaluate((e) => ({ tag: e.tagName, type: e.type, value: e.value, label: (e.labels?.[0]?.innerText || '') })); if (type === 'file' || type === 'password') continue;
    if (tag === 'SELECT') { if (!value) { const n = await f.locator('option').count(); if (n > 1) await f.selectOption({ index: 1 }); } continue; } if (type === 'checkbox') { if (pass === 0 && !(await f.isChecked())) await f.check().catch(() => {}); continue; } if (value) continue;
    const l = label.toLowerCase(); await f.fill(type === 'number' ? (/^ano/.test(l) ? DAY(0).slice(0, 4) : /porcent|quórum/.test(l) ? '50' : '1') : type === 'date' ? DAY(/fim|saída|até|valid|prazo|vence/.test(l) ? 9 : 1) : type === 'time' ? (/até|fim|fecha|saída/.test(l) ? '18:00' : '08:00') : type === 'datetime-local' ? local(/fim|até|encerra|prazo|valid|devolver/.test(l) ? 30 : 26) : type === 'tel' ? '11900000011' : type === 'email' ? w.mor2.email : /placa/.test(l) ? 'ABC1D23' : /final do doc/.test(l) ? '4321' : /ramal/.test(l) ? '102' : (await f.getAttribute('placeholder')) === '0,00' ? '10,00' : /competência/.test(l) ? DAY(-31).slice(0, 7) : /ano/.test(l) && l.length < 20 ? DAY(0).slice(0, 4) : /datas sem/.test(l) ? DAY(4) : /lançamentos/.test(l) ? 'R1;receita;Cotas;;10,00' : /^linhas/.test(l) ? 'A;101;X1;2027-01;2027-01-10;99,00' : /contatos/.test(l) ? 'Zelador, 11900000011' : T.slice(0, Number(await f.getAttribute('maxlength')) > 0 ? Number(await f.getAttribute('maxlength')) : 60));
  }
}
for (const [role, user] of [['morador', w.mor], ['porteiro', w.por], ['admin', w.sind]]) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 1000 }, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', acceptDownloads: true }), page = await ctx.newPage(); page.on('pageerror', (e) => out.push(`ERRO  ${role} página: ${e.message}`)); page.on('dialog', (d) => d.accept()); ctx.on('page', (p) => p.close().catch(() => {})); await ctx.addInitScript(() => { window.print = () => {}; }); await login(page, APP, user);
  await page.goto(`${APP}/c/${w.slug}/areas`); await page.locator('main a[href*="areas?a="]').first().waitFor({ timeout: 40000 }); await page.waitForTimeout(500); const keys = await page.locator('main a[href*="areas?a="]').evaluateAll((l) => l.map((a) => new URL(a.href).searchParams.get('a')));
  for (const key of keys) {
    if (only && !only.includes(key)) continue; const seen = new Set(); await area(page, APP, w, key).catch(() => {}); await page.waitForTimeout(250);
    const tabs = await page.locator('main [role="tab"]').count();
    for (let t = 0; t < Math.max(1, tabs); t++) for (let guard = 0; guard < 25; guard++) {
      if (tabs) await page.locator('main [role="tab"]').nth(t).click().catch(() => {}); await page.waitForTimeout(60);
      const buttons = await page.locator('main button:not([role="tab"]):not(.in-open):not([data-insight]):not([data-insight] button)').all(); let next = null, name = ''; for (const b of buttons) { name = (await b.innerText().catch(() => '')).trim(); if (!name || !(await b.isVisible().catch(() => false)) || seen.has(`${t}:${name}`) || /^(Como usar|Atualizar|Buscar trecho|Usar exemplo|Imprimir|Baixar|Aplicar|Mostrar todos|Tentar novamente|Fechar|Entrada social|Garagem)/.test(name)) continue; next = b; break; }
      if (!next) break; seen.add(`${t}:${name}`); await next.click().catch(() => {}); await page.waitForTimeout(150); const d = page.getByRole('dialog'); if (!(await d.count())) { out.push(`—     ${role}/${key}: ${name} (sem diálogo)`); continue; }
      // Título e número que abrem detalhe têm ensaio próprio (e75-painel). Diálogo sem envio (arquivo em etapas, só leitura) é contado à parte; e75-chegadas e e75-rotina o exercitam.
      if (!(await d.locator('button[type="submit"]').count())) { out.push(`etapa  ${role}/${key}: ${name}`); await page.keyboard.press('Escape'); await page.waitForTimeout(80); if (await d.count()) await page.reload(); continue; }
      await fill(d); await d.locator('button[type="submit"]').click().catch(() => {}); await Promise.race([d.waitFor({ state: 'hidden', timeout: 9000 }), d.locator('[role="alert"]').first().waitFor({ timeout: 9000 }), d.getByText('Guarde agora').waitFor({ timeout: 9000 })]).catch(() => {});
      const err = (await d.count()) && !(await d.getByText('Guarde agora').count()) ? (await d.locator('[role="alert"], [role="status"]').allInnerTexts()).join(' ') || 'sem resposta' : ''; out.push(`${err ? (suspicious.test(err) || err === 'sem resposta' ? 'SUSPEITO' : 'regra ') : 'ok    '} ${role}/${key}: ${name}${err ? ' → ' + err.replace(/\s+/g, ' ').slice(0, 160) : ''}`); await page.keyboard.press('Escape'); await page.waitForTimeout(80); if (await d.count()) await page.reload();
    }
  }
  await ctx.close();
}
await browser.close(); console.log(out.join('\n')); const n = (p) => out.filter((x) => x.startsWith(p)).length; console.log(`ok ${n('ok')}, recusa por regra ${n('regra')}, em etapas ou só leitura ${n('etapa')}, suspeitos ${n('SUSPEITO')}, erros ${n('ERRO')}`); process.exit(n('SUSPEITO') + n('ERRO') ? 1 : 0);
