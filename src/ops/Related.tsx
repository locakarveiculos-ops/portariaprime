/** Atalhos para as áreas ligadas a uma tela que já existia. Sem módulo contratado, não aparece nada. */
import React from 'react';
import { onLink } from '../lib/router';
import { useTenant } from '../lib/tenant';
import { AREA_LINKS } from './menu';
/** chave -> módulo, público e nome, direto do catálogo do menu. */
export const RELATED: Record<string, [string, string, string]> = Object.fromEntries(AREA_LINKS.map((l) => [l.key, [l.module, l.who, l.title]]));
export function Related({ keys }: { keys: string[] }) {
  const t = useTenant(), list = keys.filter((k) => RELATED[k][1].includes(t.link.role[0]) && t.hasModule(RELATED[k][0]));
  return list.length ? <nav aria-label="Áreas relacionadas" className="flex flex-wrap gap-2">{list.map((k) => <a key={k} href={`/c/${t.tenant.slug}/areas?a=${k}`} onClick={onLink} className="inline-flex items-center min-h-11 px-3 rounded-xl border border-line bg-surface text-sm font-semibold hover:bg-surface-2">{RELATED[k][2]}</a>)}</nav> : null;
}
