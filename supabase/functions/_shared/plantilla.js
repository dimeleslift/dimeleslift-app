/* Dimeleslift · lector de plantillas de planificación (Google Sheets)
 *
 * Entiende el formato que Les usa en las planillas de sus alumnos (una pestaña por bloque):
 *
 *   «BLOQUE · SEMANA 1 (9 de noviembre) · RPE 5–6»       ← fila de semana (col. A), «OBSERVACIONES» más a la derecha
 *   «CALENTAMIENTO» | | «DÍA 1 · LUNES · …»              ← fila de día
 *                   | | «OBJETIVO: … Entrada en calor: …»  ← texto del día (fila siguiente, col. C)
 *   «ESPECÍFICO» | | «EJERCICIOS» | | | «SERIE 1» «@RPE» «SERIE 2» «@RPE» …   ← encabezado de la tabla
 *   | | «3x10-12» «Press de pecho» «@5-6» kg rpe kg rpe … «nota»               ← ejercicios
 *   «CORE-CARDIO POST ENTRENO» | | «texto core» | | | «texto cardio»
 *   «VUELTA A LA CALMA» | | «texto»
 *
 * Las columnas «SERIE n» son los kilos que registra el alumno y la columna siguiente (@RPE / @RIR)
 * es el esfuerzo real. Este módulo no depende de nada: lo usan la función de Supabase y las pruebas.
 */

export const norm = s => String(s ?? "")
  .normalize("NFD").replace(/[̀-ͯ]/g, "")
  .toLowerCase().replace(/[*_"“”'’`]/g, "").replace(/[^a-z0-9%@.,+\- ]+/g, " ")
  .replace(/\s+/g, " ").trim();

const txt = v => (v == null ? "" : String(v)).trim();

export function colLetra(i) {
  let s = ""; i = i + 1;
  while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
  return s;
}
export const a1 = (fila0, col0) => `${colLetra(col0)}${fila0 + 1}`;
export const rangoTab = (tab, celda) => `'${String(tab).replace(/'/g, "''")}'!${celda}`;

export function numero(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = String(v).trim().replace(/\s+/g, "").replace(",", ".");
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return +s;
}

/* «3x10-12», «2×12», «3*10», «2x10 por lado», «4X15 SEGUNDOS», «1x1» */
export function parsePrescripcion(t) {
  const s = txt(t);
  const m = /^(\d+)\s*[x×*]\s*(\d+(?:[.,]\d+)?)(?:\s*(?:-|–|a)\s*(\d+(?:[.,]\d+)?))?\s*(.*)$/i.exec(s);
  if (!m) return null;
  const extra = m[4].trim();
  const u = /^(seg|segundos?|s\b|")/i.test(extra) ? "s" : /^(min|minutos?|')/i.test(extra) ? "min" : "";
  return {
    n: +m[1],
    reps: numero(m[2]),
    repsMax: m[3] ? numero(m[3]) : null,
    u,
    extra: u ? extra.replace(/^(segundos?|seg|s|minutos?|min|"|')\s*/i, "").trim() : extra
  };
}

/* «@5-6» → rango; «@6-6.5-7» con 3 series → un valor por serie; «@7.5» → valor */
export function parseIntensidad(t, n, tipo = "RPE") {
  const s = txt(t).replace(/^@/, "").replace(/,/g, ".").trim();
  if (!s) return { grupos: [], ok: true };
  const nums = s.split(/\s*(?:-|–|—|\/)\s*/).map(numero);
  if (nums.some(x => x == null)) return { grupos: [], ok: false };
  if (nums.length === 1) return { grupos: [{ t: tipo, v: nums[0], n }], ok: true };
  if (nums.length === 2) {
    // Dos números = rango (5-6). Aunque sean 2 series, se muestra como rango: no se pierde información.
    return { grupos: [{ t: tipo, v: `${Math.min(...nums)}-${Math.max(...nums)}`, n }], ok: true };
  }
  if (n && nums.length === n) return { grupos: nums.map(v => ({ t: tipo, v, n: 1 })), ok: true };
  // Más valores que series: lo dejamos como rango y se marca para revisar
  return { grupos: [{ t: tipo, v: `${Math.min(...nums)}-${Math.max(...nums)}`, n }], ok: false };
}

const esSemana = a => /\bsemana\s*\d+/i.test(a) && !/^calentamiento/i.test(norm(a));
const esDia = a => norm(a).startsWith("calentamiento");
const esEspecifico = (fila) => norm(fila[0]).startsWith("especifico") || fila.some(c => norm(c) === "ejercicios");
const esCore = a => /core|cardio/.test(norm(a)) && !esDia(a);
const esCalma = a => norm(a).startsWith("vuelta a la calma");

function fechaDeTitulo(t) {
  const m = /\((\d{1,2})\s*(?:de\s+)?([a-záéíóú]+|\/\s*\d{1,2})\)/i.exec(t);
  if (!m) return "";
  const meses = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
  const mes = m[2].startsWith("/") ? +m[2].replace(/\D/g, "") : meses.indexOf(norm(m[2])) + 1;
  return mes > 0 ? { dia: +m[1], mes } : "";
}

function columnasTabla(fila) {
  const series = [];
  let ej = fila.findIndex(c => norm(c) === "ejercicios");
  if (ej < 0) ej = 2;
  fila.forEach((c, j) => {
    const m = /^serie\s*(\d+)/i.exec(norm(c));
    if (!m) return;
    const sig = norm(fila[j + 1]);
    const tipo = /rir/.test(sig) ? "RIR" : /rpe/.test(sig) ? "RPE" : null;
    series.push({ n: +m[1], kg: j, int: tipo ? j + 1 : null, tipo: tipo || "RPE" });
  });
  return { ej, presc: ej, nombre: ej + 1, intens: ej + 2, series };
}

/**
 * values: matriz de la pestaña (tal como la devuelve values.get, filas cortas permitidas).
 * Devuelve { semanas:[{titulo, fila, fecha, dias:[…]}], avisos:[…] } — filas y columnas en base 0.
 */
export function parsePlantilla(values) {
  const rows = (values || []).map(r => (r || []).map(c => (c == null ? "" : c)));
  const out = { semanas: [], avisos: [] };
  let obsCol = 13, linkCol = null;
  let sem = null, dia = null, tabla = null;
  const nuevaSemana = (titulo, fila) => {
    sem = { titulo, fila, fecha: fechaDeTitulo(titulo), dias: [] };
    out.semanas.push(sem); dia = null; tabla = null;
  };
  const leerObs = (r) => r.forEach((c, j) => { const n = norm(c); if (n === "observaciones") obsCol = j; if (n === "link") linkCol = j; });

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]; const a = txt(r[0]);
    if (a && esSemana(a)) { leerObs(r); nuevaSemana(a, i); continue; }
    if (a && esDia(a)) {
      leerObs(r);
      if (!sem) nuevaSemana("Semana 1", i);
      const titulo = txt(r[2]) || `Día ${sem.dias.length + 1}`;
      dia = { titulo, fila: i, objetivo: "", ejercicios: [], core: "", cardio: "", calma: "", cols: null };
      sem.dias.push(dia); tabla = null;
      // Texto del día: primera fila siguiente con col. A vacía y algo en C
      for (let k = i + 1; k < Math.min(rows.length, i + 4); k++) {
        if (txt(rows[k][0])) break;
        if (txt(rows[k][2])) { dia.objetivo = txt(rows[k][2]); break; }
      }
      continue;
    }
    if (!dia) continue;
    if (esEspecifico(r)) { tabla = columnasTabla(r); dia.cols = { ...tabla, obs: obsCol, link: linkCol }; continue; }
    if (a && esCalma(a)) { dia.calma = r.slice(1).map(txt).filter(Boolean).filter(x => !/→$/.test(x)).slice(0, 1).join(" "); tabla = null; continue; }
    if (a && esCore(a)) {
      const extra = r.slice(1).map(txt).filter(Boolean);
      dia.core = extra[0] || ""; dia.cardio = extra.slice(1).join(" · ");
      if (/^cardio/i.test(norm(a)) && !/core/.test(norm(a)) && !dia.cardio && /min/i.test(dia.core) && /bici|camin|trote|eliptic/i.test(norm(dia.core))) { dia.cardio = dia.core; dia.core = ""; }
      tabla = null; continue;
    }
    if (!tabla || a) continue;
    const nombre = txt(r[tabla.nombre]);
    if (!nombre) continue;
    const presc = txt(r[tabla.presc]);
    const p = parsePrescripcion(presc);
    const tipoInt = tabla.series[0]?.tipo || "RPE";
    const intens = parseIntensidad(r[tabla.intens], p?.n || 0, tipoInt);
    const valores = tabla.series.map(s => ({ kg: numero(r[s.kg]), int: s.int != null ? numero(r[s.int]) : null, kgTxt: txt(r[s.kg]) }));
    const revisar = [];
    if (!p) revisar.push("No se entiende la prescripción (series × reps)");
    if (!intens.ok) revisar.push("Intensidad poco clara");
    if (p && p.n > tabla.series.length) revisar.push(`Tiene ${p.n} series y la planilla solo trae ${tabla.series.length} columnas`);
    if (valores.some(v => v.kgTxt && v.kg == null)) revisar.push("Hay kilos escritos como texto");
    dia.ejercicios.push({
      fila: i, ord: dia.ejercicios.length, nombre, presc, p, intensTxt: txt(r[tabla.intens]), grupos: intens.grupos,
      valores, obs: txt(r[obsCol]), link: linkCol != null ? txt(r[linkCol]) : "", revisar
    });
  }
  out.semanas.forEach((s, wi) => s.dias.forEach((d, di) => {
    if (!d.cols) out.avisos.push(`Semana ${wi + 1}, ${d.titulo}: no encontré la tabla de ejercicios`);
  }));
  if (!out.semanas.length) out.avisos.push("No encontré semanas ni días con el formato de la plantilla");
  return out;
}

/**
 * Ubica en una pestaña ya leída el ejercicio que la app guardó como {w, d, i, n}.
 * Primero por posición (semana, día, orden); si el nombre no coincide, lo busca por nombre en ese día.
 */
export function ubicarEjercicio(parsed, src) {
  const dia = parsed?.semanas?.[src.w]?.dias?.[src.d];
  if (!dia) return null;
  const n = norm(src.n);
  const porOrden = dia.ejercicios[src.i];
  if (porOrden && (!n || norm(porOrden.nombre) === n)) return { dia, ej: porOrden };
  const mismos = dia.ejercicios.filter(e => norm(e.nombre) === n);
  if (mismos.length === 1) return { dia, ej: mismos[0] };
  if (mismos.length > 1) {
    // Varias filas con el mismo nombre (ej. top single + back-off): la de orden más cercano
    const best = mismos.slice().sort((x, y) => Math.abs(x.ord - src.i) - Math.abs(y.ord - src.i))[0];
    return { dia, ej: best };
  }
  return null;
}

/* Celdas de ejecución de una serie (base 0). Devuelve null si la plantilla no tiene esa serie. */
export function celdasSerie(dia, ej, idx) {
  const s = dia?.cols?.series?.[idx];
  if (!s) return null;
  return { kg: a1(ej.fila, s.kg), int: s.int != null ? a1(ej.fila, s.int) : null, tipo: s.tipo };
}

/**
 * Decide qué escribir en la planilla para un registro de la app, sin pisar lo que alguien escribió a mano.
 *
 *  entrada:  { sets:[{peso, reps, rpe, hecho}] }  (lo guardado en la base de datos de la app)
 *  base:     clave lógica del registro: "bloque|semana|día|fila"
 *  actuales: { "F9": {v: 100, f: false}, … }  valores que tiene hoy la planilla (f = la celda tiene fórmula)
 *  ultimos:  { "<base>|<serie>|kg": {v, celda}, … }  lo último que escribió la app
 *
 * Reglas:
 *  - Celda vacía, igual a lo último que escribió la app o igual al valor nuevo → se puede escribir.
 *  - Celda con fórmula o con un valor distinto escrito por otra persona → conflicto (no se escribe).
 *  - Si en la app se borró un valor, se limpia la celda solo si todavía tiene lo que escribió la app.
 */
export function planificarEscritura({ dia, ej, entrada, base, actuales, ultimos }) {
  const escrituras = [], conflictos = [], recordar = {}, notas = [];
  const sets = entrada?.sets || [];
  const total = Math.max(sets.length, dia?.cols?.series?.length || 0);
  for (let i = 0; i < total; i++) {
    const s = sets[i];
    const c = celdasSerie(dia, ej, i);
    if (!c) { if (s && (s.peso != null || s.rpe != null)) notas.push(`La serie ${i + 1} no tiene columna en la planilla; queda solo en la app.`); continue; }
    const hecho = s && s.hecho !== false;
    const kg = hecho && numero(s.peso) > 0 ? numero(s.peso) : null;
    let int = hecho ? numero(s.rpe) : null;
    if (int != null && c.tipo === "RIR") int = Math.max(0, Math.round((10 - int) * 2) / 2);
    const campos = [["kg", c.kg, kg], ...(c.int ? [["int", c.int, int]] : [])];
    for (const [campo, celda, nuevo] of campos) {
      const clave = `${base}|${i}|${campo}`;
      const act = actuales[celda] || { v: null, f: false };
      const actual = act.v === "" ? null : act.v;
      const actualNum = numero(actual);
      const prev = ultimos[clave];
      const prevV = prev && prev.celda === celda ? prev.v : undefined;
      const igual = (x, y) => (x == null && y == null) || (x != null && y != null && (numero(x) ?? x) === (numero(y) ?? y));
      if (nuevo == null) {
        // La app no tiene valor: solo limpiamos si la celda tiene exactamente lo que escribimos nosotros.
        if (actual != null && prevV !== undefined && igual(actual, prevV) && !act.f) {
          escrituras.push({ celda, valor: "" }); recordar[clave] = { v: null, celda };
        }
        continue;
      }
      if (igual(actualNum ?? actual, nuevo)) { recordar[clave] = { v: nuevo, celda }; continue; }
      if (act.f) { conflictos.push({ clave, celda, campo, serie: i + 1, actual, app: nuevo, motivo: "formula" }); continue; }
      const libre = actual == null || (prevV !== undefined && igual(actual, prevV));
      if (libre) { escrituras.push({ celda, valor: nuevo }); recordar[clave] = { v: nuevo, celda }; }
      else conflictos.push({ clave, celda, campo, serie: i + 1, actual, app: nuevo, motivo: "manual" });
    }
  }
  return { escrituras, conflictos, recordar, notas };
}
