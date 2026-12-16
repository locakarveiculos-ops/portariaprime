type PostRecover = (email: string) => Promise<unknown>;

/**
 * "Esqueci minha senha": pede ao servidor (/api/password-recover), que gera o link oficial do Auth e envia o
 * e-mail pelo mesmo canal dos avisos (Resend, com Brevo de reserva). Nunca confirma se a conta existe.
 * Devolve null quando o pedido foi aceito, ou a mensagem para mostrar.
 */
export async function requestPasswordReset(email: string, post: PostRecover): Promise<string | null> {
  try {
    await post(email.trim().toLowerCase());
    return null;
  } catch (e: any) {
    if (e?.status === 429) return 'Muitas solicitações. Aguarde alguns minutos antes de tentar novamente.';
    if (e?.status === 400) return 'Informe um e-mail válido.';
    if (typeof e?.status === 'number') return 'Não foi possível enviar o e-mail agora. Tente novamente em alguns minutos. Se o problema continuar, avise a administração.';
    return 'Não foi possível confirmar a solicitação. Confira sua conexão antes de tentar novamente.';
  }
}
