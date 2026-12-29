# Resultados do grupo chegadas (S2, S3, S5, S8)

Rodada de 29/12/2026, em máquina local compartilhada, só dados fictícios.

| Ensaio | Resultado |
|---|---|
| Banco, 12 casos do grupo e 2 do núcleo, com as migrations de todos os grupos | 14 de 14 |
| Banco, grupo, núcleo, `ops-ocupacao` e `ops-gestao`, com `PP_E75=chegadas` | 18 de 18 |
| Leitor de iCalendar e fonte com provedor falso | 8 de 8 |
| Navegador na demonstração, claro e escuro, 320, 390 e 1366 px | 30 de 30, sem erro de console ou de rede |

## Prova vermelha: cada trava retirada fez o ensaio falhar (8 de 8)
- S2: conferência do convite no link; conferência do texto.
- S3: exigência de anfitrião ou responsável; revogação ao mudar o horário.
- S5: comparação de versão; lista de hosts autorizados.
- S8: bloqueio do agendamento direto; encerramento pelo estado da ordem.

## Não executado aqui
- As 5 disputas de `tests/lab/e75/chegadas.mjs` precisam do PostgreSQL real e ficam com quem integra.
- Nenhuma fonte de calendário real foi lida.
