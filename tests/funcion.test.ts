// Prueba de punta a punta de la función "planillas" con Google y Supabase simulados en memoria.
// Ejecutar: deno test -A tests/funcion.test.ts
import { ok as assert, deepStrictEqual as assertEquals } from "node:assert/strict";
import { parsePlantilla } from "../supabase/functions/_shared/plantilla.js";

/* ---------- Planilla simulada (copia de la plantilla de ejemplo) ---------- */
const fixture = JSON.parse(await Deno.readTextFile(new URL("./fixtures/plantilla-ejemplo.json", import.meta.url)));
const FILE = "file-alumno", OTRO = "file-otro", TAB = "BLOQUE DE PRUEBA 1", FOLDER = "carpeta-plan", ANAM = "hoja-anamnesis";
const num = (v: unknown) => { const s = String(v ?? "").replace(",", "."); return v !== "" && v != null && !isNaN(+s) ? +s : v; };
const grids: Record<string, unknown[][]> = {
  [FILE]: fixture.values.map((r: unknown[]) => r.map(c => (typeof c === "string" && c.startsWith("=")) ? c : num(c))),
  [OTRO]: [["NO TOCAR", 1, 2, 3]],
  [ANAM]: [["Marca temporal", "Nombres", "Correo electrónico", "¿Presentas alguna patología?"],
           ["10/11/2026 10:00:00", "Otra", "otra@correo.com", "dato de salud A"],
           ["12/11/2026 09:30:00", "Alumna", "Alumna.Prueba@Correo.com ", "dato de salud B"]]
};
const gridCopy = structuredClone(grids);
let googleCaido = false;
const escrituras: string[] = [];

const colIdx = (l: string) => l.split("").reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
function evalCelda(v: unknown, grid: unknown[][]) {
  if (typeof v === "string" && /^=F(\d+)\/5$/.test(v)) { const r = +v.match(/\d+/)![0] - 1; return (num(grid[r]?.[5]) as number) / 5; }
  return v;
}
function leerRango(id: string, rango: string, render: string) {
  const g = grids[id]; const [, ref] = rango.split("!");
  const m1 = /^([A-Z]+)(\d+):([A-Z]+)$/.exec(ref);
  if (ref === "1:1") return [g[0]];
  if (m1) { const c = colIdx(m1[1]); return g.slice(+m1[2] - 1).map(r => [r[c] ?? ""]); }
  return g.map(r => r.map(c => render === "FORMULA" ? c : evalCelda(c, g)));
}
function escribir(id: string, rango: string, v: unknown) {
  const [, ref] = rango.split("!"); const m = /^([A-Z]+)(\d+)$/.exec(ref)!;
  const r = +m[2] - 1, c = colIdx(m[1]); const g = grids[id];
  while (g.length <= r) g.push([]); while (g[r].length <= c) g[r].push("");
  g[r][c] = v; escrituras.push(`${ref}=${v}`);
}

/* ---------- Supabase simulado (tabla docs + auth) ---------- */
const docs = new Map<string, { data: any; updated_at: string | null }>();
const key = (c: string, i: string) => `${c}/${i}`;
let sesion = { id: "uid-alumna", email: "alumna.prueba@correo.com", coach: false };
const resp = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

function supabase(url: URL, init: RequestInit) {
  const p = url.pathname, m = (init.method || "GET").toUpperCase();
  const auth = new Headers(init.headers).get("Authorization") || "";
  if (p === "/auth/v1/user") return resp({ id: sesion.id, email: sesion.email, aud: "authenticated", role: "authenticated" });
  if (p.startsWith("/auth/v1/admin/users/")) return resp({ id: p.split("/").pop(), email: "alumna.prueba@correo.com" });
  if (p === "/rest/v1/rpc/is_coach") return resp(sesion.coach && !auth.includes("service"));
  if (p === "/rest/v1/docs") {
    const q = url.searchParams; const bodyIn = init.body ? JSON.parse(String(init.body)) : {};
    const col = q.get("collection")?.slice(3) ?? bodyIn.collection, id = q.get("id")?.slice(3) ?? bodyIn.id;
    const k = key(col, id); const cur = docs.get(k);
    const single = new Headers(init.headers).get("Accept")?.includes("vnd.pgrst.object");
    const out = (row: any) => single ? (row ? resp(row) : new Response(null, { status: 406 })) : resp(row ? [row] : []);
    if (m === "GET") return single ? (cur ? resp(cur) : resp(null)) : resp(cur ? [cur] : []);
    const body = JSON.parse(String(init.body));
    if (m === "POST") { if (cur) return resp({ code: "23505", message: "dup" }, 409); docs.set(k, { data: body.data, updated_at: body.updated_at }); return resp(null, 201); }
    if (m === "PATCH") {
      const ver = q.get("updated_at");
      const ok = cur && (ver === "is.null" ? cur.updated_at == null : ver === `eq.${cur.updated_at}`);
      if (!ok) return out(null);
      docs.set(k, { data: body.data, updated_at: body.updated_at }); return out({ id });
    }
  }
  return resp({ message: "ruta no simulada " + p }, 404);
}
function google(url: URL, init: RequestInit) {
  const p = decodeURIComponent(url.pathname), m = (init.method || "GET").toUpperCase();
  if (url.host === "oauth2.googleapis.com") return resp({ access_token: "tok", expires_in: 3600 });
  if (googleCaido) return resp({ error: { message: "Backend Error" } }, 503);
  if (url.host === "www.googleapis.com") {
    if (/\/permissions$/.test(p) && m === "GET") return resp({ permissions: [] });
    if (/\/permissions$/.test(p)) return resp({ id: "perm" });
    if (p.endsWith("/drive/v3/files")) return resp({ files: [{ id: FILE, name: "ALUMNA PRUEBA", mimeType: "application/vnd.google-apps.spreadsheet", modifiedTime: "x", webViewLink: "https://docs.google.com/x" }] });
    const id = p.split("/")[4];
    return resp({ id, name: id, mimeType: "application/vnd.google-apps.spreadsheet", parents: id === OTRO ? ["otra"] : [FOLDER], webViewLink: "https://docs.google.com/" + id });
  }
  const parts = p.split("/"); const id = parts[3];
  if (p.endsWith("values:batchUpdate")) { JSON.parse(String(init.body)).data.forEach((d: any) => escribir(id, d.range, d.values[0][0])); return resp({}); }
  if (p.endsWith("values:batchGet")) return resp({ valueRanges: url.searchParams.getAll("ranges").map(r => ({ values: leerRango(id, r, "FORMATTED_VALUE") })) });
  if (parts[4] === "values") return resp({ values: leerRango(id, parts.slice(5).join("/"), url.searchParams.get("valueRenderOption") || "") });
  return resp({ sheets: [{ properties: { sheetId: 1, title: id === ANAM ? "Respuestas de formulario 1" : TAB, index: 0 } }] });
}
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: Request | URL | string, init: RequestInit = {}) => {
  const req = input instanceof Request ? input : null;
  const url = new URL(req ? req.url : String(input));
  if (req) init = { method: req.method, headers: req.headers, body: init.body ?? (req.method !== "GET" ? (req as any)._b : undefined), ...init };
  if (url.host === "sb.test") return Promise.resolve(supabase(url, init));
  if (/google/.test(url.host)) return Promise.resolve(google(url, init));
  return realFetch(input as any, init);
}) as typeof fetch;

/* ---------- Arranque de la función ---------- */
const kp = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const pk = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey))));
Deno.env.set("GOOGLE_SERVICE_ACCOUNT", JSON.stringify({ client_email: "app@dimeleslift.iam.gserviceaccount.com", private_key: `-----BEGIN PRIVATE KEY-----\n${pk}\n-----END PRIVATE KEY-----\n` }));
Deno.env.set("PLANIFICACIONES_FOLDER", FOLDER); Deno.env.set("ANAMNESIS_SHEET", ANAM);
Deno.env.set("SUPABASE_URL", "https://sb.test"); Deno.env.set("SUPABASE_ANON_KEY", "anon"); Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service");
let handler!: (r: Request) => Promise<Response>;
(Deno as any).serve = (h: any) => { handler = h; return { finished: Promise.resolve() }; };
await import("../supabase/functions/planillas/index.ts");
const call = async (body: unknown) => { const r = await handler(new Request("https://fn.test", { method: "POST", headers: { Authorization: "Bearer user" }, body: JSON.stringify(body) })); return { status: r.status, j: await r.json() }; };

/* ---------- Programa importado + registros ---------- */
const parsed = parsePlantilla(grids[FILE] as any);
const prog = {
  bloques: [{
    id: "b1", nombre: "Bloque de prueba 1", src: { fileId: FILE, tab: TAB },
    semanas: parsed.semanas.map((s: any, w: number) => ({ dias: s.dias.map((d: any, di: number) => ({ nombre: d.titulo, ejercicios: d.ejercicios.map((e: any, i: number) => ({ id: `r${w}${di}${i}`, ej: e.nombre, series: [], src: { w, d: di, i, n: e.nombre } })) })) }))
  }, { id: "b2", nombre: "Hecho en la app", semanas: [{ dias: [{ ejercicios: [{ id: "x1", ej: "Algo" }] }] }] }]
};
docs.set("programas/uid-alumna", { data: prog, updated_at: "2026-11-01T00:00:00.000Z" });
docs.set("alumnos/uid-alumna", { data: { nombre: "Alumna Prueba", correo: "alumna.prueba@correo.com" }, updated_at: null });
const registrar = (k: string, sets: any[]) => { const cur = docs.get("registros/uid-alumna")?.data || { entradas: {} }; cur.entradas[k] = { sets }; docs.set("registros/uid-alumna", { data: cur, updated_at: new Date().toISOString() }); };
const K_PRESS = "b1|0|0|r002";   // fila 11, celdas vacías
const K_BACK = "b1|0|0|r001";    // fila 10, el alumno ya escribió 102,5 a mano en F10

Deno.test("seguridad: el alumno no lista la carpeta ni sincroniza a otro alumno", async () => {
  sesion = { id: "uid-alumna", email: "alumna.prueba@correo.com", coach: false };
  assertEquals((await call({ accion: "listar" })).status, 403);
  assertEquals((await call({ accion: "leer", fileId: FILE, tab: TAB })).status, 403);
  assertEquals((await call({ accion: "sincronizar", uid: "uid-otra", keys: [] })).status, 403);
});

Deno.test("coach: lista, ve pestañas y lee la plantilla; archivos fuera de la carpeta se rechazan", async () => {
  sesion = { id: "uid-coach", email: "hola@dimeleslift.com", coach: true };
  const l = await call({ accion: "listar" }); assertEquals(l.j.archivos[0].nombre, "ALUMNA PRUEBA");
  const t = await call({ accion: "pestanas", fileId: FILE }); assertEquals(t.j.pestanas[0].titulo, TAB);
  const r = await call({ accion: "leer", fileId: FILE, tab: TAB }); assertEquals(r.j.parsed.semanas.length, 2);
  assertEquals((await call({ accion: "leer", fileId: OTRO, tab: "x" })).status, 403);
});

Deno.test("serie guardada en la app → escribe kilos y RPE en la fila correcta", async () => {
  sesion = { id: "uid-alumna", email: "alumna.prueba@correo.com", coach: false };
  registrar(K_PRESS, [{ peso: 40, reps: 10, rpe: 6, hecho: true }]);
  const r = await call({ accion: "sincronizar", uid: "uid-alumna", keys: [K_PRESS] });
  assertEquals(r.j.resultados[0].estado, "ok");
  assertEquals(grids[FILE][10][5], 40); assertEquals(grids[FILE][10][6], 6);
});

Deno.test("editar la serie actualiza la misma celda; repetir no genera duplicados", async () => {
  registrar(K_PRESS, [{ peso: 42.5, reps: 10, rpe: 7, hecho: true }]);
  await call({ accion: "sincronizar", uid: "uid-alumna", keys: [K_PRESS] });
  assertEquals(grids[FILE][10][5], 42.5); assertEquals(grids[FILE][10][6], 7);
  const antes = escrituras.length;
  const r = await call({ accion: "sincronizar", uid: "uid-alumna", keys: [K_PRESS] });
  assertEquals(r.j.resultados[0].estado, "ok"); assertEquals(escrituras.length, antes, "reintento sin escrituras nuevas");
  assertEquals(grids[FILE][11][5], 50, "la fila siguiente no se tocó");
});

Deno.test("falla de conexión con Google → error (queda pendiente) y luego se sincroniza", async () => {
  registrar(K_PRESS, [{ peso: 42.5, reps: 10, rpe: 7, hecho: true }, { peso: 45, reps: 10, rpe: 8, hecho: true }]);
  googleCaido = true;
  const r1 = await call({ accion: "sincronizar", uid: "uid-alumna", keys: [K_PRESS] });
  assertEquals(r1.j.resultados[0].estado, "error");
  assertEquals(docs.get("registros/uid-alumna")!.data.entradas[K_PRESS].sets[1].peso, 45, "el registro de la app se conserva");
  googleCaido = false;
  const r2 = await call({ accion: "sincronizar", uid: "uid-alumna", keys: [K_PRESS] });
  assertEquals(r2.j.resultados[0].estado, "ok"); assertEquals(grids[FILE][10][7], 45);
});

Deno.test("dato escrito a mano en Excel: no se pisa, queda conflicto; la coach lo resuelve", async () => {
  registrar(K_BACK, [{ peso: 100, reps: 4, rpe: 7, hecho: true }]);
  const r = await call({ accion: "sincronizar", uid: "uid-alumna", keys: [K_BACK] });
  assertEquals(r.j.resultados[0].estado, "conflicto");
  assertEquals(grids[FILE][9][5], 102.5, "se conserva lo escrito a mano");
  const sync = docs.get("sync/uid-alumna")!.data; const clave = Object.keys(sync.conflictos)[0];
  assertEquals(sync.conflictos[clave].celda, "F10");
  sesion = { id: "uid-coach", email: "hola@dimeleslift.com", coach: true };
  assertEquals((await call({ accion: "resolver", uid: "uid-alumna", clave, usar: "excel" })).j.ok, true);
  sesion = { id: "uid-alumna", email: "alumna.prueba@correo.com", coach: false };
  const r2 = await call({ accion: "sincronizar", uid: "uid-alumna", keys: [K_BACK] });
  assertEquals(r2.j.resultados[0].estado, "ok", "mientras la app no cambie, se respeta Excel");
  assertEquals(grids[FILE][9][5], 102.5);
});

Deno.test("bloques creados en la app no se sincronizan", async () => {
  const r = await call({ accion: "sincronizar", uid: "uid-alumna", keys: ["b2|0|0|x1"] });
  assertEquals(r.j.resultados[0].estado, "sin_planilla");
});

Deno.test("otras planillas y fórmulas intactas", () => {
  assertEquals(grids[OTRO], gridCopy[OTRO]);
  assertEquals(grids[FILE][12][5], "=F12/5");
});

Deno.test("anamnesis: verifica por correo y no devuelve respuestas de salud", async () => {
  const r = await call({ accion: "anamnesis", uid: "uid-alumna" });
  assertEquals(r.j, { completada: true, fecha: "12/11/2026 09:30:00" });
  assert(!JSON.stringify(r.j).includes("salud"));
  const a = docs.get("alumnos/uid-alumna")!.data;
  assertEquals(a.anamnesis.estado, "completada"); assertEquals(a.nombre, "Alumna Prueba");
  assert(!JSON.stringify(a).includes("salud"), "nada de salud en la base de la app");
});
