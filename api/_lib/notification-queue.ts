/**
 * Fila de avisos (chamada pelo /api/jobs/tick). Regras que valem para todos os canais:
 *  - consulta sem resposta confiável (erro, demora ou vazio) nunca envia nem desliga: o aviso volta com espera crescente;
 *  - a intenção é gravada antes do envio e a confirmação depois; sem confirmação não há segundo envio;
 *  - cada execução só conclui a tentativa que ainda é dela.
 */
import { optionalEnv } from './env.js';
import { render, emailHtml, emailText } from './templates.js';
import { sendEmail, sendPush, sendWhatsApp, sendWhatsAppDocument, sendWhatsAppVideo, whatsAppState, type Attachment, type SendResult } from './channels.js';
import { metaPackageJob } from './meta-packages.js';
import { confirmed, consult, dispatchOnce, finishSend, Inconclusive, type Pending } from './notification-send.js';

/** Avisos de encomenda pelo WhatsApp: ritmo por número do condomínio (evita rajada e bloqueio da Meta). */
const PACED = new Set(['package_received', 'package_reminder', 'package_picked_up']);
/** Cobrança, suporte e contrato são da Portaria Prime; os demais saem com o nome do condomínio. */
const PLATFORM_MAIL = /^(trial_reminder|billing_order|billing_paid|plan_reclassified|addon_paid|support_reply|quote_sent|contract_copy|contract_signed)$/;

/** URL pública do logo no bucket público do condomínio (caminho vem do banco; nunca do navegador). */
export function publicLogo(path: string) {
  const sb = optionalEnv('SUPABASE_URL') || optionalEnv('NEXT_PUBLIC_SUPABASE_URL');
  return sb && /^[0-9a-f-]{36}\/[A-Za-z0-9._\/-]+$/.test(path) ? `${sb.replace(/\/$/, '')}/storage/v1/object/public/tenant-public/${path}` : null;
}

/** Baixa um objeto do Storage pelo backend (sem URL pública); ausente = null. */
export async function download(svc: any, bucket: string, path: string | null | undefined) {
  if (!path) return null;
  const { data } = await svc.storage.from(bucket).download(path);
  return data ? new Uint8Array(await data.arrayBuffer()) : null;
}

export interface QueueReport { counts: Record<string, number>; claimed: number; pending_confirmations: number; degraded: boolean }

export async function processQueue(svc: any, base: string, { limit = 50, page = 10, budgetMs = 100_000 } = {}): Promise<QueueReport> {
  const counts: Record<string, number> = {}, until = Date.now() + budgetMs, pending: Pending[] = [];
  const add = (key: string) => { counts[key] = (counts[key] || 0) + 1; };
  const pdfCache = new Map<string, Attachment | null>(), waClosed = new Map<string, boolean>(), waRevived = new Map<string, boolean>();
  let claimed = 0, unsaved = 0;

  const complete = async (job: any, res: SendResult) => {
    const saved = await confirmed(() => svc.rpc('complete_notification_job', { p_job: job.id, p_status: res.status, p_provider_ref: res.ref || null, p_error: res.error || null, p_final: !!res.permanent, p_attempt: job.attempts ?? null }));
    if (!saved) { unsaved++; add(`${job.channel}:confirmacao_pendente`); } else if (saved.data === false) add(`${job.channel}:outra_execucao`); else add(`${job.channel}:${res.status}`);
  };
  /** Instância marcada como desligada no banco, mas já conectada na Evolution: religa uma vez por rodada. */
  const revived = async (tenantId: string, instance: string) => {
    if (!waRevived.has(instance)) {
      const open = (await whatsAppState(instance)) === 'open';
      if (open) {
        const { error } = await svc.rpc('set_whatsapp_instance', { p_tenant: tenantId, p_instance: instance, p_enabled: true });
        if (error) throw new Inconclusive('consulta indisponível: conexão do WhatsApp');
        waClosed.set(instance, false);
      }
      waRevived.set(instance, open);
    }
    return waRevived.get(instance)!;
  };
  /** WhatsApp do condomínio fora do ar: o aviso espera na fila (sem gastar tentativa) e o síndico é avisado. */
  const waitWhatsApp = async (job: any) => {
    await svc.rpc('ops_alert_whatsapp', { p_tenant: job.tenant_id });
    const { data: d, error } = await svc.rpc('defer_notification_job', { p_job: job.id, p_error: 'WhatsApp do condomínio desconectado' });
    if (error) throw new Inconclusive('consulta indisponível: espera do WhatsApp');
    add(`${job.channel}:${d}`);
  };
  /** Envia uma vez, com intenção gravada. Devolve o resultado só quando quem chamou ainda precisa concluir o aviso. */
  const dispatch = async (job: any, send: () => Promise<SendResult>) => {
    const r = await dispatchOnce(svc, job, send, pending);
    if (r.state === 'nao_autorizado') return complete(job, { status: 'disabled', error: 'Destinatário sem autorização vigente' });
    add(`${job.channel}:${r.state === 'gravado' ? r.result!.status : r.state === 'pendente' ? 'confirmacao_pendente' : 'outra_execucao'}`);
  };

  const attachment = async (job: any, ctx: any): Promise<Attachment | null> => {
    // Retirada: canais com anexo exigem o PDF pronto (o job só sai de "hold" depois dele).
    if (job.event === 'package_picked_up' && job.channel !== 'push') {
      const path: string = ctx.package?.pdf_path || '';
      if (!pdfCache.has(path)) {
        const content = await download(svc, 'tenant-receipts', path);
        pdfCache.set(path, content ? { filename: `comprovante-entrega-${String(ctx.package?.protocol || '').replace(/[^A-Za-z0-9-]/g, '')}.pdf`, content } : null);
      }
      const pdf = pdfCache.get(path) || null;
      if (!pdf) throw new Error('Comprovante PDF indisponível');
      return pdf;
    }
    // Cópia do contrato: sempre o MESMO PDF gravado no aceite (bucket privado).
    if (job.event === 'contract_copy' || job.event === 'contract_signed') {
      const signed = job.event === 'contract_signed';
      const content = await download(svc, 'tenant-contracts', signed ? ctx.contract?.signed_pdf_path : ctx.contract?.pdf_path);
      if (!content) throw new Error('PDF do contrato indisponível');
      return { filename: `contrato-portaria-prime-${signed ? 'assinado-' : ''}${String(ctx.contract?.document_version || '').replace(/[^A-Za-z0-9.-]/g, '')}.pdf`, content };
    }
    return null;
  };

  const whatsapp = async (job: any, ctx: any, m: any, pdf: Attachment | null) => {
    const wa = ctx.whatsapp;
    // Cada condomínio envia só pelo próprio número na Evolution. Sem número conectado, não há canal central.
    if (!wa?.instance) return complete(job, { status: 'disabled', error: 'WhatsApp do condomínio não conectado' });
    if (!wa.enabled && !(await revived(job.tenant_id, wa.instance))) return waitWhatsApp(job);
    // Instância caída: não gasta franquia nem tentativa. Estado desconhecido não é "caída": o envio decide.
    if (!waClosed.has(wa.instance)) waClosed.set(wa.instance, (await whatsAppState(wa.instance)) === 'closed');
    if (waClosed.get(wa.instance)) return waitWhatsApp(job);
    const paced = PACED.has(job.event), started = performance.now();
    let slot: string | null = null;
    if (paced) {
      const r = await svc.rpc('package_whatsapp_slot_begin', { p_instance: wa.instance });
      if (r.error) throw new Inconclusive('consulta indisponível: ritmo de envio');
      slot = typeof r.data === 'string' && r.data ? r.data : null;
      if (!slot) {
        const { error } = await svc.rpc('package_whatsapp_requeue', { p_job: job.id, p_instance: wa.instance });
        if (error) throw new Inconclusive('consulta indisponível: reagendamento');
        return add(`${job.channel}:paced`);
      }
    }
    try {
      const allowed = await consult<boolean>('franquia', () => svc.rpc('consume_whatsapp', { p_tenant: job.tenant_id }), (d) => typeof d === 'boolean');
      if (!allowed) return await complete(job, { status: 'disabled', error: 'Franquia de WhatsApp esgotada' });
      await dispatch(job, async () => {
        // Não despachar tardiamente após uma reserva expirada. PDF pode levar até 30 s no provedor.
        if (slot && performance.now() - started >= 15_000) return { status: 'failed', error: 'Janela de despacho encerrada; envio não iniciado.' };
        if (job.event === 'resident_training') return sendWhatsAppVideo(wa.instance, job.recipient, `${base}/video/treinamento-moradores.mp4`, m.whatsapp, 'treinamento-moradores-portaria-prime.mp4');
        return pdf ? sendWhatsAppDocument(wa.instance, job.recipient, m.whatsapp, pdf) : sendWhatsApp(wa.instance, job.recipient, m.whatsapp);
      });
    } finally {
      // Se não confirmar, permanece a reserva conservadora do banco; nunca repetir um POST por falha aqui.
      if (slot) await svc.rpc('package_whatsapp_slot_finish', { p_instance: wa.instance, p_token: slot })
        .then(({ error }: any) => { if (error) console.error('[pacing] reserva mantida'); }, () => console.error('[pacing] reserva mantida'));
    }
  };

  const push = async (job: any, m: any) => {
    const { data: subs, error } = await svc.from('push_subscriptions').select('id, endpoint, p256dh, auth').eq('tenant_id', job.tenant_id).eq('user_id', job.recipient);
    if (error || !Array.isArray(subs)) throw new Inconclusive('consulta indisponível: dispositivos inscritos');
    if (!subs.length) return complete(job, { status: 'disabled', error: 'Sem dispositivo inscrito' });
    await dispatch(job, async () => {
      const results = await Promise.all(subs.map(async (s: any) => {
        const r = await sendPush(s, m.push);
        if (r.gone) await svc.from('push_subscriptions').delete().eq('id', s.id);
        return r;
      }));
      return results.find((r) => r.status === 'accepted') || results[0];
    });
  };

  const one = async (job: any) => {
    // A reserva é renovada a cada aviso: numa fila lenta, o último não perde a vez para outra execução no meio do caminho.
    if (!(await consult<boolean>('reserva', () => svc.rpc('notification_attempt_renew', { p_job: job.id, p_attempt: job.attempts ?? null }), (d) => typeof d === 'boolean'))) return add(`${job.channel}:outra_execucao`);
    const ok = await consult<boolean>('autorização', () => svc.rpc('notification_is_authorized', { p_job: job.id }), (d) => typeof d === 'boolean');
    if (!ok) return complete(job, { status: 'disabled', error: 'Destinatário sem autorização vigente' });
    if (job.channel === 'whatsapp') {
      const meta = await metaPackageJob(svc, job);
      if (meta === 'requeued') return add('whatsapp:paced');
      if (meta) return complete(job, meta);
    }
    const raw = await consult<any>('dados do aviso', () => svc.rpc('notification_context', { p_job: job.id }),
      (d) => !!d && typeof d === 'object' && Object.keys(d).length > 0 && (job.channel !== 'whatsapp' || 'whatsapp' in d));
    // Identidade visual sempre do tenant do job (resolvida no banco); logo vira URL pública absoluta aqui.
    const ctx = { ...raw, logo_url: raw.logo_path ? publicLogo(raw.logo_path) : null };
    const m: any = render(job.event, ctx, job.payload, base), pdf = await attachment(job, ctx);
    if (job.channel === 'whatsapp') return whatsapp(job, ctx, m, pdf);
    if (job.channel === 'push') return push(job, m);
    await dispatch(job, () => sendEmail(job.recipient, m.subject, emailHtml(ctx, m), pdf || undefined, PLATFORM_MAIL.test(job.event) ? null : ctx.tenant_name,
      { text: emailText(ctx, m), idempotencyKey: `job-${job.id}` }));
  };

  // Páginas curtas: cada execução reserva só o que consegue tratar dentro do prazo da reserva.
  while (claimed < limit && Date.now() < until) {
    const size = Math.min(page, limit - claimed);
    const { data: jobs, error } = await svc.rpc('claim_notification_jobs_paced', { p_limit: size });
    if (error) { if (!claimed) throw new Error(error.message); unsaved++; break; }
    // Aviso que volta a vencer no meio da rodada é tratado de novo: reservar e deixar de lado gastaria uma tentativa. O limite encerra o laço.
    for (const job of jobs || []) {
      claimed++;
      try { await one(job); }
      catch (e: any) { await complete(job, { status: 'failed', error: String(e?.message || e) }); }
    }
    if ((jobs || []).length < size) break;
  }

  // Última tentativa de gravar as confirmações que faltaram. O que restar fica seguro no banco, sem novo envio.
  let left = 0;
  for (const p of pending) if (!(await finishSend(svc, p))) left++;
  return { counts, claimed, pending_confirmations: left + unsaved, degraded: left + unsaved > 0 };
}
