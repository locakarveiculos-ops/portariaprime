# Bases e integração

Estado hospedado: **produção não verificada** nesta entrega. As afirmações sobre produção abaixo vêm dos registros da publicação de 29/12/2026, não de consulta nova.

## Versões localizadas

| Origem | Revisão | Conteúdo |
|---|---|---|
| Publicada, segundo o registro de 29/12 | `91d8ab4` | Interface Atlântico, sem os 51 itens. Inclui `20261229000100` e `20261229000200` |
| Integrada local | `e64b38d` (`feat/ux-atlantico-portaria`) | V4, V5, 51 itens, síndico nas encomendas, avisos e Atlântico |
| Base comum das duas | `de4c7fa` | Avisos: uma rodada |
| Entrega 51 | `5402f1a` (`feat/prime-51-integrada`) | Já contida em `e64b38d` |
| V5 (vídeo) | `afb84a3` (`feat/prime-video-v5`) | Já contida em `e64b38d` |

## Árvore

`91d8ab4` + `e64b38d` = `4e08349`, primeira revisão desta branch. Os três commits da publicada são uma redução das telas integradas (mesmas peças sem os módulos novos).

## Decisões da união

| Arquivo | Conflito | Decisão |
|---|---|---|
| 8 telas da portaria, `nav.tsx`, `help.ts` | Publicada sem módulos, integrada com módulos | Mantida a integrada, que contém a publicada |
| `tests/e2e/ux-atlantico.mjs`, `portaria-morador-prime.mjs` | Versão reduzida e completa | Mantida a completa |
| `tests/pwa-update.mjs` | Câmeras ou Visitantes | Unidas: o ensaio passa pelas duas |
| `package.json`, `TenantDetailModal.tsx`, `package-corrections.mjs` | Conflitos históricos | Já resolvidos em `3b2cab3`; conferidos: nenhuma suíte ficou fora das listas |

## O que mudou no código compartilhado

- Relatório de encomendas: filtro por tempo decorrido e conjunto de aviso.
- Aviso manual: sem resposta do servidor, só o reenvio fica bloqueado.
- Recebimento, lote e retirada: situação do aviso no lugar de "moradores avisados".
- Diálogo comum: aceita cabeçalho e aparência próprios. Sem eles, é o de antes.
- Arnês de banco: guarda a base migrada em cópia pela soma do conteúdo dos arquivos.
- Ensaios da entrega 51 com data fixa venceram em 29/12/2026. O contrato fictício passou a começar antes; nenhuma asserção foi retirada.

## Preservado

Preços, planos, contratos, cobrança, login, vídeos, textos comerciais, modos de leitura de etiqueta, foto de retirada, gateway e regras de aviso. `package-lock.json` não mudou: nenhum pacote novo.
