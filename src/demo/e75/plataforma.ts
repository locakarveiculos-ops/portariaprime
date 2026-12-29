/** Simulação das ações de X3, X4 e X6 na demonstração. Só muda a memória da aba. */
import type { AreaSim, SimHandler } from './types';

/** area -> ação simulada; devolver undefined usa a simulação padrão. */
export const DO: Record<string, AreaSim> = {};
/** RPCs públicas próprias do grupo. */
export const RPC: Record<string, SimHandler> = {};
