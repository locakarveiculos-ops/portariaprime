// Capturas antes × depois (e a referência aprovada, quando existe) na demonstração: dados fictícios, sem rede.
//   node docs/prime-evolution/ux-atlantico/capturas.mjs <http://127.0.0.1:antes> <http://127.0.0.1:depois> <pasta> [pasta da referência]
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const [ANTES, DEPOIS, OUT, REF] = process.argv.slice(2);
for (const u of [ANTES, DEPOIS]) if (!/^http:\/\/127\.0\.0\.1:/.test(u || '')) throw new Error('Só destino local.');
mkdirSync(OUT, { recursive: true });
/** [nome, perfil, rota, botão antigo, botão novo, captura da referência] */
const TELAS = [
  ['visitantes', 'porteiro', 'visitantes', '', '', 'porteiro-visitantes'], ['visitantes-sindico', 'admin', 'visitantes', '', '', 'sindico-visitantes'], ['convites', 'porteiro', 'visitantes?aba=convites', '', '', 'porteiro-convites'], ['ocorrencias', 'porteiro', 'visitantes?aba=ocorrencias', '', '', 'porteiro-ocorrencias'],
  ['historico', 'porteiro', 'visitantes?aba=historico', '', '', 'porteiro-historico'], ['portoes', 'porteiro', 'visitantes?aba=acessos', '', '', 'porteiro-acessos'], ['entrada', 'porteiro', 'visitantes', '^Entrada sem convite', '^Sem convite', 'porteiro-entrada'], ['saida', 'porteiro', 'visitantes', '', '^Registrar saída', 'porteiro-saida'],
  ['central', 'porteiro', 'central'], ['encomendas', 'porteiro', 'portaria', '', '', 'porteiro-encomendas'], ['encomendas-sindico', 'admin', 'portaria'], ['receber', 'porteiro', 'portaria?aba=receber'], ['totem', 'porteiro', 'totem-equipe'], ['painel', 'admin', 'painel', '', '', 'sindico-resumo'],
  ['plantao', 'porteiro', 'areas?a=plantao'], ['entradas-prestadores', 'porteiro', 'areas?a=entradas'], ['rondas', 'porteiro', 'areas?a=rondas'], ['chaves', 'porteiro', 'areas?a=chaves'], ['areas', 'admin', 'areas'], ['agenda', 'admin', 'areas?a=agenda'], ['implantacao', 'admin', 'areas?a=implantacao'],
  ['cameras', 'porteiro', 'cameras'], ['controle-acesso', 'porteiro', 'controle-acesso'], ['interfonia', 'porteiro', 'interfonia'], ['central-remota', 'porteiro', 'central-remota'], ['garagem', 'porteiro', 'areas?a=garagem'],
  ['pessoas', 'admin', 'pessoas?aba=unidades'], ['relatorios', 'admin', 'relatorios'], ['comunicados', 'admin', 'comunicados'], ['configuracoes', 'admin', 'configuracoes'],
];
const b = await chromium.launch({ channel: 'msedge' });
const foto = async (app, perfil, rota, clique, [w, h], tema) => {
  const c = await b.newContext({ viewport: { width: w, height: h }, isMobile: w < 600, hasTouch: w < 600, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', serviceWorkers: 'block' });
  await c.addInitScript((t) => { localStorage.setItem('pp_appearance', JSON.stringify({ mode: t, palette: 'condo', text: 'normal' })); localStorage.setItem('portaria-prime:sindico:theme:v1', t); }, tema);
  await c.route('**/*', (r) => { const u = new URL(r.request().url()); return u.origin === new URL(app).origin && !u.pathname.startsWith('/api/') ? r.continue() : r.abort(); });
  const p = await c.newPage(); p.setDefaultTimeout(40000); await p.goto(`${app}/c/demonstracao/${rota}${rota.includes('?') ? '&' : '?'}perfil=${perfil}`); await p.locator('main').first().waitFor(); await p.waitForFunction(() => !document.querySelector('.animate-spin'), null, { timeout: 15000 }).catch(() => {}); await p.waitForTimeout(700);
  await p.addStyleTag({ content: '[aria-label="Demonstração"]{display:none!important}' }); if (clique) { await p.getByRole('button', { name: new RegExp(clique) }).first().click(); await p.waitForTimeout(500); }
  const x = await p.screenshot({ type: 'jpeg', quality: 80 }); await c.close(); return x;
};
const folha = await b.newPage({ viewport: { width: 1900, height: 900 } });
for (const [nome, perfil, rota, velho = '', novo = '', ref] of TELAS) for (const [size, tema] of [[[1352, 696], 'light'], [[390, 844], 'dark']]) {
  const [w] = size, r = REF && ref && `${REF}/${ref}-${w}-${tema}.png`, cel = w < 600, larg = cel ? 390 : r && existsSync(r) ? 620 : 930;
  const col = [['Antes', await foto(ANTES, perfil, rota, velho, size, tema), 'jpeg'], ['Depois', await foto(DEPOIS, perfil, rota, novo, size, tema), 'jpeg'], ...(r && existsSync(r) ? [['Referência aprovada', readFileSync(r), 'png']] : [])];
  await folha.setContent(`<body style="margin:8px;font:15px sans-serif;background:#fff"><div id="x" style="display:inline-flex;gap:10px">${col.map(([t, d, k]) => `<div><p style="margin:0 0 5px"><b>${t}</b></p><img style="display:block;width:${larg}px;border:1px solid #999" src="data:image/${k};base64,${d.toString('base64')}"></div>`).join('')}</div>`);
  await folha.waitForTimeout(150); await folha.locator('#x').screenshot({ path: `${OUT}/${nome}-${cel ? 'celular-escuro' : 'computador-claro'}.jpg`, type: 'jpeg', quality: 78 });
}
await b.close(); console.log(TELAS.length * 2, 'comparações em', OUT);
