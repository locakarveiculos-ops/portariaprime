// Rodar após npm run build. Apenas localhost, sem credenciais, pessoas ou hardware.
import { preview } from 'vite';
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
const server = await preview({
  configFile: false,
  preview: { host: '127.0.0.1', port: 0 },
  build: { outDir: process.env.DIST || 'dist' },
});
const APP = 'http://127.0.0.1:' + server.httpServer.address().port;
const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'msedge' });
const errors = [];
try {
  for (const width of [390, 820, 1366]) {
    const context = await browser.newContext({ viewport: { width, height: 880 }, serviceWorkers: 'block' });
    await context.route('**/*', (route) =>
      route
        .request()
        .url()
        .startsWith(APP + '/')
        ? route.continue()
        : route.abort(),
    );
    const p = await context.newPage();
    p.setDefaultTimeout(7000);
    p.on('pageerror', (e) => errors.push(e.message));
    const go = async (area, role = 'admin') => p.goto(APP + '/c/demonstracao/' + area + '?perfil=' + role);
    const btn = (name) => p.getByRole('button', { name, exact: true });
    const check = async (area) => {
      assert.equal(
        await p.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
        area + ': rolagem horizontal ' + width,
      );
      if (process.env.QA_SCREENS)
        await p.screenshot({ path: process.env.QA_SCREENS + '/' + area + '-' + width + '.png', fullPage: true });
      console.log(width, area, 'OK');
    };
    try {
      await go('cameras');
      await p.getByText('Entrada social', { exact: true }).waitFor();
      await check('cameras');
      await go('controle-acesso');
      await btn('Autorizar').click();
      await p.getByLabel('Justificativa ou resultado').fill('Verificado no local');
      await btn('Confirmar').click();
      await btn('Registrar passagem').waitFor();
      await check('controle-acesso');
      await btn('Registrar passagem').click();
      await p.getByLabel('Justificativa ou resultado').fill('Passagem concluída');
      await btn('Confirmar').click();
      await p.getByText('Fila em dia', { exact: true }).waitFor();
      await go('central-remota');
      await btn('Assumir').click();
      await btn('Confirmar').click();
      await btn('Concluir').waitFor();
      await check('central-remota');
      await btn('Concluir').click();
      await p.getByLabel('Justificativa ou resultado').fill('Caso resolvido');
      await btn('Confirmar').click();
      await p.getByText('Fila em dia', { exact: true }).waitFor();
      await go('inteligencia');
      await p.getByText('Últimos oito dias', { exact: true }).waitFor();
      await check('inteligencia');
      await go('interfonia', 'morador');
      await p.getByText('Chamadas recentes', { exact: true }).waitFor();
      await check('interfonia');
      await go('interfonia', 'porteiro');
      await p.getByText('Chamadas recentes', { exact: true }).waitFor();
      await check('interfone-equipe');
      await go('inteligencia', 'porteiro');
      await p.getByText('Área da administração.').waitFor();
      await go('cameras', 'morador');
      await p.getByText(/Esta área não faz parte/).waitFor();
      await go('central', 'porteiro');
      await btn('Ver câmeras').waitFor();
      await check('central');
    } catch (e) {
      console.log('Erros', errors.slice(0, 4), (await p.locator('body').innerText()).slice(-850));
      throw e;
    }
    await context.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server.close();
}
