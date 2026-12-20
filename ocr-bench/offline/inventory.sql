-- Opcional, NÃO chamado pelo ensaio offline. Executar somente em sessão de leitura autorizada.
-- Vincule $1 ao UUID completo confirmado do piloto. Não retorna identificadores, conteúdo ou caminhos.
with piloto as (
  select id from public.tenants where id=$1::uuid and slug='residencial-village-azaleia' and timezone='America/Sao_Paulo'
), fonte as (
  select a.object_path path, p.id volume, p.label_sha256 hash,
    case when exists (select 1 from public.package_batch_items i where i.tenant_id=p.tenant_id and i.package_id=p.id)
         then 'lote' else 'sem_lote' end origem, p.tenant_id
  from piloto t join public.package_attachments a on a.tenant_id=t.id and a.kind='label_photo'
  join public.packages p on p.id=a.package_id and p.tenant_id=t.id
  union all
  select i.photo_path,coalesce(i.package_id,i.id),i.label_sha256,'lote_nao_movido',i.tenant_id
  from piloto t join public.package_batch_items i on i.tenant_id=t.id where not i.photo_done
), acervo as (
  select f.*,o.created_at from fonte f join storage.objects o on o.bucket_id='tenant-private' and o.name=f.path
  where split_part(o.name,'/',1)=f.tenant_id::text and o.metadata->>'mimetype'='image/jpeg'
    and o.created_at < timestamptz '2026-12-19 23:28:00-03'
)
select origem,count(*) registros,count(distinct path) objetos,count(distinct volume) volumes,count(distinct hash) hashes,
  min(created_at) at time zone 'America/Sao_Paulo' inicio,max(created_at) at time zone 'America/Sao_Paulo' fim
from acervo group by grouping sets ((origem),());

-- Outra população: operações e reservas, não etiquetas verificadas. Mesmo parâmetro de escopo.
select o.flow,coalesce(o.diag->>'engine','sem_diag') motor,count(*) operacoes,count(distinct o.op_id) chaves,
  count(*) filter(where o.diag->>'decision'='suggest') sugestoes,
  count(*) filter(where o.diag->>'decision'='review' and u.op_id is null) revisar,
  count(*) filter(where o.diag->'read'->>'nome'='true' and o.diag->'read'->>'bloco'='true' and o.diag->'read'->>'unidade'='true') tres_campos,
  count(u.op_id) reservas,count(*) filter(where u.status='ok') respostas_ok,
  count(*) filter(where u.status='timeout_uncertain') incertas,
  count(*) filter(where u.reason='local_failure') falha_local,
  count(*) filter(where u.reason='no_destination') sem_destino
from public.ocr_operations o join public.tenants t on o.tenant_id=t.id and t.slug='residencial-village-azaleia'
left join public.ocr_external_usage u on u.tenant_id=o.tenant_id and u.op_id=o.op_id and u.provider='gemini'
where o.tenant_id=$1::uuid and o.created_at < timestamptz '2026-12-19 23:28:00-03'
group by 1,2;
