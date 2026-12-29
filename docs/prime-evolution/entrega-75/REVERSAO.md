# Reversão

| Situação | Ação | O que acontece com os dados |
|---|---|---|
| Uma melhoria atrapalhou | Síndico pausa em Recursos e acessos, ou Super Admin desliga o módulo | Menu, consulta e rotina param. Expiração, revogação e histórico autorizado continuam |
| Correção ou pop-up com defeito | Voltar o aplicativo para a versão anterior | O banco expandido atende a versão anterior |
| Versão inteira | Voltar o aplicativo na Vercel para `91d8ab4` | Registros novos ficam guardados e reaparecem quando a versão nova voltar |
| Migration falhou no meio | Nada a desfazer: o arquivo inteiro volta | Corrigir e retomar do mesmo arquivo |
| Banco | Não apagar tabelas nem restaurar cópia antiga sobre dados novos | Corrigir para frente, com migration nova |

## Voltar a Vercel não desfaz o banco

A volta do aplicativo é segura porque as mudanças são aditivas. O que muda de comportamento mesmo com o aplicativo anterior:

- a auditoria das áreas ganha um campo;
- o aceite da operação remota exige operador e supervisão;
- empresa não reserva em nome de unidade que não é dela;
- convite da empresa cai quando quem aprovou deixa o condomínio;
- cancelar, revogar e devolver continuam com o módulo pausado.

São recusas ou liberações do servidor com mensagem própria. Nenhuma muda o formato que a tela anterior lê.

## Filas em andamento

- Avisos: a fila é a mesma. Voltar não repete nem perde aviso.
- Pedidos de retirada, ajuda e credenciais de tarefa: param de ser criados. Os abertos expiram pela rotina, que segue no banco.
- Links de guia e de carga: a versão anterior não tem a página. O visitante deve ser orientado pela portaria.

## Interromper a publicação se

- total do cartão for diferente da lista;
- qualquer pessoa enxergar dado de outro condomínio;
- aviso repetido, encomenda duplicada ou fila parada;
- erro 5xx acima do normal por 10 minutos.

Desfazer nesta máquina: a branch `feat/prime-75-rc-1` é independente. `git worktree remove ../portariaprime-75` descarta a cópia sem tocar nas demais (remova antes o vínculo `node_modules` com `cmd /c rmdir node_modules`).
