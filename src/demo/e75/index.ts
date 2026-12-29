import * as encomendas from './encomendas';
import * as rotina from './rotina';
import * as chegadas from './chegadas';
import * as decisao from './decisao';
import * as plataforma from './plataforma';
import type { AreaSim, SimHandler } from './types';

const groups = [encomendas, rotina, chegadas, decisao, plataforma];
export const E75_DO: Record<string, AreaSim> = Object.assign({}, ...groups.map((g) => g.DO));
export const E75_RPC: Record<string, SimHandler> = Object.assign({}, ...groups.map((g) => g.RPC));
