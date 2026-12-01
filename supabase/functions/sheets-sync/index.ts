// Sincronización Supabase -> Google Sheets (una vía).
// Procesa la cola public.sheet_sync (la llena el trigger docs_encolar_sheet_sync al guardar o corregir una serie).
// - Supabase sigue siendo la base principal: si Sheets falla, la fila queda en "error" y se reintenta.
// - La última versión de cada serie gana: un reintento viejo no pisa una corrección nueva.
// - Solo escribe celdas de registro (kilos y RPE de la serie). No toca fórmulas, formato ni indicaciones.
// - Si la celda tiene un valor escrito a mano distinto del que puso la app, no lo pisa: marca "conflicto".
// Credencial: secreto GOOGLE_SERVICE_ACCOUNT (JSON de la cuenta de servicio). Nunca va al frontend ni al repo.
import { createClient } from "npm:@supabase/supabase-js@2";

type Fila = { id: number; alumno_id: string; entry_key: string; set_idx: number; ej: string | null; peso: number | null; rpe: number | null; reps: number | null; hecho: boolean; version: string; estado: string; escrito: Record<string, unknown> | null; intentos: number };
type Par = { kg: number; rpe: number | null };

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const MAX_INTENTOS = 12;

const norm = (s: unknown) => String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const col = (i: number) => { let s = ""; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
const vacio = (v: unknown) => v === undefined || v === null || String(v).trim() === "";
const mismoValor = (a: unknown, b: unknown) => {
  if (vacio(a) && vacio(b)) return true;
  const na = Number(String(a ?? "").replace(",", ".")), nb = Number(String(b ?? "").replace(",", "."));
  return Number.isFinite(na) && Number.isFinite(nb) ? Math.abs(na - nb) < 1e-9 : String(a).trim() === String(b).trim();
};

// ---------- Google OAuth con la cuenta de servicio ----------
let tokenCache: { token: string; exp: number } | null = null;
function b64url(data: ArrayBuffer | string) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  let s = ""; bytes.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function googleToken(): Promise<string> {
  if (tokenCache && tokenCache.exp > Date.now() + 60_000) return tokenCache.token;
  const sa = JSON.parse(Deno.env.get("GOOGLE_SERVICE_ACCOUNT")!);
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/spreadsheets", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${claim}`));
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${claim}.${b64url(sig)}` }),
  });
  if (!r.ok) throw new Error(`Google OAuth ${r.status}: ${await r.text()}`);
  const j = await r.json();
  tokenCache = { token: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return j.access_token;
}
async function sheetsGet(sheetId: string, range: string) {
  const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(range)}?valueRenderOption=UNFORMATTED_VALUE`, { headers: { authorization: `Bearer ${await googleToken()}` } });
  if (!r.ok) throw new Error(`Sheets lectura ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return ((await r.json()).values || []) as unknown[][];
}
async function sheetsWrite(sheetId: string, data: { range: string; values: unknown[][] }[]) {
  const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values:batchUpdate`, {
    method: "POST", headers: { authorization: `Bearer ${await googleToken()}`, "content-type": "application/json" },
    body: JSON.stringify({ valueInputOption: "RAW", data }),
  });
  if (!r.ok) throw new Error(`Sheets escritura ${r.status}: ${(await r.text()).slice(0, 300)}`);
}

// ---------- Lectura de la plantilla: semana -> día -> filas de ejercicios ----------
type Dia = { filas: { fila: number; nombre: string }[]; pares: Par[] };
function leerPestana(values: unknown[][]) {
  const semanas: Dia[][] = []; let sem: Dia[] | null = null; let dia: Dia | null = null;
  values.forEach((row, i) => {
    const A = String(row[0] ?? "").trim().toUpperCase(); const C = String(row[2] ?? "").trim();
    if (A && !C && (/\bS[E]?R?MANA\b|SERMANA/.test(A) || A.startsWith("PIVOT"))) { sem = []; semanas.push(sem); dia = null; return; }
    if (A === "CALENTAMIENTO") { if (!sem) { sem = []; semanas.push(sem); } dia = { filas: [], pares: [] }; sem.push(dia); return; }
    if (!dia) return;
    const hdr = row.map((x) => String(x ?? "").trim().toUpperCase());
    const s1 = hdr.findIndex((x) => x === "SERIE 1" || x === "KG S1");
    if (s1 >= 0) {
      const pares: Par[] = [];
      for (let k = s1; k < hdr.length && (hdr[k].startsWith("SERIE") || hdr[k].startsWith("KG S")); k += 2) pares.push({ kg: k, rpe: hdr[k + 1]?.includes("RPE") ? k + 1 : null });
      dia.pares = pares; return;
    }
    if (!A && dia.pares.length && !vacio(row[3])) dia.filas.push({ fila: i + 1, nombre: String(row[3]) });
  });
  return semanas;
}
const SEC_NO_SERIE = new Set(["activacion", "core", "cardio", "calma"]);
const esPrincipal = (e: { sec?: string; seccion?: string }) => !SEC_NO_SERIE.has(e.sec || "") && !/activaci|calentam|core|cardio|calma/i.test(e.seccion || "");
function parecido(a: string, b: string) {
  const ta = new Set(norm(a).split(" ").filter((w) => w.length > 3)), tb = new Set(norm(b).split(" ").filter((w) => w.length > 3));
  if (!ta.size || !tb.size) return norm(a) === norm(b);
  let comun = 0; ta.forEach((w) => tb.has(w) && comun++);
  return comun / Math.min(ta.size, tb.size) >= 0.5;
}

Deno.serve(async () => {
  if (!Deno.env.get("GOOGLE_SERVICE_ACCOUNT")) {
    await sb.from("sheet_sync").update({ detalle: "Falta la credencial de Google (secreto GOOGLE_SERVICE_ACCOUNT). Queda pendiente." }).eq("estado", "pendiente");
    return Response.json({ ok: false, motivo: "sin_credencial" });
  }
  const { data: cola } = await sb.from("sheet_sync").select("*").in("estado", ["pendiente", "error"]).lt("intentos", MAX_INTENTOS).order("actualizado").limit(200);
  if (!cola?.length) return Response.json({ ok: true, procesadas: 0 });
  const porAlumno = new Map<string, Fila[]>();
  (cola as Fila[]).forEach((f) => porAlumno.set(f.alumno_id, [...(porAlumno.get(f.alumno_id) || []), f]));
  const res: Record<string, number> = {};
  const marcar = async (f: Fila, estado: string, extra: Record<string, unknown> = {}) => {
    // solo si nadie corrigió la serie mientras tanto (misma versión)
    await sb.from("sheet_sync").update({ estado, actualizado: new Date().toISOString(), ...extra }).eq("id", f.id).eq("version", f.version);
    res[estado] = (res[estado] || 0) + 1;
  };

  for (const [alumno, filas] of porAlumno) {
    const { data: pl } = await sb.from("planillas").select("sheet_id,bloques").eq("alumno_id", alumno).maybeSingle();
    if (!pl) { for (const f of filas) await marcar(f, "sin_destino", { detalle: "El alumno no tiene planilla vinculada." }); continue; }
    const { data: prog } = await sb.from("docs").select("data").eq("collection", "programas").eq("id", alumno).maybeSingle();
    const cacheTab = new Map<string, { semanas: Dia[][]; values: unknown[][] }>();
    const escrituras: { f: Fila; data: { range: string; values: unknown[][] }[]; escrito: Record<string, unknown>; destino: string; detalle: string | null }[] = [];
    for (const f of filas) {
      try {
        const [b, w, d, rid] = f.entry_key.split("|"); const W = Number(w), D = Number(d);
        const tab = pl.bloques?.[b];
        if (!tab) { await marcar(f, "sin_destino", { detalle: `El bloque ${b} no tiene pestaña asociada en la planilla.` }); continue; }
        const bloque = (prog?.data?.bloques || []).find((x: { id: string }) => x.id === b);
        const ejercicios = bloque?.semanas?.[W]?.dias?.[D]?.ejercicios || [];
        const fila = ejercicios.find((e: { id: string }) => e.id === rid);
        if (!fila || !esPrincipal(fila)) { await marcar(f, "sin_destino", { detalle: "Ejercicio sin series en la planilla (calentamiento, core, cardio o vuelta a la calma): queda solo en Supabase." }); continue; }
        const k = ejercicios.filter(esPrincipal).findIndex((e: { id: string }) => e.id === rid);
        if (!cacheTab.has(tab)) { const values = await sheetsGet(pl.sheet_id, `'${tab}'!A1:Z400`); cacheTab.set(tab, { semanas: leerPestana(values), values }); }
        const hoja = cacheTab.get(tab)!;
        const dia = hoja.semanas[W]?.[D];
        const destinoFila = dia?.filas[k];
        if (!dia || !destinoFila) { await marcar(f, "sin_destino", { detalle: `No se encontró la semana ${W + 1}, día ${D + 1}, ejercicio ${k + 1} en la pestaña «${tab}».` }); continue; }
        const { data: ejDoc } = await sb.from("docs").select("data").eq("collection", "ejercicios").eq("id", f.ej || fila.ej).maybeSingle();
        const nombreApp = ejDoc?.data?.nombre || f.ej || "";
        // Misma cantidad de ejercicios ese día en la app y en la planilla: la posición identifica la fila
        // (la planilla puede tener el nombre en otro idioma). Si las cantidades difieren, se exige que el nombre calce.
        const mismaEstructura = dia.filas.length === ejercicios.filter(esPrincipal).length;
        if (!mismaEstructura && !parecido(nombreApp, destinoFila.nombre)) { await marcar(f, "sin_destino", { detalle: `Destino ambiguo: en la app es «${nombreApp}» y en la planilla la fila ${destinoFila.fila} dice «${destinoFila.nombre}».` }); continue; }
        const par = dia.pares[f.set_idx];
        if (!par) { await marcar(f, "sin_destino", { detalle: `La plantilla no tiene columna para la serie ${f.set_idx + 1}.` }); continue; }
        const cKg = `${col(par.kg)}${destinoFila.fila}`, cRpe = par.rpe != null ? `${col(par.rpe)}${destinoFila.fila}` : null;
        const filaValores = hoja.values[destinoFila.fila - 1] || [];
        const vKg = filaValores[par.kg], vRpe = par.rpe != null ? filaValores[par.rpe] : undefined;
        const nuevo = { kg: f.peso, rpe: f.rpe };
        const previo = (f.escrito || {}) as { kg?: unknown; rpe?: unknown };
        const manual = (v: unknown, p: unknown, n: unknown) => !vacio(v) && !mismoValor(v, p) && !mismoValor(v, n);
        if (manual(vKg, previo.kg, nuevo.kg) || (cRpe && manual(vRpe, previo.rpe, nuevo.rpe))) {
          await marcar(f, "conflicto", { destino: `'${tab}'!${cKg}`, detalle: `La planilla tiene ${vKg ?? "–"} kg / RPE ${vRpe ?? "–"} y la app ${f.peso ?? "–"} kg / RPE ${f.rpe ?? "–"}. Se conservan ambos; revisar.` });
          continue;
        }
        if (mismoValor(vKg, nuevo.kg) && (!cRpe || mismoValor(vRpe, nuevo.rpe))) {
          await marcar(f, "ok", { destino: `'${tab}'!${cKg}${cRpe ? ":" + cRpe : ""}`, escrito: nuevo, detalle: "Ya estaba igual en la planilla", intentos: 0 });
          continue;
        }
        const data = [{ range: `'${tab}'!${cKg}`, values: [[f.peso ?? ""]] }];
        if (cRpe) data.push({ range: `'${tab}'!${cRpe}`, values: [[f.rpe ?? ""]] });
        const faltan = [f.reps != null ? "repeticiones (la plantilla no tiene columna)" : null, !cRpe && f.rpe != null ? "RPE (la plantilla no tiene columna)" : null].filter(Boolean);
        escrituras.push({ f, data, escrito: nuevo, destino: `'${tab}'!${cKg}${cRpe ? ":" + cRpe : ""}`, detalle: faltan.length ? "Sin sincronizar: " + faltan.join(", ") : null });
      } catch (e) {
        await sb.from("sheet_sync").update({ estado: "error", intentos: f.intentos + 1, detalle: String((e as Error).message).slice(0, 500), actualizado: new Date().toISOString() }).eq("id", f.id).eq("version", f.version);
        res.error = (res.error || 0) + 1;
      }
    }
    if (escrituras.length) {
      try {
        await sheetsWrite(pl.sheet_id, escrituras.flatMap((x) => x.data));
        for (const x of escrituras) await marcar(x.f, "ok", { destino: x.destino, escrito: x.escrito, detalle: x.detalle, intentos: 0 });
      } catch (e) {
        for (const x of escrituras) await sb.from("sheet_sync").update({ estado: "error", intentos: x.f.intentos + 1, detalle: String((e as Error).message).slice(0, 500), actualizado: new Date().toISOString() }).eq("id", x.f.id).eq("version", x.f.version);
        res.error = (res.error || 0) + escrituras.length;
      }
    }
  }
  return Response.json({ ok: true, procesadas: cola.length, ...res });
});
