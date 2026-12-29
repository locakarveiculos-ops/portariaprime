# Entrega 75 · guia de construção

Texto integral do pedido: `Portaria_Prime_Claude_Code_75.txt` (kit). Leia a sua melhoria na seção 07 e os pontos da seção 08.

## Regras que valem para todos
- Branch `feat/prime-75-rc-1`, worktree `portariaprime-75`. Nada de push, deploy, rede externa, Supabase hospedado, SSH, produção, Tubarão, envio ou cobrança real. Nada de `git add/commit/stash/checkout/reset`: quem integra faz os commits.
- Só dados fictícios. Nenhum `.env` lido ou mostrado. Não encerrar processo que você não abriu.
- Arquivo compartilhado: mude com `Edit` pequeno, nunca com `Write`. Arquivos do seu grupo são só seus.
- Migration já existente nunca é editada, nem as `20261228*`, nem as `20261229*`. Você cria a sua, no número reservado.
- Para mudar função existente, siga o padrão das migrations da entrega 51: ler `pg_get_functiondef`, conferir o trecho original, trocar e falhar se for diferente. Prefira gatilho ou função nova.

## Como uma área funciona
- `ops_view(tenant, área, args)` e `ops_do(tenant, área, ação, request, dados)` já fazem contrato, papel, pausa, idempotência e auditoria. Você cria `app.<área>_view(p_tenant uuid, p_args jsonb)` e `app.<área>_do(p_tenant uuid, p_action text, d jsonb, p_id uuid)`, com `security definer set search_path = ''`, registra em `app.ops_areas` (uma linha `insert into app.ops_areas values ('area', 'modulo', 'admin|staff|member', '{ações sempre permitidas}');`) e termina com `select app.ops_seal('e75_tabela', ...)` e revoga as funções auxiliares.
- Nome da área = chave do módulo. Tabelas novas: `public.e75_*`, com `tenant_id`, FK composta com o condomínio quando houver, índice por condomínio, RLS via `ops_seal`. A RPC é o único caminho.
- Use `app.now()` (relógio de ensaio), `app.require`, `app.ops_fail`, `app.ops_s/_n/_t/_day/_id/_in/_unit/_staff_user/_files`, `app.resident_units(p_tenant)`, `app.ops_raise/ops_clear` (alerta único com responsável), `app.ops_notify` (texto sem nome, unidade ou assunto), `app.ops_ticks` (rotina periódica: barata, limitada, só para quem tem o módulo ligado), `app.ops_code`, `app.random_token`, `app.sha256_hex`.
- Revalide vínculo e papel em toda ação, trave a linha (`for update`) quando houver disputa e use índice único parcial para “um só”.
- Pausado ou desligado: nenhuma operação nova, nenhuma consulta no caminho comum. Expiração, revogação e histórico autorizado continuam.
- Regex: PGlite recusa `{n,m}` com m > 255.
- Link público: ficha opaca só como hash no banco, validade, revogação, escopo de um registro; o segredo fica no fragmento `#` da URL, nunca em query ou log. Rotas de API ficam em arquivos existentes (limite de funções da Vercel): veja como `api/totem`, `api/portal` e `api/public` despacham.

## Tela
- `src/ops/e75/<grupo>.tsx` exporta `AreaSpec[]`. Chave, módulo, público, título e grupo do menu já estão em `src/ops/menu.ts` (Entrega 75): a especificação tem de bater. Use `lists`; quando precisar, `page` própria com `useOps`, `useDialog`, `Header`, `Panel`, `Actions`.
- A função também entra onde a pessoa já trabalha (telas existentes), atrás de `t.hasModule('modulo')`, sem consulta quando desligada.
- PT-BR correto, frases curtas, sem travessão, sem jargão técnico, alvo de 44 px, foco visível, claro e escuro, 320 px sem rolagem lateral, estados de carregando, vazio, erro, negado e conflito.
- `help` com passo a passo (2 ou mais), exemplo (mais de 20 caracteres) e treino.
- Formulário de edição começa preenchido (`d`), senão o teste acusa.

## Demonstração
- `tests/lab/e75/<grupo>.mjs`: `seed(ctx, step)` cria o cenário pelas ações públicas. `node scripts/ops-demo-samples.mjs` regrava `src/demo/ops-samples.json` (arquivo único: rode só no fim; se outra pessoa estiver gerando, espere e rode de novo).
- `src/demo/e75/<grupo>.ts`: `DO` para ações que precisam mudar a tela de verdade na simulação.

## Testes
- `tests/db/e75-<grupo>.test.mjs` com `item(['A1', 'PP-08'], 'o que prova', ...)`. Cada aceite do texto vira asserção, inclusive as negações, outro condomínio (`sindB`, `B`), ex-morador, módulo desligado e repetição do mesmo pedido. Rode só os seus arquivos: `node --test tests/db/e75-<grupo>.test.mjs`. A máquina é compartilhada: nada de suíte completa, no máximo um processo de teste por vez, com `--test-concurrency=1`. O arnês guarda o banco migrado em cópia; a primeira execução depois de mudar uma migration é mais lenta.
- Rode com `PP_E75=<grupo>` na frente (ex.: `PP_E75=rotina node --test ...`): o banco de ensaio leva só as migrations comuns e as suas, sem quebrar com o trabalho em andamento dos outros. Rode uma vez sem a variável no fim.
- `DISPUTES` em `tests/lab/e75/<grupo>.mjs`: disputas para o PostgreSQL real com conexões independentes (quem integra executa).
- `tests/e2e/e75-<grupo>.mjs`: percurso na demonstração por perfil. Aceita `APP=` e `CHROME_BIN`, só loopback, sem rede externa, 320, 390 e 1366 px, claro e escuro. Imprime `A1 · OK · ...` por item.
- Servidor de tela: `node scripts/dev-stable.mjs <porta>`. Não recarrega sozinho quando outra pessoa salva um arquivo (o Vite comum recarrega e derruba o percurso). Reinicie para ver mudanças suas.
- Lógica pura de navegador ou servidor: `tests/api/e75-<grupo>.test.mjs`.
- `npx tsc --noEmit` e `npx tsc -p tsconfig.api.json` limpos para os seus arquivos; `npx tsx --test tests/ops-frontend.test.mjs` verde nas suas áreas.
- Prova vermelha: ao menos uma regra crítica por item deve falhar quando a trava é retirada.

## Entrega de cada grupo
`docs/prime-evolution/entrega-75/evidencias/<ID>.md` por item: o que foi feito, arquivos, regra decidida, testes que provam cada aceite, comando, resultado, o que depende de campo, como medir, como desligar.
