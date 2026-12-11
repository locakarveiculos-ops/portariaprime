/**
 * Morador no WhatsApp do condomínio:
 *  - Produção (100% Evolution API): evolutionResidentBot() envia botões, listas e mídias pela instância pp-<tenant>.
 *  - Compatibilidade de testes unitários do motor puro: residentWebhook() preservado.
 * Toda consulta e escrita passa pelas RPCs do app (auth.uid() via app.bot_as + RLS).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import QRCode from 'qrcode';
import { appUrl } from './env.js';
import { parseIncoming, whaileysSend, type Channel, type IncomingKey } from './whaileys.js';
import { sendEvolutionCard, sendEvolutionMedia } from './evolution-bot.js';
import { residentActive, residentReply, type BotSession, type MediaAction } from './resident-bot.js';

export interface ResidentInbox { ch: Channel; tenantId: string }

/** Identidade do remetente para o bot: número real (normalizado com 55) ou LID. Grupos/status/fromMe = null. */
export function residentWho(key: IncomingKey, knownAltJid?: string | null): { who: string; replyTo: string } | null {
  const remote = key.remoteJid ?? '';
  if (!remote || key.fromMe || /@(g\.us|broadcast|newsletter)$/.test(remote)) return null;
  const pn = [remote, key.senderPn, key.remoteJidAlt, knownAltJid || undefined].find((j) => /@s\.whatsapp\.net$/.test(j ?? ''));
  let phone = (pn ?? '').split('@')[0].split(':')[0].replace(/\D/g, '');
  if (/^\d{10,11}$/.test(phone)) phone = `55${phone}`;
  if (/^55\d{2}[6-9]\d{7}$/.test(phone)) phone = `${phone.slice(0, 4)}9${phone.slice(4)}`;
  if (/^55\d{10,11}$/.test(phone)) return { who: phone, replyTo: remote };
  const lid = /^(\d{5,30})(?::\d+)?@lid$/.exec(remote)?.[1];
  return lid ? { who: `lid:${lid}`, replyTo: remote } : null;
}

async function dispatchMedia(svc: SupabaseClient, instance: string, replyTo: string, action: MediaAction): Promise<void> {
  if (action.kind === 'photos') {
    for (const [idx, path] of action.paths.entries()) {
      const { data } = await svc.storage.from('tenant-private').download(path);
      if (!data) continue;
      const base64 = Buffer.from(await data.arrayBuffer()).toString('base64');
      await sendEvolutionMedia(instance, replyTo, {
        mediatype: 'image',
        mimetype: 'image/jpeg',
        mediaBase64: base64,
        caption: `Etiqueta ${idx + 1}/${action.paths.length} — Encomenda ${action.ref}`,
      });
    }
    return;
  }
  if (action.kind === 'receipt_pdf') {
    const { data } = await svc.storage.from('tenant-receipts').download(action.path);
    if (!data) return;
    const base64 = Buffer.from(await data.arrayBuffer()).toString('base64');
    const safeProto = action.protocol.replace(/[^A-Za-z0-9-]/g, '');
    await sendEvolutionMedia(instance, replyTo, {
      mediatype: 'document',
      mimetype: 'application/pdf',
      fileName: `comprovante-entrega-${safeProto || 'portaria-prime'}.pdf`,
      mediaBase64: base64,
      caption: `Comprovante de entrega — Protocolo ${action.protocol}`,
    });
    return;
  }
  if (action.kind === 'visitor_qr') {
    const png = await QRCode.toBuffer(action.qr, { type: 'png', width: 512, margin: 2 });
    await sendEvolutionMedia(instance, replyTo, {
      mediatype: 'image',
      mimetype: 'image/png',
      mediaBase64: png.toString('base64'),
      caption: `Convite de acesso — ${action.visitorName} (válido até ${action.validUntil}). Apresente este QR Code na portaria.`,
    });
  }
}

/** Atendimento do morador na Evolution API v2 (com botões personalizados, listas e mídias). */
export async function evolutionResidentBot(
  svc: SupabaseClient,
  tenantId: string,
  instance: string,
  key: IncomingKey,
  message: unknown,
  msgId: string,
  knownAltJid?: string | null,
): Promise<{ handled: boolean; ignored?: string; duplicate?: boolean; sentId?: string | null; sentText?: string; replyTo?: string; who?: string; tenantName?: string }> {
  const id = residentWho(key, knownAltJid);
  if (!id) return { handled: false, ignored: 'sender' };
  const { data: resolved, error } = await svc.rpc('resident_bot_resolve', { p_tenant: tenantId, p_who: id.who });
  if (error || !resolved?.active) return { handled: false, ignored: 'tenant' };
  const saved: BotSession = resolved.state && typeof resolved.state === 'object' ? resolved.state : {};
  const ev = parseIncoming(message, saved.options || []);
  const tenantName = String(resolved.tenant_name || 'Portaria Prime');
  if (!residentActive(ev, saved)) {
    return { handled: false, ignored: 'silent', replyTo: id.replyTo, who: id.who, tenantName };
  }

  const { error: dup } = await svc.from('assistant_messages').insert({ provider_id: msgId, phone: id.who });
  if (dup) return { handled: true, duplicate: true };

  const ctx = { tenantId, who: id.who, appUrl: appUrl(), slug: String(resolved.slug), tenantName };
  try {
    const reply = await residentReply(svc, ctx, ev, saved);
    let session = reply.session;
    let card = reply.card;
    if (reply.logout) {
      await svc.rpc('resident_bot_logout', { p_tenant: tenantId, p_who: id.who });
    }
    if (reply.submitSignup) {
      const out = await submitSignup(svc, ctx, session.draft || {});
      card = { text: out.text };
      session = out.ok ? {} : { ...session, step: 'email', draft: undefined, options: [] };
    }
    const sent = await sendEvolutionCard(instance, id.replyTo, card, tenantName)
      .then((r) => ({ ok: true, id: r.id }), (e) => { console.error('[resident-bot] envio Evolution', (e as Error).message); return { ok: false, id: null }; });
    await svc.rpc('resident_bot_save', { p_tenant: tenantId, p_who: id.who, p_state: sent.ok ? session : { ...saved, options: [] } });
    if (sent.ok && reply.mediaAction) {
      await dispatchMedia(svc, instance, id.replyTo, reply.mediaAction)
        .catch((e) => console.error('[resident-bot] mídia Evolution', (e as Error).message));
    }
    return { handled: true, sentId: sent.id, sentText: card.text, replyTo: id.replyTo, who: id.who, tenantName };
  } catch (e) {
    console.error('[resident-bot]', (e as Error).message);
    await sendEvolutionCard(instance, id.replyTo, { text: 'Não consegui concluir agora. Tente de novo em instantes ou use o aplicativo. Nada foi alterado.' }, tenantName)
      .catch(() => {});
    return { handled: true, replyTo: id.replyTo, who: id.who, tenantName };
  }
}

export async function residentWebhook(svc: SupabaseClient, box: ResidentInbox, key: IncomingKey, message: unknown, msgId: string): Promise<{ ok: boolean; ignored?: string; duplicate?: boolean }> {
  const id = residentWho(key);
  if (!id) return { ok: true, ignored: 'sender' };
  const { data: resolved, error } = await svc.rpc('resident_bot_resolve', { p_tenant: box.tenantId, p_who: id.who });
  if (error || !resolved?.active) return { ok: true, ignored: 'tenant' };
  const saved: BotSession = resolved.state && typeof resolved.state === 'object' ? resolved.state : {};
  const ev = parseIncoming(message, saved.options || []);
  if (!residentActive(ev, saved)) return { ok: true, ignored: 'silent' };
  const { error: dup } = await svc.from('assistant_messages').insert({ provider_id: msgId, phone: id.who });
  if (dup) return { ok: true, duplicate: true };

  const ctx = { tenantId: box.tenantId, who: id.who, appUrl: appUrl(), slug: String(resolved.slug), tenantName: String(resolved.tenant_name || '') };
  const send = (text: string) => whaileysSend(id.replyTo, { text }, box.ch).catch((e) => console.error('[resident-bot] envio', (e as Error).message));
  try {
    const reply = await residentReply(svc, ctx, ev, saved);
    let session = reply.session;
    let card = reply.card;
    if (reply.logout) {
      await svc.rpc('resident_bot_logout', { p_tenant: box.tenantId, p_who: id.who });
    }
    if (reply.submitSignup) {
      const out = await submitSignup(svc, ctx, session.draft || {});
      card = { text: out.text };
      session = out.ok ? {} : { ...session, step: 'email', draft: undefined, options: [] };
    }
    const delivered = await whaileysSend(id.replyTo, card, box.ch).then(() => true, (e) => { console.error('[resident-bot] envio', (e as Error).message); return false; });
    await svc.rpc('resident_bot_save', { p_tenant: box.tenantId, p_who: id.who, p_state: delivered ? session : { ...saved, options: [] } });
  } catch (e) {
    console.error('[resident-bot]', (e as Error).message);
    await send('Não consegui concluir agora. Tente de novo em instantes ou use o aplicativo. Nada foi alterado.');
  }
  return { ok: true };
}

/** Pré-cadastro: conta nova sem senha (marcada como criada pelo bot) ou conta existente confirmada; mesmo request_access do portal. */
export async function submitSignup(svc: SupabaseClient, ctx: { tenantId: string; who: string; appUrl: string; slug: string }, d: Record<string, string>): Promise<{ ok: boolean; text: string }> {
  const portal = `${ctx.appUrl}/c/${ctx.slug}`;
  const { data: acc, error: ae } = await svc.rpc('resident_bot_account', { p_tenant: ctx.tenantId, p_who: ctx.who });
  if (ae || !acc?.email) return { ok: false, text: 'Confirme seu e-mail novamente para enviar o cadastro.' };
  let userId: string | null = acc.user_id || null;
  if (!userId) {
    const { data: created, error: ce } = await svc.auth.admin.createUser({
      email: acc.email, email_confirm: true, app_metadata: { resident_bot_provisioned: true }, user_metadata: { full_name: d.name },
    });
    if (ce || !created?.user) {
      console.error('[resident-bot] criar conta', ce?.message || 'sem usuário');
      return { ok: false, text: `Não foi possível criar sua conta agora. Tente de novo mais tarde ou cadastre-se pelo portal: ${portal}` };
    }
    userId = created.user.id;
  }
  if (!acc.user_id || acc.bot_provisioned) {
    const { error: be } = await svc.rpc('resident_bot_account_bind', { p_tenant: ctx.tenantId, p_who: ctx.who, p_user: userId });
    if (be) {
      console.error('[resident-bot] vincular conta', be.message);
      return { ok: false, text: `Não foi possível concluir. Cadastre-se pelo portal: ${portal}` };
    }
  } else if (!acc.confirmed) {
    return { ok: false, text: `Já existe uma conta com este e-mail aguardando confirmação. Conclua o cadastro pelo portal: ${portal}` };
  }
  const { error } = await svc.rpc('resident_bot_signup', { p_tenant: ctx.tenantId, p_who: ctx.who, p_full_name: d.name, p_phone: d.phone,
    p_block: d.block || null, p_unit: d.unit, p_privacy_hash: d.privacy_hash });
  if (error) {
    console.error('[resident-bot] cadastro', error.message);
    return { ok: false, text: `${error.message || 'Não foi possível enviar o cadastro.'}\n\nSe preferir, use o portal: ${portal}` };
  }
  return { ok: true, text: 'Solicitação enviada. A administração vai analisar seu cadastro. Quando aprovado, você recebe aqui e por e-mail um link pessoal para criar sua senha (válido por 7 dias) e acessar o aplicativo do condomínio.' };
}
