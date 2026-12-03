-- =============================================================================
-- Conferência da leitura da etiqueta com os moradores (casos reais do lote, dez/2026). Aditiva.
-- 1) "5A / 3" não achava a unidade cadastrada "5A 03": a etiqueta raramente traz o zero à esquerda.
--    Agora a unidade também casa ignorando zeros à esquerda (só se a forma exata não achou nada).
--    "1" continua sem casar com "13" (só zeros à esquerda contam).
-- 2) Etiqueta com bloco e unidade trocados ("2 / 3B" para a unidade "3B 02"): aceita a troca só quando o NOME do
--    destinatário confirma essa unidade (morador ativo). Sem o nome conferir, continua pendência.
-- Mesma assinatura, retorno e grants de public.match_recipient. app.norm_unit/app.norm_block não mudam
-- (usados no cadastro e no portal).
-- =============================================================================

/** Unidade sem zeros à esquerda: "03" e "3" → "3"; "0101" → "101"; "3B" → "3B"; "0" → "0". */
create or replace function app.norm_unit_nz(p text) returns text
language sql immutable set search_path = '' as $$
  select case when x is null then null else coalesce(nullif(regexp_replace(x, '^0+(?=.)', ''), ''), x) end
    from (select app.norm_unit(p) x) s
$$;
revoke all on function app.norm_unit_nz(text) from public, anon;

create or replace function public.match_recipient(p_tenant uuid, p_name text, p_block text, p_unit text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare nb text := app.norm_block(p_block); nu text := app.norm_unit(p_unit);
  v_units jsonb; v_people jsonb; n_units int; strong_units uuid[]; v_status text; v_unit uuid; v_alerts text[] := '{}';
  v_swap uuid;
begin
  perform app.require(app.is_staff(p_tenant));
  if length(coalesce(p_name, '')) > 200 or length(coalesce(p_block, '')) > 60 or length(coalesce(p_unit, '')) > 60 then
    raise exception 'Leitura muito longa.' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('unit_id', u.id, 'block', u.block, 'label', u.label) order by u.block, u.label), '[]'), count(*)
    into v_units, n_units
    from public.units u
   where u.tenant_id = p_tenant and u.active and nu is not null and app.norm_unit(u.label) = nu
     and (nb is null or app.norm_block(u.block) = nb);
  -- Forma exata não achou: tenta sem zeros à esquerda ("3" = "03").
  if n_units = 0 and nu is not null then
    select coalesce(jsonb_agg(jsonb_build_object('unit_id', u.id, 'block', u.block, 'label', u.label) order by u.block, u.label), '[]'), count(*)
      into v_units, n_units
      from public.units u
     where u.tenant_id = p_tenant and u.active and app.norm_unit_nz(u.label) = app.norm_unit_nz(p_unit)
       and (nb is null or app.norm_block(u.block) = nb);
  end if;
  -- Pessoas ativas da unidade, uma linha por pessoa+unidade.
  with people as (
    select distinct um.unit_id, u.block, u.label, n.name, app.name_score(p_name, n.name) score
      from public.unit_memberships um
      join public.tenant_memberships m on m.tenant_id = um.tenant_id and m.user_id = um.user_id and m.role = 'morador' and m.status = 'active'
      join public.units u on u.tenant_id = um.tenant_id and u.id = um.unit_id and u.active
      left join public.profiles p on p.id = um.user_id
      cross join lateral (select coalesce((select c.name from public.resident_contacts c
          where c.tenant_id = um.tenant_id and c.unit_id = um.unit_id and c.user_id = um.user_id and c.active
          order by c.created_at desc limit 1), p.full_name) name) n
     where um.tenant_id = p_tenant and um.status = 'active' and n.name is not null and app.norm_text(p_name) is not null
  ), best as (
    select distinct on (unit_id, name) * from people where score >= 0.5 order by unit_id, name, score desc limit 20
  )
  select coalesce(jsonb_agg(jsonb_build_object('unit_id', unit_id, 'block', block, 'label', label, 'name', name, 'score', score)
           order by score desc, name), '[]'),
         array(select distinct unit_id from best where score >= 0.75)
    into v_people, strong_units from best;

  -- Bloco e unidade trocados na etiqueta: só vale se o nome confirma exatamente uma unidade com a troca.
  -- (Se a leitura direta já confirma pelo nome, ela prevalece.)
  if nb is not null and nu is not null and not (n_units = 1 and (v_units->0->>'unit_id')::uuid = any(strong_units)) then
    select case when count(*) = 1 then min(u.id::text)::uuid end into v_swap from public.units u
     where u.tenant_id = p_tenant and u.active and u.id = any(strong_units)
       and app.norm_block(u.block) = app.norm_block(p_unit) and app.norm_unit_nz(u.label) = app.norm_unit_nz(p_block);
    if v_swap is not null then
      return jsonb_build_object('status', 'matched', 'unit_id', v_swap,
        'units', (select jsonb_agg(jsonb_build_object('unit_id', u.id, 'block', u.block, 'label', u.label)) from public.units u where u.id = v_swap),
        'people', v_people, 'alerts', jsonb_build_array('Bloco e unidade estavam trocados na etiqueta; confirmado pelo nome do morador.'));
    end if;
  end if;

  if n_units = 1 then
    v_unit := (v_units->0->>'unit_id')::uuid;
    if v_unit = any(strong_units) then v_status := 'matched';
    elsif cardinality(strong_units) > 0 then v_status := 'conflict'; v_alerts := array_append(v_alerts, 'O nome lido pertence a outra unidade.');
    else v_status := 'unit_only'; v_alerts := array_append(v_alerts, 'Nome não confere com moradores ativos desta unidade.');
    end if;
    if cardinality(strong_units) > 1 then v_alerts := array_append(v_alerts, 'Há pessoa com nome semelhante em outra unidade.'); end if;
  elsif n_units > 1 then
    v_status := 'ambiguous'; v_alerts := array_append(v_alerts, 'Mais de uma unidade com esse número: confirme o bloco.');
  elsif cardinality(strong_units) = 1 then
    v_status := 'name_only'; v_unit := strong_units[1]; v_alerts := array_append(v_alerts, 'Unidade não lida: sugerida pelo nome. Confira.');
  elsif cardinality(strong_units) > 1 then
    v_status := 'ambiguous'; v_alerts := array_append(v_alerts, 'Nome igual em mais de uma unidade (homônimos).');
  else
    v_status := 'not_found'; v_alerts := array_append(v_alerts, 'Nenhum morador ativo corresponde à leitura.');
  end if;
  return jsonb_build_object('status', v_status, 'unit_id', v_unit, 'units', v_units, 'people', v_people, 'alerts', to_jsonb(v_alerts));
end $$;
