#!/usr/bin/env bash
# Levantamiento SOLO LECTURA de la infraestructura Supabase de Dimeleslift app.
# No modifica nada en producción: solo GET a la Management API, SELECT sobre catálogos
# y descargas (funciones, dump de esquema). Nunca escribe valores de secretos.
#
# Requisitos:
#   brew install supabase/tap/supabase jq
#   export SUPABASE_ACCESS_TOKEN=...   # token personal: https://supabase.com/dashboard/account/tokens
#   Docker Desktop abierto (solo para el dump de esquema; si no, se omite).
#
# Uso (desde la raíz del repo):  ./scripts/infra-levantamiento.sh
set -euo pipefail

REF="fxtyefeeqhwilsogbvsk"
API="https://api.supabase.com/v1/projects/$REF"
OUT="docs/infra"
: "${SUPABASE_ACCESS_TOKEN:?Falta SUPABASE_ACCESS_TOKEN (ver cabecera del script)}"
mkdir -p "$OUT"

get() { curl -fsS "$API$1" -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN"; }
sql() { curl -fsS -X POST "$API/database/query" -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" \
          -H "Content-Type: application/json" -d "$(jq -n --arg q "$1" '{query:$q}')"; }

echo "1/8 Edge Functions (slug, versión, verify_jwt)"
get /functions | jq '[.[] | {slug, name, status, version, verify_jwt, import_map, entrypoint_path, updated_at}]' > "$OUT/functions.json"

echo "2/8 Secretos: SOLO nombres"
get /secrets | jq '[.[].name] | sort' > "$OUT/secrets-nombres.json"

echo "3/8 Auth (sin claves, contraseñas ni tokens)"
get /config/auth | jq 'with_entries(select(.key | test("secret|password|pass|key|token|template|content|smtp_user|smtp_admin_email|sms_|hook_.*_uri"; "i") | not))' > "$OUT/auth-config.json"

echo "4/8 Storage: buckets y visibilidad"
sql "select id, name, public, file_size_limit, allowed_mime_types, created_at from storage.buckets order by id" > "$OUT/storage-buckets.json"

echo "5/8 Cron (nombre, horario, activo; sin el comando, que puede llevar credenciales)"
sql "select jobid, jobname, schedule, active, database, username from cron.job order by jobid" > "$OUT/cron-jobs.json" || echo '"pg_cron no disponible"' > "$OUT/cron-jobs.json"

echo "6/8 Extensiones, RLS, políticas, triggers y Realtime"
sql "select extname, extversion, n.nspname as schema from pg_extension e join pg_namespace n on n.oid=e.extnamespace order by 1" > "$OUT/extensiones.json"
sql "select schemaname, tablename, rowsecurity from pg_tables where schemaname in ('public','storage') order by 1,2" > "$OUT/tablas-rls.json"
sql "select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check from pg_policies order by 1,2,3" > "$OUT/politicas-rls.json"
sql "select event_object_schema as schema, event_object_table as tabla, trigger_name, action_timing, string_agg(event_manipulation, ',') as eventos, action_statement from information_schema.triggers where event_object_schema in ('public','storage') group by 1,2,3,4,6 order by 1,2,3" > "$OUT/triggers.json"
sql "select pubname, schemaname, tablename from pg_publication_tables where pubname like 'supabase_realtime%' order by 1,2,3" > "$OUT/realtime.json"

echo "7/8 Descarga de Edge Functions a supabase/functions/"
for f in $(jq -r '.[].slug' "$OUT/functions.json"); do
  supabase functions download "$f" --project-ref "$REF" || echo "  (no se pudo descargar $f)"
done

echo "8/8 Dump solo de esquema a supabase/schema.sql"
if docker info >/dev/null 2>&1; then
  supabase link --project-ref "$REF"          # pide la contraseña de la base (no se guarda en el repo)
  supabase db dump --linked --schema-only -f supabase/schema.sql
else
  echo "  Docker no está corriendo: se omite el dump. Abre Docker Desktop y vuelve a ejecutar."
fi

echo "Revisión anti-secretos de lo generado:"
if grep -rInE 'eyJ[A-Za-z0-9_-]{20,}\.|service_role_key|BEGIN PRIVATE KEY|sk_live|sbp_[a-z0-9]{20,}' "$OUT" supabase/schema.sql supabase/functions 2>/dev/null; then
  echo "  ATENCIÓN: hay posibles secretos arriba. NO hagas commit hasta revisarlos."; exit 2
fi
echo "Listo. Archivos en $OUT/, supabase/functions/ y supabase/schema.sql"
