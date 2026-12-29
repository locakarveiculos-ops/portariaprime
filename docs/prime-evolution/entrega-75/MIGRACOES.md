# Migrations

Nada foi aplicado fora desta máquina. O histórico hospedado não foi consultado.

## O que falta em um ambiente com a trajetória publicada

| Bloco | Arquivos | Observação |
|---|---|---|
| Entrega 51 | 15 de `20261228000100` a `20261228001000` | São anteriores às duas de 29/12, já publicadas |
| Entrega 75 | 9 de `20261230000100` a `20261230000900` | Posteriores a tudo |

Ordem: a do nome, primeiro as 15, depois as 9. `node scripts/migrations-plan.mjs <lista-de-versões-aplicadas>` calcula o que falta, com a soma de cada arquivo, e avisa quando o ambiente tem versão que o repositório não conhece.

## Por que as de 28/12 podem entrar depois das de 29/12

Cada alteração de função antiga confere o texto vigente antes de trocar e para se for diferente. As duas ordens terminam com o mesmo banco: colunas, funções, gatilhos, restrições, índices, permissões, políticas e isolamento.

## Trajetórias ensaiadas

| Trajetória | Ensaio | Prova |
|---|---|---|
| I. Instalação limpa | `tests/db/ordem-migrations.test.mjs` | Jornada completa |
| II. Publicada: sem 28/12, com 29/12 | `ordem-migrations` e `e75-migracoes` | Dados anteriores iguais; falha no meio não deixa resto; retomada termina igual |
| III. Base com os 51 | `tests/db/e75-migracoes.test.mjs` | Só as novas entram; segunda execução não faz nada |

## Funções antigas alteradas pela entrega 75

| Função | Mudança |
|---|---|
| `app.report_package_filters`, `public.report_packages`, `public.report_packages_summary` | Aceitam prazo de espera, instante de referência e situação de aviso |
| `public.ops_do` | A auditoria guarda também o registro de origem da ação. Com módulo já contratado e pausado, só as ações de encerrar (cancelar, revogar, devolver, dar saída) continuam, com o mesmo papel e a mesma restrição por funcionário |
| `public.unattended_device` | O totem recebe a oferta de ajuda, quando ligada |
| `app.booking_do`, `app.booking_close` | Aceitam vaga como recurso e travam na mesma ordem. Empresa não reserva em nome de unidade alheia; vaga de visitante só entra pelo evento ou pela portaria; limite do setor vale na agenda comum enquanto o planejador estiver ligado |
| `app.pass_sponsored` | Convite da empresa cai também quando quem aprovou perde o vínculo com o condomínio |
| `unit_memberships` | Gatilho novo: fim do vínculo encerra o calendário que a pessoa ligou |
| `app.setup_checks`, `app.setup_do` | Operação remota exige operador ativo e supervisão |
| `org_delegations`, `booking_resources` | Restrições ampliadas: um escopo e um tipo a mais |

As demais mudanças são tabelas `e75_*` e funções novas.

## Backfill

Nenhum. As tabelas novas nascem vazias. O índice novo em `notification_jobs` e os dois em `audit_logs` são criados na transação: em base grande, a tabela fica sem gravar durante a criação. Meça antes no ambiente de homologação; se passar de poucos segundos, crie os índices antes, com `create index concurrently`, usando o mesmo nome.

## Sequência futura (não executada)

1. Cópia de segurança conferida e definição atual das funções da tabela acima guardada.
2. Lista de versões aplicadas no ambiente e plano com `migrations-plan.mjs`. Versão desconhecida: parar.
3. Ensaio de cada arquivo com `begin … rollback` no ambiente de homologação.
4. Aplicar uma por vez, cada uma em transação própria com o registro da versão.
5. Conferir: 20 chaves novas desligadas, nenhuma contratação nova, contagem de encomendas, avisos e comprovantes iguais.
6. Só depois publicar o aplicativo.

O aplicativo anterior funciona com o banco expandido. O aplicativo novo com banco antigo não: o detalhe dos cartões e a situação do aviso mostram "não foi possível conferir", e o relatório por prazo falha. Por isso o banco vai primeiro.
