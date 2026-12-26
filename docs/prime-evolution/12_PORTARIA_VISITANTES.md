# 12 · Portaria + Visitantes (V3)

Migration `20261217000100_portaria_v3.sql`, aditiva. Telas em `src/pages/tenant/portaria/LiveBoard.tsx`, `ConciergeParts.tsx`, `VisitantesPage.tsx` e `resident/ContaPage.tsx`.

## Central da portaria ao vivo

- **Turno:** assumir, encerrar com nota de passagem e resumo automático (dentro / encomendas aguardando / ocorrências abertas), e "Li a passagem" pelo próximo porteiro.
  - Assumir com turno de outro aberto encerra o anterior com nota automática "sem passagem formal".
  - O turno não bloqueia nenhuma operação.
- **No condomínio agora:** quem registrou, canal, placa, tempo e **permanência excedida** (configurável, padrão 12 h, ou convite vencido). Saída em um toque.
- **Esperados nas próximas 12 h:** com janela de dias e horário e o aviso "Fora do horário agora".
- **Ocorrências abertas**, por gravidade.
- **Busca única:** unidade, morador, visitante (com "Dentro" e Saída) e placa. Atalho `/`.
- **Resumo da unidade:** moradores, recados, convites válidos, quem está dentro e veículos, com "Registrar entrada nesta unidade".
- **Conexão:** "Atualizado há X s", "Atualização atrasada" e "Sem conexão". Nunca finge estar ao vivo.
  - Atualiza a cada 15 s com a tela visível (consulta; sem push em tempo real).

## Visitantes

**Convite:**
- dias da semana e faixa de horário no fuso do condomínio (faixa que cruza a meia-noite incluída);
- placa;
- regras de validade e usos do P1 mantidas.

**Entrada (QR ou manual):**
- placa normalizada (AAA1A23/AAA1234);
- canal de autorização (interfone, app, WhatsApp, telefone, presencial, lista; QR = "qr");
- condomínio restrito não registra nova entrada;
- a mesma pessoa não entra duas vezes sem saída;
- chave repetida (inclusive simultânea) devolve o mesmo registro.

**Bloqueios** (`approve`):
- buscar cadastro, bloquear com motivo, liberar;
- a entrada de bloqueado fica registrada como negada;
- o morador não vê nem o motivo nem a tentativa.

**Histórico:**
- filtro por tipo, unidade e período (até 93 dias);
- "por quem" registrou;
- exportação CSV (até 1.000 linhas, `;` e BOM UTF-8, células iniciadas por `= + - @` neutralizadas).

**Configurações:** permanência máxima e retenção de dados de visitantes, de 30 a 1.825 dias (padrão 365).

## Veículos (módulo Garagem)

- O morador cadastra placas da própria unidade, até 6.
- A placa é única por condomínio (a mesma placa pode existir em outro condomínio).
- Remover = desativar; o histórico de visitas com placa continua íntegro.

## LGPD

**Retenção** (`concierge_retention`, worker diário às 03:17 UTC):
- visitas além do prazo ficam anônimas (nome, empresa, notas, autorizador, placa); data, unidade e tipo permanecem para estatística;
- convites vencidos e cadastros sem visita no prazo são removidos;
- **bloqueados permanecem** (decisão da administração com justificativa);
- quem está dentro não perde o cadastro.

**Minimização:** documento só com os 4 últimos dígitos (P1); sem foto do visitante.

## Pendente

- Tours e artigos de ajuda das telas novas.
- Aviso push/WhatsApp de visitante ao morador: hoje é só a caixa interna.
- Aprovação do morador pelo app para entrada manual.
- Relatório em PDF.
