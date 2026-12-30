// Vite local. Ex.: APP=http://127.0.0.1:3061 node tests/e2e/e75-recibo-isolado.mjs
// Sem credenciais, aparelhos ou serviços. Cada cenário começa com uma demonstração nova.
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const app = new URL(process.env.APP || 'http://127.0.0.1:3061');
assert.ok(app.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(app.hostname), 'Use Vite em loopback.');
const browser = await chromium.launch(process.env.CHROME_BIN
  ? { executablePath: process.env.CHROME_BIN } : process.platform === 'win32' ? { channel: 'msedge' } : {});
const dispensa = /dispense o entregador|entregador.{0,30}(?:dispensado|ir embora|liberado)/i;
const recebimento = /\d+\s+(?:encomenda|volume)(?:s|\(s\))?\s+recebid[ao]/i;
const nome = 'Mensageiro fictício';

async function testar(width, theme, declarado, contado, ativo = true) {
  const ctx = await browser.newContext({
    viewport: { width, height: width < 800 ? 844 : 900 }, colorScheme: theme,
    locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', serviceWorkers: 'block', hasTouch: width < 800,
  });
  const erros = [];
  let mudouCatalogo = false;
  try {
    await ctx.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (['blob:', 'data:'].includes(url.protocol)) return route.continue();
      if (url.origin !== app.origin || /^\/api\/(?!_lib\/)/.test(url.pathname)) {
        erros.push('Rede bloqueada: ' + url.pathname);
        return route.abort();
      }
      // Desliga só A1 no catálogo simulado. Os outros recursos continuam como estavam.
      if (!ativo && url.pathname === '/src/demo/rpc-modules.ts') {
        const response = await route.fetch({ maxRedirects: 0 });
        const src = await response.text();
        const body = src.replace(/enabled:\s*ON\.has\(key\)/, "enabled: ON.has(key) && key !== 'batch_receipt'");
        mudouCatalogo = src !== body;
        return route.fulfill({ response, body });
      }
      return route.continue();
    });
    await ctx.addInitScript((mode) => localStorage.setItem('pp_appearance', JSON.stringify({ mode })), theme);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => erros.push(e.message));
    page.setDefaultTimeout(30000);
    await page.goto(app.origin + '/c/demonstracao/portaria?perfil=porteiro');
    await page.getByRole('button', { name: 'Receber várias de uma vez (fotos)' }).click();
    const lote = page.getByRole('dialog', { name: 'Receber várias encomendas' });
    const recibo = lote.getByRole('region', { name: 'Recibo do lote com ressalvas' });
    const botao = (area, name) => area.getByRole('button', { name, exact: true });
    await lote.getByLabel('Entregador (obrigatório)').fill(nome);
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
    if (ativo) assert.doesNotMatch(await lote.innerText(), dispensa);
    else {
      assert.ok(mudouCatalogo, 'Falhou a simulação de A1 desligado');
      await page.evaluate(async () => {
        const { HANDLERS } = await import('/src/demo/rpc.ts');
        window.__chamadasA1 = [];
        for (const key of ['ops_view', 'ops_do']) {
          const run = HANDLERS[key];
          HANDLERS[key] = (args) => {
            if (args.p_area === 'batch_receipt') window.__chamadasA1.push(key);
            return run(args);
          };
        }
      });
    }
    await botao(lote, 'Usar 6 etiquetas de exemplo').click();
    await lote.getByText('Enviada', { exact: true }).nth(5).waitFor();
    await botao(lote, 'Concluir lote (6)').click();
    if (!ativo) {
      const legado = lote.getByRole('region', { name: 'Comprovante do entregador' });
      assert.match(await legado.innerText(), /6 encomenda/);
      await lote.getByRole('button', { name: 'Resolver', exact: true }).first().waitFor();
      assert.equal(await recibo.count(), 0);
      assert.deepEqual(await page.evaluate(() => window.__chamadasA1), []);
      console.log('OK A1 desligado, lote legado sem leitura nem escrita do recibo');
      return;
    }

    // O texto antigo aparecia em OUTRO bloco da mesma janela, acima do recibo.
    const janela = async () => {
      const texto = await lote.innerText();
      assert.doesNotMatch(texto, dispensa);
      assert.doesNotMatch(texto, recebimento, 'Não transformar o total de fotos em volumes recebidos');
      assert.ok(await lote.evaluate((d) => d.scrollWidth <= d.clientWidth + 1), 'janela sem rolagem lateral');
    };
    const campo = recibo.getByLabel('Volumes que você contou');
    assert.equal(await campo.inputValue(), '');
    await janela();
    assert.match(await lote.innerText(), /\b6 fotos\b/);
    await recibo.getByLabel('Total declarado pelo entregador').fill(String(declarado));
    await campo.fill(String(contado));
    await janela();
    await botao(recibo, 'Gerar protocolo').click();

    const conferir = async () => {
      await botao(recibo, 'Ver protocolo').waitFor();
      await janela();
      const falta = Math.max(declarado - contado, 0), extra = Math.max(contado - declarado, 0);
      const dados = async (regiao, esperado) => {
        for (const [nomeCampo, valor] of Object.entries(esperado)) {
          const item = regiao.locator('dt').filter({ hasText: new RegExp('^' + nomeCampo + '$') });
          assert.equal(await item.locator('xpath=following-sibling::dd[1]').innerText(), String(valor), nomeCampo);
        }
      };
      await dados(recibo, { Declarados: declarado, 'Sob custódia': contado, [extra ? 'A mais' : 'Falta']: extra || falta });
      const resumo = await recibo.innerText();
      assert.ok(resumo.includes(declarado === contado ? 'Sem divergência' : 'Com divergência'));
      const codigo = resumo.match(/\bL[A-F0-9]{10}\b/)?.[0];
      assert.ok(codigo, 'código do recibo');
      await botao(recibo, 'Ver protocolo').click();
      const documento = page.locator('[data-protocol]');
      await documento.waitFor();
      const texto = await documento.innerText();
      assert.ok(texto.includes(codigo), 'protocolo do mesmo lote');
      assert.doesNotMatch(texto, /Mensageiro fictício|João|José|Fulano|DM5550|A-101|B-101|Apartamento \d|Bloco/);
      await dados(documento, {
        'Volumes declarados': declarado, 'Volumes recebidos e contados': contado, 'Falta declarada': falta,
        'Volumes a mais': extra, 'Fotos da conferência': 6,
      });
      await page.keyboard.press('Escape');
      await documento.waitFor({ state: 'detached' });
      return codigo;
    };
    const codigo = await conferir();
    if (contado === 5 && declarado === 6) {
      await lote.getByRole('button', { name: /^Fechar/ }).last().click();
      await lote.waitFor({ state: 'detached' });
      await page.getByRole('region', { name: 'Lotes recentes' }).getByRole('listitem')
        .filter({ hasText: nome }).getByRole('button', { name: /^(Resolver|Ver)$/ }).click();
      assert.equal(await conferir(), codigo, 'a reabertura recupera o mesmo protocolo');
      // O volume que faltava chega: versão nova, mesmo código. Só aparecem os motivos que uma pessoa pode escolher.
      await botao(recibo, 'Corrigir ou resolver').click();
      const correcao = page.getByRole('dialog', { name: 'Corrigir ou resolver' }), motivo = correcao.getByLabel('O que aconteceu');
      const motivos = (await motivo.locator('option').allInnerTexts()).join(' | ');
      assert.doesNotMatch(motivos, /Protocolo emitido|Leitura das fotos/, 'registro automático não é escolha da pessoa');
      await motivo.selectOption({ label: 'Volume que faltava chegou' });
      await correcao.getByLabel('Volumes sob custódia agora').fill('6');
      await correcao.getByLabel('O que foi apurado').fill('Nota interna do ensaio');
      await botao(correcao, 'Corrigir ou resolver').click();
      await correcao.waitFor({ state: 'detached' });
      await recibo.getByText('Divergência resolvida').waitFor();
      assert.match(await recibo.innerText(), /Versão 2/);
      await botao(recibo, 'Ver protocolo').click();
      const novo = page.locator('[data-protocol]');
      await novo.waitFor();
      const texto = await novo.innerText();
      assert.ok(texto.includes(codigo) && /versão 2/.test(texto) && /Volumes recebidos e contados\s*6/.test(texto) && /Falta declarada\s*0/.test(texto), texto);
      assert.doesNotMatch(texto, /Nota interna do ensaio/);
      await page.keyboard.press('Escape');
      await novo.waitFor({ state: 'detached' });
    }
    console.log('OK A1', width, theme, 'fotos/declarados/contados', [6, declarado, contado].join('/'));
  } finally {
    await ctx.close();
    assert.deepEqual(erros, []);
  }
}
try {
  for (const theme of ['light', 'dark']) {
    for (const width of [390, 1366, 320]) await testar(width, theme, 6, 5);
  }
  await testar(390, 'light', 6, 6);
  await testar(1366, 'dark', 5, 6);
  await testar(390, 'dark', 6, 0);
  await testar(390, 'light', 0, 0, false);
} finally {
  await browser.close();
}
