# WhatsApp Cloud API — avisos de encomenda

Implementação optativa por condomínio. Só `package_received` e `package_reminder`. Não migra o chatbot/Conversas, não envia cobranças. O `wamid` no HTTP comprova aceite, não entrega. Recibos oficiais ficam em `app.meta_package_dispatch.receipt`. O painel de conversas da Evolution não exibe estes recibos.

## Preparação

1. No WhatsApp Manager, confirmar WABA, titularidade do número comercial e seu Phone Number ID. Antes de migrar um número usado na Evolution, validar o procedimento de registro/coexistência aplicável à conta com a Meta. Não desparear o número automaticamente.
2. Aprovar dois templates Utility, em `pt_BR`, com texto fixo sem parâmetros. Exemplo chegada: “Uma encomenda da sua unidade está disponível para retirada na portaria. Consulte os detalhes no aplicativo. Para deixar de receber estes avisos, responda SAIR.” Lembrete: “Você ainda tem encomenda aguardando retirada na portaria. Consulte os detalhes no aplicativo. Para deixar de receber estes avisos, responda SAIR.” Revisar preço e aprovação no WhatsApp Manager.
3. Configurar no servidor `META_WHATSAPP_ACCESS_TOKEN` (System User com `whatsapp_business_messaging` e acesso aos números autorizados), `META_WHATSAPP_GRAPH_VERSION` (versão vigente aprovada, com prefixo `v`), `META_WHATSAPP_APP_SECRET` e `META_WHATSAPP_VERIFY_TOKEN` (segredo aleatório dedicado). Nunca usar prefixo `VITE_`, Git ou chat para segredos. Não confundir WABA ID, telefone e Phone Number ID.
4. Ensaiar/aplicar a migration `20261212000100_meta_package_channel.sql` antes de publicar o worker e o webhook. Sem linha em `app.meta_package_channels`, o roteamento existente permanece Evolution. Cadastrar callback HTTPS `/api/webhooks/meta-whatsapp` na Meta, assinar `messages` e vincular o app à WABA correta.

## Corte controlado

- Pausar/drenar envios em andamento do condomínio antes de trocar de provedor. Fazer a troca fora de uma execução antiga do worker. Não alterar o provedor com POST em trânsito. Nunca liberar ou converter o backlog manualmente.
- Registrar `app.meta_package_channels` com `tenant_id`, `phone_id`, `arrival_template` e `reminder_template` aprovados, no momento do corte (não retroagir `activated_at`). Uso administrativo apenas. Registrar prova de opt-in explícito para avisos dessa finalidade em `app.meta_package_consents` (`granted_at`, `source`, telefone com 55, sem +). Cadastro/importação de telefone, conversa anterior ou preferência antiga não substituem a prova. O canal continua exigindo preferência e autorização originais da unidade. Responder SAIR/STOP revoga.
- Começar com um contato técnico que consentiu. Verificar um aviso elegível e o callback `delivered` ou `read`, antes de autorizar expansão. Não rodar teste em moradores. A Meta está sujeita a políticas, limites e preços; não garante entrega.
- Aceite incerto ou falha após a reserva exige conciliação: não apagar a reserva para repetir. O acompanhamento é por `job_id`, `phone_id`, `wamid` e recibo — nunca por conteúdo. No rollback, suspender a fila e conferir trabalhos em trânsito antes de remover a configuração. Não trocar para Evolution nem reenviar automaticamente o que já foi reservado na Meta.
