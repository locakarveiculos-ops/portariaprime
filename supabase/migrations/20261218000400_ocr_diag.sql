-- Diagnóstico SEM dado pessoal de cada leitura híbrida (códigos de motivo, presença de campos, tempos), para medir por que o
-- leitor local não resolveu. Gravado só pelo servidor (service_role); tabela continua fechada ao app.
alter table public.ocr_operations add column if not exists diag jsonb;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'ocr_operations_diag_size') then
    alter table public.ocr_operations add constraint ocr_operations_diag_size check (diag is null or (jsonb_typeof(diag) = 'object' and pg_column_size(diag) < 2048));
  end if;
end $$;
