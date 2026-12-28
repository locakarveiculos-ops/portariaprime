# Entrega 51 · Operação

Versão local de laboratório. Nada foi publicado. Nenhum equipamento físico foi homologado.

## 1. Abrir localmente

### Demonstração (sem banco)

```bash
npm ci
npx vite --host 127.0.0.1 --port 3051
```

Abra `http://127.0.0.1:3051/c/demonstracao/areas?perfil=sindico` (ou `porteiro`, `morador`). Os dados são fictícios e ficam na memória da aba. Para gerar as amostras de novo: `node scripts/ops-demo-samples.mjs`.

### Sistema completo (Supabase real, só nesta máquina)

1. Siga `docs/STACK_LOCAL.md`. Sem WSL, compile o Auth com Go e coloque `auth.exe` em `pp-stack/auth`; `scripts/local-stack.mjs` usa esse executável. No Windows, a única mudança na cópia de bancada é não pedir `SO_REUSEPORT`.
2. Use uma pasta exclusiva: `LOCALAPPDATA=<pasta nova> PP_STACK_AUTOCONFIRM=true node scripts/local-stack.mjs up`. A segunda opção confirma o e-mail na hora, como em produção; sem ela o ensaio `cadastro` para na confirmação.
3. No banco de bancada, com usuário `postgres`: `update plans set published = true;` e `insert into app.config (key, value) values ('test_legacy_plans','on') on conflict (key) do update set value = 'on';`. A segunda linha libera os planos antigos usados pelos ensaios anteriores a esta entrega. Nunca faça isso fora da bancada.
4. `node scripts/dev-stack.mjs` abre o aplicativo em `http://127.0.0.1:3017` e a API em 3019.
5. Rode com o banco recém-criado: os ensaios antigos (`jornada`, `totem`) recusam um banco que já tenha outros condomínios, por isso vêm primeiro. `npm run test:prime51:stack` cria condomínios e contas fictícias. As contas usam domínio `.invalid` e a senha única está em `tests/lab/stack-world.mjs`; servem só para este banco.
6. Encerre com `node scripts/local-stack.mjs down`.

## 2. Como cada recurso é liberado

| Verificação | Quem decide | Onde |
|---|---|---|
| Contrato | Super Admin, com justificativa e validade | Ficha do condomínio › Módulos contratados |
| Configuração | Síndico pausa e retoma o que foi contratado | Configurações › Recursos e acessos |
| Pessoa | Síndico restringe um funcionário | Mesmo lugar, botão Pessoas |
| Aptidão técnica | Super Admin, por equipamento e função, com referência do ensaio | Ficha do condomínio › Equipamentos por função |

Os 21 módulos novos nascem desligados. O perfil do assistente sugere uma lista, não contrata nem dá permissão. Sem módulo ligado não há menu, consulta, tarefa periódica nem gravação.

## 3. Treinamento por papel

Cada área tem o botão **Como usar**, com passo a passo, exemplo e treinamento. A conclusão fica registrada em Entrada em operação.

| Papel | Comece por | Exercício |
|---|---|---|
| Porteiro | **Seu posto agora** (Entradas ou Visitantes), Entradas e prestadores, Passagem de plantão, Contingência | Atender visita sem celular; confirmar a leitura do plantão; desligar a internet do aparelho e anotar uma ocorrência |
| Síndico | Entrada em operação, Recursos e acessos, Alertas e plantão | Fazer a jornada de teste e assinar o aceite; montar a escala |
| Morador | Serviços: autorizar visitas, meus pedidos, agenda | Recusar uma visita desconhecida; reservar e cancelar |
| Operador remoto | Central remota e Supervisão da central | Transferir um atendimento e aceitar outro |
| Administradora | Carteira | Preparar uma exportação e ver o que ocorre quando a delegação é revogada |
| Super Admin | Ficha do condomínio | Avaliar uma função, pedir suporte temporário, abrir uma prévia de encerramento |

**Posto do porteiro.** Com setores e mais de uma guarita, cada pessoa escolhe o posto no início do turno. A escolha vale 16 horas em todas as telas. Sem posto, o sistema recusa a entrada em setor que não seja área comum. Com uma guarita só, não há o que escolher.

Antes de abrir para moradores: imprima os procedimentos em Contingência › Procedimentos e deixe na guarita.

## 4. Instalação futura do gateway

Exige computador Linux no condomínio, rede das câmeras isolada, conta de visualização e responsável presente.

```bash
pp-gateway pair  -cloud "$APP" -code "$CODIGO" -state /var/lib/pp-gateway
pp-gateway assist -config /etc/pp-gateway/config.json   # assistente em http://127.0.0.1:18890
pp-gateway check -config /etc/pp-gateway/config.json
pp-gateway run   -config /etc/pp-gateway/config.json
pp-gateway rotate -config /etc/pp-gateway/config.json   # troca a credencial; se cair no meio, a anterior ou a nova continua valendo
```

O assistente só responde na própria máquina, com código de acesso, e nunca envia usuário ou senha do equipamento. Remapear um canal apaga a avaliação dele. Portas: leitor protegido em `127.0.0.1:18889` (destino do túnel), MediaMTX interno em 18888, que nunca é exposto.

**Leitor local de placas, sensor ou leitor de credencial**: o adaptador grava um arquivo JSON por evento em `<estado>/events`. O agente envia e só apaga depois do aceite. Exemplo de placa:

```json
{"event_id":"leitor1-000123","device_id":"<uuid do canal>","kind":"placa","plate":"ABC1D23","confidence":0.91,"condition":"noite","at":"2027-01-05T22:10:00Z"}
```

A placa entra como sugestão para conferência. Não abre nem comanda.

**Sensor de vaga**: o mesmo caminho, com `"kind":"vaga"` e `"position":"livre"` ou `"ocupada"`. Ligue o sensor à vaga em Vagas e veículos. A tela mostra a ocupação observada separada da informada.

**Mosaico e detalhe**: configure o subfluxo em `video` e, se quiser ver o canal sozinho em alta, o fluxo principal em `video.detail` (mesmo canal). O mosaico continua no subfluxo. Incluir ou trocar o detalhe exige nova avaliação do canal.

**Armário**: crie a integração do tipo Armários e depois o armário com `Equipamento por integração`. O pedido sai como evento `locker.requested.v1`; o retorno entra por `locker.signal` com `aberta`, `fechada`, `travada` ou `destravada`. Só abrir e fechar, nessa ordem e em 2 minutos, confirma a guarda.

**Totem com atendimento**: aparece no totem pareado quando Entrada sem porteiro está ligada. Chama a unidade, depois o plantão, e mostra o telefone. Não libera passagem nem mostra a instrução de acesso local.

**Integrações**: `POST /api/totem/integration` com `X-Integration-Key`. Corpo: `event_id`, `type`, `version`, `subject`, `occurred_at`, `data`. Os formatos aceitos aparecem em Integrações › Formatos aceitos. A chave aparece uma única vez.

## 5. Matriz técnica

`COMPATIBILIDADE.csv` lista cada combinação com o estado real. Nenhuma linha está aprovada em campo. Vídeo, gravação, movimento, interfone, leitor e sensor são avaliados em separado, por canal, modelo e firmware.

## 6. Proposta de piloto (não executada)

Depende de autorização escrita do responsável e de um único condomínio. Duração: 24 a 72 horas.

1. Bancada: um DVR real isolado, quatro canais H.264 no subfluxo. Registrar marca, modelo, firmware e relógio.
2. Conferir cena e relógio de cada canal, atraso em relação à cena, CPU, memória e banda a cada hora.
3. Cortar um canal, reiniciar o gravador de bancada, derrubar a internet por 30 minutos e voltar. Conferir alerta, responsável, recuperação e conciliação das anotações.
4. Testar chamada em Wi‑Fi e rede móvel, com tela bloqueada, ocupado e sem microfone. Anotar em quais aparelhos toca.
5. Rodar tudo em paralelo ao monitor e ao atendimento atuais. O piloto não substitui nenhum deles.
6. Parar se houver imagem errada, liberação indevida, falha de saída de emergência ou dado de outro condomínio.

## 7. Voltar atrás

| Situação | Ação | Efeito |
|---|---|---|
| Um recurso atrapalhou | Síndico pausa em Recursos e acessos, ou Super Admin desliga o módulo | Menu e chamadas somem; histórico fica |
| Vídeo, gravação ou movimento | Desligar `cctv` e revogar o gateway | Novos tickets param; o último vale até 60 segundos (5 no movimento) |
| Integração com defeito | Pausar ou trocar a chave | Portaria segue; eventos com falha podem ser reprocessados |
| Versão inteira | Publicar o commit anterior do aplicativo | As migrations são aditivas: a versão anterior funciona com o banco novo |
| Aparelho gerenciado no encerramento | Desativar pelo fluxo supervisionado antes de concluir | O encerramento não conclui com aparelho ativo: revogar por fora deixaria o aparelho preso no modo quiosque |
| Banco | Não desfazer tabelas com dados. Desligar os módulos basta | Sem linhas novas, as funções alteradas respondem como antes |

Funções que já existiam e foram editadas: `app.module_enabled`, `app.notification_allowed`, `public.resident_history`, `public.resident_home`, `public.resident_package`, `app.can_read_package_file_base`, `public.visitor_list`, `public.visitor_entry`, `public.prime_cameras`. A edição confere o texto original antes de trocar e para se ele for diferente. Antes de aplicar em qualquer ambiente, guarde a definição vigente de cada uma.

## 8. Limites conhecidos

- Quem pode consultar gravação recebe o arquivo no navegador para assistir. A permissão de exportar controla o clipe com código, justificativa e registro; não impede uma captura de tela.
- Morador aprovado na unidade antes da saída do anterior continua vendo o histórico comum: o sistema não distingue substituição de convivência. Encerre o vínculo antigo antes de aprovar o novo.
- Quem é dono de TAG ou cartão não é registrado por pessoa. Ao encerrar um vínculo com gente ainda morando, o sistema abre tarefa para conferir; só a unidade vazia perde todas.
- O mosaico de 16 e o de 32 existem na tela, mas só abrem depois de medidos no local.
- A cópia offline de procedimentos e unidades fica cifrada no aparelho por até 7 dias, ou até sair da conta.

## 9. Antes de publicar

- Comparar as migrations do ambiente hospedado com as deste repositório. O histórico remoto não foi consultado.
- Guardar `GATEWAY_COMMAND_SIGNING_KEY`, `PRIME_MEDIA_PRIVATE_KEY`, `PRIME_MEDIA_ORIGIN`, `PRIME_TURN_URL` e `PRIME_TURN_SECRET` só no servidor.
- `/api/jobs/tick` passa a chamar `ops_tick`. Se falhar, o restante da rotina continua.
- `sw.js` ganhou resposta para navegação sem rede. Com rede, o comportamento é o mesmo.
- Encerramento de condomínio fica bloqueado até alguém gravar a liberação daquele condomínio na configuração do servidor.
