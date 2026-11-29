// Pruebas del lector de plantillas y de la sincronización app → planilla.
// Ejecutar: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parsePlantilla, parsePrescripcion, parseIntensidad, ubicarEjercicio, celdasSerie, planificarEscritura, rangoTab, colLetra
} from "../supabase/functions/_shared/plantilla.js";

const { values } = JSON.parse(readFileSync(new URL("./fixtures/plantilla-ejemplo.json", import.meta.url)));
const P = parsePlantilla(values);

test("prescripciones", () => {
  assert.deepEqual(parsePrescripcion("3x10-12"), { n: 3, reps: 10, repsMax: 12, u: "", extra: "" });
  assert.equal(parsePrescripcion("2×12").reps, 12);
  assert.equal(parsePrescripcion("3*10").n, 3);
  assert.equal(parsePrescripcion("2x10 por lado").extra, "por lado");
  const t = parsePrescripcion("4X15 SEGUNDOS"); assert.equal(t.u, "s"); assert.equal(t.reps, 15);
  assert.equal(parsePrescripcion("lo que alcances"), null);
});

test("intensidades", () => {
  assert.deepEqual(parseIntensidad("@5-6", 2).grupos, [{ t: "RPE", v: "5-6", n: 2 }]);
  assert.deepEqual(parseIntensidad("@6-6.5-7", 3).grupos.map(g => g.v), [6, 6.5, 7]);
  assert.deepEqual(parseIntensidad("@7.5", 1).grupos, [{ t: "RPE", v: 7.5, n: 1 }]);
  assert.equal(parseIntensidad("@2", 3, "RIR").grupos[0].t, "RIR");
  assert.equal(parseIntensidad("@fuerte", 3).ok, false);
});

test("estructura: semanas, días, ejercicios, core y calma", () => {
  assert.equal(P.semanas.length, 2);
  assert.equal(P.semanas[0].dias.length, 2);
  assert.deepEqual(P.semanas[0].fecha, { dia: 9, mes: 11 });
  const d1 = P.semanas[0].dias[0];
  assert.match(d1.objetivo, /Entrada en calor/);
  assert.equal(d1.ejercicios.length, 6);
  assert.equal(d1.core, "PALLOF PRESS 2×10 POR LADO");
  assert.equal(d1.cardio, "BICICLETA SUAVE 10 MIN");
  assert.equal(d1.calma, "Caminata suave 3–5 min.");
  assert.equal(d1.cols.series.length, 4);
  assert.equal(d1.ejercicios[2].link, "https://www.youtube.com/watch?v=ejemplo");
  assert.equal(d1.ejercicios[1].valores[0].kg, 102.5);
  const d2 = P.semanas[0].dias[1];
  assert.equal(d2.cols.series[0].tipo, "RIR");
  assert.equal(d2.cardio, "CAMINATA INCLINADA 15 MIN");
  assert.equal(P.semanas[1].dias[0].ejercicios.length, 3);
});

test("filas que necesitan revisión", () => {
  const d1 = P.semanas[0].dias[0];
  assert.ok(d1.ejercicios[5].revisar.some(r => /columnas/.test(r)), "5 series y solo 4 columnas");
  assert.ok(d1.ejercicios[5].revisar.some(r => /texto/.test(r)), "kilos como texto");
  assert.ok(P.semanas[0].dias[1].ejercicios[2].revisar.length > 0, "prescripción libre");
  assert.equal(d1.ejercicios[0].revisar.length, 0);
});

test("ubicar ejercicio por posición y por nombre (aunque se inserten filas)", () => {
  const u = ubicarEjercicio(P, { w: 0, d: 0, i: 1, n: "Sentadilla (Back-Off)" });
  assert.equal(u.ej.fila, 9);
  // Les insertó una fila arriba: el ejercicio ahora está en otra posición
  const v2 = values.map(r => r.slice()); v2.splice(8, 0, ["", "", "2x5", "Buenos días", "@6"]);
  const P2 = parsePlantilla(v2);
  const u2 = ubicarEjercicio(P2, { w: 0, d: 0, i: 1, n: "Sentadilla (Back-Off)" });
  assert.equal(u2.ej.fila, 10);
  assert.equal(ubicarEjercicio(P2, { w: 0, d: 0, i: 1, n: "No existe" }), null);
  assert.deepEqual(celdasSerie(u2.dia, u2.ej, 1), { kg: "H11", int: "I11", tipo: "RPE" });
});

test("utilidades A1", () => {
  assert.equal(colLetra(0), "A"); assert.equal(colLetra(25), "Z"); assert.equal(colLetra(26), "AA");
  assert.equal(rangoTab("FUERZA ESPECÍFICA 2", "F9"), "'FUERZA ESPECÍFICA 2'!F9");
  assert.equal(rangoTab("Les' plan", "A1"), "'Les'' plan'!A1");
});

/* ---------- Sincronización ---------- */
const d1 = P.semanas[0].dias[0];
const backoff = d1.ejercicios[1]; // fila 10: F=102,5 G=7 H=102,5
const base = "b1|0|0|r2";
const celdasDe = (ej) => {
  const out = {}; d1.cols.series.forEach(s => {
    out[`${colLetra(s.kg)}${ej.fila + 1}`] = { v: values[ej.fila][s.kg] ? Number(String(values[ej.fila][s.kg]).replace(",", ".")) : null, f: false };
    out[`${colLetra(s.int)}${ej.fila + 1}`] = { v: values[ej.fila][s.int] ? Number(values[ej.fila][s.int]) : null, f: false };
  }); return out;
};

test("serie nueva en celdas vacías: se escribe kilos y RPE", () => {
  const press = d1.ejercicios[2]; // fila 11, vacía
  const r = planificarEscritura({ dia: d1, ej: press, base: "b1|0|0|r3", entrada: { sets: [{ peso: 40, reps: 10, rpe: 6, hecho: true }] }, actuales: celdasDe(press), ultimos: {} });
  assert.deepEqual(r.escrituras, [{ celda: "F11", valor: 40 }, { celda: "G11", valor: 6 }]);
  assert.equal(r.conflictos.length, 0);
  assert.equal(r.recordar["b1|0|0|r3|0|kg"].v, 40);
});

test("reintento: misma serie otra vez no escribe nada (sin duplicados)", () => {
  const press = d1.ejercicios[2];
  const act = celdasDe(press); act.F11 = { v: 40, f: false }; act.G11 = { v: 6, f: false };
  const ult = { "b1|0|0|r3|0|kg": { v: 40, celda: "F11" }, "b1|0|0|r3|0|int": { v: 6, celda: "G11" } };
  const r = planificarEscritura({ dia: d1, ej: press, base: "b1|0|0|r3", entrada: { sets: [{ peso: 40, reps: 10, rpe: 6, hecho: true }] }, actuales: act, ultimos: ult });
  assert.equal(r.escrituras.length, 0); assert.equal(r.conflictos.length, 0);
});

test("corrección desde la app: actualiza la misma celda", () => {
  const press = d1.ejercicios[2];
  const act = celdasDe(press); act.F11 = { v: 40, f: false };
  const ult = { "b1|0|0|r3|0|kg": { v: 40, celda: "F11" } };
  const r = planificarEscritura({ dia: d1, ej: press, base: "b1|0|0|r3", entrada: { sets: [{ peso: 42.5, reps: 10, rpe: null, hecho: true }] }, actuales: act, ultimos: ult });
  assert.deepEqual(r.escrituras, [{ celda: "F11", valor: 42.5 }]);
});

test("dato escrito a mano en Excel: no se pisa y queda como conflicto", () => {
  // F10 tiene 102,5 escrito por el alumno en la planilla; la app trae 100
  const r = planificarEscritura({ dia: d1, ej: backoff, base, entrada: { sets: [{ peso: 100, reps: 4, rpe: 7, hecho: true }] }, actuales: celdasDe(backoff), ultimos: {} });
  assert.equal(r.escrituras.length, 0, "G10 ya tiene 7 = mismo valor, F10 distinto");
  assert.equal(r.conflictos.length, 1);
  assert.equal(r.conflictos[0].celda, "F10"); assert.equal(r.conflictos[0].motivo, "manual"); assert.equal(r.conflictos[0].actual, 102.5);
});

test("valor manual igual al de la app: no es conflicto", () => {
  const r = planificarEscritura({ dia: d1, ej: backoff, base, entrada: { sets: [{ peso: 102.5, reps: 4, rpe: 7, hecho: true }] }, actuales: celdasDe(backoff), ultimos: {} });
  assert.equal(r.escrituras.length, 0); assert.equal(r.conflictos.length, 0);
});

test("celda con fórmula: nunca se escribe", () => {
  const remo = d1.ejercicios[4];
  const act = { F13: { v: 10, f: true } };
  const r = planificarEscritura({ dia: d1, ej: remo, base: "x", entrada: { sets: [{ peso: 12, reps: 10, hecho: true }] }, actuales: act, ultimos: {} });
  assert.equal(r.escrituras.length, 0); assert.equal(r.conflictos[0].motivo, "formula");
});

test("borrar en la app limpia solo lo que escribió la app", () => {
  const press = d1.ejercicios[2];
  const act = { F11: { v: 40, f: false }, G11: { v: 9, f: false } };
  const ult = { "b1|0|0|r3|0|kg": { v: 40, celda: "F11" }, "b1|0|0|r3|0|int": { v: 6, celda: "G11" } };
  const r = planificarEscritura({ dia: d1, ej: press, base: "b1|0|0|r3", entrada: { sets: [] }, actuales: act, ultimos: ult });
  assert.deepEqual(r.escrituras, [{ celda: "F11", valor: "" }], "G11 cambió a mano (9), no se toca");
});

test("RIR: la planilla con @RIR recibe 10 − RPE", () => {
  const d2 = P.semanas[0].dias[1]; const jalon = d2.ejercicios[0]; // fila 24, F=40 G=2
  const r = planificarEscritura({ dia: d2, ej: jalon, base: "y", entrada: { sets: [{ peso: 40, reps: 8, rpe: 8, hecho: true }, { peso: 42, reps: 8, rpe: 8.5, hecho: true }] },
    actuales: { F24: { v: 40, f: false }, G24: { v: 2, f: false } }, ultimos: {} });
  assert.deepEqual(r.escrituras, [{ celda: "H24", valor: 42 }, { celda: "I24", valor: 1.5 }]);
});

test("series sin columna quedan solo en la app (con aviso)", () => {
  const pat = d1.ejercicios[5];
  const sets = [1, 2, 3, 4, 5].map(() => ({ peso: 20, reps: 5, hecho: true }));
  const r = planificarEscritura({ dia: d1, ej: pat, base: "z", entrada: { sets }, actuales: {}, ultimos: {} });
  assert.equal(r.escrituras.filter(e => /^[FHJL]/.test(e.celda)).length, 4);
  assert.equal(r.notas.length, 1);
});

test("serie no hecha no se escribe", () => {
  const press = d1.ejercicios[2];
  const r = planificarEscritura({ dia: d1, ej: press, base: "w", entrada: { sets: [{ peso: 40, reps: 10, rpe: 6, hecho: false }] }, actuales: {}, ultimos: {} });
  assert.equal(r.escrituras.length, 0);
});
