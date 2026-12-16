/**
 * Modo Portaria Exclusiva (quiosque Android gerenciado): textos comerciais únicos, usados na landing,
 * em /planos, no cadastro, na contratação, na ajuda e no backend. Sem React/Vite (testável no Node).
 * Estado real: validado em emulador Android 14 e testes automatizados; SEM homologação em aparelho físico.
 * Por isso é divulgado como acesso piloto, com liberação sujeita à validação de compatibilidade.
 */
export const KIOSK = {
  name: 'Modo Portaria Exclusiva',
  feature: 'Modo Portaria Exclusiva para Android*',
  description: 'Transforme um dispositivo Android compatível em um terminal dedicado ao Portaria Prime, com acesso controlado para a equipe da portaria.',
  planNote: 'Uso opcional, no celular da Portaria Prime cedido em comodato ou em outro Android compatível do condomínio. Exige configuração inicial.',
  pilot: 'Disponível em acesso piloto, sujeito à validação de compatibilidade.',
  requirement: 'O modo quiosque exige dispositivo Android compatível, dedicado à portaria, e configuração inicial. Todos os planos incluem 1 celular da Portaria Prime em comodato; aparelhos adicionais são do condomínio.',
  included: 'Incluído em todos os planos, de uso opcional e sem cobrança de ativação.',
  pwa: 'O app instalado pelo navegador (PWA) dá acesso ao sistema no celular, tablet ou computador, mas não bloqueia o aparelho. O bloqueio do equipamento é feito pelo app Android gerenciado do Modo Portaria Exclusiva.',
  cta: 'Solicitar ativação piloto',
  href: '/#ativacao-piloto',
} as const;

/**
 * Benefício comercial (contrato v1.2, Cláusula 7ª-A): todas as faixas PLANO 100 a PLANO 1000 incluem
 * 1 smartphone da Portaria Prime em comodato, exclusivo da portaria. Texto único para site, ajuda e demonstração.
 */
export const COMODATO = {
  badge: '📱 1 Celular da Portaria Prime incluso (comodato)',
  short: '1 celular da Portaria Prime incluso em comodato, exclusivo da portaria',
  note: 'Todos os planos incluem 1 aparelho smartphone corporativo da Portaria Prime em regime de comodato para uso exclusivo na portaria (enquanto o contrato estiver ativo). Em caso de quebra, mau uso, extravio ou não devolução, aplica-se a cobrança pelo valor atual de mercado do aparelho, conforme contrato. Aparelhos adicionais, tablets, chip SIM e Wi-Fi são de responsabilidade do condomínio.',
  howItWorks: 'O celular é cedido em comodato, sem custo extra na mensalidade, para uso exclusivo da portaria enquanto o contrato estiver ativo. Ele continua sendo da Portaria Prime: é entregue após a contratação, com termo de recebimento (marca, modelo, IMEI e acessórios), e deve ser devolvido em até 10 dias em caso de cancelamento. Chip SIM, dados móveis, Wi-Fi e aparelhos adicionais ficam por conta do condomínio.',
  damage: 'Defeito de fabricação ou desgaste natural, sem sinais de mau uso, é coberto pela Portaria Prime: o aparelho é reparado ou substituído sem cobrança. Queda, tela ou carcaça quebrada, contato com líquido, sobrecarga elétrica, mau uso, furto, roubo ou extravio são cobrados pelo valor atual de mercado de um aparelho novo igual ou equivalente (ou pelo orçamento do reparo, quando possível), por link de pagamento, conforme a Cláusula 7ª-A do contrato.',
} as const;

/** Versões do Android aceitas no formulário (o agente exige Android 8.0 ou superior). */
export const ANDROID_VERSIONS = ['8', '9', '10', '11', '12', '13', '14', '15', '16'] as const;
