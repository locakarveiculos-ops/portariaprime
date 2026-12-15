-- Enquanto a Meta não aprova o modelo de chegada/lembrete, esses avisos saem pela Evolution do condomínio
-- (com as regras, o ritmo de 1/min e a conexão de lá). Aprovado o modelo, voltam sozinhos para a API oficial.
-- Retirada e cadastro continuam só pela Meta (sem modelo = não saem).
do $$
declare src text; needle text := '  v_phone := app.bot_phone(j.recipient);';
begin
  src := pg_get_functiondef('public.meta_package_route(uuid)'::regprocedure);
  if (length(src) - length(replace(src, needle, ''))) / length(needle) <> 1 then
    raise exception 'Definição inesperada: meta_package_route';
  end if;
  execute replace(src, needle, '  if v_tpl is null and j.event in (''package_received'', ''package_reminder'') then
    return ''{"provider":"evolution"}'';
  end if;
' || needle);
end $$;
