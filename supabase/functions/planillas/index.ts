// Dimeleslift · función "planillas" (Supabase Edge Function, Deno)
//
// Conecta la app con Google Drive y Google Sheets usando una CUENTA DE SERVICIO de Google.
// Las credenciales viven solo en los secretos de Supabase: nunca llegan al navegador.
//
// Acciones (body JSON: { accion, ... }):
//   listar                         (coach)  planillas de la carpeta PLANIFICACIONES
//   pestanas   {fileId}            (coach)  pestañas de una planilla
//   leer       {fileId, tab}       (coach)  lee una pestaña y la devuelve interpretada (semanas, días, ejercicios)
//   convertir  {fileId}            (coach)  crea una COPIA en Google Sheets de un .xlsx (no toca el original)
//   compartir  {uid, fileId}       (coach)  da acceso de edición al alumno a SU planilla (sin correo de aviso)
//   sincronizar {uid, keys?}       (alumno dueño o coach)  refleja registros de la app en la planilla
//   resolver   {uid, clave, usar}  (coach)  resuelve un conflicto: usar "app" o "excel"
//   anamnesis  {uid}               (alumno dueño o coach)  verifica si ya respondió el formulario (solo sí/no)
//
// Secretos (Supabase → Edge Functions → Secrets):
//   GOOGLE_SERVICE_ACCOUNT   JSON completo de la clave de la cuenta de servicio
//   PLANIFICACIONES_FOLDER   ID de la carpeta de Drive con las planillas
//   ANAMNESIS_SHEET          ID de la hoja "ANAMNESIS (respuestas)"
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  parsePlantilla, ubicarEjercicio, celdasSerie, planificarEscritura, rangoTab, norm
} from "../_shared/plantilla.js";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};
const env = (k: string, d = "") => Deno.env.get(k) ?? d;
const FOLDER = env("PLANIFICACIONES_FOLDER");
const ANAM_SHEET = env("ANAMNESIS_SHEET");
const SHEETS_MIME = "application/vnd.google-apps.spreadsheet";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

class Falla extends Error { constructor(public code: string, msg: string, public status = 400) { super(msg); } }
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

/* ---------------- Google (cuenta de servicio) ---------------- */
let cacheTok: { t: string; exp: number } | null = null;
const b64url = (b: ArrayBuffer | Uint8Array | string) => {
  const bytes = typeof b === "string" ? new TextEncoder().encode(b) : new Uint8Array(b as ArrayBuffer);
  let s = ""; bytes.forEach(x => s += String.fromCharCode(x));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
function cuenta() {
  try { return JSON.parse(env("GOOGLE_SERVICE_ACCOUNT")); }
  catch { throw new Falla("sin_google", "Falta configurar la cuenta de servicio de Google (secreto GOOGLE_SERVICE_ACCOUNT).", 500); }
}
async function googleToken(): Promise<string> {
  if (cacheTok && cacheTok.exp > Date.now() + 60_000) return cacheTok.t;
  const sa = cuenta();
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(JSON.stringify({
    iss: sa.client_email, aud: sa.token_uri || "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
    scope: "https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/spreadsheets"
  }));
  const pem = String(sa.private_key).replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${claim}`));
  const r = await fetch(sa.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${claim}.${b64url(sig)}` })
  });
  const j = await r.json();
  if (!r.ok) throw new Falla("google_auth", "Google rechazó la cuenta de servicio: " + (j.error_description || j.error), 502);
  cacheTok = { t: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return cacheTok.t;
}
async function g(url: string, init: RequestInit = {}) {
  const r = await fetch(url, { ...init, headers: { Authorization: `Bearer ${await googleToken()}`, "Content-Type": "application/json", ...(init.headers || {}) } });
  const txt = await r.text();
  const j = txt ? JSON.parse(txt) : {};
  if (!r.ok) {
    const msg = j?.error?.message || r.statusText;
    if (r.status === 403 || r.status === 404) {
      throw new Falla("sin_acceso", `La cuenta de servicio (${cuenta().client_email}) no tiene acceso a ese archivo. Compártelo con ella como Editor. (${msg})`, 403);
    }
    throw new Falla("google", "Google respondió con un error: " + msg, 502);
  }
  return j;
}
const DRIVE = "https://www.googleapis.com/drive/v3";
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
const enc = encodeURIComponent;

async function valores(fileId: string, rango: string, render = "UNFORMATTED_VALUE") {
  const j = await g(`${SHEETS}/${fileId}/values/${enc(rango)}?valueRenderOption=${render}&majorDimension=ROWS`);
  return (j.values || []) as unknown[][];
}
async function archivoEnCarpeta(fileId: string) {
  const f = await g(`${DRIVE}/files/${enc(fileId)}?fields=id,name,mimeType,parents,webViewLink&supportsAllDrives=true`);
  if (FOLDER && !(f.parents || []).includes(FOLDER)) throw new Falla("fuera_carpeta", "Ese archivo no está en la carpeta de planificaciones.", 403);
  return f;
}

/* ---------------- Supabase ---------------- */
const admin = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });

async function leerDoc(col: string, id: string) {
  const { data, error } = await admin.from("docs").select("data,updated_at").eq("collection", col).eq("id", id).maybeSingle();
  if (error) throw new Falla("db", error.message, 500);
  return data as { data: any; updated_at: string | null } | null;
}
// Lee-modifica-escribe con control de versión (igual que la app): nunca pisa un cambio concurrente.
async function mutarDoc(col: string, id: string, fn: (d: any) => any) {
  for (let i = 0; i < 6; i++) {
    const row = await leerDoc(col, id);
    const next = fn(structuredClone(row?.data || {}));
    const updated_at = new Date(Math.max(Date.now(), (Date.parse(row?.updated_at || "") || 0) + 1)).toISOString();
    if (!row) {
      const { error } = await admin.from("docs").insert({ collection: col, id, data: next, updated_at });
      if (error?.code === "23505") continue;
      if (error) throw new Falla("db", error.message, 500);
      return next;
    }
    let q = admin.from("docs").update({ data: next, updated_at }).eq("collection", col).eq("id", id);
    q = row.updated_at == null ? q.is("updated_at", null) : q.eq("updated_at", row.updated_at);
    const { data, error } = await q.select("id").maybeSingle();
    if (error) throw new Falla("db", error.message, 500);
    if (data) return next;
  }
  throw new Falla("db", "No se pudo guardar por cambios simultáneos. Intenta de nuevo.", 409);
}

/* ---------------- Acciones ---------------- */
async function listar() {
  if (!FOLDER) throw new Falla("sin_carpeta", "Falta el secreto PLANIFICACIONES_FOLDER.", 500);
  const q = `'${FOLDER}' in parents and trashed=false and (mimeType='${SHEETS_MIME}' or mimeType='${XLSX_MIME}')`;
  const j = await g(`${DRIVE}/files?q=${enc(q)}&fields=files(id,name,mimeType,modifiedTime,webViewLink)&orderBy=name&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true`);
  return { archivos: (j.files || []).map((f: any) => ({ id: f.id, nombre: f.name.trim(), tipo: f.mimeType === SHEETS_MIME ? "sheets" : "xlsx", modificado: f.modifiedTime, url: f.webViewLink })) };
}

const NO_PLAN = /^(mi progreso|mapa de fuerza|anamnesis|macrociclo|pivot|pivote|hoja \d+)/i;
async function pestanas(fileId: string) {
  const f = await archivoEnCarpeta(fileId);
  if (f.mimeType === XLSX_MIME) return { xlsx: true, nombre: f.name, pestanas: [] };
  const j = await g(`${SHEETS}/${fileId}?fields=sheets.properties(sheetId,title,index,hidden)`);
  const tabs = (j.sheets || []).map((s: any) => s.properties).filter((p: any) => !p.hidden)
    .map((p: any) => ({ id: p.sheetId, titulo: p.title, plan: !NO_PLAN.test(norm(p.title)) && !/respaldo/i.test(p.title) }));
  return { xlsx: false, nombre: f.name, url: f.webViewLink, pestanas: tabs };
}

async function leer(fileId: string, tab: string) {
  await archivoEnCarpeta(fileId);
  const vals = await valores(fileId, rangoTab(tab, "A1:Z2000"));
  return { parsed: parsePlantilla(vals as any) };
}

async function convertir(fileId: string) {
  const f = await archivoEnCarpeta(fileId);
  if (f.mimeType !== XLSX_MIME) throw new Falla("no_xlsx", "Ese archivo ya es una planilla de Google.");
  const copia = await g(`${DRIVE}/files/${enc(fileId)}/copy?supportsAllDrives=true&fields=id,name,webViewLink`, {
    method: "POST", body: JSON.stringify({ name: `${f.name.replace(/\.xlsx$/i, "")} (copia Sheets para la app)`, mimeType: SHEETS_MIME, parents: [FOLDER] })
  });
  return { copia: { id: copia.id, nombre: copia.name, url: copia.webViewLink } };
}

async function correoAlumno(uid: string) {
  const a = (await leerDoc("alumnos", uid))?.data || {};
  const out = new Set<string>();
  if (a.correo) out.add(String(a.correo).trim().toLowerCase());
  try { const { data } = await admin.auth.admin.getUserById(uid); if (data?.user?.email) out.add(data.user.email.toLowerCase()); } catch { /* alumno pendiente sin cuenta */ }
  return [...out];
}

async function compartir(uid: string, fileId: string) {
  await archivoEnCarpeta(fileId);
  const [email] = await correoAlumno(uid);
  if (!email) throw new Falla("sin_correo", "El alumno no tiene correo en su ficha.");
  const perms = await g(`${DRIVE}/files/${enc(fileId)}/permissions?fields=permissions(emailAddress,role)&supportsAllDrives=true`);
  if ((perms.permissions || []).some((p: any) => (p.emailAddress || "").toLowerCase() === email && ["writer", "owner"].includes(p.role))) return { ok: true, email, yaTenia: true };
  try {
    await g(`${DRIVE}/files/${enc(fileId)}/permissions?sendNotificationEmail=false&supportsAllDrives=true`, {
      method: "POST", body: JSON.stringify({ type: "user", role: "writer", emailAddress: email })
    });
  } catch (e) {
    // Correos que no son cuenta de Google exigen enviar invitación: lo intentamos con aviso.
    await g(`${DRIVE}/files/${enc(fileId)}/permissions?sendNotificationEmail=true&supportsAllDrives=true`, {
      method: "POST", body: JSON.stringify({ type: "user", role: "writer", emailAddress: email })
    }).catch(() => { throw e; });
  }
  return { ok: true, email };
}

type Res = { k: string; estado: "ok" | "conflicto" | "error" | "sin_planilla"; msg?: string; notas?: string[] };

async function sincronizar(uid: string, keys?: string[]) {
  const reg = (await leerDoc("registros", uid))?.data || {};
  const prog = (await leerDoc("programas", uid))?.data || {};
  const sync = (await leerDoc("sync", uid))?.data || {};
  const entradas = reg.entradas || {};
  const lista = (keys && keys.length ? keys : Object.keys(entradas)).slice(0, 300);
  const res: Res[] = [];
  const porArchivo = new Map<string, { fileId: string; tab: string; items: any[] }>();
  for (const k of lista) {
    const [bid, w, d, rid] = k.split("|");
    const b = (prog.bloques || []).find((x: any) => x.id === bid);
    const row = b?.semanas?.[+w]?.dias?.[+d]?.ejercicios?.find((r: any) => r.id === rid);
    if (!b?.src?.fileId || !row?.src) { res.push({ k, estado: "sin_planilla" }); continue; }
    const id = `${b.src.fileId}|${b.src.tab}`;
    if (!porArchivo.has(id)) porArchivo.set(id, { fileId: b.src.fileId, tab: b.src.tab, items: [] });
    porArchivo.get(id)!.items.push({ k, row, entrada: entradas[k] || { sets: [] } });
  }
  const recordar: Record<string, any> = {}, nuevosConf: Record<string, any> = {}, resueltos = new Set<string>();
  const mantener = sync.mantener || {};
  for (const { fileId, tab, items } of porArchivo.values()) {
    let vals: unknown[][], forms: unknown[][];
    try {
      [vals, forms] = await Promise.all([valores(fileId, rangoTab(tab, "A1:Z2000")), valores(fileId, rangoTab(tab, "A1:Z2000"), "FORMULA")]);
    } catch (e) { items.forEach(it => res.push({ k: it.k, estado: "error", msg: (e as Error).message })); continue; }
    const parsed = parsePlantilla(vals as any);
    const datos: { range: string; values: unknown[][] }[] = [];
    for (const it of items) {
      const u = ubicarEjercicio(parsed, it.row.src);
      if (!u) { res.push({ k: it.k, estado: "error", msg: `No encontré «${it.row.src.n}» en la semana ${it.row.src.w + 1}, día ${it.row.src.d + 1} de la pestaña ${tab}.` }); continue; }
      const actuales: Record<string, any> = {};
      for (let i = 0; i < (u.dia.cols?.series?.length || 0); i++) {
        const c = celdasSerie(u.dia, u.ej, i)!;
        for (const celda of [c.kg, c.int].filter(Boolean) as string[]) {
          const m = /^([A-Z]+)(\d+)$/.exec(celda)!; const col = m[1].split("").reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1; const fila = +m[2] - 1;
          const v = (vals[fila] || [])[col]; const f = (forms[fila] || [])[col];
          actuales[celda] = { v: v === "" || v == null ? null : v, f: typeof f === "string" && f.startsWith("=") };
        }
      }
      const base = it.k;
      const p = planificarEscritura({ dia: u.dia, ej: u.ej, entrada: it.entrada, base, actuales, ultimos: sync.ultimos || {} });
      p.escrituras.forEach(e => datos.push({ range: rangoTab(tab, e.celda), values: [[e.valor]] }));
      Object.assign(recordar, p.recordar);
      Object.keys(p.recordar).forEach(c => resueltos.add(c));
      const conf = p.conflictos.filter(c => mantener[c.clave] === undefined || mantener[c.clave] !== c.app);
      p.conflictos.filter(c => !conf.includes(c)).forEach(c => resueltos.add(c.clave));
      conf.forEach(c => { nuevosConf[c.clave] = { ...c, k: it.k, fileId, tab, ej: u.ej.nombre, fecha: new Date().toISOString() }; });
      res.push({ k: it.k, estado: conf.length ? "conflicto" : "ok", notas: p.notas, msg: conf.length ? `${conf.length} celda(s) de la planilla tienen otro valor escrito a mano; quedaron para revisión.` : undefined });
    }
    if (datos.length) {
      try {
        await g(`${SHEETS}/${fileId}/values:batchUpdate`, { method: "POST", body: JSON.stringify({ valueInputOption: "RAW", data: datos }) });
      } catch (e) {
        // No se escribió nada de este archivo: esos registros quedan pendientes
        items.forEach(it => { const r = res.find(x => x.k === it.k); if (r) { r.estado = "error"; r.msg = (e as Error).message; } });
        Object.keys(recordar).filter(c => items.some(it => c.startsWith(it.k + "|"))).forEach(c => { delete recordar[c]; resueltos.delete(c); });
        items.forEach(it => Object.keys(nuevosConf).filter(c => c.startsWith(it.k + "|")).forEach(c => delete nuevosConf[c]));
      }
    }
  }
  if (Object.keys(recordar).length || Object.keys(nuevosConf).length || resueltos.size) {
    await mutarDoc("sync", uid, d => {
      d.ultimos = { ...(d.ultimos || {}), ...recordar };
      d.conflictos = d.conflictos || {};
      resueltos.forEach(c => { if (!nuevosConf[c]) delete d.conflictos[c]; });
      Object.assign(d.conflictos, nuevosConf);
      d.ultimaSync = new Date().toISOString();
      return d;
    });
  }
  return { resultados: res };
}

async function resolver(uid: string, clave: string, usar: string) {
  const sync = (await leerDoc("sync", uid))?.data || {};
  const c = sync.conflictos?.[clave];
  if (!c) return { ok: true, yaResuelto: true };
  if (usar === "app") {
    await g(`${SHEETS}/${c.fileId}/values:batchUpdate`, { method: "POST", body: JSON.stringify({ valueInputOption: "RAW", data: [{ range: rangoTab(c.tab, c.celda), values: [[c.app]] }] }) });
  }
  await mutarDoc("sync", uid, d => {
    d.conflictos = d.conflictos || {}; delete d.conflictos[clave];
    if (usar === "app") d.ultimos = { ...(d.ultimos || {}), [clave]: { v: c.app, celda: c.celda } };
    else d.mantener = { ...(d.mantener || {}), [clave]: c.app }; // se mantiene Excel mientras la app no cambie ese valor
    return d;
  });
  return { ok: true };
}

async function anamnesis(uid: string) {
  if (!ANAM_SHEET) throw new Falla("sin_anamnesis", "Falta el secreto ANAMNESIS_SHEET.", 500);
  const correos = await correoAlumno(uid);
  if (!correos.length) return { completada: false, motivo: "sin_correo" };
  const meta = await g(`${SHEETS}/${ANAM_SHEET}?fields=sheets.properties.title`);
  const tab = meta.sheets?.[0]?.properties?.title;
  const head = (await valores(ANAM_SHEET, rangoTab(tab, "1:1"), "FORMATTED_VALUE"))[0] || [];
  const col = head.findIndex(h => /correo/.test(norm(h)));
  if (col < 0) throw new Falla("sin_columna", "No encontré la columna de correo en las respuestas del formulario.", 500);
  const letra = (i: number) => { let s = ""; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
  // Solo se leen la marca temporal y el correo: las respuestas de salud nunca salen de Google.
  const j = await g(`${SHEETS}/${ANAM_SHEET}/values:batchGet?ranges=${enc(rangoTab(tab, "A2:A"))}&ranges=${enc(rangoTab(tab, `${letra(col)}2:${letra(col)}`))}&valueRenderOption=FORMATTED_VALUE`);
  const ts = (j.valueRanges?.[0]?.values || []).map((r: any) => r[0]);
  const mails = (j.valueRanges?.[1]?.values || []).map((r: any) => String(r[0] || "").trim().toLowerCase());
  let fecha = "";
  mails.forEach((m: string, i: number) => { if (m && correos.includes(m)) fecha = ts[i] || fecha; });
  if (!fecha) return { completada: false };
  await mutarDoc("alumnos", uid, d => { d.anamnesis = { estado: "completada", fuente: "formulario", fecha, verificada: new Date().toISOString() }; return d; });
  return { completada: true, fecha };
}

/* ---------------- Entrada ---------------- */
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const authHeader = req.headers.get("Authorization") || "";
    const userClient = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), { global: { headers: { Authorization: authHeader } }, auth: { persistSession: false } });
    const { data: ud } = await userClient.auth.getUser();
    const user = ud?.user;
    if (!user) throw new Falla("no_sesion", "Inicia sesión de nuevo.", 401);
    const { data: esCoach } = await userClient.rpc("is_coach");
    const body = await req.json().catch(() => ({}));
    const soloCoach = () => { if (!esCoach) throw new Falla("no_coach", "Solo la coach puede hacer esto.", 403); };
    const dueñoOCoach = (uid: string) => { if (!uid) throw new Falla("sin_uid", "Falta el alumno."); if (uid !== user.id && !esCoach) throw new Falla("no_permitido", "Solo puedes sincronizar tus propios registros.", 403); };
    switch (body.accion) {
      case "listar": soloCoach(); return json(await listar());
      case "pestanas": soloCoach(); return json(await pestanas(body.fileId));
      case "leer": soloCoach(); return json(await leer(body.fileId, body.tab));
      case "convertir": soloCoach(); return json(await convertir(body.fileId));
      case "compartir": soloCoach(); return json(await compartir(body.uid, body.fileId));
      case "resolver": soloCoach(); return json(await resolver(body.uid, body.clave, body.usar));
      case "sincronizar": dueñoOCoach(body.uid); return json(await sincronizar(body.uid, body.keys));
      case "anamnesis": dueñoOCoach(body.uid); return json(await anamnesis(body.uid));
      default: throw new Falla("accion", "Acción desconocida.");
    }
  } catch (e) {
    const f = e instanceof Falla ? e : new Falla("error", (e as Error)?.message || String(e), 500);
    console.error(f.code, f.message);
    return json({ code: f.code, msg: f.message }, f.status);
  }
});
