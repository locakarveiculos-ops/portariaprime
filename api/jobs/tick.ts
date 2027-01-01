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
import { download, processQueue } from '../_lib/notification-queue.js';
import { renderReceiptPdf, RECEIPT_TEMPLATE_VERSION } from '../_lib/receipt-pdf.js';
import { createHash } from 'node:crypto';
import { syncMetaTemplates } from '../_lib/meta-channel.js';
import { syncMetaCosts } from '../_lib/meta-costs.js';
import { runBatches } from '../_lib/batch-worker.js';
import { cleanupPickupPhotos } from '../_lib/pickup-photo-api.js';
import { r2Config, r2Store } from '../_lib/pickup-photo.js';
import { labelReader, newPathsOn } from '../ocr/analyze-label.js';
import { runShadow } from '../_lib/ocr/shadow-worker.js';
import { ocrProbe } from '../_lib/ocr/probe.js';
import { httpLocalReader } from '../_lib/ocr/local-client.js';
import { purgeOpsFiles } from '../_lib/ops-purge.js';
import { syncCalendars } from '../_lib/calendar-sync.js';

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
  // Sonda do OCR local (etiqueta fictícia): só leitura pelo caminho real; nenhum efeito no banco, franquia, Gemini ou avisos.
  if (new URL(request.url).searchParams.get('sonda') === 'ocr') return json({ ocr_probe: await ocrProbe() });
  const svc = serviceClient();
  const base = appUrl();
  const report: any = {};
  const began = performance.now();
  // Passada leve do agendador (a cada 10 s, só com aviso de encomenda vencido): apenas a fila, sem manutenção.
  const queueOnly = new URL(request.url).searchParams.get('fila') === '1';
  if (!queueOnly) {

  const { data: billing, error: be } = await svc.rpc('billing_tick');
  if (be) throw new Error(be.message);
  report.billing = billing;
  // Faixas comerciais: unidades acima do teto reenquadram (teste: na hora; pago: próximo ciclo).
  const { data: tiers, error: te } = await svc.rpc('tier_reclassify_tick');
  report.tiers = te ? { error: te.message } : tiers;

  const { data: events } = await svc.rpc('claim_payment_events', { p_limit: 20 });
  report.payments = 0;
  for (const ev of events || []) {
    const p = ev.payload || {};
    try {
      const r = p.provider === 'asaas'
        ? await verifyAndApplyAsaas(svc, String(p.payment_id || ''))
        : await verifyAndApply(svc, { orderNsu: p.order_nsu, transactionNsu: p.transaction_nsu, slug: p.invoice_slug, receiptUrl: p.receipt_url });
      const st = r.result === 'activated' || r.result === 'paid' || r.result === 'duplicate_ignored' ? 'processed'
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
  // Canal oficial: a cada 5 min liga/desliga cada aviso conforme a aprovação do modelo na Meta.
  if (new Date().getUTCMinutes() % 5 === 2) {
    report.meta_templates = await syncMetaTemplates(svc).catch((e) => ({ error: String(e?.message || e).slice(0, 200) }));
    // Custo oficial por condomínio: o banco libera cada conta no máximo uma vez por hora.
    report.meta_costs = await syncMetaCosts(svc).catch((e) => ({ error: String(e?.message || e).slice(0, 200) }));
  }
  // Recebimento em lote: leitura e registro fora da tela (itens que o disparo imediato não terminou).
  report.batches = await runBatches(svc, labelReader(), { budgetMs: 35_000 }).catch((e) => ({ error: String(e?.message || e).slice(0, 200) }));
  const { data: bh, error: bhe } = await svc.rpc('batch_housekeeping');
  report.batch_housekeeping = bhe ? { error: bhe.message } : bh;
  // Foto na retirada: vencidas, falhas e envios abandonados saem do R2 (roda mesmo com a captura desligada/emergência).
  { const c = r2Config(); report.pickup_photos = await cleanupPickupPhotos(svc, c ? r2Store(c) : null).catch((e) => ({ error: String(e?.message || e).slice(0, 200) })); }
  // OCR novo (desligado por padrão): comparação silenciosa só DEPOIS do trabalho oficial e com orçamento pequeno;
  // se o lote oficial usou o tempo (pressão), a comparação é a primeira a ser descartada nesta rodada.
  if (newPathsOn() && optionalEnv('OCR_SERVICE_URL')) {
    const busy = typeof (report.batches as any)?.done === 'number' && ((report.batches as any).done + (report.batches as any).review) >= 8;
    if (!busy) {
      const storage = svc.storage.from('tenant-private');
      report.ocr_shadow = await runShadow(svc, async (p) => { const { data } = await storage.download(p); return data ? Buffer.from(await data.arrayBuffer()) : null; },
        httpLocalReader(), { budgetMs: 8_000 }).catch((e) => ({ error: String(e?.code || e?.message || e).slice(0, 120) }));
    } else report.ocr_shadow = { skipped: 'official_load' };
    const { data: oh } = await svc.rpc('ocr_housekeeping');
    report.ocr_housekeeping = oh;
  }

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
  // As tarefas legadas não dependem da disponibilidade do expurgo V4.
  try {
    const { error } = await svc.rpc('prime_cleanup');
    if (error) report.prime_cleanup = { error: error.code };
  } catch { report.prime_cleanup = { error: 'unavailable' }; }
  // Áreas da entrega 51 (prazos, escalonamento, retenção). Isolada: uma falha aqui não atrasa encomendas nem avisos.
  try {
    const { data, error } = await svc.rpc('ops_tick');
    report.ops = error ? { error: error.code } : data;
    const purged = await purgeOpsFiles(svc);
    if (purged) report.ops_purge = purged;
  } catch { report.ops = { error: 'unavailable' }; }
  // Calendário de temporada (fonte autorizada): desligado por padrão; sem a variável não há nem consulta. Relatório só com contagens.
  if (optionalEnv('CALENDAR_SYNC') === 'on') report.calendars = await syncCalendars(svc as any).catch(() => ({ erro: 1 }));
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
  const { data: metaGone, error: mre } = await svc.rpc('meta_chat_retention', { p_limit: 5000 });
  report.meta_chat_deleted = mre ? { error: mre.message } : metaGone;

  report.receipts = await processReceipts(svc, base);
  }

  const queue = await processQueue(svc, base);
  report.notifications = queue.counts;
  // Envio aceito sem gravação confirmada não é sucesso: aparece na resposta e no painel de saúde.
  if (queue.degraded) { report.degraded = true; report.pending_confirmations = queue.pending_confirmations; }
  report.ms = Math.round(performance.now() - began);
  const { error: we } = await svc.rpc('record_worker_run', { p_name: queueOnly ? 'tick-fila' : 'tick', p_result: report });
  if (we) { report.degraded = true; report.run_record = 'indisponível'; }
  return json(report);
}

export const POST = handler(run);
// Vercel Cron chama com GET e envia "Authorization: Bearer $CRON_SECRET".
export const GET = handler(run);
