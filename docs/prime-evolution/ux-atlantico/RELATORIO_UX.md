# Interface Atlântico: relatório da entrega local

28/12/2026. Só código local. Nada foi publicado, ativado ou alterado em produção.

## Falhas, impedimentos e pendências

1. **Duas jornadas falham, e já falhavam na versão anterior** (repetidas nela, param no mesmo ponto):
   - `assistant-demo`: o simulador do assistente no WhatsApp não aparece onde o teste espera.
   - `public-pages`: procura o plano "Profissional", que não existe mais na página de planos.
   Não foram corrigidas: planos e assistente estão fora do pedido.
2. **Sete jornadas só rodam com o Vite.** Elas leem ou substituem arquivos do código-fonte, que o build não serve: `resident-qr-contrast`, `package-release-demo`, `pickup-photo-camera`, `pickup-photo-kiosk`, `portaria-ocr-review`, `batch-forty`, `announcement-video-popup-demo`. Todas passaram com o Vite.
3. **Não executados nesta revisão:** vídeo de DVR (`prime-dvr`, `prime-media`) e os testes Go do gateway. O gateway é idêntico ao da base; as telas de câmera foram alteradas e só foram conferidas em simulação.
4. **Não ensaiado de ponta a ponta:** sessão que expira com a tela aberta, microfone negado durante uma ligação real, etiqueta de baixo contraste com foto real.
5. **Três testes ignorados** por falta de arquivo externo: um de banco (definições de produção) e dois de API (planilhas reais de moradores).
6. **Homologação externa** (25 itens da matriz) continua pendente e aparece em coluna própria do CSV. Nenhum teste visual homologa DVR, portão, interfone ou provedor.

Esta entrega não está declarada pronta para produção.

## Onde está

| | |
|---|---|
| Pasta | `Documents/Projetos/portariaprime-ux` |
| Branch | `feat/ux-atlantico-portaria` (local, sem push) |
| Base | `3b2cab3` (versão unificada: Encomendas do síndico, correção do aviso repetido, V4, V5 e os 51 itens) |
| Código do produto testado | `f3cfe89` |
| Testes corrigidos | `d65a141` (não muda `src`, `api`, `supabase` nem `gateway`) |

**A base contém bem mais que a interface.** Publicar esta branch levaria também V3, V4, V5, os 51 itens e 15 migrations da entrega 51, ainda não aplicadas em produção segundo os registros. O visual isolado exigiria montar e testar outra versão a partir de `de4c7fa`.

### Abrir a prévia, sem credencial real

No PowerShell, dentro da pasta:

```powershell
$env:VITE_SUPABASE_URL='https://e2e-teste.supabase.co'; $env:VITE_SUPABASE_ANON_KEY='anon-e2e'
node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 3100
```

- Porteiro: `http://127.0.0.1:3100/c/demonstracao/visitantes?perfil=porteiro`
- Síndico: `http://127.0.0.1:3100/c/demonstracao/painel?perfil=admin`

### Desfazer só este trabalho

A base está intacta na branch `feat/prime-51-unificada`. Para desfazer uma parte, use `git revert <commit>` nesta branch. Para abandonar tudo, basta não usar a branch.

## O que mudou

### Porteiro
- Menu por tarefa (Atendimento, Plantão, Segurança, Comunidade e agenda, Gestão, Configuração e apoio) no lugar da lista única. No celular: Central, Encomendas, Visitantes, Convites e Mais.
- **Visitantes:** três ações grandes, busca sem acento nem separador, filtro por tipo, "X de Y" e saída na própria linha.
- **Saída:** uma confirmação curta com nome, unidade e entrada. "Voltar" não grava; clique duplo gera um registro.
- Convites, Ocorrências, Histórico e Portões e câmeras saíram das abas e têm título próprio, com os mesmos endereços.
- **Encomendas:** mesmas etapas de antes, com ações maiores e lista única. A arte da faixa saiu da portaria.
- **Central:** ações primeiro para o porteiro; números levam à lista.

### Síndico
- Painel preservado, com "Abrir atendimento". Mesmo menu por tarefa, título no conteúdo e barra inferior no celular.
- Na Central, os números vêm antes das ações.
- Relatórios, auditoria e aparelhos viram cartões abaixo de 780 px. "Limpar filtro" de Relatórios agora limpa de fato.

### Áreas da equipe, câmeras, acesso, interfonia e central remota
- Listas agrupadas por prioridade ou situação, com ação principal primeiro e rodapé do formulário sempre à vista.

### Morador, totem e páginas públicas
- Início, histórico, visitas, notificações, conta e ajuda do morador, login e termos: idênticos, elemento a elemento.
- Serviços e Interfone do morador usam as mesmas peças novas das áreas.
- O totem da equipe segue o novo visual de Encomendas; o totem público não mudou.

### Diferenças de comportamento, só de interface
- Formulário preenchido não fecha com toque fora; o primeiro Esc avisa e o segundo descarta.
- O foco volta ao botão que abriu o pop-up. No convite, vai direto ao campo do código.
- Tela de módulo desligado não consulta mais o servidor (`visitor_list`, `concierge_overview`).

## Prova de que as funções foram preservadas

- **Chamadas:** nenhuma chamada nova por tela, em dois contratos e dois perfis. No código, `visitor_check_out` passou de 3 pontos para 1 e `visitor_pass_revoke` de 1 para 2 (telas do morador e da equipe separadas).
- **Ações:** inventário de 160 telas antes e depois. Nenhuma ação sem equivalente. As 129 mudanças de lugar são as pedidas: abas que viraram menu, chegada só no atendimento, tutorial no menu lateral. As 3 diferenças restantes são telas indisponíveis na demonstração, iguais nas duas versões.
- **Escritas:** abrir 48 destinos do porteiro e 64 do síndico não gravou nada.
- **Fora do alcance:** `api`, `supabase`, `gateway`, `public`, dependências e service worker sem alteração.

## Testes

| Verificação | Resultado | Revisão |
|---|---|---|
| `npm run typecheck` (o `lint` é o mesmo comando) | aprovado | f3cfe89 |
| `npm run build` | aprovado | f3cfe89 |
| `npm run test:db` | 334: 333 aprovados, 0 falhas, 1 ignorado | f3cfe89 |
| `npm run test:operations`, `test:pwa` e troca da versão publicada | aprovados | f3cfe89 |
| 38 jornadas de tela | 36 aprovadas, 2 falham como na base | f3cfe89 |
| `ops-areas` | 154 de 154 telas, sem erro de página | f3cfe89 |
| `npm run test:api` | 430: 428 aprovados, 0 falhas, 2 ignorados | d65a141 |
| `npm run test:prime51:stack` | 14 de 14 ensaios | d65a141 |
| Carga | 3 rodadas aprovadas | d65a141 |
| Disputa de avisos | 39 de 39 com uma rodada só | d65a141 |
| Restauração livre e com carga | aprovadas: 317 tabelas, 81 objetos | d65a141 |
| `tab-switch` | aprovado, com o Chrome instalado | d65a141 |

As 24 combinações de empreendimento e operação passaram no banco e na tela. Larguras conferidas: 320, 360, 390, 676 (equivale a zoom de 200%), 768, 1024, 1352, 1366, 1440 e 1920, nos dois temas.

### Falhas do relato anterior

- **`supabase-real` e `totem`:** passaram nas duas execuções da bancada. O 504 não se repetiu, então a hipótese de lentidão não foi confirmada nem descartada.
- **Divergência visual em `journey`:** não era lentidão. O teste procurava "Retirada por" na página inteira e havia dois textos iguais: o do comprovante e o do resumo atrás dele. Com a máquina rápida, passava antes de o segundo aparecer. Agora procura dentro do comprovante.

### Defeitos meus, achados e corrigidos

- Fundo do pop-up do morador não cobria a tela no computador.
- Selo "Oficial" com contraste abaixo do mínimo.
- Data cortada em 1080 px; textos cortados em 320 px.

### Testes adaptados, sem perder conferência

- Abas de Visitantes: agora o teste abre o destino pelo menu.
- Saída: o teste passou a conferir também "Voltar".
- Cores, larguras e barra inferior: novos valores aprovados.
- Esc em formulário preenchido: dois toques.
- Tutorial: aceita o alvo passado por propriedade.
- Proxy da bancada local: não cai mais quando uma conexão é cortada.
- Novo: `tests/e2e/ux-atlantico.mjs`.

## Achados da base, não alterados

- `visitor_list` devolve as 200 visitas mais recentes: em condomínio muito movimentado, uma visita antiga ainda aberta pode não aparecer.
- Marcadores do mapa de câmeras apareciam fora do ponto no build. Corrigido, por ser só visual.
- O síndico não recebe o aviso de chamada do interfone fora da tela de Interfonia.
- A espera entre avisos e quem pode corrigir, avisar ou reabrir seguem a regra da base.

## Arquivos

- `COBERTURA_UX.csv`: 86 linhas, os 51 itens e as telas extras.
- `evidencias/capturas`: 60 comparações antes, depois e referência, com dados fictícios.
- `evidencias/resultados.txt` e `resultados.json`: resultado de cada teste.
- `evidencias/inventario-comparado.txt` e `chamadas-comparadas.txt`.
