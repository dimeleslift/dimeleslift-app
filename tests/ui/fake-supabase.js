// Supabase simulado para la prueba de interfaz (reemplaza el CDN de supabase-js en el navegador de pruebas).
(function () {
  const store = JSON.parse(localStorage.getItem("__fakedb") || "null") || window.__SEED || { docs: {} };
  const save = () => localStorage.setItem("__fakedb", JSON.stringify(store));
  const who = window.__WHO || { id: "uid-coach", email: "hola@dimeleslift.com", coach: true };
  window.__fake = { store, save, calls: [] };

  function q(table) {
    const f = { table, filters: [], op: "select", body: null, single: false, sel: "" };
    const exec = () => {
      let rows = Object.entries(store.docs).map(([k, v]) => { const [collection, ...rest] = k.split("/"); return { collection, id: rest.join("/"), ...v }; });
      if (table === "profiles") rows = (store.profiles || []);
      const match = r => f.filters.every(([c, op, v]) => op === "eq" ? r[c] === v : op === "is" ? r[c] == null : op === "in" ? v.includes(r[c]) : true);
      if (f.op === "select") { const m = rows.filter(match); return { data: f.single ? (m[0] || null) : m, error: null }; }
      if (f.op === "upsert" || f.op === "insert") {
        if (table !== "docs") return { data: null, error: null };
        const k = `${f.body.collection}/${f.body.id}`;
        if (f.op === "insert" && store.docs[k]) return { error: { code: "23505", message: "dup" } };
        store.docs[k] = { data: f.body.data, updated_at: f.body.updated_at }; save(); notify(); return { data: null, error: null };
      }
      if (f.op === "update") {
        const m = rows.filter(match); if (!m.length) return { data: null, error: null };
        const k = `${m[0].collection}/${m[0].id}`; store.docs[k] = { ...store.docs[k], ...f.body }; save(); notify();
        return { data: f.single ? { id: m[0].id } : [{ id: m[0].id }], error: null };
      }
      return { data: null, error: null };
    };
    const api = {
      select(s) { f.sel = s; return api; }, eq(c, v) { f.filters.push([c, "eq", v]); return api; }, is(c) { f.filters.push([c, "is"]); return api; },
      in(c, v) { f.filters.push([c, "in", v]); return api; }, maybeSingle() { f.single = true; return api; },
      insert(b) { f.op = "insert"; f.body = b; return api; }, upsert(b) { f.op = "upsert"; f.body = b; return api; }, update(b) { f.op = "update"; f.body = b; return api; },
      delete() { f.op = "delete"; return api; },
      then(ok, bad) { return Promise.resolve().then(exec).then(ok, bad); }
    };
    return api;
  }
  const subs = [];
  const notify = () => setTimeout(() => subs.forEach(fn => fn({ new: {} })), 10);

  window.supabase = {
    createClient() {
      const session = { user: { id: who.id, email: who.email, user_metadata: {} }, access_token: "t" };
      return {
        auth: {
          getSession: async () => ({ data: { session } }),
          onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
          signOut: async () => ({}), signInWithPassword: async () => ({}), updateUser: async () => ({}), resetPasswordForEmail: async () => ({})
        },
        from: q,
        rpc: async name => ({ data: name === "is_coach" ? !!who.coach : null, error: null }),
        channel: () => { const ch = { on(_e, _f, fn) { subs.push(fn); return ch; }, subscribe() { return ch; } }; return ch; },
        functions: {
          invoke: async (name, { body }) => {
            window.__fake.calls.push({ name, body });
            if (window.__fakeFn) {
              try { return { data: await window.__fakeFn(name, body), error: null }; }
              catch (e) { return { data: null, error: Object.assign(new Error(e.message), { name: e.red ? "FunctionsFetchError" : "FunctionsHttpError", context: { json: async () => ({ msg: e.message, code: e.code }) } }) }; }
            }
            return { data: null, error: Object.assign(new Error("Failed to send a request to the Edge Function"), { name: "FunctionsFetchError" }) };
          }
        },
        storage: { from: () => ({ upload: async () => ({}), getPublicUrl: () => ({ data: { publicUrl: "" } }), remove: async () => ({}) }) }
      };
    }
  };
})();
