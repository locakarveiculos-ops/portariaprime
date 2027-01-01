// Gera MATRIZ_75.csv, MATRIZ_75.md, CENARIOS_24.csv e uma evidência por ID a partir dos logs da rodada final.
// Uso: node docs/prime-evolution/entrega-75/matriz.mjs <SHA testado>      Logs: evidencias/final/*.txt
// --logs=<pasta> e --saida=<pasta>: lê outros registros e gera tudo fora da documentação (scripts/conferir.mjs relatorio).
// Nada é digitado como aprovado: o resultado sai das linhas "✔/ok/OK … ID …" e das falhas "✖" dos logs. Sem linha, NAO_EXECUTADO.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)), root = join(here, '../../..'), sha = process.argv[2]; if (!/^[0-9a-f]{7,64}$/.test(sha || '')) throw new Error('Informe o SHA testado.');
const opt = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3), out = opt('saida') ? resolve(opt('saida')) : here; if (out !== here) { mkdirSync(join(out, 'evidencias'), { recursive: true }); for (const e of readdirSync(join(here, 'evidencias')).filter((x) => x.endsWith('.md'))) copyFileSync(join(here, 'evidencias', e), join(out, 'evidencias', e)); }
const parse = (t) => { const rows = []; let r = [], v = '', q = false; t = t.replace(/^﻿/, '').replace(/\r\n?/g, '\n'); if (!t.endsWith('\n')) t += '\n'; for (let i = 0; i < t.length; i++) { const c = t[i]; if (q) { if (c !== '"') v += c; else if (t[i + 1] === '"') { v += '"'; i++; } else q = false; } else if (c === '"') q = true; else if (c === ';' || c === '\n') { r.push(v); v = ''; if (c === '\n') { if (r.length > 1 || r[0]) rows.push(r); r = []; } } else v += c; } return rows; };
const table = (f) => { const [h, ...rows] = parse(readFileSync(join(here, f), 'utf8')); return [h, rows.map((r) => Object.fromEntries(h.map((k, i) => [k, r[i] ?? ''])))]; };
const save = (f, h, rows) => writeFileSync(join(out, f), '﻿' + [h, ...rows.map((r) => h.map((k) => r[k] ?? ''))].map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\n') + '\n');
const old = Object.fromEntries(JSON.parse(readFileSync(join(root, 'docs/prime-evolution/entrega-51/MATRIZ_51.json'), 'utf8')).map((x) => [x.id, x]));
const NOVOS = JSON.parse(readFileSync(join(here, 'itens-novos.json'), 'utf8'));
const dir = opt('logs') ? resolve(opt('logs')) : join(here, 'evidencias/final'), logs = readdirSync(dir).filter((f) => f.endsWith('.txt')).sort().map((f) => [f, readFileSync(join(dir, f), 'utf8').split(/\r?\n/)]);
const token = (id) => new RegExp(`(^|[^A-Z0-9-])${id}(?![0-9A-Z-])`), OK = /^\s*(✔|ok\b|OK\b|PASS)|· OK\b|^E2E ok/, BAD = /^\s*(✖|not ok|FALHOU)|· FALHOU\b/;
const find = (id) => { const re = token(id), ok = [], bad = []; for (const [f, lines] of logs) for (const l of lines) if (re.test(l)) { if (BAD.test(l)) bad.push([f, l.trim()]); else if (OK.test(l)) ok.push([f, l.trim()]); } return { ok, bad }; };
const [h, rows] = table('MATRIZ_75.csv');
for (const r of rows) {
  const o = old[r.id], n = NOVOS[r.id], { ok, bad } = find(r.id), files = [...(o?.codigo || []), ...(n?.codigo || [])], tests = [...new Set([...(o?.testes || []), ...(n?.testes || [])])];
  for (const f of [...files, ...tests]) if (!existsSync(join(root, f))) throw new Error(`${r.id}: arquivo ausente ${f}`);
  const pass = ok.length > 0 && !bad.length, ev = `evidencias/${r.id}.md`;
  Object.assign(r, { implementacao: o ? (['PP-09', 'PP-19'].includes(r.id) ? 'REUTILIZADO' : 'INTEGRADO') : 'NOVO', revisao: sha.slice(0, 40), codigo: files.join(' | '), testes: tests.join(' | '), comando: o ? 'npm run test:db && npm run test:api && npm run test:prime51:stack && node tests/e2e/ops-areas.mjs' : `npm run test:prime75 && ${tests.filter((t) => t.includes('e2e/')).map((t) => `node ${t}`).join(' && ')}`,
    resultado_local: bad.length ? 'FALHOU' : pass ? 'PASSOU' : 'NAO_EXECUTADO', ambiente: 'Windows 11, Node 24 e 26, PGlite e PostgreSQL 17 local, Chrome e Edge; dados fictícios; sem rede externa', evidencia: ev });
  if (o) { const p = o.externo === 'PENDENTE'; r.campo = p ? 'PENDENTE' : 'NAO_APLICAVEL'; r.prova_campo = p ? '' : 'Função de software sem equipamento, provedor ou parecer externo; a operação real é medida no piloto.'; r.pendencia = p ? o.pendencia : ''; r.proximo_teste = p ? o.proximo_teste : ''; }
  else { r.campo = n.campo ? 'PENDENTE' : 'NAO_APLICAVEL'; r.prova_campo = n.campo ? '' : n.justificativa; r.pendencia = n.campo?.[0] || ''; r.proximo_teste = n.campo?.[1] || ''; }
  if (!pass) { r.pendencia ||= bad.length ? 'Falha na rodada final.' : 'Sem linha de prova na rodada final.'; r.proximo_teste ||= 'Corrigir e repetir a rodada final.'; }
  const head = `<!-- rodada final -->`, block = `${head}\n## Rodada final\n\nVersão testada: \`${sha}\`. Resultado: **${r.resultado_local}**. Campo: ${r.campo}${r.pendencia ? ` (${r.pendencia})` : ''}.\n\n| Log | Linha |\n|---|---|\n${[...bad, ...ok].slice(0, 25).map(([f, l]) => `| \`final/${f}\` | ${l.replace(/\|/g, '/').slice(0, 260)} |`).join('\n')}\n`;
  const p = join(out, ev), was = existsSync(p) ? readFileSync(p, 'utf8').split(head)[0].trimEnd() : `# ${r.id} · ${r.titulo}\n\n${o?.entregue || ''}\n\nCódigo: ${files.map((f) => `\`${f}\``).join(', ')}\n\nEnsaios: ${tests.map((f) => `\`${f}\``).join(', ')}`;
  writeFileSync(p, `${was}\n\n${block}`);
}
save('MATRIZ_75.csv', h, rows);
const [hz, zs] = table('CENARIOS_24.csv'), scen = Object.fromEntries(logs.flatMap(([f, ls]) => ls.map((l) => l.match(/CENARIO · ([a-z_]+)\/([a-z_]+) · (.+)$/)).filter(Boolean).map((m) => [`${m[1]}/${m[2]}`, Object.fromEntries(m[3].trim().split(/\s+/).map((x) => x.split('=')))])));
for (const z of zs) { const s = scen[`${z.perfil}/${z.operacao}`] || {}; for (const k of ['porteiro', 'sindico', 'morador', 'rota_direta', 'isolamento', 'contingencia']) z[k] = s[k] || 'NAO_EXECUTADO'; Object.assign(z, { revisao: sha, evidencia: 'evidencias/CENARIOS.md', pendencia: Object.values(s).length === 6 && Object.values(s).every((x) => x === 'PASSOU') ? '' : 'Sem prova na rodada final.' }); }
save('CENARIOS_24.csv', hz, zs);
const T = (list) => `| ID | Título | Implementação | Teste local | Campo | O que falta |\n|---|---|---|---|---|---|\n${list.map((r) => `| ${r.id} | ${r.titulo} | ${r.implementacao} | ${r.resultado_local} | ${r.campo} | ${(r.pendencia || '').replace(/\|/g, '/')} |`).join('\n')}`;
const c = (f) => rows.filter(f).length;
writeFileSync(join(out, 'MATRIZ_75.md'), `# Matriz da entrega 75\n\nVersão testada: \`${sha}\`. Gerada por \`matriz.mjs\` a partir dos logs em \`evidencias/final/\`.\n\n${c((r) => r.resultado_local === 'PASSOU')} de 75 com teste local aprovado, ${c((r) => r.resultado_local === 'FALHOU')} com falha, ${c((r) => r.resultado_local === 'NAO_EXECUTADO')} sem prova. ${c((r) => r.campo === 'PENDENTE')} dependem de prova externa. Nenhum item está comprovado em campo.\n\n## 51 integrações\n\n${T(rows.filter((r) => r.id.startsWith('PP-')))}\n\n## 24 melhorias\n\n${T(rows.filter((r) => !r.id.startsWith('PP-')))}\n`);
console.log(`PASSOU ${c((r) => r.resultado_local === 'PASSOU')}, FALHOU ${c((r) => r.resultado_local === 'FALHOU')}, NAO_EXECUTADO ${c((r) => r.resultado_local === 'NAO_EXECUTADO')}: ${rows.filter((r) => r.resultado_local !== 'PASSOU').map((r) => r.id).join(', ')}. Cenários completos ${zs.filter((z) => !z.pendencia).length}/24. ${relative(process.cwd(), out)}`);
