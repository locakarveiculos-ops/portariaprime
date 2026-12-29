// Ensaios da entrega 51 contra a stack Supabase local descartável, em ordem, com um log por ensaio.
//   1. node scripts/local-stack.mjs up      2. node scripts/dev-stack.mjs (APP 3017)
//   3. build com .env.stack.local servido em APP2 (3018), só para o ensaio offline
//   4. npm run test:prime51:stack [nome ...]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

if (!existsSync('.env.stack.local')) throw new Error('Suba a stack local antes (docs/STACK_LOCAL.md).');
const url = readFileSync('.env.stack.local', 'utf8').match(/^SUPABASE_URL=(.*)$/m)?.[1]?.trim(); if (!/^http:\/\/(127\.0\.0\.1|localhost)(:|$)/.test(url || '')) throw new Error('Só destino local.');
const old = { 'supabase-real': ['--test', 'tests/e2e/supabase-real.test.mjs'], jornada: ['tests/e2e/journey.mjs'], cadastro: ['tests/e2e/resident-signup.mjs'], totem: ['tests/e2e/totem-flow.mjs'], termo: ['tests/e2e/privacy-term.mjs'], divulgacao: ['tests/e2e/divulgacao.mjs'], painel: ['tests/e2e/dashboard-executive.mjs'] };      // exigem banco sem outros condomínios: vêm antes
const all = { ...old, concorrencia: ['--test', 'tests/e2e/ops-concurrency.test.mjs'], disputas75: ['--test', '--test-concurrency=1', 'tests/e2e/e75-disputas.test.mjs'], jornadas: ['--test', 'tests/e2e/ops-journeys.test.mjs'], administracao: ['--test', 'tests/e2e/ops-admin.test.mjs'], offline: ['--test', 'tests/e2e/ops-offline.test.mjs'], inclusao: ['--test', 'tests/e2e/ops-inclusive.test.mjs'], formularios: ['tests/e2e/ops-forms.mjs'], carga: ['tests/e2e/ops-load.mjs'] };
const pick = process.argv.slice(2), dir = process.env.LOGS || 'tests/evidence/prime51'; mkdirSync(dir, { recursive: true }); let bad = 0;
for (const [name, args] of Object.entries(all)) {
  if (pick.length && !pick.includes(name)) continue; const t = Date.now(), r = spawnSync(process.execPath, ['--env-file=.env.stack.local', ...args], { encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, PP_E2E_ALLOW: '1', APP: process.env.APP || 'http://127.0.0.1:3017', APP2: process.env.APP2 || 'http://127.0.0.1:3018' } });
  writeFileSync(`${dir}/${name}.txt`, r.stdout + r.stderr); if (r.status) bad++; console.log(`${r.status ? 'FALHOU' : 'ok    '} ${name} (${Math.round((Date.now() - t) / 1000)} s)`);
}
process.exit(bad ? 1 : 0);
