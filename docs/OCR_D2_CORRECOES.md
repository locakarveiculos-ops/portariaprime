# OCR D2 e correções de encomendas

## Comparação isolada

Referência A: fluxo híbrido de `c44954e`. D anterior e cenários congelados em `ocr-bench/offline`. Executar na raiz, sem `.env`, com Node 26 e dependências existentes:

```sh
node --test ocr-bench/offline/compare.test.mjs
node ocr-bench/offline/next.mjs --check
node --test tests/db/ocr-modes.test.mjs tests/db/package-corrections.test.mjs
node --import tsx --test tests/api/ocr-modes-endpoint.test.mjs tests/api/batch-worker.test.mjs
```

Os relatórios `OCR_COMPARACAO_OFFLINE.*` são históricos e o gerador original valida hashes da versão original. O novo `next.mjs` compara a mesma lógica A antes da reserva, D e D2 com hashes do motor e entradas fixados. Usa PGlite efêmero e a função real `app.ocr_d_evidence`. Confere paridade entre `decideD` e `localWithD` nas entradas com imagem simulada. Credenciais, fotos, rede e SDKs externos não são usados. Resultado detalhado: `OCR_D2.csv`.

| Regra | Erros / 44 referências | Acertos / 44 | Precisão entre sugestões verificadas | Cobertura / 50 | Revisões | Segunda leitura simulada |
|---|---:|---:|---:|---:|---:|---:|
| A | 2 | 16 | 16/18 | 19 | 25 | 6 |
| D | 0 | 11 | 11/11 | 12 | 34 | 4 |
| D2 | 0 | 15 | 15/15 | 16 | 30 | 4 |

38 casos finais anteriores, 12 cenários inéditos (6 por fluxo); 4 casos de desenvolvimento separados. Uma sugestão sem gabarito por regra. D2 preservou 11/11 acertos de D, recuperou quatro, sem trocas verificadas 5/15. D2 acertou 13 pessoas em 34 casos com referência de pessoa. Em comparação com A houve 5 revisões a mais e 2 intenções de reserva a menos. A amostra foi construída para testar falhas. Não mede economia, disponibilidade do Paddle ou precisão nas 1.775 fotos sem OCR original.

## Operação

- O `ocr_d_tenant` em `app.config` identifica um único condomínio. Só tem efeito se coincidir com o piloto ativo no híbrido e as travas existentes permitirem. Lote depende também de `hybrid_batch`. Não existe ativação automática por migration. A consulta de evidência é exclusiva do servidor para uma operação debitada do mesmo condomínio. Não há nova coleta de etiquetas. Em emergência, registrar e mudar somente `ocr_d_tenant` para `off` na administração autorizada do banco, mantendo a política híbrida anterior. Verificar `app.ocr_d_enabled(id,false)` e `app.ocr_d_enabled(id,true)`; não reverter a política geral para desligar só D2.
- D2 exige nome completo normalizado e endereço inteiro. Homônimos podem confirmar uma unidade explícita; mais de uma pessoa na mesma unidade não confirma identidade. Conflito 5/15, duas orientações ou cadastro inconclusivo exigem escolha manual. Não usar a IA para decidir conflito. Falha técnica ou dúvida visual permite uma tentativa de reserva, com a mesma validação. Conferência do porteiro obrigatória inclusive nos lotes; D2 não libera confirmação coletiva.
- Designação: proprietário da plataforma em **Super Admin › Condomínios › Ver detalhes › Designar síndico**. Escolher administrador ativo, último dia do mandato (inclusivo no fuso do condomínio) e motivo. Conferir, confirmar e reautenticar. Revogação pelo mesmo painel. Não existe designação automática. Verificar documento de nomeação antes de conceder acesso.
- **Relatórios** ou **Portaria › Histórico › Foto e rastreio › Corrigir registro**: ajustar os campos da encomenda aberta, informar motivo de 10 a 300 caracteres e revisar. Para mudar unidade, confirmar também o aviso. A troca revoga QR e links anteriores, corrige o relatório de lote, retira avisos internos indevidos e enfileira aviso à unidade nova conforme os canais habilitados. Se o envio estiver em andamento, aguardar o término; mensagens externas já aceitas não podem ser recolhidas. Em caso de conflito de versão, reabrir a encomenda. Rastreio legado de abertas continua disponível à administração. Recusadas conservam o fluxo específico de recusa.
- **Retificar registro** para finalizadas: apenas uma anotação no histórico privado; não muda custódia, comprovante, fotos, assinatura ou destinatários. Motivo e valores antes/depois permanecem na trilha privada, não no evento visível da encomenda. Corrigir um erro com nova operação auditada, nunca editar o histórico.
- Reversão: desligar D2 e revogar mandatos se necessário. Reverter o frontend a uma versão compatível sem apagar registros e manter a validação de envio dos avisos pendentes. Não restaurar o banco sobre movimentações posteriores.

## Atualização: síndico nas encomendas (migration `20261229000100`)

- Qualquer administrador ativo do condomínio corrige unidade, destinatário, transportadora e rastreio. O mandato não é mais exigido e saiu do Super Admin; a tabela e o histórico ficam.
- Senha recente só na troca de unidade. Motivo continua obrigatório e já vem preenchido com o que mudou.
- **Enviar aviso**: encomenda aguardando há 72 horas ou mais, em Encomendas › "Há mais de 72 h" e em Relatórios. Usa o lembrete existente (WhatsApp, e-mail, push e central do app), com as preferências do morador. Espera 24 horas desde o último lembrete, manual ou automático. O WhatsApp consome a franquia e tem o custo normal da Meta.
- O aviso manual não conta no limite de lembretes automáticos, mas adia o próximo automático pelo intervalo configurado.
- **Reabrir**: devolvida, cancelada ou extraviada por engano volta a aguardar retirada, sem aviso. Encomenda retirada nunca é reaberta.
- Voltar atrás: publicar a tela anterior e recriar `app.package_correction_allowed` com a exigência de mandato (texto em `20261220000200`). Nenhum dado é alterado pela migration.

### Uma rodada por decisão (migration `20261229000200`)

Antes, o automático podia sair e o síndico, ou o assistente de WhatsApp, repetir o lembrete segundos depois. Agora os três caminhos travam a mesma encomenda e usam a mesma regra (`app.package_reminder_next`):

| Quem envia | Espera |
|---|---|
| Automático | intervalo, janela e limite do condomínio, contados do último lembrete de qualquer origem |
| Painel do síndico | 24 horas desde o último lembrete de qualquer origem; primeira vez em 72 horas de portaria |
| Assistente (individual ou lote) | 30 minutos desde qualquer lembrete e 24 horas depois de um automático. **As 24 horas são proposta a validar no piloto.** |

- Sem contato nem aplicativo, nada é contado. O morador que chegar depois recebe na primeira passada.
- Histórico: `last_auto_at` só é preenchido quando a fila comprova o automático. Registro sem prova fica com origem desconhecida e segue as esperas comuns.
- Se a unidade mudar, a espera continua sendo da encomenda.
- Disputa real entre duas conexões: `PG_BIN=<pasta> node tests/lab/avisos-concorrencia.mjs`.
- Voltar atrás: publicar a tela anterior e recriar as cinco funções guardadas antes da aplicação. A coluna nova pode ficar; a versão anterior a ignora.
