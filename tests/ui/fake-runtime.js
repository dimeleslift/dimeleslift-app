/* Runtime falso para pruebas de interfaz: reemplaza shim.js (Supabase) por datos en memoria.
   window.__FIXTURE lo inyecta la prueba antes de cargar la página. */
(function () {
  const F = window.__FIXTURE;
  const data = JSON.parse(JSON.stringify(F.docs)); // {coleccion: {id: data}}
  window.__writes = [];
  window.__syncPedidos = 0;
  const listeners = {};
  const snap = col => ({ docs: Object.entries(data[col] || {}).map(([id, d]) => ({ id, exists: true, data: () => JSON.parse(JSON.stringify(d)) })), metadata: { fromCache: false } });
  const docL = {};
  const notify = col => { (listeners[col] || []).forEach(l => setTimeout(() => l(snap(col)), 0));
    Object.keys(docL).filter(k => k.startsWith(col + "/")).forEach(k => { const id = k.slice(col.length + 1); const v = data[col]?.[id]; docL[k].forEach(f => setTimeout(() => f(v ? JSON.parse(JSON.stringify(v)) : null), 0)); }); };
  window.__docReads = [];
  const get = (o, p) => p.reduce((x, k) => x?.[k], o);
  const db = {
    async field(col, f) { const o = {}; Object.entries(data[col] || {}).forEach(([id, d]) => { if (d && d[f] != null) o[id] = JSON.parse(JSON.stringify(d[f])); }); return o; },
    collection(col) { window.__colReads = (window.__colReads || []).concat(col); return { onSnapshot(ok) { (listeners[col] ||= []).push(ok); setTimeout(() => ok(snap(col)), 0); return () => {}; } }; },
    doc(path) {
      const [col, id] = [path.slice(0, path.indexOf("/")), path.slice(path.indexOf("/") + 1)];
      return {
        onSnapshot(ok) { (docL[path] ||= []).push(ok); window.__docReads.push(path); setTimeout(() => { const v = data[col]?.[id]; ok(v ? JSON.parse(JSON.stringify(v)) : null); }, 30); return () => {}; },
        async get() { const v = data[col]?.[id]; return v ? JSON.parse(JSON.stringify(v)) : null; },
        async set(d) { (data[col] ||= {})[id] = JSON.parse(JSON.stringify(d)); window.__writes.push({ op: "set", path }); if (col === "registros") window.__syncPedidos++; notify(col); },
        async patch(before, after) { (data[col] ||= {})[id] = JSON.parse(JSON.stringify(after)); window.__writes.push({ op: "patch", path }); if (col === "registros") window.__syncPedidos++; notify(col); return JSON.parse(JSON.stringify(after)); },
        async delete() { delete (data[col] || {})[id]; notify(col); }
      };
    }
  };
  window.__data = data;
  const user = {
    async id() { return F.uid; }, async isOwner() { return !!F.coach; },
    async me() { return { email: F.email, name: "" }; },
    async profiles(ids) { const o = {}; ids.forEach(i => (o[i] = { email: F.emails?.[i] || "", name: "" })); return o; }
  };
  window.claude = { async use(n) { return { db, user, assets: {}, mcp: { callTool: async (srv, tool, args) => { (window.__mcp ||= []).push({ tool, args }); return (F.mcpResp || {})[tool] || { ok: true }; } } }[n]; } };
  // Cliente Supabase mínimo para la tabla planillas / sheet_sync (respeta "cada alumno ve solo lo suyo")
  const q = (rows) => { let r = rows; const b = {
    select() { return b; }, eq(k, v) { r = r.filter(x => x[k] === v); return b; }, neq(k, v) { r = r.filter(x => x[k] !== v); return b; },
    order() { return b; }, limit() { return b; }, update() { return b; },
    maybeSingle: async () => ({ data: r[0] || null }), then(res) { return Promise.resolve({ data: r, count: r.length }).then(res); } }; return b; };
  window.__sb = { from(t) { const rows = (F.tablas?.[t] || []).filter(x => F.coach || x.alumno_id === F.uid); return q(rows); },
    functions: { invoke: async () => ({ data: {} }) } };
})();
