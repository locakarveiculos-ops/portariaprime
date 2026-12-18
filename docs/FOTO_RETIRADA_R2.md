# Foto na retirada (Cloudflare R2 privado)

Módulo opcional. **Desligado em todos os condomínios** por padrão. Quem liga é o síndico (permissão "Configurações") do
próprio condomínio, no painel. Nenhum deploy, migração ou carga de dados liga a função.

## 1. Arquitetura

| Parte | Onde |
|---|---|
| Decisão por condomínio, versão, prazo, base legal, contatos | `app.pickup_photo_settings` (migration `20261218000300_pickup_photo.sql`) |
| Termo LGPD versionado | `public.privacy_terms` (o mesmo do cadastro): nova versão imutável com a seção `[secao:foto-retirada]` |
| Comunicado ao morador | `public.privacy_notices` + `public.privacy_notice_recipients` (um por morador), caixa `notifications` (kind `privacy_update`), push genérico (`notification_jobs` evento `privacy_update`) |
| Escolha por ato de retirada e metadados da foto | `app.pickup_photo_acts` + `app.pickup_photo_packages` (uma escolha por encomenda) |
| Registro de consultas (somente inclusão) | `app.pickup_photo_access_log` |
| Bytes da foto | **somente** no bucket R2 privado (nunca no banco nem no Supabase Storage) |
| API | `/api/receipts/photo-*` (`api/_lib/pickup-photo-api.ts`), adaptador S3/SigV4 e saneamento do JPEG em `api/_lib/pickup-photo.ts` |
| Limpeza | `api/jobs/tick.ts` → `cleanupPickupPhotos` (roda mesmo com a captura desligada) |
| Portaria | `src/pages/tenant/portaria/PickupFlow.tsx`, `src/components/PickupPhotoCamera.tsx`, `src/lib/pickup-photo.ts` |
| Síndico | Configurações › Encomendas (`src/pages/tenant/config/PickupPhotoCard.tsx`); comprovante › "Consultar foto da retirada" (`src/components/PickupPhotoAccess.tsx`) |
| Morador | Conta › Privacidade e LGPD (`src/pages/resident/ContaPage.tsx`) |

Fluxo de uma retirada com o módulo ativo:
1. Depois da foto do item, a tela mostra o aviso para quem retira, com "Continuar com foto" e "Continuar sem foto" (mesmo destaque).
2. Com foto: só então abre a câmera frontal (`audio:false`). Ao tocar "Assinar e confirmar com foto", um quadro (≤ 960 px, JPEG pelo canvas, sem EXIF) é capturado em memória e a câmera desliga.
3. A baixa segue pelo `deliver_package` de sempre. Se falhar, a imagem é descartada.
4. Concluídas as baixas do ato: `photo-record` grava a escolha e, com foto, devolve uma autorização de uso único (2 min).
5. `photo-upload` recebe o JPEG binário (≤ 1 MB), sanitiza (remove APP1–APP15/COM, recusa formatos falsos, progressivos e dimensões grandes), grava no R2 com `x-amz-content-sha256`, confirma com HEAD e marca `disponivel` com o SHA-256.
6. Qualquer falha: "Retirada confirmada. Foto indisponível." A retirada continua válida.

Estados: `sem_foto | aguardando_envio | disponivel | falha | expirada | excluida`.

## 2. Variáveis (só no servidor da Vercel, nunca `VITE_*`)

```
R2_PICKUP_ACCOUNT_ID         ID da conta Cloudflare (32 hex)
R2_PICKUP_BUCKET             pp-retiradas-prod (produção) / pp-retiradas-teste (Preview/local)
R2_PICKUP_ACCESS_KEY_ID      token S3 "Object Read & Write" limitado ao bucket
R2_PICKUP_SECRET_ACCESS_KEY
R2_PICKUP_ENDPOINT           opcional; só *.r2.cloudflarestorage.com (ex.: jurisdição .eu.)
PICKUP_PHOTO_DEFAULT_ENABLED false (documental: o código nunca liga por variável)
PICKUP_PHOTO_EMERGENCY_STOP  true = nenhuma captura e nenhuma consulta pela API (não liga ninguém)
```

Sem as quatro primeiras, o painel mostra "armazenamento não configurado", não deixa ativar e a portaria nunca oferece foto.

### Configurar o R2 (pelo dono da conta)

1. Cloudflare › R2 › habilitar o R2 na conta (exige forma de pagamento cadastrada; o plano gratuito cobre 10 GB/mês, mas não prometa custo zero).
2. Criar os buckets `pp-retiradas-prod` e `pp-retiradas-teste`. Deixar **sem** domínio público e **sem** `r2.dev`. Não configurar CORS.
3. R2 › Manage API tokens › criar um token "Object Read & Write" para cada bucket (escopo só daquele bucket).
4. Vercel › Settings › Environment Variables: as quatro `R2_PICKUP_*` como **Sensitive**. Produção usa o bucket `-prod`; Preview usa o `-teste`.
5. Redeploy. Conferir em Configurações › Encomendas que o aviso "armazenamento não configurado" sumiu. Isso não ativa nada.

Não reutilize credenciais do OCR, do túnel ou do Tubarão. Não coloque token de administração da Cloudflare no produto.

## 3. Matriz de acesso

| Perfil | Ativar/desativar | Ver aviso na portaria | Consultar foto | Ver registros de consulta |
|---|---|---|---|---|
| Síndico com "Configurações" do condomínio | sim (senha recente) | sim | sim (motivo + senha recente) | sim |
| Síndico de outro condomínio | não | não | não | não |
| Porteiro | não | sim (oferece a escolha) | não (só vê o estado) | não |
| Morador | não | — | não | não |
| Superadmin/suporte sem vínculo de síndico | não | não | não | não |

A consulta não aparece no PDF, na tela pública, em QR, e-mail, WhatsApp, notificações ou relatórios. A resposta da imagem
usa `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff` e nunca redireciona para o R2.

## 4. Como o síndico ativa e desativa

1. Configurações › Encomendas › Foto na retirada.
2. Preencher prazo (até 90 dias), base legal, contato do responsável, canal para pedidos e a avaliação de necessidade.
3. "Ativar" mostra o texto da seção que entra no termo, a diferença, a data e quantos moradores serão avisados.
4. "Ativar e avisar moradores" pede a senha de novo. Numa só transação: preferência, nova versão do termo, aviso individual de cada morador ativo, push genérico e auditoria. Se algo falhar, nada muda. Clique duplo devolve a mesma operação. Se outra pessoa salvou antes, pede para recarregar.
5. "Desativar" para a coleta na hora (autorizações pendentes são invalidadas) e publica o aviso de desativação. Se o aviso falhar, a coleta continua desligada e aparece "Reprocessar falhas".

Salvar sem mudança não cria versão nem aviso. Reativar gera novo evento e não aproveita ciências antigas.

## 5. Acompanhar avisos e falhas

No mesmo card: "Acompanhar comunicados" mostra, por versão, disponíveis, abertos, ciência registrada, pendentes, cadastros sem
conta e push (aceito pelo serviço, na fila, falhas). "Aceito" não significa lido. "Reprocessar falhas" devolve à fila só os
pushes que falharam e publica um aviso de desativação pendente.

O morador vê o aviso em Notificações e em Conta › Privacidade e LGPD, com "Ver o que mudou", "Li o aviso" e "Ler depois".
Nada bloqueia o app. Ler o aviso não autoriza foto: a escolha é feita por quem retira, a cada retirada.

Consulta dos registros de acesso (SQL, somente leitura):
```sql
select created_at, tenant_id, user_id, action, result, reason_category, case_ref, detail
  from app.pickup_photo_access_log where tenant_id = '<id>' order by created_at desc limit 100;
```

## 6. Retenção e exclusão

- `expires_at` = instante da retirada + prazo vigente no ato (UTC). A consulta é bloqueada exatamente no vencimento.
- O tick (a cada ~10 min) vence as fotos, marca como falha os envios abandonados (> 15 min), apaga do R2, confere com HEAD que o objeto sumiu e só então marca `excluida`. Erro temporário agenda nova tentativa (5 min, dobrando até 24 h).
- Exclusão antecipada autorizada: `pickup_photo_delete_early(tenant, package, motivo)` (síndico, senha recente). A limpeza remove na rodada seguinte.
- Preservação específica (obrigação legal ou ordem de autoridade): registrar responsável, motivo e data de revisão em ocorrência própria e **não** estender o prazo pela configuração. Hoje não há botão; tratar com a plataforma.
- Não use regra genérica de ciclo de vida no bucket. Se quiser proteção extra, use regra de expiração de 91 dias no prefixo `t/`, nunca menor que o prazo máximo.

Verificar se o R2 foi limpo:
```sql
select status, count(*), min(expires_at) from app.pickup_photo_acts where object_key is not null and deleted_at is null group by 1;
```
Nenhuma linha `expirada` ou `falha` antiga deve sobrar. O relatório do tick (`worker_runs`, chave `pickup_photos`) mostra `deleted`, `failed` e `pending_without_storage`.

## 7. Emergência

| Situação | Ação |
|---|---|
| Parar novas capturas em todos os condomínios | `insert into app.config values ('pickup_photo_emergency_stop','on') on conflict (key) do update set value='on';` (ou Vercel `PICKUP_PHOTO_EMERGENCY_STOP=true` + redeploy) |
| Bloquear consultas imediatamente | `insert into app.config values ('pickup_photo_view_block','on') on conflict (key) do update set value='on';` |
| Credencial do R2 exposta | Revogar o token no painel da Cloudflare, criar outro limitado ao bucket, atualizar a Vercel, redeploy. A limpeza retoma sozinha; não apaga objetos de outros prefixos. |

Nenhuma dessas travas impede a retirada convencional nem liga a função em algum condomínio.

## 8. Testes

```
node --test tests/db/pickup-photo.test.mjs                     # banco (PGlite): permissões, publicação, prazos 89/90/91, limpeza
npx tsx --test tests/api/pickup-photo.test.mjs                 # API: SigV4 (vetor AWS), saneamento, envio único, falhas do R2, consulta
APP=http://127.0.0.1:3021 node tests/e2e/pickup-photo-camera.mjs # navegador: câmera falsa, 1 quadro, tracks encerradas, demo sem câmera
```
Todas as imagens são sintéticas. O R2 real não foi testado enquanto o R2 não estiver habilitado na conta.

## 9. Armazenamento esperado (projeção, não medição)

| Item | Valor |
|---|---|
| Foto por retirada | alvo 80–180 KB (960 px, JPEG 0,8). O quadro sintético do teste teve 4,3 KB e não representa uma foto real. |
| 3.000 retiradas/mês, prazo 90 dias | ~9.000 fotos guardadas no regime: **0,7 a 1,6 GB** (média ~1,2 GB) |
| Operações | 1 PUT + 1 HEAD por foto; 1 GET por consulta; 1 DELETE + 1 HEAD na exclusão |

Medir de novo depois das primeiras retiradas reais e ajustar a qualidade se a legibilidade permitir.

## 10. Textos prontos

**Aviso na portaria** (preenchido pelo sistema com o cadastro): "Para esclarecer dúvidas sobre esta entrega, o [condomínio] pode
registrar uma foto sua ao confirmar a assinatura. O prazo normal de guarda é de [prazo] dias. Só o síndico autorizado pode
consultar a foto no painel para apurar uma ocorrência. Você pode retirar a encomenda sem foto."

**Aplicativo do morador** (título "Atualização de privacidade na retirada de encomendas"): "[Condomínio] passou a oferecer, a partir de
[data], a opção de tirar uma foto de quem retira a encomenda para ajudar a esclarecer dúvidas sobre a entrega. Você pode
retirar normalmente sem foto. Se escolher a foto ao confirmar a assinatura, ela ficará em armazenamento privado por até [prazo]
dias. Só o síndico autorizado poderá consultá-la no painel, com justificativa. Consulte o aviso completo ou fale com [canal]
para exercer seus direitos." Novos moradores veem a versão vigente do termo no cadastro.

**Instrução de balcão (porteiro):** vire a tela para quem retira e deixe a pessoa escolher. Menor de idade ou em dúvida: "Continuar
sem foto". Nunca escolha pela pessoa. Se a câmera falhar, siga sem foto. A foto é feita ao tocar "Assinar e confirmar com foto".

**Orientação ao síndico:** ative só depois de validar base legal e operadores com o responsável jurídico. Consulte a foto apenas
para apurar uma contestação, informando o motivo. Pedidos de acesso da pessoa fotografada (inclusive terceiros) chegam pelo
canal informado e são avaliados pelo condomínio.
