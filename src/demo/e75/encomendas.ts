/** Simulação das ações de A1 a A4 na demonstração. Só muda a memória da aba. */
import type { AreaSim, SimHandler } from './types';

/** area -> ação simulada; devolver undefined usa a simulação padrão. */
export const DO: Record<string, AreaSim> = {};
/** RPCs públicas próprias do grupo. */
export const RPC: Record<string, SimHandler> = {};
