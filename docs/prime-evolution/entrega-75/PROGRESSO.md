# Entrega 75 · progresso

Branch `feat/prime-75-rc-1`, worktree `../portariaprime-75`. Nada publicado. Atualize a cada grupo.

| Data | Etapa | Revisão | Situação |
|---|---|---|---|
| 29/12/2026 | Base: união da versão integrada (`e64b38d`) com a publicada (`91d8ab4`) | `4e08349` | Feita. Telas publicadas são redução das integradas; mantidas as integradas |
| 29/12/2026 | Estrutura comum: 20 capacidades desligadas, menu, demonstração, sementes, arnês | `8398964` | Feita |
| 29/12/2026 | Cinco frentes em paralelo: encomendas, rotina, chegadas, decisão, plataforma | em curso | Migrations reservadas `20261230000200` a `…000600` |
| 29/12/2026 | E1, E2, E3 na integração | em curso | |

## Retomar
1. `git -C ../portariaprime-75 status --short` e `git log --oneline -8`.
2. Ler `GUIA.md`, este arquivo e `MATRIZ_75.csv`.
3. Frentes sem `evidencias/<ID>.md` ainda não terminaram.
4. Depois: `node scripts/ops-demo-samples.mjs`, `npm run test:prime75`, migrations I a III, bancada, revisão independente, matriz e pareceres.
