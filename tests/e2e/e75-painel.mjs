// Pop-up de detalhe em cada cartão do síndico. Demonstração local, dados fictícios, sem saída de rede.
//   APP=http://127.0.0.1:3060 [SHOTS=pasta] node tests/e2e/e75-painel.mjs
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from '@playwright/test';

const APP = process.env.APP || 'http://127.0.0.1:3060', { SHOTS } = process.env, ORIGIN = new URL(APP).origin; assert.ok(['127.0.0.1', 'localhost'].includes(new URL(APP).hostname)); if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'msedge' });
const VIEWS = ([[1366, 900, 'light', false], [1366, 900, 'dark', false], [390, 844, 'light', false], [320, 640, 'dark', true]]).filter((v) => !process.env.W || process.env.W === String(v[0]));
try {
  for (const [w, h, theme, calm] of VIEWS) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w < 600, hasTouch: w < 600, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', serviceWorkers: 'block', reducedMotion: calm ? 'reduce' : 'no-preference' });
    await ctx.addInitScript((t) => { try { localStorage.setItem('pp_appearance', JSON.stringify({ mode: t, palette: 'condo', text: 'normal' })); localStorage.setItem('portaria-prime:sindico:theme:v1', t); } catch { /* ok */ } }, theme);
    const page = await ctx.newPage(), errors = [], external = []; page.setDefaultTimeout(30000); page.on('pageerror', (e) => errors.push(e.message));
    await ctx.route('**/*', (r) => { const u = new URL(r.request().url()); if (['data:', 'blob:'].includes(u.protocol) || (u.origin === ORIGIN && (!u.pathname.startsWith('/api/') || u.pathname.startsWith('/api/_lib/')))) return r.continue(); external.push(u.href); return r.abort(); });
    const go = (p) => page.goto(`${APP}/c/demonstracao/${p}`), dlg = page.locator('[role="dialog"][data-look="insight"]'), shot = (n) => SHOTS && page.screenshot({ path: `${SHOTS}/painel-${n}-${w}-${theme}.png` });
    const ready = async () => { await dlg.waitFor(); await page.waitForFunction(() => !document.querySelector('[data-look="insight"] .in-wait')); await page.waitForTimeout(calm ? 60 : 700); };
    // Barras fixas (faixa da demonstração, atalhos do celular) cobrem as bordas: a pessoa rola até o cartão ficar à vista.
    const mid = (l) => l.evaluate((e) => e.scrollIntoView({ block: 'center' }));
    /** Contraste, alvo de toque e rolagem lateral do pop-up aberto. */
    const quality = async (what) => {
      const bad = await dlg.evaluate((d) => {
        const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }, rgb = (s) => s.match(/[\d.]+/g).map(Number), out = [];
        const bg = (e) => { for (let x = e; x; x = x.parentElement) { const s = getComputedStyle(x); if (s.backgroundImage.includes('gradient')) return [24, 89, 190]; const c = rgb(s.backgroundColor); if (c.length < 4 || c[3] > 0.95) return c.slice(0, 3); } return [255, 255, 255]; };
        for (const e of d.querySelectorAll('*')) { const text = [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()); if (!text || !e.getClientRects().length || e.closest('[aria-hidden="true"]')) continue; const a = lum(rgb(getComputedStyle(e).color).slice(0, 3)), b = lum(bg(e)), k = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); if (k < 4.5) out.push(`contraste ${k.toFixed(2)}: ${e.textContent.trim().slice(0, 40)}`); }
        for (const e of d.querySelectorAll('button, a')) if (e.getClientRects().length && e.getBoundingClientRect().height < 43.5) out.push(`alvo ${Math.round(e.getBoundingClientRect().height)}: ${(e.textContent || e.ariaLabel).trim().slice(0, 40)}`);
        if (d.scrollWidth > d.clientWidth + 1) out.push('rolagem lateral no pop-up'); for (const e of d.querySelectorAll('*')) if (e.getBoundingClientRect().right > innerWidth + 1) { out.push('vaza: ' + e.className); break; } return out;
      }); assert.deepEqual(bad, [], `${what} em ${w} ${theme}`);
    };
    await go('painel?perfil=admin&aba=operacao'); const cards = page.locator('[data-insight]'); await cards.first().waitFor(); await page.waitForTimeout(400);
    // Todo cartão de número e toda linha de atenção abrem com o mesmo valor do cartão, uma decisão e a regra do cálculo.
    const names = await cards.evaluateAll((x) => x.map((e) => e.dataset.insight)); for (const need of ['waiting', 'stale', 'occupancy', 'visits', 'denied', 'passes', 'incidents']) assert.ok(names.includes(need), need);
    for (let i = 0; i < names.length; i++) {
      const c = cards.nth(i), value = (await c.locator('.at-kpi-value, .text-3xl, .dk-stat-text strong').first().innerText()).trim(); await mid(c); await c.click(); await ready();
      assert.equal(new URL(page.url()).pathname, '/c/demonstracao/painel', 'abre por cima, sem sair da tela'); const text = await dlg.innerText(); assert.match(text, /Decisão sugerida/); assert.match(text, /Como é calculado:/); if (value) assert.ok((await dlg.locator('.in-value').innerText()).includes(value), `${names[i]}: valor do cartão`);
      await quality(names[i]); if (['stale', 'occupancy'].includes(names[i])) await shot(names[i]);
      await page.keyboard.press('Escape'); await dlg.waitFor({ state: 'detached' }); assert.ok(await c.evaluate((e) => document.activeElement === e), 'foco volta ao cartão');
    }
    for (const row of await page.locator('[data-insight-row]').evaluateAll((x) => x.map((e, i) => i))) { const b = page.locator('[data-insight-row]').nth(row); await mid(b); await b.click(); await ready(); await quality(`linha ${row}`); await dlg.getByRole('button', { name: 'Fechar' }).last().click(); await dlg.waitFor({ state: 'detached' }); }
    // Da causa ao caso: a história da encomenda, com volta ao indicador.
    await mid(page.locator('[data-insight="waiting"]')); await page.locator('[data-insight="waiting"]').click(); await ready(); await dlg.getByRole('button', { name: /^Ver a história da encomenda de/ }).first().click(); await dlg.getByText('História da encomenda').waitFor(); await dlg.getByText('Recebida na portaria').waitFor(); await page.waitForTimeout(400); await quality('história'); await shot('historia');
    await dlg.getByRole('button', { name: 'Voltar ao indicador' }).click(); await dlg.getByText('Decisão sugerida').waitFor();
    // O destino de sempre continua a um toque, com o prazo do cartão; Ctrl+clique segue o endereço.
    await page.keyboard.press('Escape'); await dlg.waitFor({ state: 'detached' }); await page.locator('[data-insight="stale"]').click(); await ready(); await dlg.getByRole('button', { name: 'Abrir a lista completa' }).click(); await page.waitForURL(/relatorios\?status=PENDENTES&antigas=1&horas=72/); await dlg.waitFor({ state: 'detached' }); await page.getByText('Mostrando encomendas aguardando há 72 h ou mais.').waitFor();
    if (w > 600) { await page.goBack(); await page.locator('[data-insight="stale"]').waitFor(); const [tab] = await Promise.all([ctx.waitForEvent('page'), page.locator('[data-insight="stale"]').click({ modifiers: ['ControlOrMeta'] })]); assert.match(tab.url(), /relatorios/); await tab.close(); }
    // Análise do período, Central da portaria e registros das áreas.
    await go('painel?perfil=admin&aba=analise'); await page.locator('[data-insight="a_received"]').waitFor(); for (const k of ['a_received', 'a_delivered', 'a_rate', 'waiting', 'stale', 'a_time', 'a_units', 'a_48h']) { await mid(page.locator(`[data-insight="${k}"]`)); await page.locator(`[data-insight="${k}"]`).click(); await ready(); assert.match(await dlg.innerText(), /Decisão sugerida/); await quality(k); if (k === 'a_received') await shot('analise'); await page.keyboard.press('Escape'); await dlg.waitFor({ state: 'detached' }); }
    await go('central?perfil=admin'); await mid(page.locator('[data-insight="inside"]')); await page.locator('[data-insight="inside"]').click(); await ready(); await quality('central'); await page.keyboard.press('Escape'); await dlg.waitFor({ state: 'detached' });
    await go('areas?a=chaves&perfil=admin'); await page.locator('.dk-item h3 .in-open').first().waitFor(); await mid(page.locator('.dk-item h3 .in-open').first()); await page.locator('.dk-item h3 .in-open').first().click(); await dlg.getByText('Quem fez o quê').waitFor(); await ready(); await quality('registro'); await shot('registro'); const act = dlg.getByRole('region', { name: 'O que você pode fazer' }).getByRole('button'); if (await act.count()) { await act.first().click(); await dlg.waitFor({ state: 'detached' }); await page.getByRole('dialog').waitFor(); await page.keyboard.press('Escape'); }
    // Porteiro e morador: nenhum pop-up novo; os cartões seguem como links.
    await go('central?perfil=porteiro'); await page.getByRole('heading', { name: 'Central da portaria' }).waitFor(); await page.waitForTimeout(500); assert.equal(await page.locator('[data-insight], .in-open').count(), 0); await go('areas?a=chaves&perfil=porteiro'); await page.locator('.dk-item').first().waitFor(); assert.equal(await page.locator('.in-open').count(), 0);
    assert.deepEqual(errors, []); assert.deepEqual(external, []); await ctx.close(); console.log(`PAINEL · OK · ${w}px ${theme}${calm ? ' movimento reduzido' : ''} · ${names.length} cartões da operação, 8 da análise, central, registros e história`);
  }
  console.log('OK e75-painel');
} finally { await browser.close(); }
