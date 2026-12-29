// Plano de migrations: o que falta, em que ordem e com que soma. Só lê a pasta; aplicar exige um executor passado por quem chama.
// Uso:  node scripts/migrations-plan.mjs [arquivo com uma versão aplicada por linha]     (sem arquivo: lista tudo)
// O histórico do ambiente NÃO é consultado aqui: quem publica fornece a lista e confere antes.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const version = (f) => f.split('_')[0];
export function plan(applied, dir = 'supabase/migrations') {
  const files = readdirSync(dir).filter((f) => /^\d{14}_[a-z0-9_]+\.sql$/.test(f)).sort(), known = new Set(files.map(version)), done = new Set(applied);
  if (known.size !== files.length) throw new Error('Duas migrations com a mesma versão.');
  const missing = files.filter((f) => !done.has(version(f))), last = [...done].sort().at(-1) || '';
  return { pending: missing.map((f) => { const sql = readFileSync(join(dir, f), 'utf8').replace(/\r\n/g, '\n'); return { version: version(f), file: f, sha256: createHash('sha256').update(sql).digest('hex'), late: version(f) < last, sql }; }), unknown: [...done].filter((v) => !known.has(v)) };
}
/** Uma transação por arquivo, com o registro da versão dentro dela. Falhou: nada daquele arquivo fica; a próxima rodada retoma dali. */
export async function applyPending({ exec, applied }, dir) {
  const { pending, unknown } = plan(await applied(), dir);
  if (unknown.length) throw new Error(`Há versões aplicadas que este repositório não conhece: ${unknown.join(', ')}. Pare e confira.`);
  const done = [];
  for (const m of pending) {
    try { await exec(`begin;\n${m.sql}\n;insert into supabase_migrations.schema_migrations (version, name) values ('${m.version}', '${m.file.slice(15, -4)}');\ncommit;`); done.push(m.version); }
    catch (e) { await exec('rollback').catch(() => {}); throw Object.assign(new Error(`${m.file}: ${e.message}`), { done }); }
  }
  return done;
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const p = plan(process.argv[2] ? readFileSync(process.argv[2], 'utf8').split(/\s+/).filter(Boolean) : []);
  if (p.unknown.length) console.log(`Versões aplicadas que o repositório não conhece (pare e confira): ${p.unknown.join(', ')}`);
  for (const m of p.pending) console.log(`${m.version}  ${m.sha256.slice(0, 16)}  ${m.late ? 'anterior à última aplicada' : 'em ordem'}  ${m.file}`);
  console.log(`${p.pending.length} pendente(s).`);
}
