/** Apresentação comum das visitas: tipo com cor, texto e ícone; tempo no local; identificação da pessoa. */
import React from 'react';
import { CircleEllipsis, Package, UserRound, Wrench } from 'lucide-react';
import { Chip, type DeskTone } from '../../../components/desk';

export const VISIT_KIND: Record<string, [string, DeskTone, React.ElementType]> = {
  visita: ['Visita', 'blue', UserRound], prestador: ['Prestador', 'violet', Wrench], entrega: ['Entregador', 'amber', Package], outro: ['Outro', 'neutral', CircleEllipsis],
};
export const visitKind = (k: string) => VISIT_KIND[k] || [k, 'neutral', CircleEllipsis] as [string, DeskTone, React.ElementType];
export function KindChip({ kind }: { kind: string }) { const [label, tone, icon] = visitKind(kind); return <Chip tone={tone} icon={icon}>{label}</Chip>; }

/** Tempo desde a entrada: agora, há 8 min, há 1 h 25 min, há 2 dias. */
export function stay(iso: string, now = Date.now()) {
  const m = Math.max(0, Math.floor((now - Date.parse(iso)) / 60000));
  if (m < 1) return 'agora';
  if (m < 60) return `há ${m} min`;
  if (m < 2880) return `há ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
  return `há ${Math.floor(m / 1440)} dias`;
}
/** Hora da entrada; em outro dia, com a data junto. */
export function entered(iso: string, tz: string) {
  const d = new Date(iso), day = (x: Date) => x.toLocaleDateString('pt-BR', { timeZone: tz }), hour = d.toLocaleTimeString('pt-BR', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
  return day(d) === day(new Date()) ? hour : `${day(d).slice(0, 5)} ${hour}`;
}
export function Identity({ name, unit, kind }: { name: string; unit: string; kind: string }) {
  const [label, tone, Icon] = visitKind(kind);
  return <div className="dk-identity"><span className="dk-tile" data-tone={tone} aria-hidden><Icon /></span><div className="dk-who"><strong className="dk-name">{name}</strong><span className="dk-small">{unit ? `${unit} · ` : ''}{label}</span></div></div>;
}
