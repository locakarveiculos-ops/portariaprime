// Ações de tela sobre o kit das áreas: tudo por rótulo e papel acessível, como faria o teclado ou o leitor de tela.
import { chromium } from '@playwright/test';
import { PASS } from './stack-world.mjs';

export const launch = () => chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'msedge' });
export async function login(page, app, who, next = '/app') {
  await page.goto(`${app}/entrar?next=${encodeURIComponent(next)}`); await page.getByLabel('E-mail').fill(who.email); await page.getByLabel('Senha', { exact: true }).fill(PASS); await page.getByRole('button', { name: 'Entrar', exact: true }).click(); await page.waitForURL((u) => !u.pathname.startsWith('/entrar'), { timeout: 40000 });
}
export async function area(page, app, w, key, title) { await page.goto(`${app}/c/${w.slug}/areas?a=${key}`); if (title) await page.getByRole('heading', { name: title }).first().waitFor({ timeout: 40000 }); await page.getByRole('button', { name: 'Como usar' }).waitFor({ timeout: 40000 }); }
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Preenche o diálogo aberto e confirma. values: { 'Rótulo': texto | true | [opções] }. */
export async function submit(page, values = {}, button) {
  const d = page.getByRole('dialog'); await d.waitFor();
  for (const [label, v] of Object.entries(values)) {
    if (Array.isArray(v)) { const g = d.getByRole('group').filter({ has: page.locator('label') }); for (const x of v) await g.getByText(x, { exact: true }).first().click(); continue; }
    const f = d.getByLabel(new RegExp(`^${esc(label)}( \\(opcional\\))?`)).first();
    if (v === true || v === false) { await f.setChecked(v); continue; }
    const tag = await f.evaluate((e) => e.tagName); if (tag === 'SELECT') await f.selectOption(typeof v === 'number' ? { index: v } : { label: v }).catch(() => f.selectOption(v)); else await f.fill(String(v));
  }
  await d.getByRole('button', button ? { name: button, exact: true } : { name: /./ }).last().waitFor(); const b = button ? d.getByRole('button', { name: button, exact: true }) : d.locator('button[type="submit"]'); await b.click();
  await Promise.race([d.waitFor({ state: 'hidden', timeout: 20000 }), d.getByText('Guarde agora').waitFor({ timeout: 20000 }), d.locator('[role="alert"], [role="status"]').first().waitFor({ timeout: 20000 }).then(async () => { if (await d.isVisible() && !(await d.getByText('Guarde agora').count())) throw new Error('Formulário recusado: ' + (await d.locator('[role="alert"], [role="status"]').first().innerText())); })]);
}
/** Sai do diálogo como a pessoa: com campos preenchidos, o primeiro Esc avisa e o segundo descarta. */
export async function discard(page) {
  const d = page.getByRole('dialog'); await page.keyboard.press('Escape'); if (!(await d.count())) return;
  await page.getByText('Pressione Esc de novo para descartar').first().waitFor({ timeout: 5000 }); await page.keyboard.press('Escape'); await d.waitFor({ state: 'hidden', timeout: 5000 });
}
/** Abre a ação do cartão que contém o texto (ou a ação da página) e envia o formulário. */
export async function act(page, name, values, { card, button } = {}) {
  const root = card ? page.locator('main li').filter({ hasText: card }).first() : page.locator('main'); await root.getByRole('button', { name, exact: true }).first().click(); await submit(page, values, button ?? (typeof name === 'string' ? name : undefined));
}
export const tab = (page, name) => page.getByRole('tab', { name, exact: true }).click();
export const see = (page, text, o = {}) => page.locator('main').getByText(text, o).first().waitFor({ timeout: 20000 });
export async function noOverflow(page) { return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); }
