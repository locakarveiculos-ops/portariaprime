// Telas da entrega 51 na demonstração local: três perfis, quatro larguras, tema claro e escuro, teclado e rolagem.
// Uso: APP=http://127.0.0.1:3051 [SHOTS=pasta] node tests/e2e/ops-areas.mjs
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const APP = process.env.APP || 'http://127.0.0.1:3051', ORIGIN = new URL(APP).origin, SHOTS = process.env.SHOTS;
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:|$)/.test(APP)) throw new Error('Só destino local.');
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
// Item do mapa de cada área: a evidência de tela fica rastreável por ID.
export const ITEMS = {
  // Entrega 75
  'recibo-lote': 'A1', 'estou-chegando': 'A2', 'etiqueta-conferida': 'A3', 'pre-aviso': 'A4', 'resumo-turno': 'A5', 'meu-dia': 'A6', 'previsao-lotacao': 'S1', 'guia-chegada': 'S2', 'reunioes': 'S3', 'eventos': 'S4', 'calendario-temporada': 'S5', 'fila-docas': 'S6', 'ajuda-humana': 'S7', 'credencial-tarefa': 'S8', 'simulador-regras': 'X1', 'regimento': 'X2', 'laudo-instalacao': 'X3', 'painel-continuidade': 'X4', 'desvio-consumo': 'X5', 'resultado': 'X6',
  setores: 'PP-03 PP-31 PP-33', importacao: 'PP-02', implantacao: 'PP-06', ocupantes: 'PP-04', entradas: 'PP-12 PP-13', 'autorizar-visitas': 'PP-12 PP-13', plantao: 'PP-14', ocorrencias: 'PP-15', 'meus-pedidos': 'PP-15', contestacoes: 'PP-08', balcao: 'PP-07', 'avisos-falhos': 'PP-10', inventario: 'PP-11',
  chaves: 'PP-16', rondas: 'PP-17', 'sem-porteiro': 'PP-27', agenda: 'PP-30 PP-35 PP-37', garagem: 'PP-28 PP-29', empresas: 'PP-32', temporada: 'PP-34', mapa: 'PP-20 PP-21', passagens: 'PP-23 PP-24', 'interfone-contingencia': 'PP-25', 'teste-interfone': 'PP-25', 'central-atendimento': 'PP-26',
  documentos: 'PP-36', manutencao: 'PP-38', financeiro: 'PP-39 PP-40', assembleias: 'PP-41', convivencia: 'PP-42', alertas: 'PP-46', contingencia: 'PP-43', saude: 'PP-46', privacidade: 'PP-45', integracoes: 'PP-48', biometria: 'PP-50', indicadores: 'PP-49',
};
const PROFILE = { sindico: 'admin', porteiro: 'porteiro', morador: 'morador' }, results = [], errors = [];
const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'msedge' });
const check = (c, m) => { if (!c) throw new Error(m); };
const only = process.env.ONLY?.split(',');

for (const [perfil] of Object.entries(PROFILE)) for (const [theme, widths] of [['light', [360, 390, 820, 1366]], ['dark', [390, 1366]]]) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, colorScheme: theme, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', serviceWorkers: 'block' });
  await ctx.route('**/*', (r) => (new URL(r.request().url()).origin === ORIGIN || r.request().url().startsWith('blob:') || r.request().url().startsWith('data:') ? r.continue() : (errors.push('rede externa: ' + r.request().url()), r.abort())));
  await ctx.addInitScript((t) => { try { localStorage.setItem('pp_appearance', JSON.stringify({ mode: t })); } catch { /* ok */ } }, theme);
  const page = await ctx.newPage(); let where = '';
  page.on('pageerror', (e) => errors.push(`${where}: ${e.message}`)); page.on('console', (m) => { if (m.type() === 'error') errors.push(`${where}: ${m.text().slice(0, 200)}`); });
  await page.goto(`${APP}/c/demonstracao/areas?perfil=${perfil}`); await page.getByRole('heading', { name: perfil === 'morador' ? 'Serviços' : 'Todas as áreas' }).first().waitFor({ timeout: 60000 });
  await page.waitForTimeout(400);
  const keys = await page.locator('main a[href*="areas?a="]').evaluateAll((l) => l.map((a) => new URL(a.href).searchParams.get('a')));
  check(keys.length > 5, `${perfil}: poucas áreas (${keys.length})`);
  for (const key of keys) {
    if (only && !only.includes(key)) continue;
    where = `${perfil}/${key}/${theme}`; const id = ITEMS[key];
    try {
      check(id, 'área sem item do mapa');
      for (const width of widths) {
        await page.setViewportSize({ width, height: width < 800 ? 780 : 900 });
        if (width === widths[0]) await page.goto(`${APP}/c/demonstracao/areas?a=${key}&perfil=${perfil}`);
        await page.locator('main').getByText(perfil === 'morador' ? 'Serviços' : 'Todas as áreas').first().waitFor({ timeout: 30000 }); await page.waitForTimeout(width === widths[0] ? 450 : 120);
        await page.waitForFunction(() => !document.querySelector('main .animate-spin'), null, { timeout: 15000 }).catch(() => {}); check(!(await page.locator('main [role="status"]:has-text("Carregando"), main .animate-spin').filter({ visible: true }).count()), 'carregando sem fim');
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); check(over <= 1, `${width}px: rolagem horizontal de ${over}px`);
        // Conteúdo recolhido que busca ao abrir: abre e precisa terminar.
        const fold = page.locator('main summary', { hasText: 'Ver gráfico do consumo' }).first(); if (width === widths[0] && await fold.count()) { await fold.click(); await page.locator('main details[open] svg, main details[open] [role="img"]').first().waitFor({ timeout: 10000 }); }
        // Abas: cada seção abre sem erro nem rolagem lateral.
        const tabs = page.locator('main [role="tab"]'), n = await tabs.count();
        for (let i = 1; i < n; i++) { await tabs.nth(i).click(); await page.waitForTimeout(60); const o = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); check(o <= 1, `${width}px aba ${i}: rolagem de ${o}px`); }
        if (n) await tabs.first().click();
        if (SHOTS && [390, 1366].includes(width)) await page.screenshot({ path: `${SHOTS}/${perfil}-${key}-${theme}-${width}.png`, fullPage: true });
      }
      if (theme === 'light') {
        // Ajuda, exemplo e treinamento por teclado: abre com Enter, fecha com Esc e devolve o foco.
        const help = page.getByRole('button', { name: 'Como usar' }).first(); await help.focus(); await page.keyboard.press('Enter'); const dlg = page.getByRole('dialog'); await dlg.waitFor(); for (const h of ['Passo a passo', 'Exemplo', 'Treinamento']) check(await dlg.getByRole('heading', { name: h }).count(), `ajuda sem ${h}`); await page.keyboard.press('Escape'); await dlg.waitFor({ state: 'hidden' });
        // Todo campo do painel tem nome acessível.
        const bad = await page.evaluate(() => [...document.querySelectorAll('main input, main select, main textarea, main button')].filter((e) => e.offsetParent && !(e.labels?.length || e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || e.textContent.trim() || e.title)).length); check(!bad, `${bad} controle(s) sem nome`);
      }
      results.push(`ok   ${id} · ${where}`);
    } catch (e) { results.push(`FAIL ${id} · ${where}: ${e.message.split('\n')[0]}`); if (SHOTS) await page.screenshot({ path: `${SHOTS}/FALHA-${perfil}-${key}-${theme}.png` }).catch(() => {}); await page.keyboard.press('Escape').catch(() => {}); }
  }
  await ctx.close();
}
await browser.close();
const fail = results.filter((r) => r.startsWith('FAIL'));
console.log(results.join('\n')); if (errors.length) console.log('Erros de página:\n' + [...new Set(errors)].slice(0, 40).join('\n'));
console.log(`${results.length - fail.length}/${results.length} telas; erros de console/rede: ${errors.length}`);
process.exit(fail.length || errors.length ? 1 : 0);
