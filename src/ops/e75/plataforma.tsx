/** Entrega 75 · X3, X4 e X6. E4 (conferência da versão) não é área: fica em Configurações e no Super Admin. */
import type { AreaSpec } from '../kit';
import { LAUDO } from './laudo';
import { PAINEL } from './painel';
import { RESULTADO } from './resultado';

export const PLATAFORMA: AreaSpec[] = [LAUDO, PAINEL, RESULTADO];
