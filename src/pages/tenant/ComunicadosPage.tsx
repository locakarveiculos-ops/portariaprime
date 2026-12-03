import React, { useCallback, useEffect, useState } from 'react';
import { ImagePlus, Megaphone, Send, X } from 'lucide-react';
import { useTenant } from '../../lib/tenant';
import { rpc } from '../../lib/api';
import { supabase } from '../../lib/supabase';
import { reencode } from '../../lib/files';
import { dateTime, unitName } from '../../lib/format';
import { loadUnits, matchUnits, type UnitRow } from '../../lib/packages';
import { Alert, Badge, Button, Card, Chips, Empty, Field, Input, Spinner, inputCls, toast } from '../../components/ui';
import { AnnouncementImage } from '../../components/AnnouncementImage';

/**
 * Comunicados do síndico pelo app (não usa WhatsApp nem e-mail).
 * Destino: todos os moradores, blocos ou unidades. Imagem opcional (reduzida no aparelho, sem localização).
 * O morador recebe no sino / Notificações do app e um push no celular (se ativou as notificações).
 */
type Scope = 'all' | 'blocks' | 'units';
interface Sent { id: string; title: string; body: string; scope: Scope; blocks: string[] | null; units: string[] | null;
  image_path: string | null; recipients: number; read: number; created_at: string; author: string | null }

export function ComunicadosPage() {
  const t = useTenant();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [scope, setScope] = useState<Scope>('all');
  const [blocks, setBlocks] = useState<string[]>([]);
  const [allBlocks, setAllBlocks] = useState<string[]>([]);
  const [units, setUnits] = useState<UnitRow[]>([]);
  const [picked, setPicked] = useState<UnitRow[]>([]);
  const [q, setQ] = useState('');
  const [image, setImage] = useState<{ blob: Blob; url: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<Sent[] | null>(null);

  const load = useCallback(() => rpc<Sent[]>('announcement_list', { p_tenant: t.tenant.id }).then(setHistory).catch((e) => setError(e.message)), [t.tenant.id]);
  useEffect(() => {
    void load();
    rpc<string[]>('announcement_blocks', { p_tenant: t.tenant.id }).then(setAllBlocks).catch(() => {});
    loadUnits(t.tenant.id).then((u) => setUnits(u.filter((x) => x.active))).catch(() => {});
  }, [t.tenant.id, load]);
  useEffect(() => () => { if (image) URL.revokeObjectURL(image.url); }, [image]);

  const pickImage = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    if (!/^image\/(jpeg|png|webp)$/.test(f.type)) return setError('Use foto JPG, PNG ou WebP.');
    if (f.size > 20 * 1024 * 1024) return setError('Imagem muito grande (máx. 20 MB).');
    try {
      // Reencodar tira dados ocultos (localização, câmera) e reduz o arquivo.
      const blob = await reencode(f, { max: 1600, quality: 0.85 });
      if (blob.size > 5 * 1024 * 1024) return setError('Imagem muito detalhada mesmo após reduzir. Tente outra.');
      setImage({ blob, url: URL.createObjectURL(blob) });
    } catch (e: any) { setError(e.message); }
  };

  const recipientsText = scope === 'all' ? 'todos os moradores' : scope === 'blocks' ? `bloco(s) ${blocks.join(', ')}`
    : `${picked.length} unidade(s)`;

  const send = async () => {
    setError(null);
    if (title.trim().length < 2) return setError('Informe um título.');
    if (body.trim().length < 2) return setError('Escreva a mensagem.');
    if (scope === 'blocks' && !blocks.length) return setError('Escolha pelo menos um bloco.');
    if (scope === 'units' && !picked.length) return setError('Escolha pelo menos uma unidade.');
    if (!window.confirm(`Enviar este comunicado para ${recipientsText} pelo app?`)) return;
    setBusy(true);
    try {
      let path: string | null = null;
      if (image) {
        const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
        path = `${t.tenant.id}/announcements/${hex}.jpg`;
        const { error: ue } = await supabase.storage.from('tenant-private').upload(path, image.blob, { contentType: 'image/jpeg', upsert: false });
        if (ue) throw new Error('Falha ao enviar a imagem. Verifique a conexão e tente de novo.');
      }
      const r = await rpc<{ recipients: number }>('announcement_send', { p_tenant: t.tenant.id, p_title: title.trim(), p_body: body.trim(),
        p_scope: scope, p_blocks: scope === 'blocks' ? blocks : null, p_units: scope === 'units' ? picked.map((u) => u.id) : null, p_image_path: path });
      toast.success(`Comunicado enviado para ${r.recipients} morador(es).`);
      setTitle(''); setBody(''); setImage(null); setPicked([]); setBlocks([]); setScope('all');
      await load();
    } catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  };

  const found = q.trim() ? matchUnits(units, q).filter((u) => !picked.some((p) => p.id === u.id)).slice(0, 12) : [];

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold flex items-center gap-2"><Megaphone className="w-6 h-6" aria-hidden /> Comunicados</h1>
      <Alert>Os moradores recebem no app (sino e Notificações) e uma notificação no celular de quem ativou os avisos. Não vai por WhatsApp nem e-mail.</Alert>
      <Card className="space-y-3">
        <Field label="Título"><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="Ex.: Manutenção do elevador" /></Field>
        <Field label="Mensagem" hint={`${body.length}/2000`}>
          <textarea className={`${inputCls} min-h-32`} value={body} onChange={(e) => setBody(e.target.value)} maxLength={2000} />
        </Field>

        <div className="space-y-2">
          <p className="text-sm font-medium">Imagem (opcional)</p>
          {image ? (
            <div className="flex items-start gap-3">
              <img src={image.url} alt="Imagem do comunicado" className="h-28 w-28 rounded-xl object-cover border border-line" />
              <Button type="button" variant="ghost" onClick={() => setImage(null)}><X className="w-4 h-4" /> Remover</Button>
            </div>
          ) : (
            <label className="inline-flex items-center gap-2 min-h-11 px-4 rounded-xl border border-dashed border-line cursor-pointer text-sm">
              <ImagePlus className="w-4 h-4" aria-hidden /> Escolher imagem
              <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={(e) => { void pickImage(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
          )}
        </div>

        <div className="space-y-2">
          <p className="text-sm font-medium">Enviar para</p>
          <div role="radiogroup" aria-label="Destino" className="inline-flex flex-wrap rounded-xl border border-line bg-surface p-1">
            {([['all', 'Todos'], ['blocks', 'Blocos'], ['units', 'Unidades']] as const).map(([v, l]) => (
              <button key={v} type="button" role="radio" aria-checked={scope === v} onClick={() => setScope(v)}
                className={`px-4 min-h-10 rounded-lg text-sm ${scope === v ? 'bg-surface-2 font-semibold' : ''}`}>{l}</button>
            ))}
          </div>
          {scope === 'blocks' && (allBlocks.length
            ? <Chips label="Blocos" options={allBlocks} selected={blocks} onPick={(b) => setBlocks((x) => (x.includes(b) ? x.filter((y) => y !== b) : [...x, b]))} />
            : <p className="text-sm text-muted">Este condomínio não tem blocos cadastrados. Use “Todos” ou “Unidades”.</p>)}
          {scope === 'units' && (
            <div className="space-y-2">
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar unidade, ex.: 5A 03" aria-label="Buscar unidade" />
              {found.length > 0 && <div className="flex flex-wrap gap-2" role="listbox" aria-label="Unidades encontradas">
                {found.map((u) => <button key={u.id} type="button" role="option" aria-selected={false} onClick={() => { setPicked((p) => [...p, u]); setQ(''); }}
                  className="min-h-10 px-3 rounded-lg border border-line bg-surface hover:bg-surface-2 text-sm">{unitName(u.block, u.label, t.unitLabels)}</button>)}
              </div>}
              {picked.length > 0 && <div className="flex flex-wrap gap-2" aria-label="Unidades escolhidas">
                {picked.map((u) => <button key={u.id} type="button" onClick={() => setPicked((p) => p.filter((x) => x.id !== u.id))}
                  className="min-h-10 px-3 rounded-full bg-primary text-primary-fg text-sm inline-flex items-center gap-1" aria-label={`Remover ${unitName(u.block, u.label, t.unitLabels)}`}>
                  {unitName(u.block, u.label, t.unitLabels)} <X className="w-3 h-3" aria-hidden /></button>)}
              </div>}
            </div>
          )}
        </div>

        {error && <Alert tone="danger">{error}</Alert>}
        <Button type="button" className="w-full sm:w-auto min-h-12" loading={busy} onClick={send}><Send className="w-4 h-4" /> Enviar comunicado</Button>
      </Card>

      <section aria-label="Comunicados enviados" className="space-y-2">
        <h2 className="font-semibold">Enviados</h2>
        {!history ? <Spinner /> : history.length === 0 ? <Empty title="Nenhum comunicado enviado ainda" /> : (
          <ul className="space-y-2">
            {history.map((a) => (
              <li key={a.id}><Card className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold">{a.title}</p>
                  <Badge tone="neutral">{a.read}/{a.recipients} leram</Badge>
                </div>
                <p className="text-sm whitespace-pre-wrap break-words">{a.body}</p>
                {a.image_path && <AnnouncementImage path={a.image_path} />}
                <p className="text-xs text-muted">{dateTime(a.created_at, t.tenant.timezone)} · {a.scope === 'all' ? 'Todos os moradores'
                  : a.scope === 'blocks' ? `Blocos: ${(a.blocks || []).join(', ')}` : `Unidades: ${(a.units || []).join(', ')}`}{a.author ? ` · ${a.author}` : ''}</p>
              </Card></li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
