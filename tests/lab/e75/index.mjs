import * as encomendas from './encomendas.mjs';
import * as rotina from './rotina.mjs';
import * as chegadas from './chegadas.mjs';
import * as decisao from './decisao.mjs';
import * as plataforma from './plataforma.mjs';

const groups = { encomendas, rotina, chegadas, decisao, plataforma };
export async function seed75(ctx, step) { for (const g of Object.values(groups)) await g.seed(ctx, step); }
export const DISPUTES = Object.entries(groups).flatMap(([g, m]) => m.DISPUTES.map(([name, fn]) => [`${g}: ${name}`, fn]));
