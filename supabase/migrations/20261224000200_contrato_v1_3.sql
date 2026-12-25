-- Contrato SaaS versão 1.3 (modelo para novas contratações): mesmo texto da 1.2, só com os nomes e as faixas da tabela nova
-- (cláusulas 7A.1 e 11.2 e quadro do Anexo I). Igual a docs/legal/contrato-saas.md (conferido em tests/db).
-- A 1.2 fica arquivada e imutável; quem contratou antes continua vendo e assinando a 1.2 (app.contract_document).
-- material_change = false: ninguém precisa de novo aceite. Só substitui a 1.2 já publicada.
do $mig$
declare o public.legal_documents; t text; n text; r text; c int; v_id uuid;
begin
  if exists (select 1 from public.legal_documents where kind = 'contrato_saas' and version = '1.3') then return; end if;
  select * into o from public.legal_documents where kind = 'contrato_saas' and status = 'published' and version = '1.2';
  if not found then return; end if;
  t := o.content_md;
  for n, r in select x.n, x.r from (values
    ('**VERSÃO OFICIAL 1.2 —', '**VERSÃO OFICIAL 1.3 —'),
    ('vigentes do Portaria Prime (PLANO 100 a PLANO 1000) incluem', 'vigentes do Portaria Prime (PLANO 99 a PLANO 1000) incluem'),
    ('tabela de referência do Anexo I (PLANO 100 a PLANO 1000).', 'tabela de referência do Anexo I (PLANO 99 a PLANO 1000).'),
    ('| PLANO 100 | 1 a 100 | R$ 149,90 | R$ 1,50 |', '| PLANO 99 | 1 a 99 | R$ 149,90 | R$ 1,51 |'),
    ('| PLANO 200 | 101 a 200 | R$ 199,90 | R$ 1,00 |', '| PLANO 100 | 100 a 199 | R$ 199,90 | R$ 1,00 |'),
    ('| PLANO 300 | 201 a 300 | R$ 249,90 | R$ 0,83 |', '| PLANO 200 | 200 a 299 | R$ 249,90 | R$ 0,84 |'),
    ('| PLANO 400 | 301 a 400 | R$ 299,90 | R$ 0,75 |', '| PLANO 300 | 300 a 399 | R$ 299,90 | R$ 0,75 |'),
    ('| PLANO 500 | 401 a 500 | R$ 349,90 | R$ 0,70 |', '| PLANO 400 | 400 a 499 | R$ 349,90 | R$ 0,70 |'),
    ('| PLANO 600 | 501 a 600 | R$ 399,90 | R$ 0,67 |', '| PLANO 500 | 500 a 599 | R$ 399,90 | R$ 0,67 |'),
    ('| PLANO 700 | 601 a 700 | R$ 449,90 | R$ 0,64 |', '| PLANO 600 | 600 a 699 | R$ 449,90 | R$ 0,64 |'),
    ('| PLANO 800 | 701 a 800 | R$ 499,90 | R$ 0,62 |', '| PLANO 700 | 700 a 799 | R$ 499,90 | R$ 0,63 |'),
    ('| PLANO 900 | 801 a 900 | R$ 549,90 | R$ 0,61 |', '| PLANO 800 | 800 a 899 | R$ 549,90 | R$ 0,61 |'),
    ('| PLANO 1000 | 901 a 1.000 | R$ 599,90 | R$ 0,60 |', '| PLANO 900 | 900 a 999 | R$ 599,90 | R$ 0,60 |' || chr(10) || '| PLANO 1000 | 1.000 | R$ 599,90 | R$ 0,60 |')
  ) x(n, r) loop
    c := (length(t) - length(replace(t, n, ''))) / length(n);
    if c <> 1 then raise exception 'Trecho do contrato 1.2 não encontrado uma única vez (%): %', c, n; end if;
    t := replace(t, n, r);
  end loop;
  update public.legal_documents set status = 'archived', effective_until = app.now() where id = o.id;
  insert into public.legal_documents (kind, version, status, content_md, content_sha256, summary, change_note, material_change,
    effective_from, approved_at, published_at)
  values ('contrato_saas', '1.3', 'published', t, '',
    replace(replace(o.summary, '(versão 1.2)', '(versão 1.3)'), 'PLANO 100 a PLANO 1000', 'PLANO 99 a PLANO 1000'),
    'Somente nomes e faixas dos planos (PLANO 99 a PLANO 1000) nas cláusulas 7A.1 e 11.2 e no Anexo I. Sem efeito sobre contratos já assinados.',
    false, app.now(), app.now(), app.now()) returning id into v_id;
  perform app.audit(null, 'legal.document_published', 'legal_document', v_id::text,
    jsonb_build_object('kind', 'contrato_saas', 'version', '1.3', 'via', 'migration 20261224000200'));
end $mig$;
