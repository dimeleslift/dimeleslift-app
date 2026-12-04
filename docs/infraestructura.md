# Inventario de infraestructura en producción

Levantamiento **solo lectura** del 03-12-2026. No se modificó nada en producción.
Método: DNS (`dig`), `whois`, cabeceras HTTP y certificado TLS (`curl`, `openssl`), API pública de GitHub,
endpoints públicos de Supabase con la anon key (la misma que ya publica `config.js`) y lectura del código del repo.

Leyenda: **Verificado** = observado directamente. **Indicio** = inferido de una respuesta indirecta. **Pendiente** = requiere credenciales (ver §6).

## 1. Mapa general

| Pieza | Proveedor | Estado |
|---|---|---|
| App (`app.dimeleslift.com`) | GitHub Pages, repo `dimeleslift/dimeleslift-app`, rama `main`, raíz | Verificado |
| Sitio de marketing (`www.dimeleslift.com`, apex) | Webflow (apex redirige 301 a `www` vía Cloudflare/Webflow) | Verificado |
| DNS | Google Cloud DNS (`ns-cloud-e{1..4}.googledomains.com`) | Verificado |
| Registrador del dominio | Squarespace Domains II LLC; vence 04-05-2027 | Verificado |
| Correo del dominio | Google Workspace (MX `smtp.google.com`), SPF incluye Google y MailerLite | Verificado |
| Backend | Supabase, proyecto `fxtyefeeqhwilsogbvsk` (detrás de Cloudflare) | Verificado |
| Servidores propios (VPS, SSH) | Ninguno detectado: `~/.ssh` no tiene `config` ni hosts declarados | Verificado (en este Mac) |

## 2. Frontend y GitHub Pages

- `app.dimeleslift.com` es **CNAME → `dimeleslift.github.io`**, que resuelve a las IP de GitHub Pages (185.199.108–111.153 y sus IPv6). Archivo `CNAME` en la raíz del repo.
- Respuesta: `server: GitHub.com`, CDN Fastly (edge Santiago `SCL`), `cache-control: max-age=600` (los cambios tardan hasta ~10 min en verse).
- HTTP → HTTPS con 301 (HTTPS forzado activo). HSTS `max-age=31556952` (1 año), sin `includeSubDomains`.
- **TLS**: Let's Encrypt (emisor `YR1`), SAN solo `app.dimeleslift.com`, válido 27-11-2026 → 25-02-2027. GitHub lo renueva solo.
- **Publicación**: modo clásico "Deploy from a branch" (`main`, `/`). Cada push a `main` dispara el workflow automático `pages build and deployment` (32 corridas, todas exitosas; entorno `github-pages`). **Un push a `main` es un despliegue a producción.**
- Repo **público** (dueño: cuenta de usuario `dimeleslift`, no organización). Todo lo que entra a `main` es visible en internet: refuerza la regla de no subir secretos ni PII.
- Sin cabeceras de seguridad propias (CSP, X-Frame-Options): GitHub Pages no permite configurarlas; solo se pueden poner como `<meta>` en el HTML.
- Pendiente: confirmar en Settings → Pages que "Enforce HTTPS" está marcado y que el dominio está verificado a nivel de cuenta (evita secuestro del subdominio). No hay registro `_github-pages-challenge-dimeleslift` en DNS, por lo que **el dominio no parece verificado**.

## 3. Supabase (`fxtyefeeqhwilsogbvsk`)

### Auth (Verificado vía `/auth/v1/settings`)
- Único proveedor: **email** (todos los OAuth, teléfono, anónimo y SAML desactivados).
- Registro abierto (`disable_signup: false`) con confirmación de correo obligatoria (`mailer_autoconfirm: false`).
- Passkeys desactivadas.
- Pendiente: Site URL, Redirect URLs, SMTP propio, duración de JWT y MFA (requieren la Management API).

### Datos y RLS (desde el código; el esquema base no está en Git)
- Tablas usadas por la app: `docs` (almacén tipo colección; `registros`, `alumnos`, etc. viven aquí como `collection`), `profiles`, `planillas`, `sheet_sync`.
- Función RPC `is_coach()` (base de las políticas de coach).
- Trigger `docs_encolar_sheet_sync` sobre `docs` → `encolar_sheet_sync()`.
- Realtime: canal `dll-docs*` sobre `docs`.
- El OpenAPI de PostgREST no expone tablas a la anon key (bien).
- Políticas conocidas (solo las de `supabase/migrations/20261129_planillas_sheets_sync.sql`): `planillas` (coach todo, alumno lee la suya) y `sheet_sync` (coach lee). **Las de `docs` y `profiles` son las críticas y no están documentadas en Git.**

### Storage
- Bucket **`videos`**: existe. La ruta pública `/storage/v1/object/public/videos/...` responde "Object not found" (el bucket existe y la ruta pública lo reconoce; otros nombres dan "Bucket not found"), y la app usa `getPublicUrl`. **Indicio fuerte de que es público**: cualquiera con la URL puede ver un video. Confirmar en §6.
- El listado de buckets con anon key devuelve vacío (normal).

### Edge Functions
| Función | En Git | Invocada desde | Secretos que usa (nombres) | verify_jwt |
|---|---|---|---|---|
| `sheets-sync` | Sí (`supabase/functions/sheets-sync`) | `shim.js` tras guardar series, y cron cada 5 min | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GOOGLE_SERVICE_ACCOUNT` | Pendiente |
| `correo` | **No** | `shim.js` (envío de avisos) | Pendiente | Pendiente |

`sheets-sync` no valida el JWT dentro del código: si se desplegó con `verify_jwt = false`, cualquiera podría dispararla (solo procesa la cola, pero conviene saberlo). No se invocó ninguna función para no provocar efectos.

### Cron y extensiones
- Según la migración: job `sheets-sync-reintento`, `*/5 * * * *`, con `pg_cron` + `pg_net` en el esquema `extensions`. Pendiente confirmar el job real y el resto de extensiones.

## 4. DNS y correo (resumen)

- `dimeleslift.com` A `198.202.211.1` (Webflow) → 301 a `https://www.dimeleslift.com/`; `www` CNAME `proxy-ssl.webflow.com`.
- SPF: `v=spf1 a include:_spf.google.com include:_spf.mlsend.com mx ~all`. DKIM de Google publicado. **DMARC `p=none`** (solo monitoreo).
- CAA heredado de github.io en el subdominio de la app (Let's Encrypt, DigiCert, Sectigo).

## 5. Hallazgos a decidir (no se tocó nada)

1. **Bucket `videos` probablemente público**: si los videos de técnica son privados de cada alumno, conviene pasarlo a privado con URLs firmadas.
2. **Esquema, RLS y función `correo` fuera de Git**: un fallo o borrado del proyecto no se podría reconstruir. Se resuelve con el script de §6.
3. **Dominio de Pages sin verificar** a nivel de cuenta: riesgo de toma del subdominio si alguna vez se desactiva Pages. Verificarlo en GitHub Settings → Pages.
4. **Push a `main` = producción inmediata**: no hay rama de staging ni CI. Los commits locales en `main` solo publican al hacer push.
5. **Registro abierto en Auth**: cualquiera puede crear cuenta con email; la seguridad depende de que RLS de `docs`/`profiles` sea correcta (pendiente de auditar con el dump).
6. **DMARC en `p=none`**: los avisos por correo pueden ser suplantados; subir a `quarantine` cuando los reportes estén limpios.

## 6. Lo que falta y cómo completarlo

En este Mac no hay `supabase` CLI, `gh` ni token de Supabase, y Docker no está corriendo. Rodrigo debe ejecutar, desde la raíz del repo:

```bash
brew install supabase/tap/supabase
```

```bash
export SUPABASE_ACCESS_TOKEN="<token creado en https://supabase.com/dashboard/account/tokens>"
```

```bash
./scripts/infra-levantamiento.sh
```

El script es solo lectura: consulta la Management API y los catálogos (`storage.buckets`, `cron.job` sin el comando, `pg_policies`, `pg_extension`, triggers, publicación de Realtime), guarda nombres de secretos (nunca valores), descarga `correo` y `sheets-sync` a `supabase/functions/` y, con Docker Desktop abierto, genera `supabase/schema.sql` (pide la contraseña de la base). Termina con una revisión anti-secretos y aborta si encuentra algo. Luego el hilo completa este documento con `docs/infra/*.json` y hace commit.

Para GitHub Pages (opcional, dominio verificado y HTTPS forzado):

```bash
brew install gh && gh auth login && gh api repos/dimeleslift/dimeleslift-app/pages
```

## 7. Fuentes oficiales

- GitHub Pages, dominio personalizado y DNS: https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site
- Verificar dominio en GitHub Pages: https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/verifying-your-custom-domain-for-github-pages
- Fuente de publicación de Pages: https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site
- HTTPS en Pages: https://docs.github.com/en/pages/getting-started-with-github-pages/securing-your-github-pages-site-with-https
- API REST de Pages: https://docs.github.com/en/rest/pages/pages
- Supabase CLI `db dump`: https://supabase.com/docs/reference/cli/supabase-db-dump
- Supabase CLI `functions download`: https://supabase.com/docs/reference/cli/supabase-functions-download
- Management API: https://supabase.com/docs/reference/api/introduction
- Configuración de funciones (`verify_jwt`): https://supabase.com/docs/guides/functions/function-configuration
- Buckets públicos y privados: https://supabase.com/docs/guides/storage/buckets/fundamentals
- Row Level Security: https://supabase.com/docs/guides/database/postgres/row-level-security
- Supabase Cron: https://supabase.com/docs/guides/cron
- Claves de API (anon es pública por diseño): https://supabase.com/docs/guides/api/api-keys
- DMARC (Google Workspace): https://support.google.com/a/answer/2466580
