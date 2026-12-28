// Compara dois inventários (antes e depois): endereço, destino do menu, ação e alvo de tutorial que deixaram de existir.
//   node docs/prime-evolution/ux-atlantico/comparar-inventario.mjs <antes.json> <depois.json>
import { readFileSync } from 'node:fs';
const [A, D] = process.argv.slice(2).map((f) => JSON.parse(readFileSync(f, 'utf8')));
/** Rótulo antigo → rótulo novo da mesma ação. Tudo o que não estiver aqui e sumir é apontado. */
const TROCAS = [
  [/^button Ler convite \(QR\)$/, /^button (Ler convite QR|Conferir)/], [/^button Entrada sem convite$/, /^button Sem convite/], [/^button Entregador$/, /^button Entregador/], [/^button Abrir menu$/, /^button Mais: abrir menu$/],
];
const chave = (a) => a.replace(/ \[desabilitado\]$/, '').replace(/\?perfil=\w+|&perfil=\w+/g, '').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
let falta = 0; const diz = (...x) => { falta++; console.log(...x); };
for (const [perfil, telas] of Object.entries(A)) {
  const todas = Object.values(D[perfil] || {}), destinos = new Set(todas.flatMap((t) => [...t.menu, ...t.acoes]).map((x) => x.split(' → ')[1]).filter(Boolean).map(chave)), acoesTodas = new Set(todas.flatMap((t) => [...t.acoes, ...Object.values(t.secoes || {}).flat()]).map(chave));
  for (const [rota, a] of Object.entries(telas)) {
    const d = D[perfil]?.[rota]; if (!d) { diz(perfil, rota, 'TELA AUSENTE'); continue; }
    if (d.h1.length !== 1) diz(perfil, rota, 'títulos:', d.h1); if (d.rolagem > 0) diz(perfil, rota, 'rolagem horizontal', d.rolagem);
    for (const t of a.tours) if (!d.tours.includes(t)) diz(perfil, rota, 'alvo do tutorial ausente:', t);
    for (const m of a.menu) { const to = chave(m.split(' → ')[1]); if (!destinos.has(to)) diz(perfil, 'menu sem destino:', m); }
    const novas = new Set([...d.acoes, ...Object.values(d.secoes || {}).flat()].map(chave));
    for (const x of new Set([...a.acoes, ...Object.values(a.secoes || {}).flat()].map(chave))) {
      if (novas.has(x)) continue; const nova = TROCAS.find(([v]) => v.test(x))?.[1]; if (nova && [...novas].some((n) => nova.test(n))) continue;
      const nome = x.split(' → ')[0].replace(/^\w+ /, ''), perto = [...novas].find((n) => nome.length > 2 && (n.includes(nome) || nome.includes(n.split(' → ')[0].replace(/^\w+ /, '')) && n.length > 8));
      diz(perfil, rota, `| ${x}`, perto ? `| parecida: ${perto}` : acoesTodas.has(x) ? '| existe em outra tela' : '| NÃO ENCONTRADA');
    }
  }
}
console.log('diferenças a explicar:', falta);
