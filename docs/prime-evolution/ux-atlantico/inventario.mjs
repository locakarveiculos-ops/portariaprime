// Inventário das telas na demonstração (dados fictícios, sem rede): perfil → endereço → título → ações → abas → diálogos.
//   node docs/prime-evolution/ux-atlantico/inventario.mjs <http://127.0.0.1:porta> <saida.json> [pasta de capturas]
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const [APP, OUT, SHOTS] = process.argv.slice(2);
if (!/^http:\/\/127\.0\.0\.1:/.test(APP || '')) throw new Error('Só destino local.');
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const EQUIPE = ['central', 'portaria', 'portaria?aba=receber', 'portaria?aba=lote', 'portaria?aba=entregar', 'totem-equipe', 'visitantes', 'visitantes?aba=convites', 'visitantes?aba=ocorrencias', 'visitantes?aba=historico', 'visitantes?aba=acessos', 'visitantes?aba=bloqueios', 'cameras', 'controle-acesso', 'interfonia', 'central-remota', 'areas', 'suporte', 'ajuda', 'avisos', 'aplicativo'];
const ROTAS = {
  admin: ['painel', 'painel?aba=analise', ...EQUIPE, 'portaria?antigas=1', 'inteligencia', 'pessoas', 'pessoas?aba=moradores', 'pessoas?aba=solicitacoes', 'pessoas?aba=importados', 'pessoas?aba=nao-identificado', 'comunicados', 'conversas', 'relatorios', 'relatorios?antigas=1', 'entregadores', 'auditoria-portaria', 'configuracoes',
    ...['condominio', 'identidade', 'portal', 'operacao', 'equipe', 'recursos', 'visitantes', 'comunicacoes', 'integracoes', 'encomendas', 'comprovantes', 'totens', 'dispositivos', 'plano', 'privacidade', 'seguranca'].map((m) => `configuracoes?m=${m}`)],
  porteiro: EQUIPE, morador: ['inicio', 'historico', 'visitantes', 'interfonia', 'areas', 'notificacoes', 'conta', 'ajuda'], totem: ['totem-equipe'],
};
const slug = (s) => s.normalize('NFD').replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase();
const browser = await chromium.launch({ channel: 'msedge' }), out = {}, erros = [];
const settle = async (p) => { let last = null, same = 0; await p.waitForFunction(() => document.querySelector('main h1, header h1') && !document.querySelector('.animate-spin'), null, { timeout: 15000 }).catch(() => {}); for (let i = 0; i < 100 && same < 3; i++) { const now = await p.evaluate(() => document.body.textContent + document.querySelectorAll('.animate-spin').length); same = now === last ? same + 1 : 0; last = now; await p.waitForTimeout(60); } };
const tela = (p) => p.evaluate(() => {
  const see = (e) => e.getClientRects().length > 0, name = (e) => (e.getAttribute('aria-label') || (e.matches('input,select,textarea') ? e.labels?.[0]?.textContent || e.placeholder : e.textContent) || '').replace(/\s+/g, ' ').trim();
  const roots = [...document.querySelectorAll('main, header, [role="dialog"]')].filter((e) => !e.parentElement.closest('main, header, [role="dialog"]') && see(e));
  const acts = roots.flatMap((r) => [...r.querySelectorAll('a[href],button,input,select,textarea,summary')]).filter(see).map((e) => `${e.tagName.toLowerCase()} ${name(e)}${e.getAttribute('href') ? ' → ' + e.getAttribute('href') : ''}${e.disabled ? ' [desabilitado]' : ''}`);
  return { h1: [...document.querySelectorAll('h1')].filter(see).map((e) => e.textContent.trim()), acoes: [...new Set(acts)].sort(), abas: [...document.querySelectorAll('main [role="tab"], header [role="tab"]')].filter(see).map((e) => e.textContent.trim()), tours: [...new Set([...document.querySelectorAll('[data-tour]')].map((e) => e.dataset.tour))].sort(),
    menu: [...new Set([...document.querySelectorAll('nav[aria-label="Principal"] a, aside a')].map((a) => `${a.getAttribute('aria-label') || a.textContent.trim()} → ${a.getAttribute('href')}`))].sort(), rolagem: document.documentElement.scrollWidth - innerWidth };
});
for (const [perfil, rotas] of Object.entries(ROTAS)) {
  const ctx = await browser.newContext({ viewport: { width: 1352, height: 696 }, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', serviceWorkers: 'block' }), p = await ctx.newPage(); let onde = '';
  await ctx.route('**/*', (r) => { const u = new URL(r.request().url()); return u.origin === new URL(APP).origin && !u.pathname.startsWith('/api/') ? r.continue() : r.abort(); }); p.on('pageerror', (e) => erros.push(`${onde}: ${e.message}`));
  const ver = async (rota) => { onde = `${perfil}/${rota}`; await p.goto(`${APP}/c/demonstracao/${rota}${rota.includes('?') ? '&' : '?'}perfil=${perfil}`); await p.locator('main').first().waitFor({ timeout: 40000 }); await settle(p); const x = await tela(p); if (SHOTS) await p.screenshot({ path: `${SHOTS}/${perfil}-${slug(rota)}.png` }); return x; };
  out[perfil] = {}; for (const rota of rotas) out[perfil][rota] = await ver(rota);
  if (perfil !== 'totem') { await ver('areas'); const keys = await p.locator('main a[href*="areas?a="]').evaluateAll((l) => l.map((a) => new URL(a.href).searchParams.get('a')));
    for (const k of keys) { const x = await ver(`areas?a=${k}`); x.secoes = {}; const tabs = p.locator('main [role="tab"]'); for (let i = 0; i < await tabs.count(); i++) { await tabs.nth(i).click(); await settle(p); const y = await tela(p); x.secoes[(await tabs.nth(i).innerText()).trim()] = y.acoes; } out[perfil][`areas?a=${k}`] = x; } }
  await ctx.close(); console.log(perfil, Object.keys(out[perfil]).length, 'telas');
}
await browser.close(); writeFileSync(OUT, JSON.stringify(out, null, 1)); console.log('erros de página:', erros.length, erros.slice(0, 5));
