-- =============================================================================
-- Entrega 75 · núcleo. Estritamente aditiva. Uma capacidade por melhoria, todas desligadas por padrão e por condomínio.
-- As quatro verificações continuam as da entrega 51 (contrato, configuração, pessoa, aptidão) em app.module_enabled.
-- As correções E1 a E4 não dependem destas chaves.
-- =============================================================================
insert into public.module_catalog (key, name, description, phase, requires_hardware, default_on, available, sort) values
  ('batch_receipt', 'Recibo de lote com ressalvas', 'Compara o total declarado com volumes físicos, fotos repetidas, faltas e revisões e gera protocolo sem dados de morador.', 'P1', false, false, true, 140),
  ('pickup_eta', 'Estou chegando para retirar', 'O morador avisa que está a caminho e a portaria separa os volumes liberados. Não vale como retirada.', 'P1', false, false, true, 141),
  ('label_check', 'Etiqueta conferida antes do envio', 'Nitidez, corte, reflexo e repetição conferidos no aparelho, em observação, sem trocar o leitor em uso.', 'P1', false, false, true, 142),
  ('pre_alert', 'Pré-aviso de encomenda', 'Rastreio informado pelo morador para ajudar a revisar uma etiqueta difícil depois da chegada.', 'P1', false, false, true, 143),
  ('shift_digest', 'Resumo do turno', 'Fatos desde o último aceite, com responsável e registro de origem. O aceite continua humano.', 'P1', false, false, true, 144),
  ('my_day', 'Meu dia no condomínio', 'Decisões com prazo, volumes liberados e atividades de hoje em uma lista só.', 'P1', false, false, true, 145),
  ('capacity_forecast', 'Previsão de lotação da guarita', 'Entradas, retiradas e capacidade por período, com margem de incerteza.', 'P2', false, false, true, 150),
  ('arrival_guide', 'Guia de chegada', 'Instruções aprovadas por setor e guarita, ligadas ao convite, com alternativa acessível.', 'P2', false, false, true, 151),
  ('meeting_desk', 'Recepção de reuniões', 'Lista ou arquivo de agenda autorizado vira rascunho de visita por empresa, com crachás.', 'P2', false, false, true, 152),
  ('event_planner', 'Evento, vagas e mudança', 'Simula e reserva em conjunto espaço, vagas e elevador, tudo ou nada.', 'P2', false, false, true, 153),
  ('calendar_review', 'Calendário de temporada', 'Leitura de calendário com revisão das alterações pelo anfitrião. Agenda não é credencial.', 'P2', false, false, true, 154),
  ('dock_queue', 'Fila de docas', 'Previsão de chegada por link limitado a uma carga, ordem e estimativa de atendimento.', 'P2', false, false, true, 155),
  ('assisted_help', 'Ajuda com retorno humano', 'Pedido de ajuda com protocolo, prazo visível e escala. Nunca libera por falta de resposta.', 'P1', false, false, true, 156),
  ('task_credential', 'Credencial de tarefa', 'Profissional, local e janela presos a uma ordem de serviço, com nova aprovação na troca.', 'P2', false, false, true, 157),
  ('rule_simulator', 'Simulador de regras', 'Compara a regra atual e a proposta sobre eventos minimizados. Só leitura.', 'P3', false, false, true, 160),
  ('rules_assistant', 'Consulta ao regimento', 'Busca textual nos documentos vigentes e permitidos, sempre com fonte ou dúvida ao síndico.', 'P3', false, false, true, 161),
  ('site_survey', 'Diagnóstico de instalação', 'Laudo por função, modelo, versão e canal, com pendência e alternativa manual.', 'P3', false, false, true, 162),
  ('continuity_board', 'Painel de continuidade', 'Sinais de várias portarias em um lugar, só com metadados permitidos e um chamado por incidente.', 'P3', false, false, true, 163),
  ('consumption_watch', 'Desvio de consumo', 'Leituras comparadas com horários equivalentes. Desvio persistente abre um chamado de inspeção.', 'P3', false, false, true, 164),
  ('rollout_results', 'Implantação e resultado', 'Percursos por segmento e relatório mensal com fonte, amostra e custo conhecido.', 'P3', false, false, true, 165)
on conflict (key) do nothing;

insert into app.module_needs values
  ('shift_digest', 'portaria_plus', 'As pendências do plantão ficam na Portaria avançada.'),
  ('shift_digest', 'concierge', 'O plantão fica na Central da portaria.'),
  ('arrival_guide', 'visitors', 'O guia acompanha o convite de visita.'),
  ('arrival_guide', 'sites', 'As orientações são por setor e guarita.'),
  ('meeting_desk', 'business', 'As reuniões pertencem a uma empresa cadastrada.'),
  ('meeting_desk', 'visitors', 'Os participantes entram pela ficha de visita.'),
  ('event_planner', 'booking', 'Espaços, vagas e elevador são recursos da agenda.'),
  ('calendar_review', 'lodging', 'As estadias ficam em Temporada.'),
  ('dock_queue', 'booking', 'As docas são recursos da agenda.'),
  ('assisted_help', 'unattended', 'Plantão e chamada de contingência ficam na Entrada sem porteiro.'),
  ('assisted_help', 'continuity', 'O pedido sem resposta vira alerta com responsável.'),
  ('task_credential', 'maintenance', 'A credencial nasce de uma ordem de serviço.'),
  ('task_credential', 'visitors', 'O profissional entra pela ficha de visita.'),
  ('rules_assistant', 'documents', 'A busca usa os documentos publicados.'),
  ('continuity_board', 'continuity', 'Os sinais vêm da saúde da operação.'),
  ('consumption_watch', 'maintenance', 'O desvio persistente abre um chamado de manutenção.')
on conflict do nothing;
