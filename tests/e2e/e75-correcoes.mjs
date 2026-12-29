// Entrega 75 · E1 (mesmo atraso em todas as telas), E2 (simulador do WhatsApp nos dois atalhos) e E3 (situação do aviso).
// Só demonstração local, dados fictícios e nenhuma saída de rede.   APP=http://127.0.0.1:3060 [SHOTS=pasta] [SO=E1,E2,E3] node tests/e2e/e75-correcoes.mjs
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { chromium } from '@playwright/test';

const APP = process.env.APP || 'http://127.0.0.1:3060', { SHOTS, SO } = process.env, ORIGIN = new URL(APP).origin;
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(APP).hostname)); if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const run = (k) => !SO || SO.split(',').includes(k), NOW = new Date('2026-12-29T13:00:00Z');     // 10h em São Paulo
const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'msedge' });
const SIZES = [[1366, 900], [390, 844]];
async function open(w, h, { clock = null, theme = 'light' } = {}) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w < 600, hasTouch: w < 600, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', serviceWorkers: 'block', acceptDownloads: true });
  await ctx.addInitScript((t) => { try { localStorage.setItem('pp_appearance', JSON.stringify({ mode: t, palette: 'condo', text: 'normal' })); localStorage.setItem('portaria-prime:sindico:theme:v1', t); } catch { /* ok */ } }, theme);
  const page = await ctx.newPage(), errors = [], external = []; page.setDefaultTimeout(30000); page.on('pageerror', (e) => errors.push(e.message)); page.on('dialog', (d) => d.accept());
  await ctx.route('**/*', (r) => { const u = new URL(r.request().url()); if (['data:', 'blob:'].includes(u.protocol) || (u.origin === ORIGIN && (!u.pathname.startsWith('/api/') || u.pathname.startsWith('/api/_lib/')))) return r.continue(); external.push(u.origin + u.pathname); return r.abort(); });
  if (clock) await page.clock.setFixedTime(clock);
  const go = (path) => page.goto(`${APP}/c/demonstracao/${path}`), shot = (n) => SHOTS && page.screenshot({ path: `${SHOTS}/${n}-${w}-${theme}.png`, fullPage: true });
  const side = async (n) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, `rolagem lateral: ${n} em ${w}`);
  return { ctx, page, errors, external, go, shot, side, done: async () => { assert.deepEqual(errors, []); assert.deepEqual(external, [], 'nada saiu do navegador'); await ctx.close(); } };
}
const SEEN = 'pp-demo-store';
/** Troca as encomendas da demonstração por um conjunto conhecido, com horas exatas de espera. */
async function cargo(s, list) {
  await s.go('painel?perfil=admin'); await s.page.getByRole('heading', { name: 'Visão geral' }).waitFor();
  await s.page.evaluate(async ([key, now, list]) => {
    if (!sessionStorage.getItem(key)) { const { store } = await import('/src/demo/store.ts').catch(() => ({})); store?.save(); }
    const st = JSON.parse(sessionStorage.getItem(key)), base = st.packages.find((p) => p.status === 'ARMAZENADA') || st.packages[0];
    st.packages = list.map(([id, min, o], i) => ({ ...base, id: `00000000-0000-4000-9000-00000000${String(i + 1).padStart(4, '0')}`, ref: id, tracking_code: id, recipient_name: null, unidentified_reason: null, rejected_at: null, resident_release_at: null, notice_at: undefined, picked_up_at: null, picked_up_by_name: null, resolved_at: null, resolution_reason: null, unit_id: st.units[i % 8].id, status: 'ARMAZENADA', received_at: new Date(now - min * 60e3).toISOString(), ...(o || {}) }));
    sessionStorage.setItem(key, JSON.stringify(st));
  }, [SEEN, NOW.getTime(), list]);
}
const codes = async (page) => [...new Set((await page.locator('table.dk-sheet tbody tr').allInnerTexts()).map((t) => t.match(/BR-\w+/)?.[0]).filter(Boolean))].sort();
const read = async (page, name) => { const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name, exact: true }).click()]); return { name: d.suggestedFilename(), body: readFileSync(await d.path()) }; };
const found = (text) => [...new Set(text.match(/BR-\w+/g) || [])].sort();
/** Texto do PDF gerado no navegador: junta os trechos desenhados de cada página. */
function pdfText(buf) {
  let out = ''; const s = buf.toString('latin1');
  for (const m of s.matchAll(/stream\r?\n/g)) { const from = m.index + m[0].length, to = s.indexOf('endstream', from); try { out += inflateSync(buf.subarray(from, to)).toString('latin1'); } catch { /* fluxo sem compressão */ } }
  return (out.match(/<([0-9A-Fa-f]+)>\s*Tj/g) || []).map((x) => Buffer.from(x.match(/<([0-9A-Fa-f]+)>/)[1], 'hex').toString('latin1')).join('\n');
}

try {
  if (run('E1')) for (const [w, h] of SIZES) {
    const s = await open(w, h, { clock: NOW }), { page } = s;
    await cargo(s, [['BR-H61', 61 * 60], ['BR-H7159', 72 * 60 - 1], ['BR-H72', 72 * 60], ['BR-H7201', 72 * 60 + 1], ['BR-RECUSADA', 80 * 60, { rejected_at: '2026-12-29T09:00:00Z', rejection_reason: 'other' }], ['BR-AVISADA', 90 * 60, { notice_at: '2026-12-29T10:00:00Z' }], ['BR-DEVOLVIDA', 91 * 60, { status: 'DEVOLVIDA', resolution_reason: 'Ensaio de devolução', resolved_at: '2026-12-28T10:00:00Z' }]]);
    const want = ['BR-AVISADA', 'BR-H72', 'BR-H7201', 'BR-RECUSADA'];
    await s.go('painel?perfil=admin&aba=operacao'); const card = page.getByRole('link', { name: /Há 72 h ou mais/ }); await card.waitFor(); assert.match(await card.innerText(), /\b4\b/); assert.match(await card.getAttribute('href'), /antigas=1&horas=72/); await s.shot('E1-painel');
    const hero = page.getByRole('region', { name: 'Precisa de atenção' }).locator('li', { hasText: 'Encomendas aguardando há 72 h ou mais' }); assert.match(await hero.innerText(), /^\s*4\b/);
    await card.click(); const pop = page.locator('[role="dialog"][data-look="insight"]'); await pop.waitFor(); assert.match(await pop.innerText(), /\b4\b/); await pop.getByRole('button', { name: 'Abrir a lista completa' }).click(); await pop.waitFor({ state: 'detached' }); await page.getByText('Mostrando encomendas aguardando há 72 h ou mais.').waitFor(); assert.match(page.url(), /&em=2026-12-29T13%3A00/); await page.getByText(/o mesmo instante do painel/).waitFor(); await page.getByText('Mostrando 4 de 4.').waitFor(); assert.deepEqual(await codes(page), want, 'lista = cartão'); await s.side('relatório'); await s.shot('E1-lista');
    await page.getByText(/podem receber aviso manual agora/).waitFor(); assert.match(await page.locator('main').innerText(), /Das 4 deste filtro, 2 podem receber aviso manual agora, 1 ainda espera o próximo horário e 1 foi recusada/);
    const csv = await read(page, 'CSV'); assert.deepEqual(found(csv.body.toString('utf8')), want); assert.match(csv.name, /aguardando-72h\.csv$/);
    const xlsx = await read(page, 'Excel'), sheet = xlsx.body.toString('utf8'); assert.deepEqual(found(sheet), want); assert.match(sheet, /Aguardando há 72 h ou mais em 29\/12\/2026,? 10:00/);
    const pdf = pdfText((await read(page, 'PDF')).body); assert.match(pdf, /Encomendas \(4\)/); assert.match(pdf, /Aguardando h. 72 h ou mais em 29\/12\/2026,? 10:00/);
    await page.getByRole('button', { name: 'Podem receber aviso agora' }).click(); await page.getByText('Mostrando 2 de 2.').waitFor(); assert.deepEqual(await codes(page), ['BR-H72', 'BR-H7201']);
    await page.getByRole('button', { name: 'Esperam o próximo horário' }).click(); await page.getByText('Mostrando 1 de 1.').waitFor(); assert.deepEqual(await codes(page), ['BR-AVISADA']); await page.getByText(/Novo aviso manual a partir de 30\/12 às 07:00/).waitFor();
    // Atalho antigo (sem prazo), prazo de 48 h, pergunta em português, filtro de calendário e lista da portaria.
    await s.go('relatorios?status=PENDENTES&antigas=1&perfil=admin'); await page.getByText('Mostrando 4 de 4.').waitFor(); assert.deepEqual(await codes(page), want, 'link antigo continua valendo 72 h');
    await s.go('relatorios?status=PENDENTES&antigas=1&horas=48&perfil=admin'); await page.getByText('Mostrando encomendas aguardando há 48 h ou mais.').waitFor(); await page.getByText('Mostrando 6 de 6.').waitFor();
    await s.go('relatorios?perfil=admin'); await page.getByLabel('Pergunte ao relatório').fill('paradas há mais de 72 horas'); await page.getByRole('button', { name: 'Buscar', exact: true }).click(); await page.getByText('Mostrando 4 de 4.').waitFor(); assert.deepEqual(await codes(page), want);
    await page.getByRole('button', { name: 'Limpar filtros' }).click(); await page.getByLabel('Recebidas de').fill('2026-12-26'); await page.getByLabel('até').first().fill('2026-12-26'); await page.locator('table.dk-sheet tbody tr', { hasText: 'BR-H61' }).waitFor(); await page.getByText('Mostrando 5 de 5.').waitFor(); assert.deepEqual(await codes(page), ['BR-H61', 'BR-H7159', 'BR-H72', 'BR-H7201', 'BR-RECUSADA'], 'data livre continua inclusiva: a recusada chegou às 2h do mesmo dia');
    await s.go('portaria?perfil=admin'); await page.getByRole('button', { name: 'Há 72 h ou mais (3)', exact: true }).waitFor();      // recusada tem fila própria
    await s.done(); console.log(`E1 · OK · ${w}px · painel, lista, CSV, Excel, PDF, link antigo, 48 h e pergunta com o mesmo conjunto`);
  }

  if (run('E2')) for (const [w, h] of SIZES) {
    const s = await open(w, h), { page } = s, chat = page.getByRole('region', { name: 'Simulador do Portaria Prime IA no WhatsApp' }), quick = (n) => chat.getByRole('group', { name: 'Exemplos rápidos' }).getByRole('button', { name: n }).click(), last = () => chat.locator('.bg-white.rounded-xl').last();
    // Atalho 1: página inicial. A página inicial busca o catálogo de planos; o que interessa começa na demonstração.
    await page.goto(APP); await page.locator('#assistente').getByRole('link', { name: 'Testar o assistente na demonstração' }).click(); await chat.waitFor(); await chat.getByText(/Portaria Prime IA · Jardins Prime/).waitFor(); s.external.length = 0; await s.side('simulador'); await s.shot('E2-simulador');
    assert.equal(await page.getByText(/não existe ou não está disponível/).count(), 0);
    // Uma consulta e uma ação com resumo: cancelar não altera; confirmação ambígua recusada; confirmar uma vez grava uma vez.
    await quick('Listar pendências de hoje'); await chat.getByText(/📋 Pendências de hoje/).last().waitFor(); assert.match(await last().innerText(), /Aguardando retirada: \d+/);
    const pend = async () => { await quick('Cadastros pendentes'); await chat.getByText(/Cadastros pendentes/).last().waitFor(); await page.waitForTimeout(150); return Number((await last().innerText()).match(/\((\d+)\)/)?.[1] || 0); };
    const n0 = await pend(); assert.ok(n0 >= 1); await last().getByRole('button').first().click(); await chat.getByText(/Confira antes de confirmar/).last().waitFor(); await last().getByRole('button', { name: '❌ Cancelar' }).click(); await chat.getByText(/Nada foi alterado/).last().waitFor(); assert.equal(await pend(), n0, 'cancelar não altera');
    await last().getByRole('button').first().click(); await chat.getByText(/Confira antes de confirmar/).last().waitFor(); const text = await last().innerText(), code = text.match(/CONFIRMAR ([0-9A-F]{4})/)[1];
    for (const vague of ['1', 'sim', 'ok']) { await chat.getByLabel('Mensagem').fill(vague); await chat.getByRole('button', { name: 'Enviar', exact: true }).click(); await page.waitForTimeout(200); assert.equal(await chat.getByText(/Cadastro aprovado/).count(), 0, `"${vague}" não confirma`); }
    await chat.getByLabel('Mensagem').fill(`confirmar ${code}`); await chat.getByRole('button', { name: 'Enviar', exact: true }).click(); await page.waitForTimeout(300);
    if (!(await chat.getByText(/Cadastro aprovado/).count())) { await pend(); await last().getByRole('button').first().click(); await chat.getByText(/Confira antes de confirmar/).last().waitFor(); const c2 = (await last().innerText()).match(/CONFIRMAR ([0-9A-F]{4})/)[1]; await chat.getByLabel('Mensagem').fill(`confirmar ${c2}`); await chat.getByRole('button', { name: 'Enviar', exact: true }).click(); await chat.getByText(/Cadastro aprovado/).last().waitFor(); }
    assert.equal(await chat.getByText(/Cadastro aprovado/).count(), 1, 'uma confirmação, uma gravação'); assert.equal(await pend(), n0 - 1);
    // Níveis preservados.
    await quick('Foto de etiqueta'); await chat.getByText(/exigem o nível Avançado/).last().waitFor(); await chat.getByLabel('Nível').selectOption('basic'); await quick('Cadastros pendentes'); await page.waitForTimeout(200); assert.doesNotMatch(await last().innerText(), /Toque para aprovar/);
    // Atalho 2: faixa da demonstração, a partir de cada perfil; voltar, recarregar, link antigo, restaurar; contratar é outro caminho.
    for (const p of ['painel?perfil=admin', 'portaria?perfil=porteiro', 'inicio?perfil=morador', 'totem-equipe?perfil=totem']) {
      await s.go(p); await page.getByRole('region', { name: 'Demonstração' }).getByRole('link', { name: 'Testar IA no WhatsApp' }).click(); await chat.waitFor(); await page.goBack(); await page.waitForURL(new RegExp(p.split('?')[0])); await page.goForward(); await chat.waitFor(); }
    await page.reload(); await chat.waitFor(); await s.go('configuracoes?perfil=admin&m=assistente'); await chat.waitFor(); await page.getByRole('button', { name: 'Restaurar' }).click(); await chat.waitFor(); assert.equal(await pend(), n0, 'restaurar volta aos dados de exemplo');
    assert.equal(await page.getByRole('link', { name: 'Contratar', exact: true }).getAttribute('href'), '/planos'); await page.getByText(/Dados fictícios\. No WhatsApp real/).waitFor();
    await s.done(); console.log(`E2 · OK · ${w}px · dois atalhos, quatro perfis, consulta, cancelar, confirmar uma vez, níveis, voltar, recarregar e restaurar`);
  }

  if (run('E3')) for (const [w, h] of SIZES) {
    const s = await open(w, h, { clock: NOW }), { page } = s;
    // Consulta de elegibilidade falha, expira ou volta sem a linha: só o reenvio fica bloqueado e a tela oferece conferir de novo.
    await cargo(s, [['BR-X1', 80 * 60], ['BR-X2', 81 * 60]]); await s.go('portaria?perfil=admin'); const row = page.locator('li', { hasText: 'BR-X1' }).first(), send = row.getByRole('button', { name: /^Enviar aviso a / }); await send.waitFor(); await page.waitForFunction(() => ![...document.querySelectorAll('button')].some((b) => /^Enviar aviso a/.test(b.getAttribute('aria-label') || '') && b.disabled));
    const mode = (m) => page.evaluate(async (m) => { const mod = await import('/src/demo/rpc.ts'); globalThis.__real ??= mod.HANDLERS.package_notice_state; mod.HANDLERS.package_notice_state = m === 'ok' ? globalThis.__real : m === 'vazio' ? () => [] : () => { throw new Error('Falha simulada'); }; globalThis.__send ??= mod.HANDLERS.package_notice_send; globalThis.__n ??= 0; mod.HANDLERS.package_notice_send = (a) => { globalThis.__n++; return globalThis.__send(a); }; document.dispatchEvent(new Event('visibilitychange')); }, m);
    for (const m of ['falha', 'vazio']) { await mode(m); await row.getByText('Situação do aviso não conferida.').first().waitFor(); assert.ok(await send.isDisabled(), m); assert.ok(await row.getByRole('button', { name: /^Entregar encomenda/ }).isEnabled(), 'entregar segue normal'); await row.getByRole('button', { name: 'Conferir de novo' }).click(); assert.ok(await send.isDisabled()); if (m === 'falha') await s.shot('E3-desconhecido'); await mode('ok'); await row.getByRole('button', { name: 'Conferir de novo' }).click().catch(() => {}); await page.waitForFunction(() => !document.body.innerText.includes('Situação do aviso não conferida')); assert.ok(await send.isEnabled()); }
    // Diálogo já aberto: a situação passa a desconhecida e o envio trava; dois cliques, uma rodada.
    await send.click(); const dlg = page.getByRole('dialog', { name: 'Enviar aviso ao morador' }), go = dlg.getByRole('button', { name: 'Enviar aviso' }); await mode('vazio'); await dlg.getByText('Situação do aviso não conferida.').waitFor(); assert.ok(await go.isDisabled(), 'diálogo aberto também trava'); await mode('ok'); await dlg.getByRole('button', { name: 'Conferir de novo' }).click().catch(() => {}); await page.waitForFunction(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((x) => x.textContent.trim() === 'Enviar aviso'); return b && !b.disabled; });
    await go.dblclick(); await page.getByText(/^Aviso na fila de envio/).waitFor(); assert.equal(await page.evaluate(() => globalThis.__n), 1, 'dois cliques, uma decisão'); assert.ok(await send.isDisabled()); await s.side('portaria');
    await s.done(); console.log(`E3 · OK · ${w}px · falha e resposta vazia bloqueiam só o reenvio, nova consulta libera, dois cliques geram uma rodada`);
  }
  console.log('OK e75-correcoes');
} finally { await browser.close(); }
