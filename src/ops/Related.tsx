/** Atalhos para as áreas ligadas a uma tela que já existia. Sem módulo contratado, não aparece nada. */
import React from 'react';
import { onLink } from '../lib/router';
import { useTenant } from '../lib/tenant';
export const RELATED: Record<string, [string, string, string]> = {
  plantao: ['portaria_plus', 'ap', 'Passagem de plantão'], entradas: ['portaria_plus', 'ap', 'Entradas e prestadores'], 'autorizar-visitas': ['portaria_plus', 'm', 'Autorizar visitas'], ocorrencias: ['portaria_plus', 'ap', 'Ocorrências e pedidos'], alertas: ['continuity', 'ap', 'Alertas e plantão'], contingencia: ['continuity', 'ap', 'Contingência'],
  mapa: ['cctv', 'ap', 'Mapa e equipamentos'], passagens: ['access_control', 'ap', 'Passagens e leitores'], 'interfone-contingencia': ['intercom', 'ap', 'Contingência do interfone'], 'teste-interfone': ['intercom', 'm', 'Testar interfone'], 'central-atendimento': ['remote_operations', 'ap', 'Supervisão da central'], indicadores: ['analytics_ai', 'a', 'Indicadores e custos'], garagem: ['garage', 'apm', 'Vagas e veículos'],
};
export function Related({ keys }: { keys: string[] }) {
  const t = useTenant(), list = keys.filter((k) => RELATED[k][1].includes(t.link.role[0]) && t.hasModule(RELATED[k][0]));
  return list.length ? <nav aria-label="Áreas relacionadas" className="flex flex-wrap gap-2">{list.map((k) => <a key={k} href={`/c/${t.tenant.slug}/areas?a=${k}`} onClick={onLink} className="inline-flex items-center min-h-11 px-3 rounded-xl border border-line bg-surface text-sm font-semibold hover:bg-surface-2">{RELATED[k][2]}</a>)}</nav> : null;
}
