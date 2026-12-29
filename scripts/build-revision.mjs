/**
 * Revisão gravada no aplicativo durante o build (Entrega 75 · E4). Só leitura: ambiente da Vercel, Git local ou nada.
 * Sem Git e sem variável, o build segue e a tela mostra "desconhecida". Nenhuma outra variável de ambiente é gravada.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const HASH = /^[0-9a-f]{7,64}$/i;
export function buildRevision(root, env = process.env, git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()) {
  let revision = null, origin = 'desconhecida', dirty = false, database = null;
  if (HASH.test(env.VERCEL_GIT_COMMIT_SHA || '')) { revision = env.VERCEL_GIT_COMMIT_SHA.slice(0, 12); origin = env.VERCEL_ENV === 'production' ? 'publicada' : 'previa'; }
  else try {
    const head = git(['rev-parse', '--short=12', 'HEAD']);
    if (HASH.test(head)) { revision = head; origin = 'local'; dirty = git(['status', '--porcelain', '--untracked-files=no']) !== ''; }
  } catch { /* build sem Git */ }
  // Última migration que veio junto com este código: é o que o aplicativo espera encontrar no banco.
  try { database = readdirSync(join(root, 'supabase', 'migrations')).map((f) => /^(\d{14})_.+\.sql$/.exec(f)?.[1]).filter(Boolean).sort().at(-1) ?? null; } catch { /* pasta ausente */ }
  return { revision, origin, dirty, database };
}
