/**
 * Recuperação de senha pelo servidor: o Auth gera o link oficial (admin.generateLink, nada de senha em trânsito)
 * e o e-mail sai pelo mesmo envio dos avisos (Resend; Brevo de reserva quando o Resend recusa por cota/credencial).
 * Antes o envio dependia só do SMTP do Supabase Auth, que parava na cota diária do Resend ("550 daily quota").
 */
import { sendEmail, type SendResult } from './channels.js';
import { sha256Hex } from './http.js';

export type RecoverySource = 'self' | 'tenant_admin' | 'platform';
export type RecoveryOutcome = 'sent' | 'no_user' | 'limited' | 'failed';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** E-mail em português com o botão do link oficial (expira em 1 hora, uso único). */
export function recoveryEmail(link: string, context?: string | null) {
  const where = context ? ` no ${esc(context)}` : '';
  const html = `<!doctype html><html lang="pt-BR"><body style="margin:0;background:#F7F5F0;font-family:Arial,Helvetica,sans-serif;color:#18283A">
<div style="max-width:520px;margin:0 auto;padding:28px 20px">
<p style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#526174;margin:0 0 12px">Portaria Prime</p>
<div style="background:#fff;border:1px solid #DED9CE;border-radius:16px;padding:24px">
<h1 style="font-size:20px;margin:0 0 12px">Redefinir sua senha</h1>
<p style="font-size:15px;line-height:1.5;margin:0 0 20px">Recebemos um pedido para criar uma nova senha da sua conta${where}. Toque no botão abaixo para continuar.</p>
<p style="margin:0 0 20px"><a href="${esc(link)}" style="display:inline-block;background:#101F30;color:#fff;text-decoration:none;font-weight:bold;padding:14px 22px;border-radius:12px">Criar nova senha</a></p>
<p style="font-size:13px;line-height:1.5;color:#526174;margin:0">O link vale por 1 hora e só pode ser usado uma vez. Se você não pediu, ignore este e-mail: sua senha atual continua valendo. A Portaria Prime nunca pede sua senha.</p>
</div></div></body></html>`;
  const text = `Redefinir sua senha — Portaria Prime\n\nRecebemos um pedido para criar uma nova senha da sua conta${context ? ` no ${context}` : ''}.\nAbra este link para continuar (vale 1 hora, uso único):\n${link}\n\nSe você não pediu, ignore este e-mail.`;
  return { subject: 'Redefinir sua senha — Portaria Prime', html, text };
}

/**
 * Envia o link de nova senha. Nunca revela se a conta existe para quem pediu (a rota pública responde igual).
 * `svc` é o cliente com chave de serviço (generateLink e o limite rodam só no servidor).
 */
export async function sendPasswordRecovery(svc: any, rawEmail: string, opts: { redirectTo: string; source: RecoverySource; ip?: string | null; context?: string | null;
  send?: (to: string, subject: string, html: string, text: string) => Promise<SendResult> }): Promise<{ outcome: RecoveryOutcome; ref?: string; error?: string }> {
  const email = String(rawEmail || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) return { outcome: 'no_user' };
  const [emailHash, ipHash] = await Promise.all([sha256Hex(`recover:${email}`), sha256Hex(`recover-ip:${opts.ip || 'servidor'}`)]);
  const { data: allowed, error: le } = await svc.rpc('password_recovery_allow', { p_email_hash: emailHash, p_ip_hash: ipHash, p_source: opts.source });
  if (le) throw new Error(`limite: ${le.message}`);
  if (allowed !== true) return { outcome: 'limited' };
  const { data, error } = await svc.auth.admin.generateLink({ type: 'recovery', email, options: { redirectTo: opts.redirectTo } });
  if (error) {
    if (error.status === 404 || error.code === 'user_not_found' || /not\s*found/i.test(error.message || '')) return { outcome: 'no_user' };
    throw new Error(`auth: ${error.status || ''} ${error.code || error.message || ''}`.trim());
  }
  const link: string | undefined = data?.properties?.action_link;
  if (!link || !/^https:\/\//.test(link)) throw new Error('auth: link de recuperação ausente');
  const m = recoveryEmail(link, opts.context);
  const send = opts.send || ((to, subject, html, text) => sendEmail(to, subject, html, undefined, null, { text }));
  const r = await send(email, m.subject, m.html, m.text);
  return r.status === 'accepted' ? { outcome: 'sent', ref: r.ref } : { outcome: 'failed', error: r.error };
}
