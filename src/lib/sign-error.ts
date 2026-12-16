/** Erro técnico da Autentique vira orientação para o síndico (o detalhe fica no banco para a equipe). */
export function signError(raw: string): string {
  if (/signers\.\d+\.email/.test(raw)) return 'A Autentique recusou o e-mail do síndico (e-mails com o sinal "+" não são aceitos). Refaça a contratação com outro e-mail.';
  if (/^Autentique HTTP|Autentique:/.test(raw)) return 'Não foi possível enviar o contrato para assinatura agora. Toque em "Já assinei / Atualizar status" para tentar de novo; se persistir, fale com o suporte.';
  return raw;
}
