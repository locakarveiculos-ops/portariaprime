// Conferência de uma versão: roda os ensaios arquivo a arquivo e guarda o resultado preso à árvore do Git que foi testada.
// O relatório e as matrizes saem só desses registros: sem registro desta árvore, o item aparece como não executado.
//   node scripts/conferir.mjs tipos|compilar|db|api|tela|pwa|bancada [parte do nome ...]    (retoma; PAR=2 para rodar dois por vez)
//   PG_BIN=... PG_JS=... BASE_DIR=<pasta da versão publicada> node scripts/conferir.mjs carga   (tests/lab/carga.mjs)
//   node scripts/conferir.mjs relatorio                                                     (RELATORIO.md, MATRIZ_20 e MATRIZ_75)
// Registros em tests/evidence/conferencia/<árvore>/ (fora do Git). Nenhuma rede, nenhum dado real. Árvore suja só com RASCUNHO=1, e não gera relatório.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { cpus, freemem, platform, release, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url)); process.chdir(root);
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim(), dirty = git('status', '--porcelain', '--untracked-files=normal') !== '', draft = process.env.RASCUNHO === '1';
if (dirty && !draft) { console.error('Há mudança sem commit: o registro não teria a que se prender. Use RASCUNHO=1 só para experimentar.'); process.exit(2); }
const sha = git('rev-parse', 'HEAD'), tree = dirty ? 'rascunho' : git('rev-parse', 'HEAD^{tree}'), dir = join('tests/evidence/conferencia', tree.slice(0, 12)), builds = join(tmpdir(), `pp-conferir-${tree.slice(0, 12)}`);
const [group, ...pick] = process.argv.slice(2), LIST = JSON.parse(readFileSync('tests/conferencia.json', 'utf8')), pkg = JSON.parse(readFileSync('package.json', 'utf8')).scripts, par = Number(process.env.PAR || 1);
const FAKE = { VITE_SUPABASE_URL: 'https://e2e-teste.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon-e2e' }, VITE = 'node_modules/vite/bin/vite.js', PORT = { normal: 3081, simulado: 3082, dev: 3083, avisos: 3084 };
// O processo de ensaio nunca herda credencial do ambiente de quem roda.
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/TOKEN|SECRET|PASSWORD|API_KEY|SERVICE_ROLE|DATABASE_URL|^SUPABASE_|^VITE_|^VERCEL|^GH_|^GITHUB_TOKEN/i.test(k)));
const key = (g, name) => `${g}-${name.replace(/[^\w.-]+/g, '_')}`, read = (k) => { try { return JSON.parse(readFileSync(join(dir, `${k}.json`), 'utf8')); } catch { return null; } };
const count = (o, k) => Number(new RegExp(`^ℹ ${k} (\\d+)`, 'm').exec(o)?.[1] ?? 0);

/** Um ensaio = um processo = um registro. Aprovado nesta árvore não roda de novo. */
async function run(g, name, cmd, { env = {}, minutes = 15 } = {}) {
  const k = key(g, name), was = read(k); if (was?.saida === 0 && was.arvore === tree && !dirty && !process.env.REPETIR) { console.log('já aprovado', name); return true; }
  while (freemem() < 3e9) await new Promise((r) => setTimeout(r, 5000));
  const t = Date.now(), out = await new Promise((ok) => { let o = '', late = false; const p = spawn(process.execPath, cmd, { env: { ...clean, ...env }, windowsHide: true }), end = setTimeout(() => { late = true; p.kill(); }, minutes * 6e4); p.stdout.on('data', (d) => (o += d)); p.stderr.on('data', (d) => (o += d)); p.on('close', (c) => { clearTimeout(end); ok({ saida: late ? 124 : c ?? 1, o }); }); });
  mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, `${k}.txt`), out.o);
  const r = { grupo: g, nome: name, arvore: tree, commit: sha, saida: out.saida, segundos: Math.round((Date.now() - t) / 1000), testes: count(out.o, 'tests'), aprovados: count(out.o, 'pass'), falhas: count(out.o, 'fail'), ignorados: count(out.o, 'skipped'), node: process.version, sistema: `${platform()} ${release()}`, em: new Date().toISOString() };
  writeFileSync(join(dir, `${k}.json`), JSON.stringify(r, null, 1)); console.log(r.saida ? 'FALHOU' : 'ok', name, `${r.segundos} s`, r.testes ? `${r.aprovados}/${r.testes}${r.ignorados ? `, ${r.ignorados} ignorado(s)` : ''}` : ''); if (r.saida) console.log(out.o.slice(-900)); return !r.saida;
}
async function all(jobs, n = 1) { const q = jobs.filter((j) => !pick.length || pick.some((p) => j.name.includes(p))); let bad = 0; console.log(`${q.length} ensaio(s) · árvore ${tree.slice(0, 12)}`); await Promise.all(Array.from({ length: n }, async () => { for (let j; (j = q.shift()); ) if (!(await run(j.g, j.name, j.cmd, j.opts))) bad++; })); return bad; }
const files = (script) => { const l = pkg[script].split(/\s+/).filter((f) => /^tests\//.test(f)); if (l.some((f) => f.includes('*'))) throw new Error('Lista com curinga.'); return l; };
const suite = (g, script, pre = []) => files(script).map((f) => ({ g, name: f, cmd: [...pre, '--test', f] }));
const build = (kind) => run('compilar', kind, [VITE, 'build', '--outDir', join(builds, kind), '--emptyOutDir'], { env: kind === 'normal' ? {} : kind === 'avisos' ? { ...FAKE, VITE_VAPID_PUBLIC_KEY: `B${'A'.repeat(86)}` } : FAKE });

if (group === 'tipos') process.exit((await all([['telas', ['node_modules/typescript/bin/tsc', '--noEmit']], ['servidor', ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.api.json']]].map(([name, cmd]) => ({ g: 'tipos', name, cmd })))) ? 1 : 0);
else if (group === 'compilar') process.exit((await build('normal')) && (await build('simulado')) ? 0 : 1);
else if (group === 'db') process.exit((await all(suite('db', 'test:db'), par)) ? 1 : 0);
else if (group === 'api') process.exit((await all(suite('api', 'test:api', ['--import', 'tsx']), par)) ? 1 : 0);
else if (group === 'tela') {
  const jobs = LIST.tela.filter((t) => !pick.length || pick.some((p) => t.nome.includes(p))), kinds = new Set(jobs.map((t) => t.site)), kids = [];
  for (const k of ['normal', 'simulado', 'avisos']) if (kinds.has(k)) { if (!existsSync(join(builds, k, 'index.html')) && !(await build(k))) process.exit(1); kids.push(spawn(process.execPath, ['tests/static-gzip-server.mjs', join(builds, k), String(PORT[k])], { stdio: 'ignore', env: clean })); }
  if (kinds.has('dev')) kids.push(spawn(process.execPath, ['scripts/dev-stable.mjs', String(PORT.dev)], { stdio: 'ignore', env: clean }));
  const stop = () => kids.forEach((p) => p.kill()); process.on('exit', stop); for (const k of kinds) for (let i = 0; i < 120; i++) { try { await fetch(`http://127.0.0.1:${PORT[k]}/`); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
  const bad = await all(jobs.map((t) => ({ g: 'tela', name: t.nome, cmd: ['--import', 'tsx', t.arquivo], opts: { env: { APP: `http://127.0.0.1:${PORT[t.site]}`, DIST: join(builds, t.site), ...(process.env.CHROME_BIN ? { CHROME_BIN: process.env.CHROME_BIN } : {}), ...t.env }, minutes: t.minutos || 15 } }))); stop(); process.exit(bad ? 1 : 0);
} else if (group === 'pwa') {
  for (const k of ['normal', 'simulado']) if (!existsSync(join(builds, k, 'index.html')) && !(await build(k))) process.exit(1);
  const N = join(builds, 'simulado'), O = process.env.OLD_DIST, jobs = [['mesma versão', ['tests/pwa-update.mjs'], { NEW_DIST: N }], ['trabalho aberto', ['--import', 'tsx', 'tests/e2e/pwa-trabalho.mjs'], { NEW_DIST: N, ...(O ? { OLD_DIST: O } : {}) }], ...(O ? [['publicada para nova', ['tests/pwa-update.mjs'], { OLD_DIST: O, NEW_DIST: N }], ['nova para publicada', ['tests/pwa-update.mjs'], { OLD_DIST: N, NEW_DIST: O }]] : [])];
  if (!O) console.log('OLD_DIST não informado: a passagem da versão publicada não foi testada.'); process.exit((await all(jobs.map(([name, cmd, env]) => ({ g: 'pwa', name, cmd, opts: { env } })))) ? 1 : 0);
} else if (group === 'bancada') { // banco, acesso e arquivos de verdade nesta máquina (docs/STACK_LOCAL.md); sem bancada, fica como não executado
  process.exit((await all(LIST.bancada.map((name) => ({ g: 'bancada', name, cmd: ['tests/lab/run-stack.mjs', name], opts: { minutes: 30, env: { LOGS: join(dir, 'bancada'), ...(process.env.APP ? { APP: process.env.APP } : {}), ...(process.env.APP2 ? { APP2: process.env.APP2 } : {}) } } })))) ? 1 : 0);
} else if (group === 'carga') {
  if (!process.env.BASE_DIR) throw new Error('Informe BASE_DIR, a pasta da versão publicada.'); process.exit((await run('carga', 'comparação', ['--import', 'tsx', 'tests/lab/carga.mjs', 'comparar', process.env.BASE_DIR, join(dir, 'carga-medidas.json')], { minutes: 60 })) ? 0 : 1);
} else if (group === 'relatorio') {
  if (dirty) throw new Error('Relatório só de árvore limpa.'); const regs = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => read(f.slice(0, -5))).filter((r) => r?.arvore === tree) : [], got = new Map(regs.map((r) => [`${r.grupo}/${r.nome}`, r]));
  const want = [...['telas', 'servidor'].map((n) => ['tipos', n]), ...['normal', 'simulado'].map((n) => ['compilar', n]), ...files('test:db').map((n) => ['db', n]), ...files('test:api').map((n) => ['api', n]), ...LIST.tela.map((t) => ['tela', t.nome]), ...['mesma versão', 'trabalho aberto', 'publicada para nova', 'nova para publicada'].map((n) => ['pwa', n]), ...LIST.bancada.map((n) => ['bancada', n]), ['carga', 'comparação']];
  const sum = (g) => { const w = want.filter(([x]) => x === g), r = w.map(([, n]) => got.get(`${g}/${n}`)); return { g, total: w.length, ok: r.filter((x) => x?.saida === 0).length, bad: r.filter((x) => x && x.saida !== 0).length, none: r.filter((x) => !x).length, testes: r.reduce((a, x) => a + (x?.testes || 0), 0), ign: r.reduce((a, x) => a + (x?.ignorados || 0), 0) }; };
  const rows = [...new Set(want.map(([g]) => g))].map(sum), missing = want.filter(([g, n]) => got.get(`${g}/${n}`)?.saida !== 0), log = (r) => `\`${key(r.grupo, r.nome)}.txt\``;
  // As 20 entregas: cada uma pede registros que existem, desta árvore, aprovados e com a linha que prova o item.
  const items = JSON.parse(readFileSync('docs/prime-evolution/confiabilidade-8-12/itens.json', 'utf8')).map((i) => { const proofs = i.provas.map(([g, n, line]) => { const r = got.get(`${g}/${n}`), text = r ? readFileSync(join(dir, `${key(g, n)}.txt`), 'utf8') : ''; return { g, n, line, estado: !r ? 'NAO_EXECUTADO' : r.saida ? 'FALHOU' : line && !text.includes(line) ? 'SEM_A_LINHA' : 'PASSOU' }; }); for (const f of i.arquivos) if (!existsSync(f)) throw new Error(`${i.id}: arquivo ausente ${f}`); return { ...i, proofs, resultado: proofs.every((p) => p.estado === 'PASSOU') ? 'PASSOU' : proofs.some((p) => ['FALHOU', 'SEM_A_LINHA'].includes(p.estado)) ? 'FALHOU' : 'NAO_EXECUTADO' }; });
  const esc = (s) => String(s).replace(/\|/g, '/'), csv = (r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';');
  writeFileSync(join(dir, 'MATRIZ_20.csv'), `﻿${[['id', 'titulo', 'resultado', 'arquivos', 'provas', 'campo', 'commit', 'arvore'], ...items.map((i) => [i.id, i.titulo, i.resultado, i.arquivos.join(' | '), i.proofs.map((p) => `${p.g}/${p.n}=${p.estado}`).join(' | '), i.campo || '', sha, tree])].map(csv).join('\n')}\n`);
  // As 75 anteriores: o gerador delas lê as mesmas saídas.
  const logs = join(dir, 'logs-75'); mkdirSync(logs, { recursive: true }); for (const r of regs.filter((x) => ['db', 'api', 'tela', 'bancada', 'pwa'].includes(x.grupo))) { const k = key(r.grupo, r.nome), inner = join(dir, 'bancada', `${r.nome}.txt`); writeFileSync(join(logs, `${k}.txt`), readFileSync(r.grupo === 'bancada' && existsSync(inner) ? inner : join(dir, `${k}.txt`), 'utf8')); }
  const m75 = spawnSync(process.execPath, ['docs/prime-evolution/entrega-75/matriz.mjs', sha, `--logs=${logs}`, `--saida=${join(dir, 'matriz-75')}`], { encoding: 'utf8' }), v75 = spawnSync(process.execPath, ['docs/prime-evolution/entrega-75/verificar.mjs', join(dir, 'matriz-75')], { encoding: 'utf8' });
  writeFileSync(join(dir, 'RELATORIO.md'), `# Conferência da versão\n\nCommit \`${sha}\`\nÁrvore \`${tree}\`\nBase comum com \`main\`: \`${(() => { try { return git('merge-base', 'HEAD', process.env.BASE || '77be530f7ffd5ad3a5b858c80d45abd1a130c806'); } catch { return 'não encontrada neste clone'; } })()}\`\nAmbiente: ${platform()} ${release()}, ${cpus()[0]?.model.trim() || 'processador'} (${cpus().length} linhas), Node ${process.version}. Dados fictícios, sem rede externa.\n\n| Grupo | Ensaios | Aprovados | Com falha | Não executados | Testes contados | Ignorados |\n|---|---|---|---|---|---|---|\n${rows.map((r) => `| ${r.g} | ${r.total} | ${r.ok} | ${r.bad} | ${r.none} | ${r.testes || '—'} | ${r.ign} |`).join('\n')}\n\n${missing.length ? `## Sem aprovação nesta árvore\n\n${missing.map(([g, n]) => `- ${g}: ${n} (${got.has(`${g}/${n}`) ? 'falhou' : 'não executado'})`).join('\n')}` : 'Todos os ensaios da lista foram aprovados nesta árvore.'}\n\n## Oito correções e doze melhorias\n\n| Item | Resultado | Provas |\n|---|---|---|\n${items.map((i) => `| ${i.id} ${esc(i.titulo)} | ${i.resultado} | ${i.proofs.map((p) => `${log({ grupo: p.g, nome: p.n })} ${p.estado === 'PASSOU' ? '' : p.estado}`).join('<br>')} |`).join('\n')}\n\n## Entrega anterior (75 itens e 24 cenários)\n\n${m75.status ? `Gerador falhou: ${m75.stderr.trim().split('\n').pop()}` : m75.stdout.trim()}\n\nVerificador documental (saída ${v75.status}):\n\n\`\`\`\n${(v75.stdout + v75.stderr).trim().slice(0, 4000)}\n\`\`\`\n\nO verificador confere documentos; quem prova a função são os ensaios acima.\n`);
  console.log(rows.map((r) => `${r.g}: ${r.ok}/${r.total}${r.bad ? `, ${r.bad} com falha` : ''}${r.none ? `, ${r.none} não executado(s)` : ''}`).join('\n')); console.log(items.map((i) => `${i.id} ${i.resultado}`).join(' · ')); console.log(m75.stdout.trim() || m75.stderr.slice(-400)); console.log(join(dir, 'RELATORIO.md')); process.exit(missing.length ? 1 : 0);
} else { console.error(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).join('\n')); process.exit(2); }
