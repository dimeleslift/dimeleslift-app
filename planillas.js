/* Dimeleslift · planillas de Google, anamnesis y sincronización con Excel
 *
 * Se carga después del script principal y usa sus funciones globales (S, ACT, write, render, toast, esc…).
 * Todo lo que toca Google pasa por la función de Supabase "planillas": el navegador nunca ve credenciales.
 *
 *  Coach (ficha del alumno en Equipo):  Importar plantilla · vista previa · cambios · conflictos · anamnesis
 *  Alumno (Inicio / Entrenar):          Completar anamnesis · Abrir Excel · estado de sincronización
 */
"use strict";

const PL = { imp: {}, sync: {}, anam: {}, cola: new Map(), enviando: false, err: {}, iniciado: false, ultimaVerif: {} };
const PL_CFG = window.DLL_CONFIG || {};
const PL_TXT = { activacion: "Entrada en calor", core: "Core post entreno", cardio: "Cardio post entreno", calma: "Vuelta a la calma" };
const PL_PAT = { activacion: "movilidad", core: "core", cardio: "cardio", calma: "movilidad" };

(function plCss() {
  const st = document.createElement("style");
  st.textContent = `
  .pl-box{margin-top:8px;border:1px solid var(--line);border-radius:12px;padding:12px;display:flex;flex-direction:column;gap:10px;background:#0b0b0b}
  .pl-box h4{margin:0;font-family:var(--display);text-transform:uppercase;font-size:.95rem}
  .pl-wk{border-top:1px solid var(--line);padding-top:8px}
  .pl-day{margin:6px 0 10px;padding-left:8px;border-left:2px solid var(--line)}
  .pl-tbl{width:100%;border-collapse:collapse;font-size:.82rem}
  .pl-tbl td,.pl-tbl th{padding:4px 6px;border-bottom:1px solid #1d1d1d;text-align:left;vertical-align:top}
  .pl-tbl th{color:var(--muted);font-weight:600}
  .pl-rev{color:var(--warn)}
  .pl-rev td:first-child::before{content:"⚠ ";}
  .pl-txt{font-size:.8rem;color:var(--soft);white-space:pre-wrap}
  .pl-map input{width:100%}
  .pl-diff li{margin:2px 0}
  .pl-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  .pl-anam p{margin:4px 0 10px}
  a.btn{text-decoration:none;color:inherit;display:inline-flex;align-items:center}
  .pl-sug{margin-top:4px}
  .pl-iframe{width:100%;min-height:70vh;border:0;border-radius:12px;background:#fff}`;
  document.head.appendChild(st);
})();

/* ---------------- Conexión con la función ---------------- */
async function plFn(payload) {
  const sb = window.__sb;
  if (!sb) throw Object.assign(new Error("Sin conexión con la app."), { code: "red" });
  const { data, error } = await sb.functions.invoke("planillas", { body: payload });
  if (error) {
    let info = {};
    try { info = await error.context.json(); } catch (_) {}
    const red = /fetch|network|failed to send/i.test(error.message || "") || error.name === "FunctionsFetchError";
    throw Object.assign(new Error(info.msg || (red ? "No hay conexión con el servidor." : error.message || "No se pudo completar.")), { code: info.code || (red ? "red" : "error") });
  }
  return data || {};
}

/* ---------------- Utilidades ---------------- */
const plNorm = s => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[*_"“”'’`]/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
const plBloque = (u, bid) => (S.prog[u]?.bloques || []).find(b => b.id === bid);
function plFila(u, k) {
  const [bid, w, d, rid] = String(k).split("|");
  const b = plBloque(u, bid);
  const r = b?.semanas?.[+w]?.dias?.[+d]?.ejercicios?.find(x => x.id === rid);
  return { b, r };
}
const plVinculado = (u, k) => { const { b, r } = plFila(u, k); return !!(b?.src?.fileId && r?.src); };
const plPlanilla = u => S.alumnos[u]?.planilla || null;
function plTitulo(t) {
  const s = String(t || "").trim();
  if (s !== s.toUpperCase()) return s;
  const lower = s.toLowerCase().replace(/(^|[·\-–:]\s*)(\p{L})/gu, (m, p, l) => p + l.toUpperCase());
  return lower.replace(/\bdía\b/gi, "Día");
}

/* ---------------- Estado de sincronización (alumno) ---------------- */
// Lo llama saveEntry: marca el registro como «Guardado en la app» si su bloque viene de una planilla.
function plMarca(u, k) { return plVinculado(u, k) ? { estado: "guardado", ts: new Date().toISOString() } : undefined; }

function plTrasGuardar(u, k) {
  if (!plVinculado(u, k)) return;
  if (!PL.cola.has(u)) PL.cola.set(u, new Set());
  PL.cola.get(u).add(k);
  clearTimeout(PL.t); PL.t = setTimeout(plVaciar, 600);
}

async function plVaciar() {
  if (PL.enviando) { clearTimeout(PL.t); PL.t = setTimeout(plVaciar, 1500); return; }
  PL.enviando = true;
  try {
    for (const [u, set] of [...PL.cola.entries()]) {
      const keys = [...set]; PL.cola.delete(u);
      if (!keys.length) continue;
      const t0 = new Date().toISOString();
      try {
        const r = await plFn({ accion: "sincronizar", uid: u, keys });
        PL.err[u] = null;
        await plGuardarEstados(u, r.resultados || [], t0);
      } catch (e) {
        PL.err[u] = e.message;
        await plGuardarEstados(u, keys.map(k => ({ k, estado: "error", msg: e.message })), t0);
      }
    }
  } finally { PL.enviando = false; scheduleRender(); }
}

async function plGuardarEstados(u, resultados, t0) {
  const reg = S.reg[u]; if (!reg) return;
  const entradas = { ...(reg.entradas || {}) }; const include = [];
  for (const r of resultados) {
    const e = entradas[r.k]; if (!e || r.estado === "sin_planilla") continue;
    // Si el alumno volvió a guardar mientras sincronizábamos, ese registro más nuevo manda.
    if ((e.sync?.ts || "") > t0 && r.estado === "ok") continue;
    const estado = r.estado === "ok" ? "ok" : r.estado === "conflicto" ? "conflicto" : "pendiente";
    const sync = { estado, ts: new Date().toISOString() };
    if (r.msg) sync.msg = String(r.msg).slice(0, 300);
    if (r.notas?.length) sync.notas = r.notas.slice(0, 3);
    if (JSON.stringify(e.sync || {}) === JSON.stringify(sync)) continue;
    entradas[r.k] = { ...e, sync }; include.push(["entradas", r.k, "sync"]);
  }
  if (include.length) await write("registros/" + u, { ...reg, entradas }, null, { include });
}

function plPendientes(u) {
  const ent = S.reg[u]?.entradas || {};
  return Object.entries(ent).filter(([k, e]) => ["guardado", "pendiente"].includes(e.sync?.estado) && plVinculado(u, k)).map(([k]) => k);
}
function plReintentar(u, silencioso) {
  const ks = plPendientes(u);
  if (!ks.length) { if (!silencioso) toast("No hay registros pendientes."); return; }
  ks.forEach(k => plTrasGuardar(u, k));
  if (!silencioso) toast("Sincronizando con tu planilla…");
}

function plChip(u, k, saved) {
  if (!plVinculado(u, k)) return `<span class="chip ok">Guardado</span>`;
  const s = saved?.sync?.estado;
  if (s === "ok") return `<span class="chip ok" title="${esc((saved.sync.notas || []).join(" "))}">Sincronizado con Excel</span>`;
  if (s === "conflicto") return `<span class="chip warn" title="${esc(saved.sync.msg || "")}">Guardado en la app · Les revisa el Excel</span>`;
  if (s === "pendiente") return `<span class="chip warn" title="${esc(saved.sync.msg || "")}">Pendiente de sincronizar</span>`;
  return `<span class="chip">Guardado en la app</span>`;
}

/* ---------------- Anamnesis ---------------- */
const plAnamOk = a => a?.anamnesis?.estado === "completada";
function plAnamAbierta(u) { return !!lsGet("dll_anam_" + u); }

function plAnamCard(u) {
  const a = S.alumnos[u];
  if (!a || !PL_CFG.ANAMNESIS_URL) return "";
  if (plAnamOk(a)) {
    const reciente = a.anamnesis.verificada && (Date.now() - Date.parse(a.anamnesis.verificada) < 14 * 864e5);
    return reciente ? `<div class="banner"><span>${STAR} Anamnesis completada. ¡Gracias! Con tus respuestas preparo tu planificación.</span></div>` : "";
  }
  const st = PL.anam[u] || {};
  const iframe = PL_CFG.ANAMNESIS_EMBED && st.embed
    ? `<iframe class="pl-iframe" src="${esc(PL_CFG.ANAMNESIS_URL)}${PL_CFG.ANAMNESIS_URL.includes("?") ? "&" : "?"}embedded=true" title="Anamnesis"></iframe>
       <div class="small muted">¿No carga o te pide iniciar sesión? <a href="${esc(PL_CFG.ANAMNESIS_URL)}" target="_blank" rel="noopener" data-act="plAnamMarcar">Ábrelo en una pestaña nueva</a>.</div>` : "";
  return `<div class="card hl pl-anam">
    <h3>${STAR} Tu anamnesis</h3>
    <p class="small">${esc(gx("Antes de empezar, cuéntame de ti: tus respuestas me ayudarán a preparar tu planificación personalizada.", u))}</p>
    <div class="row"><button class="btn pri" data-act="plAnamAbrir">Completar anamnesis</button>
    ${plAnamAbierta(u) ? `<button class="btn sm ghost" data-act="plAnamVerificar" ${st.verificando ? "disabled" : ""}>${st.verificando ? "Revisando…" : "Ya la envié"}</button>` : ""}</div>
    ${st.msg ? `<div class="small muted">${esc(st.msg)}</div>` : ""}
    ${iframe}
  </div>`;
}

async function plAnamVerificar(u, silencioso) {
  if (!u || plAnamOk(S.alumnos[u])) return;
  if (silencioso && Date.now() - (PL.ultimaVerif[u] || 0) < 30000) return;
  PL.ultimaVerif[u] = Date.now();
  PL.anam[u] = { ...(PL.anam[u] || {}), verificando: true, msg: "" }; if (!silencioso) render();
  try {
    const r = await plFn({ accion: "anamnesis", uid: u });
    if (r.completada) {
      S.alumnos[u] = { ...S.alumnos[u], anamnesis: { estado: "completada", fuente: "formulario", fecha: r.fecha, verificada: new Date().toISOString() } };
      PL.anam[u] = {}; lsSet("dll_anam_" + u, null); toast("¡Anamnesis completada!");
    } else {
      PL.anam[u] = { msg: silencioso ? "" : "Todavía no veo tu respuesta. Revisa que tocaste «Enviar» al final del formulario y que usaste el mismo correo con que entras a la app. Si ya lo hiciste, Les lo confirmará." };
    }
  } catch (e) {
    PL.anam[u] = { msg: silencioso ? "" : "No pude revisar tu envío ahora. Si ya lo enviaste, Les lo confirmará desde tu ficha." };
  }
  scheduleRender();
}

/* ---------------- Cabecera del alumno: anamnesis + Abrir Excel + estado ---------------- */
function plCabecera(u) {
  if (!u || u === PRUEBA_ID && !plPlanilla(u)) return plAnamCard(u);
  let h = plAnamCard(u);
  const pl = plPlanilla(u);
  if (pl?.url) {
    const pend = plPendientes(u).length;
    const conf = Object.values(S.reg[u]?.entradas || {}).filter(e => e.sync?.estado === "conflicto").length;
    h += `<div class="pl-bar">
      <a class="btn sm" href="${esc(pl.url)}" target="_blank" rel="noopener">Abrir Excel</a>
      ${pend ? `<span class="chip warn">${pend} pendiente${pend === 1 ? "" : "s"} de sincronizar</span><button class="btn sm ghost" data-act="plReintentar">Reintentar</button>` : ""}
      ${conf ? `<span class="small muted">${conf} registro${conf === 1 ? "" : "s"} con un dato distinto en Excel: Les lo revisa.</span>` : ""}
    </div>`;
  }
  return h;
}

/* ---------------- Coach: ficha (anamnesis, planilla, conflictos, importar) ---------------- */
function plFichaHtml(id, a) {
  if (!S.isOwner) return "";
  const an = a.anamnesis;
  const anam = `<div class="row" style="align-items:center;gap:6px;margin-top:6px">
    ${plAnamOk(a) ? `<span class="chip ok">Anamnesis completada</span><span class="small muted">${esc(an.fecha ? String(an.fecha).split(" ")[0] : "")} · ${an.fuente === "coach" ? "confirmada por ti" : "verificada en el formulario"}</span>
      <button class="btn sm ghost" data-act="plAnamCoach" data-id="${esc(id)}" data-v="pendiente">Marcar pendiente</button>`
    : `<span class="chip warn">Anamnesis pendiente</span>
      ${isPend(id) ? "" : `<button class="btn sm ghost" data-act="plAnamCoachVerif" data-id="${esc(id)}">Verificar en el formulario</button>`}
      <button class="btn sm ghost" data-act="plAnamCoach" data-id="${esc(id)}" data-v="completada">Marcar completada</button>`}
  </div>`;
  const pl = a.planilla;
  const sd = PL.sync[id] || {};
  const conf = Object.entries(sd.conflictos || {});
  const pend = isPend(id) ? 0 : plPendientes(id).length;
  const planilla = `<div class="row" style="align-items:center;gap:6px">
    ${pl ? `<span class="small">Planilla: <b>${esc(pl.nombre || "")}</b> · ${esc(pl.tab || "")}</span><a class="btn sm ghost" href="${esc(pl.url)}" target="_blank" rel="noopener">Abrir</a>` : `<span class="small muted">Sin planilla vinculada.</span>`}
    <button class="btn sm" data-act="plImpAbrir" data-id="${esc(id)}">${PL.imp[id] ? "Cerrar importación" : "Importar plantilla"}</button>
    ${pend ? `<span class="chip warn">${pend} registro${pend === 1 ? "" : "s"} sin sincronizar</span><button class="btn sm ghost" data-act="plSyncCoach" data-id="${esc(id)}">Sincronizar ahora</button>` : ""}
    ${conf.length ? `<span class="chip bad">${conf.length} conflicto${conf.length === 1 ? "" : "s"} con Excel</span>` : ""}
  </div>`;
  const confHtml = conf.length ? `<div class="pl-box"><h4>Conflictos con Excel</h4><div class="small muted">La app no pisó estas celdas porque alguien escribió otro valor directo en la planilla.</div>
    <table class="pl-tbl"><tr><th>Ejercicio</th><th>Celda</th><th>En Excel</th><th>En la app</th><th></th></tr>
    ${conf.map(([clave, c]) => `<tr><td>${esc(c.ej || "")} · serie ${esc(c.serie)}${c.campo === "int" ? " (RPE/RIR)" : " (kg)"}</td><td>${esc(c.tab)}!${esc(c.celda)}</td><td>${esc(c.motivo === "formula" ? "fórmula" : c.actual)}</td><td>${esc(c.app)}</td>
      <td><button class="btn sm" data-act="plResolver" data-id="${esc(id)}" data-c="${esc(clave)}" data-v="app" ${c.motivo === "formula" ? "disabled title=\"No se reemplazan fórmulas\"" : ""}>Usar app</button>
      <button class="btn sm ghost" data-act="plResolver" data-id="${esc(id)}" data-c="${esc(clave)}" data-v="excel">Mantener Excel</button></td></tr>`).join("")}</table></div>` : "";
  return anam + planilla + confHtml + (PL.imp[id] ? plImpHtml(id, a) : "");
}

/* ---------------- Importar plantilla ---------------- */
function plImpHtml(id, a) {
  const st = PL.imp[id];
  const err = st.err ? `<div class="small" style="color:var(--bad)">${esc(st.err)}</div>` : "";
  if (st.cargando) return `<div class="pl-box"><span class="small muted">${esc(st.cargando)}</span>${err}</div>`;
  if (st.paso === "archivo") {
    const opts = (st.archivos || []).map(f => `<option value="${esc(f.id)}" ${f.id === st.fileId ? "selected" : ""}>${esc(f.nombre)}${f.tipo === "xlsx" ? " (.xlsx)" : ""}</option>`).join("");
    const f = (st.archivos || []).find(x => x.id === st.fileId);
    return `<div class="pl-box"><h4>1 · Elige la planilla</h4>
      <label class="f">Archivo de la carpeta PLANIFICACIONES<select data-pl="file" data-id="${esc(id)}"><option value="">Elige…</option>${opts}</select></label>
      ${f?.tipo === "xlsx" ? `<div class="small pl-rev">Es un archivo .xlsx: la app no puede escribir en él directamente. Puedo crear una <b>copia en Google Sheets</b> en la misma carpeta (el original no se toca) para que la revises y luego la elijas.</div><div><button class="btn sm" data-act="plConvertir" data-id="${esc(id)}">Crear copia en Google Sheets</button></div>` : ""}
      ${err}<div class="row"><button class="btn pri sm" data-act="plImpPestanas" data-id="${esc(id)}" ${!f || f.tipo === "xlsx" ? "disabled" : ""}>Siguiente</button></div></div>`;
  }
  if (st.paso === "pestana") {
    const opts = (st.pestanas || []).map(t => `<option value="${esc(t.titulo)}" ${t.titulo === st.tab ? "selected" : ""}>${esc(t.titulo)}${t.plan ? "" : " (no parece un bloque)"}</option>`).join("");
    return `<div class="pl-box"><h4>2 · Elige la pestaña del bloque</h4>
      <div class="small muted">${esc(st.nombre || "")}</div>
      <label class="f">Pestaña<select data-pl="tab" data-id="${esc(id)}">${opts}</select></label>
      ${err}<div class="row"><button class="btn sm ghost" data-act="plImpVolver" data-id="${esc(id)}" data-v="archivo">Atrás</button><button class="btn pri sm" data-act="plImpLeer" data-id="${esc(id)}">Ver vista previa</button></div></div>`;
  }
  if (st.paso === "preview") return plPreviewHtml(id, a, st) ;
  return "";
}

function plMatch(nombre) {
  const n = plNorm(nombre);
  const memo = S.meta?.plMap?.[n];
  if (memo && S.ejercicios[memo]) return { id: memo, tipo: "memo" };
  const exact = S.ejByName[String(nombre).trim().toLowerCase()];
  if (exact) return { id: exact, tipo: "exacto" };
  const STOP = new Set(["de", "del", "con", "en", "la", "el", "los", "las", "a", "al", "y", "por"]);
  const toks = x => new Set(x.split(" ").filter(t => t.length > 1 && !STOP.has(t)));
  let best = null, bestS = 0; const tn = toks(n);
  const sinPar = plNorm(String(nombre).replace(/\([^)]*\)/g, ""));
  for (const [id, e] of Object.entries(S.ejercicios)) {
    for (const cand of [e.nombre, e.en]) {
      if (!cand) continue; const cn = plNorm(cand);
      if (cn === n) return { id, tipo: "exacto" };
      if (cn === sinPar) { if (bestS < 0.95) { best = id; bestS = 0.95; } continue; }
      const tc = toks(cn); let inter = 0; tn.forEach(x => { if (tc.has(x)) inter++; });
      const s = inter / (tn.size + tc.size - inter || 1);
      if (s > bestS) { bestS = s; best = id; }
    }
  }
  // Solo una coincidencia clara se reutiliza sola; un parecido queda como sugerencia que la coach confirma.
  return bestS >= 0.5 ? { id: "", tipo: "nuevo", sug: best } : { id: "", tipo: "nuevo" };
}

function plEjDeNombre(st, nombre) { const m = st.map[plNorm(nombre)]; return m?.id || ""; }

function plSeries(e) {
  const p = e.p; const reps = p?.reps ?? null; const u = p?.u || undefined;
  if (!p) return [{ n: 1, reps: null, t: "RPE", v: null }];
  if (!e.grupos?.length) return [{ n: p.n, reps, ...(u ? { u } : {}), t: "RPE", v: null }];
  return e.grupos.map(g => ({ n: g.n || p.n, reps, ...(u ? { u } : {}), t: g.t, v: g.v }));
}
function plDescanso(txt) {
  const m = /descanso[^\d]{0,12}(\d+(?:[.,]\d+)?)\s*(?:a\s*\d+(?:[.,]\d+)?\s*)?(min|minutos?|s|seg|segundos?)/i.exec(txt || "");
  if (!m) return null; const v = +m[1].replace(",", "."); return /^m/i.test(m[2]) ? Math.round(v * 60) : Math.round(v);
}

// Construye el bloque de la app a partir de la planilla. Reutiliza los ids de un bloque ya importado
// para que los registros del alumno (guardados por id de fila) sigan apuntando a lo mismo.
function plConstruir(id, st) {
  const parsed = st.parsed; const prev = st.existente;
  const prevRow = (w, d, pred) => (prev?.semanas?.[w]?.dias?.[d]?.ejercicios || []).find(pred);
  const semanas = parsed.semanas.map((s, w) => ({
    ...(prev?.semanas?.[w]?.micro ? { micro: prev.semanas[w].micro } : {}),
    dias: s.dias.map((d, di) => {
      const rows = [];
      const texto = (sec, txt) => {
        if (!txt) return;
        const ej = (st.txtEj || plTxtIds())[sec];
        const old = prevRow(w, di, r => r.sec === sec && !r.src);
        rows.push({ id: old?.id || uid36("r"), ej, nota: txt, series: [], sec });
      };
      texto("activacion", d.objetivo);
      const descDia = plDescanso(d.objetivo);
      d.ejercicios.forEach(e => {
        const old = prevRow(w, di, r => r.src && r.src.i === e.ord && plNorm(r.src.n) === plNorm(e.nombre))
          || prevRow(w, di, r => r.src && plNorm(r.src.n) === plNorm(e.nombre));
        const nota = [e.p?.repsMax ? `${e.p.reps}–${e.p.repsMax} ${e.p.u === "s" ? "s" : e.p.u === "min" ? "min" : "reps"}` : "", e.p?.extra || "", !e.p && e.presc ? `Indicación: ${e.presc}` : "", e.obs].filter(Boolean).join(" · ");
        const row = { id: old?.id || uid36("r"), ej: plEjDeNombre(st, e.nombre), nota, series: plSeries(e), src: { w, d: di, i: e.ord, n: e.nombre } };
        const desc = plDescanso(e.obs) ?? descDia; if (desc) row.descanso = desc;
        if (/youtu|instagram/i.test(e.link || "")) row.vlink = e.link;
        if (old?.video) row.video = old.video;
        rows.push(row);
      });
      texto("core", d.core); texto("cardio", d.cardio); texto("calma", d.calma);
      return { nombre: plTitulo(d.titulo), ...(prev?.semanas?.[w]?.dias?.[di]?.tipo ? { tipo: prev.semanas[w].dias[di].tipo } : {}), ejercicios: rows };
    })
  }));
  // Filas que ya no están en la planilla pero tienen registros del alumno: se conservan.
  const conservadas = [];
  if (prev) {
    const ent = S.reg[id]?.entradas || {};
    const conReg = new Set(Object.keys(ent).filter(k => k.startsWith(prev.id + "|")).map(k => k.split("|").slice(1).join("|")));
    prev.semanas.forEach((sw, w) => (sw.dias || []).forEach((sd, di) => (sd.ejercicios || []).forEach(r => {
      const ya = semanas[w]?.dias?.[di]?.ejercicios?.some(x => x.id === r.id);
      if (ya || !conReg.has(`${w}|${di}|${r.id}`)) return;
      while (semanas.length <= w) semanas.push({ dias: [] });
      while (semanas[w].dias.length <= di) semanas[w].dias.push({ nombre: sd.nombre || `Día ${di + 1}`, ejercicios: [] });
      semanas[w].dias[di].ejercicios.push({ ...r, conservada: true });
      conservadas.push(`Semana ${w + 1} · ${sd.nombre || "Día " + (di + 1)} · ${ejName(r.ej)}`);
    })));
  }
  const f0 = parsed.semanas[0]?.fecha;
  let inicio = prev?.inicio || "";
  if (!inicio && f0) {
    const y = +TODAY.slice(0, 4); const cands = [y - 1, y, y + 1].map(yy => `${yy}-${String(f0.mes).padStart(2, "0")}-${String(f0.dia).padStart(2, "0")}`);
    inicio = cands.sort((a, b) => Math.abs(daysBetween(a, TODAY)) - Math.abs(daysBetween(b, TODAY)))[0];
  }
  const bloque = {
    ...(prev || {}), id: prev?.id || uid36("b"), nombre: st.nombre || prev?.nombre || plTitulo(st.tab), objetivo: prev?.objetivo || "",
    inicio: st.inicio || inicio || nextMonday(), semanas,
    src: { fileId: st.fileId, tab: st.tab, sheetId: st.sheetId ?? null, archivo: st.nombreArchivo || "", importado: new Date().toISOString() }
  };
  return { bloque, conservadas };
}

function plDiff(prev, nuevo) {
  if (!prev) return null;
  const out = [];
  const nombreDe = r => (r.sec && !r.src ? PL_TXT[r.sec] : r.src?.n) || ejName(r.ej);
  const firma = r => JSON.stringify([r.ej, r.series, r.nota, r.descanso || null, r.vlink || null]);
  const W = Math.max(prev.semanas.length, nuevo.semanas.length);
  for (let w = 0; w < W; w++) {
    const a = prev.semanas[w], b = nuevo.semanas[w];
    if (!a) { out.push(`Semana ${w + 1}: nueva`); continue; }
    if (!b) { out.push(`Semana ${w + 1}: ya no está en la planilla`); continue; }
    const D = Math.max(a.dias.length, b.dias.length);
    for (let d = 0; d < D; d++) {
      const x = a.dias[d], y = b.dias[d]; const lbl = `S${w + 1} · ${(y || x).nombre || "Día " + (d + 1)}`;
      if (!x) { out.push(`${lbl}: día nuevo`); continue; }
      if (!y) { out.push(`${lbl}: el día ya no está en la planilla`); continue; }
      const ma = new Map(x.ejercicios.map(r => [r.id, r])), mb = new Map(y.ejercicios.map(r => [r.id, r]));
      mb.forEach((r, k) => { if (!ma.has(k)) out.push(`${lbl}: se agrega ${nombreDe(r)}`); else if (firma(ma.get(k)) !== firma(r)) out.push(`${lbl}: cambia ${nombreDe(r)}`); });
      ma.forEach((r, k) => { if (!mb.has(k)) out.push(`${lbl}: se quita ${nombreDe(r)}`); });
    }
  }
  return out;
}

function plPreviewHtml(id, a, st) {
  const P = st.parsed;
  const nombres = [...new Set(P.semanas.flatMap(s => s.dias.flatMap(d => d.ejercicios.map(e => e.nombre))))];
  const mapRows = nombres.map(n => {
    const m = st.map[plNorm(n)] || {}; const sel = m.id ? ejName(m.id) : "";
    const estado = m.tipo === "exacto" || m.tipo === "memo" ? `<span class="chip ok">Catálogo</span>` : m.tipo === "manual" ? `<span class="chip ok">Elegido</span>` : `<span class="chip warn">Ejercicio nuevo</span>`;
    const sug = !m.id && m.sug && S.ejercicios[m.sug] ? `<div class="pl-sug small">¿Es «${esc(ejName(m.sug))}»? <button class="btn sm ghost" data-act="plUsarSug" data-id="${esc(id)}" data-n="${esc(plNorm(n))}">Usar</button></div>` : "";
    return `<tr class="${!m.id ? "pl-rev" : ""}"><td>${esc(n)}</td><td>${estado}</td><td class="pl-map"><input type="text" list="pl-dl-ej" value="${esc(sel)}" placeholder="Se crea como ejercicio propio «${esc(n)}»" data-pl="map" data-id="${esc(id)}" data-n="${esc(plNorm(n))}" aria-label="Ejercicio del catálogo para ${esc(n)}">${sug}</td></tr>`;
  }).join("");
  const rev = P.semanas.reduce((s, w) => s + w.dias.reduce((t, d) => t + d.ejercicios.filter(e => e.revisar.length).length, 0), 0) + nombres.filter(n => !st.map[plNorm(n)]?.id).length;
  const conKilos = P.semanas.reduce((s, w) => s + w.dias.reduce((t, d) => t + d.ejercicios.reduce((x, e) => x + e.valores.filter(v => v.kg != null).length, 0), 0), 0);
  const semanas = P.semanas.map((s, w) => `<div class="pl-wk"><b>Semana ${w + 1}</b> <span class="small muted">${esc(s.titulo)}</span>
    ${s.dias.map(d => `<div class="pl-day"><div><b>${esc(plTitulo(d.titulo))}</b></div>
      ${d.objetivo ? `<div class="pl-txt"><b>Calentamiento:</b> ${esc(d.objetivo)}</div>` : ""}
      <table class="pl-tbl"><tr><th>Ejercicio</th><th>Series × reps</th><th>RPE/RIR</th><th>Notas</th></tr>
      ${d.ejercicios.map(e => `<tr class="${e.revisar.length ? "pl-rev" : ""}"><td>${esc(e.nombre)}${plEjDeNombre(st, e.nombre) ? "" : ` <span class="small">(nuevo)</span>`}</td><td>${esc(e.presc)}${e.p?.extra ? "" : ""}</td><td>${esc(e.intensTxt)}</td><td>${esc(e.obs)}${e.link ? ` <a href="${esc(e.link)}" target="_blank" rel="noopener">video</a>` : ""}${e.revisar.length ? `<div>${esc(e.revisar.join(" · "))}</div>` : ""}</td></tr>`).join("") || `<tr class="pl-rev"><td colspan="4">Sin ejercicios en este día</td></tr>`}
      </table>
      ${d.core ? `<div class="pl-txt"><b>Core:</b> ${esc(d.core)}</div>` : ""}${d.cardio ? `<div class="pl-txt"><b>Cardio:</b> ${esc(d.cardio)}</div>` : ""}${d.calma ? `<div class="pl-txt"><b>Vuelta a la calma:</b> ${esc(d.calma)}</div>` : ""}
    </div>`).join("")}</div>`).join("");
  const previa = st.existente ? plConstruir(id, st) : null;
  const diff = previa ? plDiff(st.existente, previa.bloque) : null;
  const conservadas = previa?.conservadas || [];
  const correo = a.correo || S.emails[id] || "";
  return `<div class="pl-box">
    <h4>3 · Vista previa · ${esc(st.tab)}</h4>
    ${P.avisos.length ? `<div class="small pl-rev">${P.avisos.map(esc).join("<br>")}</div>` : ""}
    <div class="row">
      <label class="f" style="flex:1;min-width:180px">Nombre del bloque en la app<input type="text" value="${esc(st.nombre)}" data-pl="nombre" data-id="${esc(id)}"></label>
      <label class="f">Inicio<input type="date" value="${esc(st.inicio)}" data-pl="inicio" data-id="${esc(id)}"></label>
    </div>
    <div class="small muted">${P.semanas.length} semana${P.semanas.length === 1 ? "" : "s"} · ${P.semanas[0]?.dias.length || 0} días por semana${conKilos ? ` · La planilla ya tiene ${conKilos} series con kilos anotados: quedan en Excel, la app no los copia.` : ""}</div>
    ${rev ? `<div class="small pl-rev">${rev} elemento${rev === 1 ? "" : "s"} necesita${rev === 1 ? "" : "n"} revisión (marcados con ⚠).</div>` : ""}
    <details ${nombres.some(n => !st.map[plNorm(n)]?.id) ? "open" : ""}><summary class="small" style="cursor:pointer"><b>Ejercicios y catálogo</b> (${nombres.length})</summary>
      <div class="small muted" style="margin:6px 0">Si el nombre coincide claro con tu catálogo se reutiliza. Si no, elige uno de la lista o déjalo vacío para crearlo como ejercicio propio.</div>
      <table class="pl-tbl"><tr><th>En la planilla</th><th>Estado</th><th>En la app</th></tr>${mapRows}</table></details>
    <details><summary class="small" style="cursor:pointer"><b>Semanas, días y series</b></summary>${semanas}</details>
    ${diff ? `<div class="pl-box" style="background:transparent"><h4>Cambios sobre el bloque ya importado</h4>
      ${diff.length ? `<ul class="small pl-diff">${diff.slice(0, 60).map(x => `<li>${esc(x)}</li>`).join("")}${diff.length > 60 ? `<li>… y ${diff.length - 60} más</li>` : ""}</ul>` : `<div class="small muted">La planificación no cambió.</div>`}
      ${conservadas.length ? `<div class="small">Se conservan ${conservadas.length} ejercicio(s) que ya no están en la planilla porque tienen registros del alumno.</div>` : ""}
      <div class="small muted">Los entrenamientos que ya registró el alumno se mantienen.</div></div>` : ""}
    ${correo ? `<label class="small"><input type="checkbox" data-pl="compartir" data-id="${esc(id)}" ${st.compartir !== false ? "checked" : ""}> Darle acceso de edición a ${esc(correo)} en su planilla (solo a este archivo)</label>` : `<div class="small muted">Agrega el correo del alumno para darle acceso a su planilla.</div>`}
    ${st.err ? `<div class="small" style="color:var(--bad)">${esc(st.err)}</div>` : ""}
    <div class="row"><button class="btn sm ghost" data-act="plImpVolver" data-id="${esc(id)}" data-v="pestana">Atrás</button>
      <button class="btn pri sm" data-act="plImpConfirmar" data-id="${esc(id)}" ${st.guardando ? "disabled" : ""}>${st.guardando ? "Guardando…" : st.existente ? (diff?.length ? "Aplicar cambios" : "Volver a vincular") : "Confirmar importación"}</button></div>
    <datalist id="pl-dl-ej">${Object.values(S.ejercicios).map(e => `<option value="${esc(e.nombre)}">`).join("")}</datalist>
  </div>`;
}

function plSugerirArchivo(id, archivos) {
  const n = plNorm(S.alumnos[id]?.nombre); if (!n) return "";
  const tn = n.split(" ");
  const f = archivos.find(x => plNorm(x.nombre) === n) || archivos.find(x => { const xn = plNorm(x.nombre); return tn.length > 1 && tn.slice(0, 2).every(t => xn.includes(t)); });
  return f?.id || "";
}

// Ids de los ejercicios genéricos para los textos del día (los que existen o los que se crearán)
function plTxtIds() { const o = {}; for (const [sec, nombre] of Object.entries(PL_TXT)) o[sec] = S.ejByName[nombre.toLowerCase()] || "pl-" + slug(nombre); return o; }
async function plTxtEjercicios() {
  const out = {};
  for (const [sec, nombre] of Object.entries(PL_TXT)) {
    let id = S.ejByName[nombre.toLowerCase()];
    if (!id) {
      id = "pl-" + slug(nombre);
      const doc = { nombre, grupos: sec === "core" ? ["core"] : [], pat: PL_PAT[sec] };
      if (!S.ejDb[id]) { if (!await write("ejercicios/" + id, doc)) throw new Error("No se pudo crear el ejercicio «" + nombre + "»."); S.ejDb = { ...S.ejDb, [id]: doc }; mergeEj(); }
    }
    out[sec] = id;
  }
  return out;
}

Object.assign(ACT, {
  plImpAbrir: async d => {
    const id = d.id;
    if (PL.imp[id]) { delete PL.imp[id]; render(); return; }
    PL.imp[id] = { paso: "archivo", cargando: "Buscando planillas en tu carpeta de Drive…" }; S.fichaOpen = { ...(S.fichaOpen || {}), [id]: S.fichaOpen?.[id] }; render();
    try {
      const r = await plFn({ accion: "listar" });
      const pl = S.alumnos[id]?.planilla;
      PL.imp[id] = { paso: "archivo", archivos: r.archivos || [], fileId: pl?.fileId || plSugerirArchivo(id, r.archivos || []) };
    } catch (e) { PL.imp[id] = { paso: "archivo", archivos: [], err: e.message }; }
    render();
  },
  plImpVolver: d => { const st = PL.imp[d.id]; if (st) { st.paso = d.v; st.err = ""; } render(); },
  plConvertir: async d => {
    const st = PL.imp[d.id]; st.cargando = "Creando una copia en Google Sheets…"; render();
    try {
      const r = await plFn({ accion: "convertir", fileId: st.fileId });
      st.archivos = [...st.archivos, { id: r.copia.id, nombre: r.copia.nombre, tipo: "sheets", url: r.copia.url }]; st.fileId = r.copia.id; st.err = "";
      toast("Copia creada. Revísala en Drive y, si se ve bien, continúa con ella. El archivo original no cambió.");
    } catch (e) { st.err = e.message; }
    st.cargando = ""; render();
  },
  plImpPestanas: async d => {
    const st = PL.imp[d.id]; st.cargando = "Leyendo las pestañas…"; st.err = ""; render();
    try {
      const r = await plFn({ accion: "pestanas", fileId: st.fileId });
      const pl = S.alumnos[d.id]?.planilla;
      st.pestanas = r.pestanas || []; st.nombreArchivo = r.nombre; st.urlArchivo = r.url;
      const planes = st.pestanas.filter(t => t.plan);
      st.tab = (pl?.fileId === st.fileId && st.pestanas.some(t => t.titulo === pl.tab)) ? pl.tab : (planes[planes.length - 1] || st.pestanas[0] || {}).titulo;
      st.paso = "pestana";
    } catch (e) { st.err = e.message; }
    st.cargando = ""; render();
  },
  plImpLeer: async d => {
    const id = d.id; const st = PL.imp[id]; st.cargando = "Leyendo la pestaña y armando la vista previa…"; st.err = ""; render();
    try {
      const r = await plFn({ accion: "leer", fileId: st.fileId, tab: st.tab });
      st.parsed = r.parsed; st.sheetId = (st.pestanas || []).find(t => t.titulo === st.tab)?.id ?? null;
      st.existente = (S.prog[id]?.bloques || []).find(b => b.src?.fileId === st.fileId && b.src?.tab === st.tab) || null;
      st.nombre = st.existente?.nombre || plTitulo(st.tab);
      st.map = {};
      st.parsed.semanas.forEach(s => s.dias.forEach(dd => dd.ejercicios.forEach(e => {
        const k = plNorm(e.nombre); if (st.map[k]) return;
        // En una reimportación se respeta el ejercicio que ya tenía esa fila
        const prevRow = st.existente?.semanas?.flatMap(w => w.dias.flatMap(x => x.ejercicios)).find(x => x.src && plNorm(x.src.n) === k);
        st.map[k] = prevRow?.ej && S.ejercicios[prevRow.ej] ? { id: prevRow.ej, tipo: "manual" } : plMatch(e.nombre);
        if (st.map[k].tipo === "nuevo") st.map[k].nuevo = e.nombre;
      })));
      st.inicio = st.existente?.inicio || plConstruir(id, st).bloque.inicio;
      st.paso = "preview";
    } catch (e) { st.err = e.message; }
    st.cargando = ""; render();
  },
  plImpConfirmar: async d => {
    const id = d.id; const st = PL.imp[id];
    if (S.dirty && S.draftUid === id) { toast("Guarda o descarta los cambios de este alumno en Programar antes de importar.", true); return; }
    st.guardando = true; st.err = ""; render();
    try {
      // 1 · Ejercicios nuevos (los que no tienen coincidencia clara y no elegiste del catálogo)
      for (const [k, m] of Object.entries(st.map)) {
        if (m.id) continue;
        const nombre = m.nuevo || k; let eid = S.ejByName[nombre.trim().toLowerCase()];
        if (!eid) {
          eid = "pl-" + slug(nombre); const doc = { nombre: nombre.trim(), grupos: [] };
          if (!S.ejDb[eid]) { if (!await write("ejercicios/" + eid, doc)) throw new Error("No se pudo crear el ejercicio «" + nombre + "»."); S.ejDb = { ...S.ejDb, [eid]: doc }; mergeEj(); }
        }
        st.map[k] = { id: eid, tipo: "manual" };
      }
      st.txtEj = await plTxtEjercicios();
      // 2 · Bloque en la estructura de la app (mismo documento programas/<alumno>)
      const { bloque } = plConstruir(id, st);
      const prog = clone(S.prog[id]) || {};
      prog.bloques = prog.bloques || [];
      const i = prog.bloques.findIndex(b => b.id === bloque.id);
      if (i >= 0) prog.bloques[i] = bloque; else prog.bloques.push(bloque);
      prog.bloques.sort((x, y) => (x.inicio || "").localeCompare(y.inicio || ""));
      if (!await write("programas/" + id, prog, st.existente ? "Planificación actualizada. Los registros del alumno se mantienen." : "Planificación importada. Tu alumno ya la ve en Entrenar.")) throw new Error("No se pudo guardar la planificación.");
      S.prog[id] = prog; if (S.draftUid === id && !S.dirty) S.draftUid = null;
      // 3 · Vínculo alumno ↔ planilla (solo su archivo)
      const planilla = { fileId: st.fileId, tab: st.tab, sheetId: st.sheetId, nombre: st.nombreArchivo || "", bloque: bloque.id, vinculado: TODAY,
        url: `https://docs.google.com/spreadsheets/d/${st.fileId}/edit${st.sheetId != null ? "#gid=" + st.sheetId : ""}` };
      const na = { ...S.alumnos[id], planilla };
      if (await write("alumnos/" + id, na)) S.alumnos[id] = na;
      // 4 · Recordar cómo emparejaste los nombres para la próxima vez
      const plMap = { ...(S.meta.plMap || {}) }; Object.entries(st.map).forEach(([k, m]) => { if (m.id) plMap[k] = m.id; });
      if (await write("coach/meta", { ...S.meta, plMap })) S.meta = { ...S.meta, plMap };
      // 5 · Acceso del alumno a su propio archivo
      if (st.compartir !== false && (S.alumnos[id]?.correo || S.emails[id])) {
        plFn({ accion: "compartir", uid: id, fileId: st.fileId })
          .then(r => toast(r.yaTenia ? `${r.email} ya tenía acceso a su planilla.` : `Listo: ${r.email} puede abrir y editar su planilla.`))
          .catch(e => toast("La planificación quedó importada, pero no pude dar acceso a la planilla: " + e.message, true));
      }
      delete PL.imp[id];
    } catch (e) { st.err = e.message; st.guardando = false; }
    render();
  },
  plResolver: async d => {
    try { await plFn({ accion: "resolver", uid: d.id, clave: d.c, usar: d.v }); toast(d.v === "app" ? "Listo: la planilla quedó con el valor de la app." : "Listo: se mantiene lo que está en Excel."); }
    catch (e) { toast(e.message, true); }
  },
  plUsarSug: d => { const st = PL.imp[d.id]; const m = st?.map?.[d.n]; if (m?.sug) { st.map[d.n] = { id: m.sug, tipo: "manual" }; render(); } },
  plSyncCoach: d => plReintentar(d.id),
  plReintentar: () => plReintentar(viewUid()),
  plAnamAbrir: () => {
    const u = viewUid(); lsSet("dll_anam_" + u, "1");
    if (PL_CFG.ANAMNESIS_EMBED) { PL.anam[u] = { ...(PL.anam[u] || {}), embed: true }; render(); return; }
    window.open(PL_CFG.ANAMNESIS_URL, "_blank", "noopener"); render();
  },
  plAnamMarcar: () => { lsSet("dll_anam_" + viewUid(), "1"); },
  plAnamVerificar: () => plAnamVerificar(viewUid(), false),
  plAnamCoachVerif: async d => {
    try { const r = await plFn({ accion: "anamnesis", uid: d.id }); if (r.completada) { S.alumnos[d.id] = { ...S.alumnos[d.id], anamnesis: { estado: "completada", fuente: "formulario", fecha: r.fecha } }; toast("Anamnesis encontrada en el formulario."); } else toast("No encontré una respuesta con el correo de este alumno. Si respondió con otro correo, márcala como completada.", true); }
    catch (e) { toast(e.message, true); }
    render();
  },
  plAnamCoach: async d => {
    const a = S.alumnos[d.id] || {};
    const na = { ...a, anamnesis: d.v === "completada" ? { estado: "completada", fuente: "coach", fecha: TODAY } : { estado: "pendiente" } };
    if (await write("alumnos/" + d.id, na, d.v === "completada" ? "Anamnesis marcada como completada." : "Anamnesis marcada como pendiente.")) { S.alumnos[d.id] = na; render(); }
  }
});

/* Cambios de los formularios de importación */
document.addEventListener("change", e => {
  const t = e.target, d = t.dataset; if (!d.pl) return;
  const st = PL.imp[d.id]; if (!st) return;
  if (d.pl === "file") { st.fileId = t.value; st.err = ""; render(); }
  else if (d.pl === "tab") { st.tab = t.value; }
  else if (d.pl === "nombre") { st.nombre = t.value.trim(); }
  else if (d.pl === "inicio") { st.inicio = t.value; }
  else if (d.pl === "compartir") { st.compartir = t.checked; }
  else if (d.pl === "map") {
    const v = t.value.trim(); const k = d.n;
    if (!v) { st.map[k] = { id: "", tipo: "nuevo", nuevo: st.map[k]?.nuevo || k, sug: st.map[k]?.sug }; render(); return; }
    const id = S.ejByName[v.toLowerCase()];
    if (id) { st.map[k] = { id, tipo: "manual" }; render(); }
    else toast("No encontré ese ejercicio en el catálogo. Elígelo de la lista o deja el campo vacío para crearlo.", true);
  }
});

/* ---------------- Arranque: datos de sincronización, reintentos y verificación ---------------- */
function plIniciar() {
  if (PL.iniciado || S.state !== "ok" || !S.db) return;
  PL.iniciado = true;
  if (S.isOwner) S.db.collection("sync").onSnapshot(snap => { const m = {}; snap.docs.forEach(x => { if (x.exists) m[x.id] = x.data(); }); PL.sync = m; scheduleRender(); }, () => {});
  const propio = () => (S.isOwner ? (S.role === "alumno" ? S.cur : null) : S.uid);
  setTimeout(() => { const u = propio(); if (u) { plReintentar(u, true); if (plAnamAbierta(u)) plAnamVerificar(u, true); } }, 1500);
  addEventListener("online", () => { const u = propio(); if (u) plReintentar(u, true); });
  setInterval(() => { const u = propio(); if (u && !document.hidden && navigator.onLine !== false) plReintentar(u, true); }, 120000);
  document.addEventListener("visibilitychange", () => { const u = propio(); if (!document.hidden && u && plAnamAbierta(u)) plAnamVerificar(u, true); });
}
const plT = setInterval(() => { plIniciar(); if (PL.iniciado) clearInterval(plT); }, 500);
// Si la app ya se dibujó antes de que cargara este archivo, se vuelve a dibujar con lo nuevo.
try { if (S.state !== "loading") scheduleRender(); } catch (_) {}
