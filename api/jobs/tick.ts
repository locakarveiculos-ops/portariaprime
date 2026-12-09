/**
 * POST /api/jobs/tick   Authorization: Bearer <CRON_SECRET>
 * Job confiável (Vercel Cron ou agendador externo). Idempotente e seguro em paralelo:
 *  1. ciclo comercial (lembretes D-7/D-3/término, pedido pós-teste, renovação, past_due)
 *  2. reprocessa eventos de pagamento pendentes (com consulta ao provedor)
 *  3. enfileira lembretes de encomenda parada (enqueue_package_reminders)
 *  4. gera PDFs de comprovante e envia a fila de notificações (outbox) com retry/backoff
 */
import { handler, json, safeEqual, HttpError } from '../_lib/http.js';
import { env, appUrl, optionalEnv } from '../_lib/env.js';
import { serviceClient } from '../_lib/supabase.js';
import { verifyAndApply, verifyAndApplyAsaas } from '../_lib/payments.js';
import { render, emailHtml, emailText } from '../_lib/templates.js';
import { sendEmail, sendWhatsApp, sendWhatsAppDocument, sendWhatsAppVideo, sendPush, whatsAppState, SendResult, Attachment } from '../_lib/channels.js';
import { renderReceiptPdf, RECEIPT_TEMPLATE_VERSION } from '../_lib/receipt-pdf.js';
import { createHash } from 'node:crypto';
import { runBatches } from '../_lib/batch-worker.js';
import { labelReader } from '../ocr/analyze-label.js';
import { whaileysNotify, whaileysOpen, type Channel } from '../_lib/whaileys.js';

/** Avisos de encomenda pelo WhatsApp: 1 por minuto por número do condomínio (evita rajada e bloqueio da Meta). */
const PACED = new Set(['package_received', 'package_reminder', 'package_picked_up']);

/** URL pública do logo no bucket público do condomínio (caminho vem do banco; nunca do navegador). */
export function publicLogo(path: string) {
  const sb = optionalEnv('SUPABASE_URL') || optionalEnv('NEXT_PUBLIC_SUPABASE_URL');
  return sb && /^[0-9a-f-]{36}\/[A-Za-z0-9._\/-]+$/.test(path) ? `${sb.replace(/\/$/, '')}/storage/v1/object/public/tenant-public/${path}` : null;
}

/** Baixa um objeto do Storage pelo backend (sem URL pública); ausente = null. */
async function download(svc: any, bucket: string, path: string | null | undefined) {
  if (!path) return null;
  const { data } = await svc.storage.from(bucket).download(path);
  return data ? new Uint8Array(await data.arrayBuffer()) : null;
}

/** Gera PDFs pendentes. Falha não afeta a retirada (já confirmada) e é reprocessada. */
export async function processReceipts(svc: any, base: string | null = null) {
  const { data: claimed, error } = await svc.rpc('claim_receipt_pdfs', { p_limit: 5 });
  if (error) throw new Error(error.message);
  const out = { ready: 0, failed: 0 };
  for (const r of claimed || []) {
    try {
      const { data, error: de } = await svc.rpc('receipt_pdf_data', { p_receipt: r.id });
      if (de || !data) throw new Error('dados do comprovante indisponíveis');
      const layout = data.layout || {};
      const [logo, signature, photo] = await Promise.all([
        download(svc, 'tenant-public', layout.logo_path),
        download(svc, 'tenant-private', data.snapshot?.signature_path),
        download(svc, 'tenant-private', data.snapshot?.handover_path),
      ]);
      const storage = [data.storage_rack, data.storage_shelf].filter(Boolean).join(' › ') || data.storage_code;
      const verify_url = data.verify_code && base ? `${base}/validar` : null;
      const bytes = await renderReceiptPdf({ ...data, storage, verify_url }, { logo, signature, photo });
      const path = `${data.tenant_id}/receipts/${data.package_id}/comprovante-${data.protocol}.pdf`;
      // upsert: retry após falha de rede reusa o caminho (o PDF só vale após complete_receipt_pdf).
      const up = await svc.storage.from('tenant-receipts').upload(path, bytes, { contentType: 'application/pdf', upsert: true });
      if (up.error) throw new Error(`storage: ${up.error.message}`);
      const sha = createHash('sha256').update(bytes).digest('hex');
      const { error: ce } = await svc.rpc('complete_receipt_pdf', { p_receipt: r.id, p_path: path, p_sha256: sha,
        p_bytes: bytes.length, p_version: RECEIPT_TEMPLATE_VERSION, p_error: null });
      if (ce) throw new Error(ce.message);
      out.ready++;
    } catch (e: any) {
      await svc.rpc('complete_receipt_pdf', { p_receipt: r.id, p_path: null, p_sha256: null, p_bytes: null, p_version: null,
        p_error: String(e?.message || e).slice(0, 300) });
      out.failed++;
    }
  }
  return out;
}

async function run(request: Request) {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!safeEqual(token, env('CRON_SECRET'))) throw new HttpError(401, 'Não autorizado.');
  const svc = serviceClient();
  const base = appUrl();
  const report: any = {};
  // Passada leve do agendador (a cada 10 s, só com aviso de encomenda vencido): apenas a fila, sem manutenção.
  const queueOnly = new URL(request.url).searchParams.get('fila') === '1';
  if (!queueOnly) {

  const { data: billing, error: be } = await svc.rpc('billing_tick');
  if (be) throw new Error(be.message);
  report.billing = billing;

  const { data: events } = await svc.rpc('claim_payment_events', { p_limit: 20 });
  report.payments = 0;
  for (const ev of events || []) {
    const p = ev.payload || {};
    try {
      const r = p.provider === 'asaas'
        ? await verifyAndApplyAsaas(svc, String(p.payment_id || ''))
        : await verifyAndApply(svc, { orderNsu: p.order_nsu, transactionNsu: p.transaction_nsu, slug: p.invoice_slug, receiptUrl: p.receipt_url });
      const st = r.result === 'activated' || r.result === 'duplicate_ignored' ? 'processed'
        : r.result === 'review' ? 'review' : r.result === 'ignored' ? 'ignored' : 'error';
      await svc.rpc('finish_payment_event', { p_event: ev.id, p_status: st, p_error: st === 'error' ? r.result : null });
      report.payments++;
    } catch (e: any) {
      await svc.rpc('finish_payment_event', { p_event: ev.id, p_status: 'error', p_error: String(e?.message || e) });
    }
  }

  // Lembretes de encomenda parada (regras por condomínio no banco); entram na mesma fila abaixo.
  const { data: reminders, error: re } = await svc.rpc('enqueue_package_reminders', { p_limit: 200 });
  report.reminders = re ? { error: re.message } : reminders;

  // Assistente no WhatsApp: confirmações vencidas e ids de mensagem antigos.
  const { data: assistant, error: ae } = await svc.rpc('assistant_housekeeping');
  report.assistant = ae ? { error: ae.message } : assistant;
  // Atendimento do morador: códigos, links do QR, conversas paradas e links de senha vencidos.
  const { data: residentBot, error: rbe } = await svc.rpc('resident_bot_housekeeping');
  report.resident_bot = rbe ? { error: rbe.message } : residentBot;
  // Recebimento em lote: leitura e registro fora da tela (itens que o disparo imediato não terminou).
  report.batches = await runBatches(svc, labelReader(), { budgetMs: 35_000 }).catch((e) => ({ error: String(e?.message || e).slice(0, 200) }));
  const { data: bh, error: bhe } = await svc.rpc('batch_housekeeping');
  report.batch_housekeeping = bhe ? { error: bhe.message } : bh;

  // Dispositivos gerenciados: retenção (eventos 180 dias, tokens vencidos, senhas Wi-Fi não entregues).
  const { data: mdm, error: me } = await svc.rpc('mdm_retention');
  report.mdm_retention = me ? { error: me.message } : mdm;

  // Fotos faciais da portaria: login > 90 dias e referências de vínculos encerrados. Fila só sai após remoção confirmada.
  const { data: faces, error: fe } = await svc.rpc('porter_retention');
  if (fe) report.porter_retention = { error: fe.message };
  else if (faces?.length) {
    const { error: re2 } = await svc.storage.from('tenant-private').remove(faces);
    const { error: de } = re2 ? { error: re2 } : await svc.rpc('porter_photo_deleted', { p_paths: faces });
    report.porter_retention = re2 || de ? { error: (re2 || de)!.message } : { removed: faces.length };
  } else report.porter_retention = { removed: 0 };

  // Gateways sem contato há 2 min: offline (evento gateway.status_changed.v1). Eventos de domínio: retenção de 90 dias.
  const { data: swept, error: gse } = await svc.rpc('gateway_sweep');
  const { data: evRet, error: ere } = await svc.rpc('event_retention', { p_limit: 5000 });
  report.gateways = { offline: gse ? { error: gse.message } : swept, events_deleted: ere ? { error: ere.message } : evRet };

  // Conversas do WhatsApp no painel: anexos e mídias abertas ficam 7 dias no bucket (a conversa continua na Evolution).
  // Lotes de 1000 até esvaziar (teto de 20 s para não atrasar os avisos abaixo).
  report.chat_retention = { removed: 0 };
  for (const until = Date.now() + 20_000; Date.now() < until;) {
    const { data: chatFiles, error: ce } = await svc.rpc('whatsapp_chat_expired', { p_limit: 1000 });
    if (ce) { report.chat_retention.error = ce.message; break; }
    if (!chatFiles?.length) break;
    const { error: re3 } = await svc.storage.from('tenant-chat').remove(chatFiles);
    if (re3) { report.chat_retention.error = re3.message; break; }
    report.chat_retention.removed += chatFiles.length;
    if (chatFiles.length < 1000) break;
  }

  // Conversas guardadas no Portaria Prime: 90 dias.
  const { data: chatGone, error: cre } = await svc.rpc('whatsapp_chat_messages_retention', { p_limit: 5000 });
  report.chat_messages_deleted = cre ? { error: cre.message } : chatGone;

  report.receipts = await processReceipts(svc, base);
  }

  const { data: jobs, error: je } = await svc.rpc('claim_notification_jobs_paced', { p_limit: 50 });
  const pdfCache = new Map<string, Attachment | null>();
  if (je) throw new Error(je.message);
  const counts: Record<string, number> = {};
  const waClosed = new Map<string, boolean>();
  // Flag "desconectado" no banco só mudava quando o síndico tocava em "Verificar conexão": uma instância que voltou a
  // ficar "open" (QR lido, celular reconectado) seguia marcada como desligada e os avisos esperavam até vencer.
  // Antes de adiar, confere na Evolution (uma vez por instância por rodada) e religa a integração se estiver conectada.
  const waRevived = new Map<string, boolean>();
  // Número do condomínio no motor Whaileys (o mesmo do assistente). Com ele, todos os avisos de WhatsApp saem por lá.
  const whChannels = new Map<string, Channel | null>();
  const whOpen = new Map<string, boolean>();
  const whChannel = async (tenantId: string) => {
    if (!whChannels.has(tenantId)) {
      const { data, error } = await svc.from('assistant_channels').select('instance, token').eq('tenant_id', tenantId).maybeSingle();
      if (error) throw new Error('Não foi possível consultar o WhatsApp do condomínio.');
      whChannels.set(tenantId, data?.instance && data?.token ? { instance: data.instance, token: data.token } : null);
    }
    return whChannels.get(tenantId)!;
  };
  // Vaga de envio por número (no banco: vale entre rodadas e workers em paralelo). Erro na consulta = não envia agora.
  const pace = async (instance: string) => {
    const { data, error } = await svc.rpc('package_whatsapp_slot_begin', { p_instance: instance });
    return !error && typeof data === 'string' && data ? data : null;
  };
  const revived = async (tenantId: string, instance: string) => {
    if (!waRevived.has(instance)) {
      const open = (await whatsAppState(instance)) === 'open';
      if (open) {
        const { error } = await svc.rpc('set_whatsapp_instance', { p_tenant: tenantId, p_instance: instance, p_enabled: true });
        if (error) throw new Error('Não foi possível atualizar a conexão do WhatsApp.');
      }
      waRevived.set(instance, open);
      if (open) waClosed.set(instance, false);
    }
    return waRevived.get(instance)!;
  };
  // WhatsApp do condomínio fora do ar: o aviso espera na fila (sem gastar tentativa) e o síndico é avisado.
  const waitWhatsApp = async (job: any) => {
    await svc.rpc('ops_alert_whatsapp', { p_tenant: job.tenant_id });
    const { data: d, error: de } = await svc.rpc('defer_notification_job', { p_job: job.id, p_error: 'WhatsApp do condomínio desconectado' });
    if (de) return false;
    counts[`${job.channel}:${d}`] = (counts[`${job.channel}:${d}`] || 0) + 1;
    return true;
  };
  for (const job of jobs || []) {
    let res: SendResult;
    try {
      const authorization = await svc.rpc('notification_is_authorized', { p_job: job.id });
      if (authorization.error) throw new Error('Não foi possível validar o destinatário.');
      if (authorization.data !== true) {
        await svc.rpc('complete_notification_job', { p_job: job.id, p_status: 'disabled', p_provider_ref: null, p_error: 'Destinatário sem autorização vigente' });
        counts[`${job.channel}:disabled`] = (counts[`${job.channel}:disabled`] || 0) + 1;
        continue;
      }
      const { data: rawCtx } = await svc.rpc('notification_context', { p_job: job.id });
      // Identidade visual sempre do tenant do job (resolvida no banco); logo vira URL pública absoluta aqui.
      const ctx = { ...rawCtx, logo_url: rawCtx?.logo_path ? publicLogo(rawCtx.logo_path) : null };
      const m: any = render(job.event, ctx, job.payload, base);
      const wh = job.channel === 'whatsapp' && job.event !== 'portal_welcome' ? await whChannel(job.tenant_id) : null;
      // Job independente das boas-vindas: timeout/falha do vídeo não reenvia o texto já aceito.
      const sendMessage = (instance: string) => job.event === 'resident_training'
        ? sendWhatsAppVideo(instance, job.recipient, `${base}/video/treinamento-moradores.mp4`, m.whatsapp, 'treinamento-moradores-portaria-prime.mp4')
        : sendWhatsApp(instance, job.recipient, m.whatsapp);
      // Retirada: canais com anexo exigem o PDF pronto (o job só sai de "hold" depois dele).
      let pdf: Attachment | null = null;
      if (job.event === 'package_picked_up' && job.channel !== 'push' && !wh) {
        const path: string = ctx.package?.pdf_path || '';
        if (!pdfCache.has(path)) {
          const content = await download(svc, 'tenant-receipts', path);
          const name = `comprovante-entrega-${String(ctx.package?.protocol || '').replace(/[^A-Za-z0-9-]/g, '')}.pdf`;
          pdfCache.set(path, content ? { filename: name, content } : null);
        }
        pdf = pdfCache.get(path) || null;
        if (!pdf) throw new Error('Comprovante PDF indisponível');
      }
      // Cópia do contrato: sempre o MESMO PDF gravado no aceite (bucket privado).
      if (job.event === 'contract_copy' || job.event === 'contract_signed') {
        const signed = job.event === 'contract_signed';
        const content = await download(svc, 'tenant-contracts', signed ? ctx.contract?.signed_pdf_path : ctx.contract?.pdf_path);
        if (!content) throw new Error('PDF do contrato indisponível');
        pdf = { filename: `contrato-portaria-prime-${signed ? 'assinado-' : ''}${String(ctx.contract?.document_version || '').replace(/[^A-Za-z0-9.-]/g, '')}.pdf`, content };
      }
      if (job.channel === 'email') {
        // Avisos do condomínio saem com o nome dele; cobrança, suporte e contrato são da Portaria Prime.
        const own = !/^(trial_reminder|billing_order|billing_paid|support_reply|quote_sent|contract_copy|contract_signed)$/.test(job.event);
        const started = performance.now();
        const pacedEmail = PACED.has(job.event);
        let token: string | null = null;
        if (pacedEmail) {
          const slot = await svc.rpc('package_email_begin', { p_job: job.id, p_attempt: job.attempts })
            .then(r => r, () => ({ error: true, data: null }));
          // Sem resposta inequívoca da reserva: não enviar nem sobrescrever o estado do job.
          if (slot.error || !slot.data) { counts['email:aguardando'] = (counts['email:aguardando'] || 0) + 1; continue; }
          token = slot.data;
        }
        try {
          if (token && performance.now() - started >= 15_000) throw new Error('Reserva atrasada, envio não iniciado.');
          res = await sendEmail(job.recipient, m.subject, emailHtml(ctx, m), pdf || undefined, own ? ctx?.tenant_name : null,
          { text: emailText(ctx, m), idempotencyKey: `job-${job.id}` });
        } catch (e: any) { res = { status: 'failed', error: String(e?.message || e) }; }
        if (token) {
          const saved = await svc.rpc('package_email_finish', { p_job: job.id, p_token: token, p_status: res.status, p_ref: res.ref || null, p_error: res.error || null, p_final: !!res.permanent })
            .then(r => !r.error, () => false);
          const key = saved ? `email:${res.status}` : 'email:confirmacao_pendente';
          counts[key] = (counts[key] || 0) + 1;
          continue;
        }
      } else if (wh) {
        // Whaileys: só texto. Comprovante e vídeo seguem como link (a mensagem já traz o link do comprovante).
        const text = job.event === 'resident_training' && m.whatsapp ? `${m.whatsapp}\n\nVídeo: ${base}/video/treinamento-moradores.mp4` : m.whatsapp;
        if (!text) res = { status: 'disabled', error: 'Evento sem mensagem de WhatsApp' };
        else {
          if (!whOpen.has(wh.instance)) whOpen.set(wh.instance, await whaileysOpen(wh));
          if (!whOpen.get(wh.instance)) {
            if (await waitWhatsApp(job)) continue;
            res = { status: 'failed', error: 'WhatsApp do condomínio desconectado' };
          } else {
            const paced = PACED.has(job.event);
            const started = performance.now();
            const token = paced ? await pace(wh.instance) : null;
            if (paced && !token) {
              const { error } = await svc.rpc('package_whatsapp_requeue', { p_job: job.id, p_instance: wh.instance });
              if (error) throw new Error('Falha ao reagendar aviso.');
              counts['whatsapp:paced'] = (counts['whatsapp:paced'] || 0) + 1;
              continue;
            }
            let closed = false;
            try {
              const { data: allowed, error } = await svc.rpc('consume_whatsapp', { p_tenant: job.tenant_id });
              if (error) throw new Error('Falha ao consultar franquia.');
              if (token && performance.now() - started >= 15_000) throw new Error('Janela de despacho encerrada; envio não iniciado.');
              const r = !allowed ? { status: 'disabled' as const, error: 'Franquia de WhatsApp esgotada' } : await whaileysNotify(wh, job.recipient, text);
              closed = 'closed' in r && !!r.closed;
              res = r;
            } finally {
              if (token) await svc.rpc('package_whatsapp_slot_finish', { p_instance: wh.instance, p_token: token })
                .then(({ error }) => { if (error) console.error('[pacing] reserva mantida'); }, () => console.error('[pacing] reserva mantida'));
            }
            // Sessão caiu no meio da rodada: o aviso espera a reconexão (sem gastar tentativa) e os próximos também.
            if (closed) { whOpen.set(wh.instance, false); if (await waitWhatsApp(job)) continue; }
          }
        }
      } else if (job.channel === 'whatsapp' && (job.event === 'portal_welcome'
        || ((job.event === 'access_received' || job.event === 'access_decision' || job.event === 'resident_invite' || job.event === 'resident_training') && !(ctx.whatsapp?.enabled && ctx.whatsapp.instance)))) {
        // Sem WhatsApp do condomínio (recém-criado ou não conectado): canal central da plataforma, se configurado.
        // Nunca simula envio: sem canal, o job fica "disabled" com o motivo.
        const platform = optionalEnv('PLATFORM_WHATSAPP_INSTANCE');
        if (!m.whatsapp) res = { status: 'disabled', error: 'Evento sem mensagem de WhatsApp' };
        else if (platform) res = await sendMessage(platform);
        // Condomínio tem WhatsApp, só está desconectado agora: espera a reconexão em vez de descartar.
        else if (ctx.whatsapp?.instance && !ctx.whatsapp.enabled && !(await revived(job.tenant_id, ctx.whatsapp.instance)) && await waitWhatsApp(job)) continue;
        else if (ctx.whatsapp?.instance && waRevived.get(ctx.whatsapp.instance) && m.whatsapp) {
          // Reconectado agora: envia pelo WhatsApp do próprio condomínio.
          const { data: allowed } = await svc.rpc('consume_whatsapp', { p_tenant: job.tenant_id });
          res = !allowed ? { status: 'disabled', error: 'Franquia de WhatsApp esgotada' } : await sendMessage(ctx.whatsapp.instance);
        }
        else res = { status: 'disabled', error: 'WhatsApp não conectado neste condomínio e canal da plataforma não configurado' };
      } else if (job.channel === 'whatsapp') {
        const wa = ctx.whatsapp;
        if (wa?.instance && !wa.enabled && !(await revived(job.tenant_id, wa.instance)) && await waitWhatsApp(job)) continue;
        if (wa?.instance && !wa.enabled && waRevived.get(wa.instance)) wa.enabled = true;
        if (!wa?.enabled || !wa.instance) res = { status: 'disabled', error: 'WhatsApp não conectado neste condomínio' };
        else {
          // Instância caída: não gasta franquia nem tentativa; o aviso espera na fila e o síndico é avisado.
          if (!waClosed.has(wa.instance)) waClosed.set(wa.instance, (await whatsAppState(wa.instance)) === 'closed');
          if (waClosed.get(wa.instance)) {
            if (await waitWhatsApp(job)) continue;
            res = { status: 'failed', error: 'WhatsApp do condomínio desconectado' };
          } else {
            // Aviso de encomenda: 1 por minuto neste número. Sem vaga, volta para a fila sem gastar tentativa nem franquia.
            const paced = PACED.has(job.event);
            const started = performance.now();
            const token = paced ? await pace(wa.instance) : null;
            if (paced && !token) {
              const { error } = await svc.rpc('package_whatsapp_requeue', { p_job: job.id, p_instance: wa.instance });
              if (error) throw new Error('Falha ao reagendar aviso.');
              counts[`${job.channel}:paced`] = (counts[`${job.channel}:paced`] || 0) + 1;
              continue;
            }
            try {
              const { data: allowed, error } = await svc.rpc('consume_whatsapp', { p_tenant: job.tenant_id });
              if (error) throw new Error('Falha ao consultar franquia.');
              // Não despachar tardiamente após uma reserva expirada. PDF pode levar até 30 s no provedor.
              if (token && performance.now() - started >= 15_000) throw new Error('Janela de despacho encerrada; envio não iniciado.');
              res = !allowed ? { status: 'disabled', error: 'Franquia de WhatsApp esgotada' }
                : pdf ? await sendWhatsAppDocument(wa.instance, job.recipient, m.whatsapp, pdf)
                : await sendMessage(wa.instance);
            } finally {
              // Se não confirmar, permanece a reserva conservadora do banco; nunca repetir um POST por falha aqui.
              if (token) await svc.rpc('package_whatsapp_slot_finish', { p_instance: wa.instance, p_token: token })
                .then(({ error }) => { if (error) console.error('[pacing] reserva mantida'); }, () => console.error('[pacing] reserva mantida'));
            }
          }
        }
      } else {
        const { data: subs, error: subscriptionError } = await svc.from('push_subscriptions').select('id, endpoint, p256dh, auth')
          .eq('tenant_id', job.tenant_id).eq('user_id', job.recipient);
        if (subscriptionError) throw new Error('Não foi possível consultar os dispositivos inscritos.');
        if (!subs?.length) res = { status: 'disabled', error: 'Sem dispositivo inscrito' };
        else {
          const results = await Promise.all(subs.map(async (s) => {
            const r = await sendPush(s, m.push);
            if (r.gone) await svc.from('push_subscriptions').delete().eq('id', s.id);
            return r;
          }));
          res = results.find((r) => r.status === 'accepted') || results[0];
        }
      }
    } catch (e: any) {
      res = { status: 'failed', error: String(e?.message || e) };
    }
    await svc.rpc('complete_notification_job', { p_job: job.id, p_status: res.status, p_provider_ref: res.ref || null, p_error: res.error || null, p_final: !!res.permanent });
    counts[`${job.channel}:${res.status}`] = (counts[`${job.channel}:${res.status}`] || 0) + 1;
  }
  report.notifications = counts;
  await svc.rpc('record_worker_run', { p_name: queueOnly ? 'tick-fila' : 'tick', p_result: report });
  return json(report);
}

export const POST = handler(run);
// Vercel Cron chama com GET e envia "Authorization: Bearer $CRON_SECRET".
export const GET = handler(run);
