// V3 Portaria + Visitantes na /demonstracao (sem rede, dados fictícios): Central ao vivo (turno, busca "/", saída),
// passagem de plantão, entrada com placa e canal, convite recorrente, bloqueio (síndico) e veículos do morador.
// Celular, tablet e desktop, sem rolagem horizontal. Uso: APP=http://127.0.0.1:3021 node tests/e2e/portaria-v3-demo.mjs
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { openFromMenu } from './fixtures/menu.mjs';

const APP = process.env.APP || 'http://127.0.0.1:3017';
const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'msedge' });
const VIEWS = [['celular', { width: 390, height: 844 }], ['tablet', { width: 820, height: 1180 }], ['desktop', { width: 1280, height: 860 }]];
const noOverflow = async (p, label) => assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${label}: sem rolagem horizontal`);

for (const [label, viewport] of VIEWS) {
  const ctx = await browser.newContext({ viewport, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('dialog', (d) => d.accept());
  await ctx.route('**/*', (r) => { const u = new URL(r.request().url()); return u.origin !== new URL(APP).origin || /^\/api(\/|$)/.test(u.pathname) ? r.abort() : r.continue(); });

  // Porteiro: Central ao vivo.
  await p.goto(`${APP}/c/demonstracao/central?perfil=porteiro`);
  await p.getByRole('heading', { name: 'Central da portaria' }).waitFor({ timeout: 30000 });
  await p.getByText(/Atualizado há|Atualizado agora/).waitFor();
  await p.getByRole('button', { name: 'Assumir turno' }).click();
  await p.getByText(/Turno de/).waitFor();
  await p.getByRole('button', { name: 'Encerrar turno' }).waitFor();
  // Busca "/" a partir do corpo da página.
  await p.locator('body').click({ position: { x: 5, y: 5 } });
  await p.keyboard.press('/');
  assert.equal(await p.evaluate(() => document.activeElement?.getAttribute('placeholder')?.startsWith('Buscar unidade')), true, '"/" foca a busca');
  await p.keyboard.type('Técnico');
  await p.getByLabel('Resultados da busca').getByText(/Técnico da Internet/).waitFor();
  // Saída pela lista "No condomínio agora".
  const out = p.getByRole('button', { name: /^Registrar saída de Técnico da Internet .*A-102$/ });
  await out.click();
  await p.getByRole('dialog', { name: 'Registrar saída?' }).getByRole('button', { name: 'Confirmar saída' }).click();
  await out.waitFor({ state: 'detached' });
  await noOverflow(p, `${label}/central`);
  // Passagem de plantão.
  await p.getByRole('button', { name: 'Encerrar turno' }).click();
  const end = p.getByRole('dialog', { name: 'Encerrar turno' });
  await end.getByLabel('Passagem para o próximo porteiro').fill('Portão da garagem lento. Nada pendente.');
  await end.getByRole('button', { name: 'Encerrar turno' }).click();
  await p.getByText(/Passagem de plantão de/).waitFor();
  await p.getByText('Portão da garagem lento. Nada pendente.').waitFor();
  await p.getByRole('button', { name: 'Li a passagem' }).click();
  await p.getByText(/Passagem de plantão de/).waitFor({ state: 'detached' });

  // Entrada com placa e canal.
  await p.goto(`${APP}/c/demonstracao/visitantes?perfil=porteiro`);
  await p.getByRole('button', { name: /^Sem convite/ }).click();
  const dlg = p.getByRole('dialog', { name: 'Registrar entrada' });
  await dlg.getByLabel('Unidade').selectOption({ index: 1 });
  await dlg.getByLabel('Nome', { exact: true }).fill('Visita Com Carro');
  await dlg.getByLabel('Quem autorizou').fill('Morador');
  await dlg.getByLabel('Como autorizou').selectOption('whatsapp');
  await dlg.getByText('Documento, empresa, placa e observação').click();
  await dlg.getByLabel(/Placa do veículo/).fill('abc-1d23');
  assert.equal(await dlg.getByLabel(/Placa do veículo/).inputValue(), 'ABC1D23', 'placa normalizada na digitação');
  await dlg.getByRole('button', { name: 'Registrar entrada' }).click();
  await p.getByText('Visita Com Carro').first().waitFor();
  await noOverflow(p, `${label}/visitantes`);

  // Síndico: bloqueios e convite recorrente.
  await p.goto(`${APP}/c/demonstracao/visitantes?perfil=admin`);
  await openFromMenu(p, 'Pessoas bloqueadas');
  // A demonstração recria os dados a cada troca de perfil: usa o visitante de exemplo, que sempre existe.
  await p.getByPlaceholder('Buscar cadastro de visitante para bloquear').fill('Técnico');
  await p.getByRole('button', { name: /^Bloquear/ }).first().click();
  const blk = p.getByRole('dialog', { name: /Bloquear/ });
  await blk.getByLabel('Motivo').fill('Comportamento agressivo na portaria');
  await blk.getByRole('button', { name: 'Bloquear' }).click();
  await p.getByLabel('Pessoas bloqueadas').getByText('Comportamento agressivo na portaria').waitFor();
  await openFromMenu(p, 'Convites');
  await p.getByRole('button', { name: 'Novo convite' }).click();
  const inv = p.getByRole('dialog', { name: 'Novo convite' });
  if (await inv.getByLabel('Unidade').count()) await inv.getByLabel('Unidade').selectOption({ index: 1 });
  await inv.getByLabel('Nome do visitante').fill('Diarista Recorrente');
  await inv.getByRole('button', { name: 'Seg' }).click();
  await inv.getByRole('button', { name: 'Sex' }).click();
  assert.equal(await inv.getByRole('button', { name: 'Seg' }).getAttribute('aria-pressed'), 'true');
  await inv.getByRole('button', { name: 'Gerar convite' }).click();
  await p.getByRole('dialog', { name: 'Convite criado' }).waitFor();
  await p.keyboard.press('Escape');
  await noOverflow(p, `${label}/sindico`);

  // Morador: veículo.
  await p.goto(`${APP}/c/demonstracao/conta?perfil=morador`);
  const veic = p.getByRole('region', { name: 'Meus veículos' });
  await veic.waitFor();
  await veic.getByLabel('Placa').fill('FUS1A23');
  await veic.getByRole('button', { name: 'Adicionar' }).click();
  await veic.getByText('FUS1A23').waitFor();
  await noOverflow(p, `${label}/morador`);

  assert.deepEqual(errors, [], `${label}: sem erros de página`);
  console.log(`ok ${label}`);
  await ctx.close();
}
await browser.close();
console.log('OK: Central ao vivo, turno e passagem, busca "/", saída, placa/canal, bloqueio, convite recorrente e veículos.');
