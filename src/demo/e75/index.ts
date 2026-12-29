import * as encomendas from './encomendas';
import * as rotina from './rotina';
import * as chegadas from './chegadas';
import * as decisao from './decisao';
import * as plataforma from './plataforma';
import type { AreaSim, AreaView, SimHandler } from './types';

const groups = [encomendas, rotina, chegadas, decisao, plataforma];
export const E75_DO: Record<string, AreaSim> = Object.assign({}, ...groups.map((g) => g.DO));
/** Opcional por grupo: `export const VIEW`. */
export const E75_VIEW: Record<string, AreaView> = Object.assign({}, ...groups.map((g) => (g as { VIEW?: Record<string, AreaView> }).VIEW));
export const E75_RPC: Record<string, SimHandler> = Object.assign({}, ...groups.map((g) => g.RPC));
