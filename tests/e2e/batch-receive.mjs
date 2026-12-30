// Recebimento em lote (/demonstracao, sem rede): 6 etiquetas de uma vez; as que conferem são registradas sozinhas,
// as outras vão para o relatório de pendências; uma é resolvida escolhendo a unidade. Celular 390x844.
// Uso: APP=http://127.0.0.1:3017 node tests/e2e/batch-receive.mjs
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const APP = process.env.APP || 'http://127.0.0.1:3017';
const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'msedge' });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const external = [];
await ctx.route('**/*', (r) => { const u = new URL(r.request().url()); if (['blob:', 'data:'].includes(u.protocol)) return r.continue(); if (u.origin !== new URL(APP).origin || (/^\/api(\/|$)/.test(u.pathname) && !u.pathname.startsWith('/api/_lib/'))) { external.push(u.href); return r.abort(); } return r.continue(); });

const kpi = async () => {
  await page.goto(`${APP}/c/demonstracao/painel?perfil=admin`);
  const card = page.locator('[data-insight="waiting"]', { hasText: 'Aguardando retirada agora' });
  await card.waitFor({ timeout: 45000 });
  return Number((await card.locator('p').nth(1).innerText()).replace(/\D/g, ''));
};
const before = await kpi();

const area = process.env.TOTEM === '1' ? 'totem-equipe' : 'portaria';
await page.goto(`${APP}/c/demonstracao/${area}?perfil=porteiro`);
await page.getByRole('button', { name: 'Receber várias de uma vez (fotos)' }).click();
const dlg = page.getByRole('dialog', { name: 'Receber várias encomendas' });
await dlg.waitFor();
// Porteiro logado já vem preenchido; entregador por toque nos recentes.
assert.ok((await dlg.getByLabel('Recebido por (porteiro)').inputValue()).length >= 2, 'porteiro logado preenchido');
assert.ok(await page.getByRole('button', { name: 'Concluir lote (0)' }).isDisabled(), 'sem fotos não conclui');
// Sem entregador, nem começa a fotografar (o entregador vai no comprovante).
await dlg.getByRole('button', { name: 'Usar 6 etiquetas de exemplo' }).click();
await page.getByText('Informe o nome do entregador antes de fotografar.').waitFor();
await dlg.getByLabel('Entregador (obrigatório)').fill('Marcos - Correios');
await dlg.getByRole('button', { name: 'Usar 6 etiquetas de exemplo' }).click();
const thumbs = dlg.getByRole('list', { name: 'Etiquetas do lote' }).getByRole('listitem');
await thumbs.nth(5).waitFor();
await dlg.getByText('Enviada', { exact: true }).nth(5).waitFor({ timeout: 30000 });
assert.equal(await thumbs.count(), 6);
const box = await page.getByRole('button', { name: 'Concluir lote (6)' }).boundingBox();
assert.ok(box && box.y + box.height <= 844, 'concluir visível');
await page.getByRole('button', { name: 'Concluir lote (6)' }).click();

// Relatório do entregador aparece na hora; a leitura segue em segundo plano.
const rep = dlg.getByRole('region', { name: 'Comprovante do entregador' }).or(dlg.locator('section[aria-label="Comprovante do entregador"]')).first();
await rep.waitFor({ timeout: 5000 });
assert.match(await rep.innerText(), /Marcos - Correios[\s\S]*6 fotos/);
const stat = (label) => dlg.getByText(label, { exact: true }).locator('xpath=following-sibling::p');
await page.waitForFunction(() => /Registradas/.test(document.body.innerText) && !/Lendo as etiquetas/.test(document.body.innerText), null, { timeout: 30000 });
const ok = Number((await stat('Registradas').innerText()).replace(/\D/g, ''));
const pend = Number((await stat('Precisam de você').innerText()).replace(/\D/g, ''));
assert.equal(ok + pend, 6, `todas processadas (${ok} + ${pend})`);
assert.ok(ok >= 3 && pend >= 1, `deve haver registradas e pendências (${ok}/${pend})`);

// Resolver uma pendência: escolhe a unidade e um morador por toque.
await dlg.getByRole('button', { name: 'Resolver' }).first().click();
const fix = page.getByRole('dialog', { name: 'Resolver pendência' });
await fix.getByPlaceholder('Buscar unidade').fill('B 102');
await fix.getByRole('listbox', { name: 'Unidades encontradas' }).getByRole('option').first().click();
await fix.getByRole('group', { name: 'Moradores da unidade' }).getByRole('button').first().click();
const recipient = await fix.getByLabel('Destinatário').inputValue();
const route = page.url();
const openPhoto = fix.getByRole('button', { name: 'Ampliar: Foto da etiqueta do lote' });
await openPhoto.click({ timeout: 4000 });
const photo = page.getByRole('dialog', { name: 'Foto da etiqueta do lote' });
const img = photo.getByRole('img', { name: 'Foto da etiqueta do lote' });
await img.waitFor();
assert.ok(await img.evaluate(i => i.complete && i.naturalWidth > 0));
const initial = (await img.boundingBox()).width;
for (let i = 0; i < 3; i++) await photo.getByRole('button', { name: 'Aumentar zoom' }).click();
assert.ok((await img.boundingBox()).width >= initial * 3.9);
assert.ok(await photo.getByRole('button', { name: 'Aumentar zoom' }).isDisabled());
const viewport = photo.getByRole('region', { name: 'Área de zoom da etiqueta' });
assert.ok(await viewport.evaluate(el => { el.scrollTo(100,100); return el.scrollLeft > 0 && el.scrollTop > 0; }));
await photo.getByRole('button', { name: 'Diminuir zoom' }).click();
await photo.getByRole('button', { name: 'Ajustar à tela' }).click();
assert.ok(await photo.getByRole('button', { name: 'Diminuir zoom' }).isDisabled());
if (area === 'totem-equipe') await photo.getByRole('button', { name: 'Voltar à conferência' }).click(); else await page.keyboard.press('Escape');
await photo.waitFor({state:'detached'});
assert.equal(ctx.pages().length, 1); assert.equal(page.url(), route);
assert.equal(await fix.getByLabel('Destinatário').inputValue(), recipient);
await fix.getByRole('button', { name: 'Registrar' }).click();
await fix.waitFor({ state: 'detached', timeout: 10000 });
assert.equal(Number((await stat('Registradas').innerText()).replace(/\D/g, '')), ok + 1);
await page.getByRole('button', { name: /^Fechar/ }).last().click();

// Painel do síndico: aguardando retirada subiu exatamente o número registrado.
assert.equal(await kpi(), before + ok + 1);
assert.deepEqual(errors, [], 'sem erros de página');
assert.deepEqual(external, [], 'sem requisições externas ou /api');
console.log(`OK batch-receive (${ok} automáticas, ${pend} pendências, 1 resolvida)`);
await browser.close();
