/** Leitura dos indicadores das áreas para o pop-up da administração: como o número é formado e o que ele pede. Sem IA. */
import type { Decision } from '../components/insight/logic';

/** calc: como é formado. act: o que fazer quando passa de zero (sem act, só acompanhar). why: motivo. go: rótulo e destino. */
export interface Note { calc: string; act?: string; why: string; go?: [string, string] }
export const NOTES: Record<string, Note> = {
  // Recibo de lote
  'Protocolos em 30 dias': { calc: 'Protocolos emitidos nos últimos 30 dias.', why: 'Compare com o número de lotes: lote sem protocolo não tem prova do que foi contado.' },
  'Volumes contados': { calc: 'Soma do que a portaria contou no balcão nos protocolos dos últimos 30 dias.', why: 'É a base das divergências por mil volumes.' },
  'Divergências por mil volumes': { calc: 'Diferença entre declarado e contado na emissão, dividida pelos volumes contados e multiplicada por mil. Correção posterior não apaga a divergência inicial.', act: 'Ver qual entregador concentra as faltas', why: 'Falta repetida do mesmo entregador se resolve na origem, não no balcão.' },
  'Tempo de balcão (mediana)': { calc: 'Do início do lote à emissão do protocolo. Metade dos lotes leva até esse tempo.', why: 'Se subir, veja se a contagem espera a leitura das fotos: o protocolo pode sair antes dela.' },
  // Estou chegando
  'Pedidos em 30 dias': { calc: 'Pedidos de separação criados por moradores nos últimos 30 dias.', why: 'Mostra se os moradores conhecem o recurso.' },
  Retirados: { calc: 'Pedidos em que a retirada aconteceu dentro do prazo.', why: 'Divida pelos pedidos para saber quanto da separação valeu a pena.' },
  'Desistências': { calc: 'Pedidos cancelados pelo próprio morador antes de vencer.', act: 'Conferir os volumes que voltam ao local', why: 'Cada desistência pede uma reconferência da estante.', go: ['Abrir Estou chegando', 'areas?a=estou-chegando'] },
  Vencidos: { calc: 'Pedidos em que ninguém veio no prazo.', act: 'Lembrar os moradores do prazo', why: 'Separação sem retirada ocupa o balcão e tira o volume do lugar.', go: ['Escrever comunicado', 'comunicados'] },
  'Do pedido à retirada (mediana)': { calc: 'Tempo entre o aviso do morador e a baixa. Metade dos casos fica abaixo.', why: 'Use para sugerir o tempo certo ao morador.' },
  // Etiqueta conferida
  'Fotos medidas em 30 dias': { calc: 'Fotos de lote conferidas no aparelho antes do envio.', why: 'É a base das comparações abaixo.' },
  'Com aviso': { calc: 'Fotos com falta de nitidez, corte, reflexo ou possível repetição.', act: 'Orientar a equipe a refazer a foto', why: 'A foto refeita na hora evita conferência depois que o entregador saiu.' },
  'Com aviso que foram à revisão': { calc: 'Das fotos avisadas e já lidas, quantas precisaram de conferência manual.', why: 'Se for bem maior que nas fotos sem aviso, o aviso está acertando.' },
  'Sem aviso que foram à revisão': { calc: 'Das fotos sem aviso e já lidas, quantas precisaram de conferência manual.', why: 'É a comparação do número anterior.' },
  'Repetição provável': { calc: 'Fotos muito parecidas com outra do mesmo lote, pelo código ou pelo desenho.', act: 'Conferir se são volumes diferentes', why: 'Caixas iguais também disparam o aviso. Quem decide é a portaria.', go: ['Abrir a portaria', 'portaria'] },
  'Repetição confirmada': { calc: 'Das repetições prováveis, quantas a portaria descartou como duplicadas.', why: 'Mostra quanto o aviso acerta.' },
  'Revisões por mil': { calc: 'Conferências manuais para cada mil fotos medidas.', why: 'Deve cair com fotos melhores.' },
  'Leituras pagas por mil': { calc: 'Leituras cobradas pelo provedor para cada mil fotos.', why: 'Foto ruim costuma gerar leitura extra.' },
  // Pré-aviso
  'Sugestões em 30 dias': { calc: 'Vezes em que o rastreio informado pelo morador indicou um endereço para conferir.', why: 'Mostra o uso do pré-aviso.' },
  'Endereço confirmado': { calc: 'Sugestões em que o destino final foi o endereço indicado.', why: 'Quanto mais perto do total, mais confiável é o pré-aviso.' },
  'Era outra unidade': { calc: 'Sugestões em que a conferência terminou em outra unidade.', act: 'Reforçar a conferência pela etiqueta', why: 'O pré-aviso só sugere. A etiqueta na mão continua valendo mais.' },
  Conflitos: { calc: 'Rastreio informado por mais de uma unidade.', act: 'Decidir pelo endereço da etiqueta', why: 'O sistema não escolhe entre duas unidades.', go: ['Abrir pré-avisos', 'areas?a=pre-aviso'] },
  'Tempo para resolver (mediana)': { calc: 'Da sugestão até o destino definido.', why: 'Compare com o tempo das conferências comuns.' },
  // Resumo do turno
  'Em aberto': { calc: 'Pendências que continuam abertas agora, de todas as origens.', act: 'Definir responsável e prazo', why: 'Pendência com dono atravessa a troca de turno sem se perder.' },
  'Sem responsável': { calc: 'Pendências abertas sem ninguém definido.', act: 'Escolher quem cuida de cada uma', why: 'Sem dono, ninguém responde pelo prazo.' },
  Novidades: { calc: 'O que é novo, mudou de situação ou de responsável desde o último aceite.', act: 'Ler antes de assumir o turno', why: 'É o que o turno anterior não tinha quando passou o serviço.' },
  Encerrados: { calc: 'O que foi concluído desde o último aceite. A tela mostra os 40 mais recentes.', why: 'Informativo: nada a fazer.' },
  'Volumes recebidos': { calc: 'Encomendas recebidas desde o último aceite.', why: 'Compare com os entregues para saber se o estoque cresceu no turno.' },
  'Volumes entregues': { calc: 'Encomendas retiradas desde o último aceite.', why: 'Compare com os recebidos.' },
  // Previsão de lotação
  'Guardados agora': { calc: 'Encomendas nesta guarita neste momento.', why: 'É o ponto de partida da previsão.' },
  Capacidade: { calc: 'Soma da capacidade cadastrada nas estantes desta guarita.', why: 'Se mudou alguma estante, atualize: a previsão usa esse número.', go: ['Ajustar locais', 'configuracoes?m=operacao'] },
  'Estantes cheias': { calc: 'Estantes desta guarita no limite da capacidade.', act: 'Distribuir ou liberar as estantes cheias', why: 'Volume fora do lugar demora mais para ser achado.', go: ['Ver ocupação', 'configuracoes?m=operacao'] },
  'Horas acima da capacidade em 28 dias': { calc: 'Horas em que o volume guardado passou da capacidade nos últimos 28 dias.', act: 'Aumentar o espaço ou acelerar a retirada', why: 'Se repete, não é pico: é falta de espaço.', go: ['Ver paradas', 'relatorios?status=PENDENTES&antigas=1'] },
  // Chegadas
  'Guias enviados em 30 dias': { calc: 'Guias de trajeto criados para visitas nos últimos 30 dias.', why: 'Mostra o uso do guia.' },
  'Chegaram por outra guarita': { calc: 'Visitas com guia que entraram em guarita diferente da indicada.', act: 'Rever a guarita indicada no guia', why: 'Se muita gente erra, o texto ou a placa não estão claros.', go: ['Abrir setores e acessos', 'areas?a=setores'] },
  'Desvios anotados': { calc: 'Desvios de trajeto registrados pela portaria.', act: 'Ajustar a orientação do trajeto', why: 'Desvio repetido no mesmo ponto pede sinalização.' },
  'Ligações sobre o trajeto': { calc: 'Ligações sobre o caminho, anotadas pela portaria.', why: 'Deve cair quando o guia funciona.' },
  'Reuniões em 30 dias': { calc: 'Reuniões com lista de convidados nos últimos 30 dias.', why: 'Mostra o uso pelas empresas.' },
  'Tempo médio para cadastrar': { calc: 'Do rascunho à aprovação da lista, em média.', why: 'Lista colada de uma vez é mais rápida do que nome por nome.' },
  'Crachás sem devolução': { calc: 'Crachás de reunião entregues e ainda sem baixa.', act: 'Cobrar a devolução', why: 'Crachá na rua precisa ser recolhido ou bloqueado.' },
  'Reservas canceladas com convite ativo': { calc: 'Reservas que caíram no calendário, mas cuja estadia continua valendo.', act: 'Pedir a decisão do anfitrião', why: 'Enquanto ninguém decide, o hóspede ainda pode entrar.' },
  'Convites ativos de estadia encerrada': { calc: 'Convites que continuam válidos depois do fim da estadia. O esperado é zero.', act: 'Revogar os convites', why: 'Acesso sem estadia vigente não deveria existir.', go: ['Ver convites', 'visitantes?aba=convites'] },
  'Tempo médio para decidir': { calc: 'Da mudança no calendário até a decisão do anfitrião.', why: 'Mudança em cima da hora precisa de resposta rápida.' },
  'Autorizações ativas de ordem encerrada': { calc: 'Credenciais ainda ativas de ordem de serviço já concluída ou cancelada. O esperado é zero.', act: 'Encerrar as credenciais', why: 'O prestador não tem mais motivo para entrar.' },
  'Entradas de prestador sem vínculo em 30 dias': { calc: 'Entradas de prestador sem ordem, unidade ou empresa ligada.', act: 'Pedir a ordem de serviço na chegada', why: 'Sem vínculo, ninguém responde pela entrada.', go: ['Ver histórico', 'visitantes?aba=historico'] },
  // Eventos e docas
  'Tentativas de reserva': { calc: 'Confirmações de evento tentadas nos últimos 90 dias.', why: 'É a base dos conflitos.' },
  'Conflitos evitados': { calc: 'Tentativas recusadas porque algum recurso já estava ocupado.', why: 'Cada uma seria uma reserva dupla.' },
  'Conflitos por 100 eventos': { calc: 'Conflitos evitados para cada cem tentativas.', act: 'Rever horários ou recursos mais disputados', why: 'Número alto mostra procura maior que a oferta.', go: ['Abrir agenda', 'areas?a=agenda'] },
  Atendimentos: { calc: 'Cargas atendidas nesta doca nos últimos 30 dias.', why: 'Compare as docas entre si.' },
  'Espera mediana': { calc: 'Da chegada à entrada na doca. Metade espera até esse tempo.', act: 'Espaçar os horários desta doca', why: 'Espera longa forma fila na rua.', go: ['Abrir agenda', 'areas?a=agenda'] },
  'Atendimento mediano': { calc: 'Da entrada na doca à saída.', why: 'Use como duração da reserva.' },
  Reagendamentos: { calc: 'Cargas que mudaram de horário.', why: 'Muitas mudanças pedem confirmação mais perto do dia.' },
  // Regimento
  Consultas: { calc: 'Perguntas feitas nos últimos 90 dias.', why: 'Mostra o que os moradores procuram.' },
  'Respondidas com fonte': { calc: 'Perguntas em que um documento vigente trouxe o trecho.', why: 'O restante foi para uma pessoa.' },
  'Enviadas a uma pessoa': { calc: 'Perguntas sem trecho seguro ou com trechos em conflito.', act: 'Responder e publicar a regra que falta', why: 'Dúvida repetida mostra o que o regimento não diz.', go: ['Abrir documentos', 'areas?a=documentos'] },
  'Fonte certa': { calc: 'Respostas que o morador marcou como certas.', why: 'Conferência feita por quem perguntou.' },
  'Fonte errada': { calc: 'Respostas que o morador marcou como erradas.', act: 'Revisar o texto desses documentos', why: 'Título e artigo claros melhoram a busca.', go: ['Abrir documentos', 'areas?a=documentos'] },
  // Consumo
  Desvios: { calc: 'Consumo fora do padrão que persistiu, nos últimos 180 dias.', act: 'Conferir se há inspeção pendente', why: 'Desvio que persiste pode ser vazamento.' },
  'Perdas confirmadas': { calc: 'Desvios em que a inspeção encontrou perda.', why: 'Guarde a causa: ela ajuda na próxima vez.' },
  'Alarmes falsos': { calc: 'Desvios em que a inspeção não encontrou problema.', act: 'Ajustar a sensibilidade do medidor', why: 'Alarme falso repetido faz a equipe ignorar o verdadeiro.' },
  'Tempo até inspeção': { calc: 'Da abertura do desvio até alguém olhar o local. Metade dos casos fica abaixo.', why: 'Quanto menor, menor a perda.' },
  // Laudo
  'Funções que funcionaram': { calc: 'Ensaios vigentes com resultado positivo, por função e canal.', why: 'Só isto pode ser prometido.' },
  'Sem evidência ou vencidas': { calc: 'Funções nunca ensaiadas, ou cujo ensaio deixou de valer por troca de modelo, versão ou canal.', act: 'Refazer os ensaios que faltam', why: 'Sem ensaio, o laudo não comprova a função.' },
  'Promessas sem evidência': { calc: 'Funções prometidas na proposta sem ensaio que comprove.', act: 'Ensaiar ou retirar da proposta', why: 'Promessa sem prova vira contestação.' },
  'Concluídas na primeira visita': { calc: 'Instalações concluídas sem retorno.', why: 'O motivo de cada retorno fica no equipamento.' },
  // Resultado
  'Encomendas recebidas': { calc: 'Encomendas recebidas no mês escolhido.', why: 'É a base do custo por mil operações.' },
  'Encomendas retiradas': { calc: 'Encomendas retiradas no mês escolhido.', why: 'Se ficar abaixo das recebidas, o estoque cresceu.' },
  Visitas: { calc: 'Entradas registradas no mês, sem as recusadas.', why: 'Compare com os meses anteriores.' },
  'Atendimentos remotos': { calc: 'Chamadas atendidas pela central no mês.', why: 'Zero pode ser recurso não contratado.' },
  'Ocorrências': { calc: 'Ocorrências abertas no mês.', act: 'Ver quais continuam sem encerramento', why: 'Ocorrência sem fechamento perde o histórico.', go: ['Abrir ocorrências', 'visitantes?aba=ocorrencias'] },
  'Total de operações': { calc: 'Soma de recebidas, retiradas, visitas, atendimentos remotos e ocorrências do mês.', why: 'É o divisor do custo por mil operações.' },
  'Avisos com falha definitiva': { calc: 'Avisos do mês que falharam em todas as tentativas, sobre o total de avisos.', act: 'Corrigir os contatos com falha', why: 'O morador continua sem aviso até corrigir.', go: ['Ver diagnóstico', 'configuracoes?m=integracoes'] },
  'Comprovantes com falha': { calc: 'Retiradas do mês cujo PDF não foi gerado, sobre o total de comprovantes.', act: 'Gerar os comprovantes de novo', why: 'A retirada está registrada. Falta só o arquivo.', go: ['Ver diagnóstico', 'configuracoes?m=integracoes'] },
  'Contestações por mil retiradas': { calc: 'Contestações abertas no mês para cada mil retiradas.', act: 'Ver as contestações abertas', why: 'Contestação sem resposta desgasta a confiança na portaria.', go: ['Abrir contestações', 'areas?a=contestacoes'] },
  'Encomendas há 72 h ou mais': { calc: 'Encomendas paradas há 72 horas ou mais neste momento.', act: 'Avisar quem ainda não retirou', why: 'Encomenda parada ocupa espaço e aumenta o risco de extravio.', go: ['Ver lista', 'relatorios?status=PENDENTES&antigas=1'] },
  'Ocorrências abertas': { calc: 'Ocorrências sem encerramento neste momento.', act: 'Definir responsável e prazo', why: 'Ocorrência sem dono não se resolve.', go: ['Abrir ocorrências', 'visitantes?aba=ocorrencias'] },
  'Tarefas vencidas': { calc: 'Tarefas do plantão com prazo passado neste momento.', act: 'Repassar ou concluir', why: 'Prazo vencido sem resposta passa de turno em turno.', go: ['Abrir plantão', 'areas?a=plantao'] },
  'Pedidos de visita respondidos': { calc: 'Pedidos feitos pela portaria e respondidos nos últimos 30 dias, por qualquer meio.', why: 'É a base dos outros dois.' },
  'Respondidos pelo aplicativo': { calc: 'Dos pedidos respondidos, quantos o morador resolveu sozinho no aplicativo.', why: 'Quanto maior, menos ligações para a portaria.' },
  'Tempo até responder (mediana)': { calc: 'Do pedido até a resposta. Metade fica abaixo.', why: 'É o tempo que o visitante espera no portão.' },
  // Continuidade
  'Tempo para detectar': { calc: 'Do início da falha até o sistema perceber. Metade dos casos fica abaixo.', why: 'Depende do intervalo do sinal de cada equipamento.' },
  'Tempo para assumir': { calc: 'Da detecção até alguém assumir o chamado.', why: 'Se crescer, reveja a escala de plantão.', go: ['Abrir alertas e plantão', 'areas?a=alertas'] },
  'Tempo para recuperar': { calc: 'Do início da falha até o sinal voltar.', why: 'Inclui o tempo de visita técnica.' },
};
const EMPTY = /^(—|sem |não cadastrad|ainda não)/i;
export function planOf(note: Note | undefined, value: string): Decision | undefined {
  if (!note) return undefined; const steps = note.go ? [{ label: note.go[0], to: note.go[1] }] : [], n = Number((value.match(/\d+(?:[.,]\d+)?/)?.[0] || '').replace(/\.(?=\d{3})/g, '').replace(',', '.'));
  if (EMPTY.test(value)) return { title: 'Ainda sem base', why: 'Faltam registros para calcular. Sem dado não é zero.', tone: 'neutral', steps };
  if (!note.act) return { title: 'Só acompanhar', why: note.why, tone: 'accent', steps };
  return n > 0 ? { title: note.act, why: note.why, tone: 'warning', steps } : { title: 'Nada pendente aqui', why: 'O número está em zero.', tone: 'success', steps: [] };
}
