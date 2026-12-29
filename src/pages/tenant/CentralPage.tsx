import React, { useCallback, useEffect, useState } from 'react';
import { Camera, NotebookPen, Package, PackageCheck, PackagePlus, Router, Ticket, UsersRound } from 'lucide-react';
import { rpc } from '../../lib/api';
import { useRefreshWhileVisible, useTenant } from '../../lib/tenant';
import { navigate } from '../../lib/router';
import { dateTime } from '../../lib/format';
import { Alert, Badge, Spinner } from '../../components/ui';
import { DeskAction, DeskActions, PageHead, Panel, Stat } from '../../components/desk';

interface Overview {
  parcels: { waiting: number; received_today: number; picked_today: number };
  visitors: { expected_today: number; inside: number } | null;
  gateways: { id: string; name: string; kind: string; status: string; last_seen_at: string | null; devices: number }[];
  modules: { visitors: boolean; cctv: boolean; access_control: boolean };
}

const GW: Record<string, [string, 'success' | 'warning' | 'neutral' | 'danger']> = {
  online: ['Online', 'success'], offline: ['Offline', 'danger'], pending: ['Aguardando pareamento', 'warning'],
};

/**
 * Central da portaria (módulo Portaria): atender e ver o que está aberto. Cada bloco mostra o
 * estado real (sem licença, sem hardware, simulado, offline); nada aparece como online sem o gateway ter dito.
 * Para o porteiro as ações vêm primeiro; para a administração, os números que levam às listas.
 */
export function CentralPage() {
  const t = useTenant();
  const [ov, setOv] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const on = t.hasModule('concierge');
  const load = useCallback(async () => { if (!on) return; await rpc<Overview>('concierge_overview', { p_tenant: t.tenant.id }).then((r) => { setOv(r); setError(null); }).catch((e) => setError(e.message)); }, [t.tenant.id, on]);
  useEffect(() => { void load(); }, [load]);
  useRefreshWhileVisible(load, 20000);
  if (!on) return <Alert tone="warning">O módulo Portaria não está contratado neste condomínio. Encomendas continuam em “Encomendas”.</Alert>;
  const base = `/c/${t.tenant.slug}`, go = (a: string) => navigate(`${base}/${a}`), admin = t.link.role === 'admin', visits = t.hasModule('visitors');
  const actions = (
    <DeskActions>
      <DeskAction lead icon={PackagePlus} title="Receber encomenda" hint="Passo a passo com foto" onClick={() => go('portaria?aba=receber')} />
      {visits ? <DeskAction icon={UsersRound} title="Atender visitante" hint="Com ou sem convite" onClick={() => go('visitantes')} />
        : <DeskAction icon={PackageCheck} title="Entregar ao morador" hint="QR ou unidade" onClick={() => go('portaria?aba=entregar')} />}
      {visits && t.hasModule('incident') && <DeskAction icon={NotebookPen} tone="amber" title="Registrar ocorrência" hint="Recado, acesso ou segurança" onClick={() => go('visitantes?aba=ocorrencias&nova=1')} />}
    </DeskActions>
  );
  const numbers = ov && (
    <div className="dk-stats" data-tour="central-cards" data-n={1 + (ov.visitors ? 2 : 0)}>
      <Stat icon={Package} tone="amber" label="Encomendas aguardando" value={ov.parcels.waiting} hint={`Hoje: ${ov.parcels.received_today} recebida(s), ${ov.parcels.picked_today} entregue(s)`} href={`${base}/portaria`} />
      {ov.visitors && <Stat icon={UsersRound} tone="sea" label="No condomínio agora" value={ov.visitors.inside} hint="visitante(s)" href={`${base}/visitantes`} />}
      {ov.visitors && <Stat icon={Ticket} label="Convites nas próximas 12 h" value={ov.visitors.expected_today} hint="válido(s)" href={`${base}/visitantes?aba=convites`} />}
    </div>
  );
  return (
    <div className="dk-page">
      <PageHead title="Central da portaria" sub="Encomendas, visitantes e dispositivos do condomínio em um só lugar." />
      {admin && numbers}
      {actions}
      {error && <Alert tone="danger">{error} <button className="underline" onClick={() => void load()}>Tentar novamente</button></Alert>}
      {!ov && !error ? <Spinner /> : ov && <>
        {!admin && numbers}
        {!ov.visitors && <p className="text-sm text-muted"><Badge>Sem licença</Badge> O módulo Visitantes não está contratado.</p>}
        <div className="grid gap-4 lg:grid-cols-2">
          <Panel title={<><Router className="w-5 h-5" aria-hidden /> Gateway local</>}>
            {ov.gateways.length === 0 ? <p className="dk-line text-sm text-muted"><span><Badge>Não instalado</Badge> Nenhum gateway pareado. Câmeras e portões dependem do gateway no condomínio.</span></p> : (
              <ul className="dk-rows">{ov.gateways.map((g) => (
                <li key={g.id} className="dk-line">
                  <div><p className="font-semibold">{g.name}</p><p className="text-sm text-muted">{g.devices} dispositivo(s){g.last_seen_at ? ` · visto ${dateTime(g.last_seen_at, t.tenant.timezone)}` : ''}</p></div>
                  <span className="dk-end"><Badge tone={GW[g.status]?.[1]}>{GW[g.status]?.[0] || g.status}</Badge>{g.kind === 'simulator' && <Badge tone="warning">Simulado</Badge>}</span>
                </li>))}</ul>
            )}
          </Panel>
          <Panel title={<><Camera className="w-5 h-5" aria-hidden /> Câmeras e portões</>}>
            <div className="dk-pad space-y-3">
              <p className="text-sm text-muted">{ov.modules.cctv || ov.modules.access_control ? 'Contratado; aguardando homologação do equipamento do condomínio.' : 'Em desenvolvimento (P1/P2). Nenhum equipamento é acionado pelo Portaria Prime nesta fase.'}</p>
              <Badge tone="warning">Sem hardware homologado</Badge>
            </div>
          </Panel>
        </div>
      </>}
    </div>
  );
}
