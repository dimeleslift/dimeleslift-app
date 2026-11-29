-- Aplicada en producción el 29-11-2026 (proyecto fxtyefeeqhwilsogbvsk). Se deja aquí como referencia.
-- Vínculo alumno <-> planilla de Google Sheets y cola de sincronización Supabase -> Sheets.

create table if not exists public.planillas (
  alumno_id text primary key,              -- id del doc alumnos (uid, pend-…, gestion-…)
  sheet_id text not null,
  url text not null,
  titulo text,
  bloques jsonb not null default '{}'::jsonb,  -- { bloque_id: "NOMBRE PESTAÑA" }
  estado text not null default 'ok',        -- ok | sin_permiso | revisar
  nota text,
  actualizado timestamptz not null default now()
);
alter table public.planillas enable row level security;
create policy "coach planillas" on public.planillas for all using (public.is_coach()) with check (public.is_coach());
create policy "alumno lee su planilla" on public.planillas for select using (alumno_id = auth.uid()::text);

create table if not exists public.sheet_sync (
  id bigserial primary key,
  alumno_id text not null,
  entry_key text not null,                  -- bloque|semana|día|idFila
  set_idx int not null,
  ej text, peso numeric, rpe numeric, reps numeric, hecho boolean,
  version timestamptz not null,             -- updated_at del registro que originó el cambio
  estado text not null default 'pendiente', -- pendiente | ok | error | sin_destino | conflicto
  destino text, escrito jsonb, detalle text,
  intentos int not null default 0,
  creado timestamptz not null default now(),
  actualizado timestamptz not null default now(),
  unique (alumno_id, entry_key, set_idx)
);
alter table public.sheet_sync enable row level security;
create policy "coach ve sync" on public.sheet_sync for select using (public.is_coach());
create index if not exists sheet_sync_estado on public.sheet_sync (estado);

-- Trigger: al guardar/corregir series en registros encola solo las series que cambiaron (la última versión gana)
-- (ver definición completa de public.encolar_sheet_sync() en la base; resumen:)
--   por cada entrada de registros.entradas distinta de la anterior, por cada serie distinta:
--   insert ... on conflict (alumno_id, entry_key, set_idx) do update ... where excluded.version >= sheet_sync.version
-- create trigger docs_encolar_sheet_sync after insert or update on public.docs
--   for each row when (new.collection = 'registros') execute function public.encolar_sheet_sync();

-- Reintento cada 5 minutos (pg_cron + pg_net, esquema extensions) de la función sheets-sync
-- select cron.schedule('sheets-sync-reintento', '*/5 * * * *', $$ select net.http_post(...) where exists (pendientes) $$);
