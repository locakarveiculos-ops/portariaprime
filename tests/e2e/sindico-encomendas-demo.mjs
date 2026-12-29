// Síndico nas encomendas (demonstração, sem servidor): corrigir transportadora, avisar a parada há mais de 72 h, reabrir exceção.
//   vite build --outDir /tmp/x && node tests/static-gzip-server.mjs /tmp/x 3071 &  APP=http://127.0.0.1:3071 node tests/e2e/sindico-encomendas-demo.mjs
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const APP = process.env.APP || 'http://127.0.0.1:3071', SHOTS = process.env.SHOTS;
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(APP).hostname));
const browser = await chromium.launch({ channel: 'msedge' });
try {
  for (const [w, h] of [[1366, 900], [360, 780]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', serviceWorkers: 'block' }), page = await ctx.newPage(), errors = []; page.setDefaultTimeout(15000);
    page.on('pageerror', (e) => errors.push(e.message)); await ctx.route('**/*', (r) => (new URL(r.request().url()).origin === new URL(APP).origin && !/\/api\//.test(r.request().url()) ? r.continue() : r.abort()));
    const go = (path, perfil) => page.goto(`${APP}/c/demonstracao/${path}${path.includes('?') ? '&' : '?'}perfil=${perfil}`), dlg = (name) => page.getByRole('dialog', { name }), shot = (n) => SHOTS && page.screenshot({ path: `${SHOTS}/${n}-${w}.png`, fullPage: true });
    const layout = async (label) => { assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, `rolagem horizontal: ${label} em ${w}`);
      const small = await page.locator('[role=dialog] button, [role=dialog] select, [role=dialog] input').evaluateAll((x) => x.filter((e) => e.offsetParent && e.getBoundingClientRect().height < 43.5).map((e) => e.textContent)); assert.deepEqual(small, [], label); };

    // Aviso das 72 horas.
    await go('portaria', 'admin'); const late = page.getByRole('button', { name: /^Há 72 h ou mais \(\d+\)$/ }); await late.click(); assert.equal(await late.getAttribute('aria-pressed'), 'true');
    const row = page.locator('li', { hasText: 'Aguardando há' }).first(); await row.waitFor(); await layout('lista'); await shot('lista-72h'); const n = await page.getByText(/^Aguardando há \d+ dias$/).count(); assert.equal(Number((await late.innerText()).match(/\d+(?=\)$)/)[0]), n);
    await row.getByRole('button', { name: /^Enviar aviso a / }).click(); await dlg('Enviar aviso ao morador').getByText(/WhatsApp, e-mail, notificação push e aplicativo/).waitFor(); await layout('aviso'); await shot('aviso');
    await dlg('Enviar aviso ao morador').getByRole('button', { name: 'Enviar aviso' }).click(); await page.getByText(/^Aviso na fila de envio: .*WhatsApp, .*e-mail.*push.*Já aparece no aplicativo/).waitFor();
    assert.ok(await row.getByRole('button', { name: /^Enviar aviso a / }).isDisabled(), 'um por dia'); await row.getByText(/Último lembrete: \d\d\/\d\d às \d\d:\d\d\. Novo aviso manual a partir de \d\d\/\d\d às \d\d:\d\d\./).waitFor(); await layout('avisada'); await shot('avisada');

    // Transportadora errada, sem senha.
    await row.getByRole('button', { name: /^Mais ações/ }).click(); await page.getByRole('button', { name: 'Editar encomenda' }).click(); const edit = dlg('Corrigir registro'), select = edit.getByLabel('Transportadora', { exact: true }); await select.waitFor();
    assert.ok(await edit.getByRole('button', { name: 'Revisar correção' }).isDisabled()); const old = await select.inputValue(); await select.selectOption('Outra'); await edit.getByLabel('Nome da transportadora').fill('Transportadora Teste'); assert.match(await edit.getByLabel('Motivo da correção (obrigatório)').inputValue(), /registro da portaria: transportadora/);
    await layout('edição'); await shot('editar'); await edit.getByRole('button', { name: 'Revisar correção' }).click(); await edit.getByText('Transportadora Teste').waitFor(); await edit.getByText('Sem novo aviso aos moradores.').waitFor(); await edit.getByRole('button', { name: 'Confirmar correção' }).click(); await page.getByText('Registro corrigido.', { exact: true }).waitFor();
    await page.locator('li', { hasText: 'Transportadora Teste' }).first().waitFor(); assert.notEqual(old, 'Transportadora Teste');

    // Exceção por engano: registra, busca no histórico e reabre.
    await page.locator('li', { hasText: 'Transportadora Teste' }).first().getByRole('button', { name: /^Mais ações/ }).click(); await page.getByRole('button', { name: /^Registrar exceção/ }).click(); await dlg('Registrar exceção').getByLabel('Motivo').fill('Marcada por engano na portaria'); await dlg('Registrar exceção').getByRole('button', { name: 'Registrar' }).click(); await page.getByText('Exceção registrada.').waitFor();
    await page.getByRole('tab', { name: 'Histórico' }).click(); await page.getByLabel('Histórico completo').fill('Transportadora Teste'); await page.getByRole('button', { name: 'Buscar' }).click(); await page.locator('li', { hasText: 'Transportadora Teste' }).getByRole('button', { name: 'Reabrir' }).click();
    await dlg('Reabrir encomenda').getByLabel('Motivo').fill('A encomenda continua na portaria'); await layout('reabrir'); await dlg('Reabrir encomenda').getByRole('button', { name: 'Reabrir' }).click(); await page.getByText(/^Encomenda reaberta/).waitFor();

    // Relatório das paradas tem as mesmas ações; porteiro não tem nenhuma.
    await go('relatorios?antigas=1', 'admin'); await page.locator('tr', { hasText: 'Transportadora Teste' }).getByRole('button', { name: 'Editar' }).click(); await dlg('Corrigir registro').waitFor(); await page.keyboard.press('Escape'); await page.locator('tr', { hasText: 'Aguardando há' }).first().getByText(/Novo aviso manual a partir de/).waitFor(); assert.ok(await page.locator('tr', { hasText: 'Aguardando há' }).first().getByRole('button', { name: /^Enviar aviso a / }).isDisabled()); await shot('relatorio');
    await go('portaria', 'porteiro'); await page.getByRole('button', { name: /^Mais ações/ }).first().click(); await page.getByRole('button', { name: /^Registrar exceção/ }).waitFor(); assert.equal(await page.getByRole('button', { name: /Editar encomenda|Enviar aviso/ }).count(), 0); assert.equal(await page.getByText(/^Aguardando há/).count(), 0);
    assert.deepEqual(errors, []); await ctx.close(); console.log(`ok ${w}px`);
  }
  console.log('OK sindico-encomendas-demo');
} finally { await browser.close(); }
