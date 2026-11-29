# Anamnesis, planillas e integración con Google (marcha blanca)

Esta guía explica qué se agregó a la app, qué permisos de Google hay que configurar una sola vez y cómo validar la marcha blanca.

## Qué hace

| Parte | Dónde | Cómo |
|---|---|---|
| Anamnesis | Alumno: Inicio y Entrenar | Botón **«Completar anamnesis»** con la frase «tus respuestas me ayudarán a preparar tu planificación personalizada». Abre el Google Forms **ANAMNESIS** existente en una pestaña nueva. Las respuestas siguen llegando al mismo formulario y a la hoja **ANAMNESIS (respuestas)**. |
| Verificar envío | Alumno: «Ya la envié» · Coach: ficha | La función busca **solo el correo** del alumno en la hoja de respuestas. Si lo encuentra, guarda `anamnesis: {estado: "completada", fecha}`. **No se copian respuestas de salud** a la base de la app. Si respondió con otro correo, la coach la marca como completada desde la ficha. Abrir el formulario no cuenta como completarlo. |
| Importar plantilla | Coach: Equipo → ficha → **Importar plantilla** | 1) archivo de la carpeta PLANIFICACIONES, 2) pestaña del bloque, 3) vista previa con ejercicios, series × reps, RPE/RIR, notas, videos, calentamiento, core, cardio y vuelta a la calma. Se marcan con ⚠ las filas que necesitan revisión. Al confirmar se guarda como un bloque normal en `programas/<alumno>` y el alumno lo ve en Entrenar. |
| Catálogo | Vista previa | Si el nombre coincide claramente con el catálogo, se reutiliza. Un nombre solo parecido se ofrece como sugerencia («¿Es X? Usar») y nunca se aplica solo. Si no hay coincidencia, se crea como ejercicio propio. Lo que eliges queda guardado para las próximas importaciones. |
| Reimportar | Mismo archivo y pestaña | Se actualiza el mismo bloque y se conservan los ids de las filas, así que los registros del alumno siguen en su lugar. Antes de aplicar se muestra la lista de cambios. Si una fila desaparece de la planilla pero tiene registros, se conserva. |
| Abrir Excel | Alumno: Entrenar | Abre **solo su archivo**, en la pestaña del bloque. Al importar, la coach puede darle acceso de edición a ese archivo (sin correo de aviso). La lista de archivos de la carpeta solo la ve la coach. |
| App → Excel | Al guardar o corregir una serie | Primero se guarda en la app. Después se escriben los **kilos** (columnas SERIE n) y el **RPE/RIR real** (columna @RPE/@RIR) en la fila de ese ejercicio. Estados: «Guardado en la app» → «Sincronizado con Excel», o «Pendiente de sincronizar» con botón «Reintentar». |
| Conflictos | Coach: ficha | Si una celda tiene otro valor escrito a mano, o una fórmula, **no se pisa**: queda como conflicto con dos opciones, «Usar app» o «Mantener Excel». |

### Cómo se ubica cada registro

Cada fila importada guarda su origen: `{semana, día, orden, nombre}` dentro de la pestaña. Al sincronizar, la función vuelve a leer la pestaña y busca la fila por posición y por nombre. Por eso **sigue funcionando aunque se inserten filas** en la planilla. La clave de cada registro es alumno + bloque (archivo y pestaña) + semana + día + ejercicio + serie. Escribir dos veces la misma serie no duplica nada, porque cada serie tiene celdas fijas.

### Qué no se escribe en Excel

- Las plantillas actuales **no tienen columnas** de repeticiones hechas, estado ni observaciones del alumno. Esos datos quedan en la app. Si se agregan esas columnas a la plantilla, se pueden mapear.
- Las cargas prescritas, las notas de la coach («OBSERVACIONES»), las fórmulas y el formato no se tocan nunca. Solo se escribe en las celdas de ejecución.
- Si un ejercicio tiene más series que columnas (la plantilla trae 4), las series extra quedan solo en la app y se avisa.

### Archivos .xlsx

Hoy todas las planillas de la carpeta son **Google Sheets nativas**, así que no hace falta convertir nada. Si aparece un .xlsx, la importación ofrece **crear una copia en Google Sheets** en la misma carpeta. El original no se toca, y tú decides si la copia pasa a ser el archivo activo del alumno.

## Permisos de Google (una sola vez)

La app usa una **cuenta de servicio** de Google Cloud. Sus credenciales quedan solo en los secretos de Supabase y nunca llegan al navegador.

1. **Google Cloud Console** (con hola@dimeleslift.com) → crea un proyecto, por ejemplo «dimeleslift-app».
2. **APIs y servicios → Biblioteca**: habilita **Google Drive API** y **Google Sheets API**.
3. **IAM → Cuentas de servicio → Crear**: por ejemplo «app-planillas». No necesita roles del proyecto.
4. En la cuenta de servicio, entra a **Claves → Agregar clave → JSON** y descarga el archivo. Guárdalo en un lugar seguro y **no lo subas al repositorio**.
5. **Google Drive** (hola@):
   - Comparte la carpeta **PLANIFICACIONES** con el correo de la cuenta de servicio (`…@….iam.gserviceaccount.com`) como **Editor**. Lo necesita para escribir en las planillas y para dar acceso a cada alumno a su archivo.
   - Comparte la hoja **ANAMNESIS (respuestas)** con la cuenta de servicio como **Lector**.
   - Los permisos actuales de cada archivo, sus respaldos y las respuestas históricas no cambian.
6. **Supabase → Edge Functions → Secrets**:
   - `GOOGLE_SERVICE_ACCOUNT` = contenido completo del JSON descargado
   - `PLANIFICACIONES_FOLDER` = `1KRZnSyQVFKtZPS0igHlHAXCv4qVkeZBO`
   - `ANAMNESIS_SHEET` = `1HqlCcqJd-2fUk30gUKsQff5zlEya6v5f69P-xPRg_OI`
7. **Publica la función** (desde la raíz del repo, con la CLI de Supabase):

   ```bash
   supabase functions deploy planillas --project-ref fxtyefeeqhwilsogbvsk
   ```

   Deja activado «Verify JWT», igual que la función `correo`.
8. **Enlace del formulario**: `config.js → ANAMNESIS_URL`. Viene con `…/forms/d/<id>/viewform`. Si prefieres el enlace corto de «Enviar → enlace», pégalo ahí. El formulario tiene una pregunta para **subir fotos**, y Google exige iniciar sesión para responderla. Por eso se abre en pestaña nueva (`ANAMNESIS_EMBED: false`). Dentro de la app (iframe) fallaría en muchos teléfonos.

### Datos que agrega la app

- `alumnos/<id>.planilla` = `{fileId, tab, sheetId, nombre, url, bloque}`, el vínculo alumno ↔ archivo.
- `alumnos/<id>.anamnesis` = `{estado, fuente, fecha}`. Solo el estado, sin respuestas.
- `programas/<id>.bloques[].src` y `…ejercicios[].src`: origen en la planilla.
- `registros/<id>.entradas[k].sync` = `{estado, ts, msg}`.
- Colección nueva `sync/<id>`, que escribe solo la función: lo último que escribió la app en cada celda, los conflictos y los «mantener Excel». La coach la lee para ver los conflictos.
- `coach/meta.plMap`: cómo emparejaste nombres de la planilla con el catálogo.

> Revisa que las reglas de la tabla `docs` dejen a la coach leer la colección `sync`. Si las reglas usan `is_coach()` para todo, ya funciona.

## Validación de la marcha blanca

Automática (sin tocar datos reales):

```bash
node --test tests/plantilla.test.mjs      # lector de plantillas y reglas de escritura (16 pruebas)
deno test -A tests/funcion.test.ts        # función completa con Google y Supabase simulados (9 pruebas)
python3 tests/ui/flujo.py                 # interfaz en Chrome: coach importa, alumna registra (29 verificaciones)
```

Con Google real, después de configurar los permisos:

1. Haz una **copia** de una planificación real en PLANIFICACIONES con el nombre «ALUMNA PRUEBA».
2. En Equipo, toca «Probar como alumna» y luego **Importar plantilla** en su ficha → elige la copia → revisa la vista previa → confirma.
3. Toca «Ver como alumno» → Entrenar: deben aparecer los ejercicios y las series. «Abrir Excel» debe abrir la copia.
4. Guarda una serie: en la copia debe aparecer el kilo y el RPE en la fila correcta. Corrígela: cambia la misma celda. Vuelve a guardar sin cambios: no se agrega nada.
5. Escribe a mano otro valor en una celda y guarda esa serie desde la app: debe aparecer el conflicto en la ficha.
6. Activa el modo avión y guarda una serie: queda «Pendiente de sincronizar». Vuelve la conexión y toca «Reintentar».
7. Responde la anamnesis con el correo de la alumna de prueba y toca «Ya la envié»: debe aparecer «Anamnesis completada».
8. Revisa que las planillas de otros alumnos y sus permisos no cambiaron (la app solo abre el archivo vinculado a cada alumno).
