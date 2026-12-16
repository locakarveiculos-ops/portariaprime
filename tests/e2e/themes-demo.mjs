// Temas e layout premium na demonstração (dados fictícios): síndico e morador, 1440 e 390, claro e escuro.
// Abre "Aparência", escolhe Escuro + Oceano e Texto maior, confere variáveis aplicadas, persistência,
// 44 px nos controles novos e nenhuma rolagem horizontal.
//   node tests/static-gzip-server.mjs dist 3017 &  APP=http://127.0.0.1:3017 node tests/e2e/themes-demo.mjs
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const APP = process.env.APP || 'http://127.0.0.1:3017';
const browser = await chromium.launch({ channel: 'msedge' });
try {
  for (const [perfil, path] of [['admin', 'painel'], ['morador', 'inicio']]) {
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      const mobile = w < 500;
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
      const page = await ctx.newPage(); page.setDefaultTimeout(20000);
      const errors = []; page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(`${APP}/c/demonstracao/${path}?perfil=${perfil}`);
      const btn = page.getByRole('button', { name: 'Aparência: tema e cores' }).first();
      await btn.waitFor();
      await page.screenshot({ path: `tests/evidence/tema-${perfil}-${w}-claro.png` });
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
      await btn.click();
      const dlg = page.getByRole('dialog', { name: 'Aparência' });
      await dlg.getByRole('radio', { name: /Escuro/ }).click();
      await dlg.getByRole('radio', { name: 'Oceano' }).click();
      await dlg.getByRole('radio', { name: /Maior/ }).click();
      const small = await dlg.locator('button').evaluateAll((els) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.height < 44 || r.width < 44; }).map((e) => e.textContent?.trim() || e.getAttribute('aria-label')));
      assert.deepEqual(small, [], `alvos < 44px (${perfil} ${w})`);
      await dlg.getByRole('button', { name: 'Fechar' }).click();
      const st = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, text: document.documentElement.dataset.text,
        bg: getComputedStyle(document.documentElement).getPropertyValue('--c-bg').trim(), fs: getComputedStyle(document.documentElement).fontSize,
        saved: localStorage.getItem('pp_appearance') }));
      assert.deepEqual([st.theme, st.text, st.bg, st.fs], ['dark', 'large', '#06141D', '18px']);
      assert.deepEqual(JSON.parse(st.saved), { mode: 'dark', palette: 'oceano', text: 'large' });
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(over <= 0, `rolagem horizontal ${over}px (${perfil} ${w}, escuro + texto maior)`);
      await page.screenshot({ path: `tests/evidence/tema-${perfil}-${w}-escuro.png` });
      await page.reload();
      await btn.waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark', 'preferência persiste');
      assert.deepEqual(errors, []);
      await ctx.close();
      console.log(`ok ${perfil} ${w}px`);
    }
  }
  console.log('OK: temas (claro/escuro/paleta/texto maior) no painel do síndico e do morador, 1440 e 390, sem rolagem horizontal.');
} finally { await browser.close(); }
