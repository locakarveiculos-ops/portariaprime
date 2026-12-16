// Card somente leitura do síndico: aparelho da Portaria Prime em comodato (Cláusula 7ª-A) e Termo.
import React, { useEffect, useState } from 'react';
import { friendly, rpc } from '../../lib/api';
import { COMODATO_STATUS, ComodatoDevice, downloadComodatoTerm, TERM_STATUS } from '../../lib/comodato';
import { COMODATO } from '../../lib/kiosk-offer';
import { dateTime } from '../../lib/format';
import { Alert, Badge, Button, Card } from '../../components/ui';

export function ComodatoCard({ tenantId, tz }: { tenantId: string; tz: string }) {
  const [d, setD] = useState<ComodatoDevice | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    rpc<ComodatoDevice | null>('comodato_my_device', { p_tenant: tenantId }).then((r) => setD(r || null), () => setD(null));
  }, [tenantId]);
  if (d === undefined) return null;
  const term = async () => { setBusy(true); setErr(null); try { await downloadComodatoTerm(d!.id); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  return (
    <Card className="space-y-3" data-tour="assinatura-comodato">
      <div className="flex flex-wrap items-center gap-2"><p className="font-semibold">📱 Aparelho da Portaria Prime (Comodato)</p>{d && <Badge tone={COMODATO_STATUS[d.status][1]}>{COMODATO_STATUS[d.status][0]}</Badge>}</div>
      {!d ? <p className="text-sm text-muted">{COMODATO.short}. O envio é preparado pela equipe após a contratação; aqui aparecem modelo, IMEI e o Termo de Recebimento e Comodato.</p> : <>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted">Modelo</dt><dd className="font-medium">{d.brand} {d.model}</dd>
          <dt className="text-muted">IMEI</dt><dd className="font-medium break-all">{[d.imei1, d.imei2].filter(Boolean).join(' / ') || 'a registrar na entrega'}</dd>
          {d.serial_number && <><dt className="text-muted">Série</dt><dd className="font-medium break-all">{d.serial_number}</dd></>}
          <dt className="text-muted">Acessórios</dt><dd>{d.accessories.length ? d.accessories.join(', ') : '—'}</dd>
          {d.shipped_at && <><dt className="text-muted">Enviado em</dt><dd>{dateTime(d.shipped_at, tz)}</dd></>}
          {d.delivered_at && <><dt className="text-muted">Entregue em</dt><dd>{dateTime(d.delivered_at, tz)}</dd></>}
          <dt className="text-muted">Termo</dt><dd>{TERM_STATUS[d.term_status]}</dd>
        </dl>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" loading={busy} onClick={term}>Baixar Termo de Comodato (PDF)</Button>
          {d.term_status === 'aguardando_assinaturas' && d.term_contractor_url && <a href={d.term_contractor_url} target="_blank" rel="noopener" className="min-h-11 px-4 rounded-xl border border-line inline-flex items-center font-semibold">Assinar na Autentique</a>}
        </div>
        <p className="text-xs text-muted">{COMODATO.note}</p>
      </>}
      {err && <Alert tone="warning">{err}</Alert>}
    </Card>
  );
}
