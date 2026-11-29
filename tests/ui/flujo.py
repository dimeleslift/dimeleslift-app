"""Prueba de interfaz del flujo de marcha blanca con Supabase y la función "planillas" simulados.

Ejecutar desde la raíz del repo:  python3 tests/ui/flujo.py
Usa Playwright + Chrome y un servidor local. Guarda capturas en tests/ui/capturas/.
"""
import json, os, subprocess, sys, time, pathlib
from playwright.sync_api import sync_playwright

RAIZ = pathlib.Path(__file__).resolve().parents[2]
CAP = RAIZ / "tests/ui/capturas"; CAP.mkdir(exist_ok=True)
PUERTO = 8765
FAKE = (RAIZ / "tests/ui/fake-supabase.js").read_text()
SEED = {"docs": {
    "alumnos/uid-alumna": {"data": {"nombre": "Alumna Prueba", "correo": "alumna@correo.com", "sexo": "F", "creado": "2026-11-01", "disciplina": "Fuerza general"}, "updated_at": None},
    "coach/meta": {"data": {"meta": {"pagos": {}}}, "updated_at": None}},
    "profiles": [{"id": "uid-alumna", "email": "alumna@correo.com", "name": ""}]}

FAKE_FN = """
window.__fakeFn = async (name, b) => {
  const mod = await import('/supabase/functions/_shared/plantilla.js');
  const fx = await (await fetch('/tests/fixtures/plantilla-ejemplo.json')).json();
  if (b.accion === 'listar') return {archivos: [{id:'file-otra', nombre:'OTRA PERSONA', tipo:'sheets'}, {id:'file-alumna', nombre:'ALUMNA PRUEBA', tipo:'sheets'}]};
  if (b.accion === 'pestanas') return {nombre:'ALUMNA PRUEBA', pestanas:[{id:11,titulo:'MI PROGRESO',plan:false},{id:12,titulo:'BLOQUE DE PRUEBA 1',plan:true}]};
  if (b.accion === 'leer') return {parsed: mod.parsePlantilla(fx.values)};
  if (b.accion === 'compartir') return {ok:true, email:'alumna@correo.com'};
  if (b.accion === 'sincronizar') { if (window.__offline) throw Object.assign(new Error('No hay conexión con el servidor.'), {red:true}); return {resultados: b.keys.map(k => ({k, estado:'ok'}))}; }
  if (b.accion === 'anamnesis') { if (window.__anamOk) { const d = window.__fake.store.docs['alumnos/'+b.uid]; d.data.anamnesis = {estado:'completada', fuente:'formulario', fecha:'29/11/2026'}; window.__fake.save(); return {completada:true, fecha:'29/11/2026'}; } return {completada:false}; }
  throw new Error('acción no simulada ' + b.accion);
};
"""

def contexto(browser, who, store):
    ctx = browser.new_context(viewport={"width": 1280, "height": 900})
    ctx.route("https://cdn.jsdelivr.net/**", lambda r: r.fulfill(body=FAKE, content_type="application/javascript"))
    ctx.route("https://fonts.googleapis.com/**", lambda r: r.abort())
    ctx.route("https://fonts.gstatic.com/**", lambda r: r.abort())
    ctx.route("https://s3.amazonaws.com/**", lambda r: r.abort())
    ctx.route("https://docs.google.com/**", lambda r: r.fulfill(body="<title>Formulario</title>Formulario simulado", content_type="text/html"))
    ctx.add_init_script(f"""
      if (!localStorage.getItem('__fakedb')) localStorage.setItem('__fakedb', {json.dumps(json.dumps(store))});
      window.__WHO = {json.dumps(who)};
      {FAKE_FN}
    """)
    return ctx

def ok(cond, msg):
    print(("  ✔ " if cond else "  ✘ ") + msg)
    if not cond: raise SystemExit(1)

def main():
    srv = subprocess.Popen([sys.executable, "-m", "http.server", str(PUERTO)], cwd=RAIZ, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    errores = []
    try:
        with sync_playwright() as p:
            br = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
            url = f"http://localhost:{PUERTO}/index.html"

            print("Coach · importar plantilla")
            ctx = contexto(br, {"id": "uid-coach", "email": "hola@dimeleslift.com", "coach": True}, SEED)
            pg = ctx.new_page(); pg.on("pageerror", lambda e: errores.append(str(e)))
            pg.goto(url); pg.wait_for_selector("text=Tu equipo")
            pg.click("text=Importar plantilla"); pg.wait_for_selector("select[data-pl=file]")
            ok(pg.eval_on_selector("select[data-pl=file]", "e => e.value") == "file-alumna", "sugiere el archivo con el nombre de la alumna")
            pg.click("button:has-text('Siguiente')"); pg.wait_for_selector("select[data-pl=tab]")
            ok(pg.eval_on_selector("select[data-pl=tab]", "e => e.value") == "BLOQUE DE PRUEBA 1", "elige la pestaña del bloque (no MI PROGRESO)")
            pg.click("button:has-text('Ver vista previa')"); pg.wait_for_selector("text=Vista previa")
            pg.click("summary:has-text('Semanas, días y series')")
            ok(pg.locator("button[data-act=plUsarSug]").count() > 0, "ofrece sugerencias del catálogo para confirmar")
            ok(pg.locator(".pl-rev").count() > 0, "marca filas para revisar")
            ok(pg.locator("text=necesita").count() > 0, "resume cuántos elementos revisar")
            pg.screenshot(path=str(CAP / "1-vista-previa.png"), full_page=True)
            pg.click("button:has-text('Confirmar importación')")
            pg.wait_for_function("() => !!JSON.parse(localStorage.getItem('__fakedb')).docs['programas/uid-alumna']")
            pg.wait_for_timeout(500)
            store = json.loads(pg.evaluate("localStorage.getItem('__fakedb')"))
            prog = store["docs"]["programas/uid-alumna"]["data"]; b = prog["bloques"][0]
            ok(b["src"]["fileId"] == "file-alumna" and b["src"]["tab"] == "BLOQUE DE PRUEBA 1", "bloque guardado con vínculo al archivo y pestaña")
            ok(len(b["semanas"]) == 2 and len(b["semanas"][0]["dias"]) == 2, "2 semanas × 2 días")
            d1 = b["semanas"][0]["dias"][0]["ejercicios"]
            ok([r.get("sec") for r in d1][:1] == ["activacion"] and d1[-1].get("sec") == "calma", "incluye calentamiento y vuelta a la calma")
            press = next(r for r in d1 if r.get("src", {}).get("n") == "Press de pecho en máquina")
            ok([s["v"] for s in press["series"]] == [6, 6.5, 7] and "10–12 reps" in press["nota"], "RPE por serie y rango de reps")
            ok(press.get("vlink", "").startswith("https://www.youtube.com"), "video de la planilla")
            ok(all(r["ej"] for r in d1), "todas las filas tienen ejercicio (catálogo o propio)")
            al = store["docs"]["alumnos/uid-alumna"]["data"]
            ok(al["planilla"]["url"].endswith("/d/file-alumna/edit#gid=12"), "alumna vinculada a SU archivo")
            ok(any(c["body"]["accion"] == "compartir" for c in pg.evaluate("window.__fake.calls")), "pide acceso de edición solo a su archivo")
            nuevos = [k for k in store["docs"] if k.startswith("ejercicios/pl-")]
            ok(len(nuevos) >= 4, f"crea ejercicios propios para lo que no está en el catálogo ({len(nuevos)})")
            ok(not any("extension" in k for k in store["docs"]) and all(r["ej"] != "fdb-Leg_Extensions" for r in d1), "un parecido no se aplica solo")

            print("Coach · segunda importación del mismo archivo")
            pg.click("text=Importar plantilla"); pg.wait_for_selector("select[data-pl=file]")
            pg.click("button:has-text('Siguiente')"); pg.wait_for_selector("select[data-pl=tab]")
            pg.click("button:has-text('Ver vista previa')"); pg.wait_for_selector("text=Cambios sobre el bloque ya importado")
            ok(pg.locator("text=La planificación no cambió").count() == 1, "sin cambios → no duplica")
            pg.click("button:has-text('Volver a vincular')"); pg.wait_for_timeout(600)
            store = json.loads(pg.evaluate("localStorage.getItem('__fakedb')"))
            b2 = store["docs"]["programas/uid-alumna"]["data"]["bloques"]
            ok(len(b2) == 1 and b2[0]["id"] == b["id"], "mismo bloque, mismos ids")
            ok(json.dumps(b2[0]["semanas"]) == json.dumps(b["semanas"]), "filas idénticas")
            ctx.close()

            print("Alumna · Entrenar, Abrir Excel, guardar y sincronizar")
            ctx = contexto(br, {"id": "uid-alumna", "email": "alumna@correo.com", "coach": False}, store)
            pg = ctx.new_page(); pg.on("pageerror", lambda e: errores.append(str(e)))
            pg.goto(url); pg.wait_for_selector("text=Completar anamnesis")
            ok(pg.locator("text=me ayudarán a preparar tu planificación").count() == 1, "botón y frase de anamnesis")
            href = pg.get_attribute("a:has-text('Abrir Excel')", "href")
            ok(href and "file-alumna" in href and "file-otra" not in href, "Abrir Excel lleva a su archivo")
            pg.click("button.mopt[data-v=planilla]"); pg.wait_for_selector(".exc")
            pg.screenshot(path=str(CAP / "2-entrenar-alumna.png"), full_page=True)
            key = pg.get_attribute("button[data-act=saveLog]", "data-k")
            pg.fill(f"input[data-log='{key}|0|peso']", "60"); pg.fill(f"input[data-log='{key}|0|reps']", "1"); pg.fill(f"input[data-log='{key}|0|rpe']", "7.5")
            pg.click("button[data-act=saveLog]")
            pg.wait_for_selector("text=Sincronizado con Excel", timeout=5000)
            calls = [c["body"] for c in pg.evaluate("window.__fake.calls") if c["body"]["accion"] == "sincronizar"]
            ok(calls and calls[-1]["keys"] == [key] and calls[-1]["uid"] == "uid-alumna", "sincroniza ese registro de esa alumna")
            st = json.loads(pg.evaluate("localStorage.getItem('__fakedb')"))
            ok(st["docs"]["registros/uid-alumna"]["data"]["entradas"][key]["sets"][0]["peso"] == 60, "el registro se guarda primero en la app")

            print("Alumna · falla de conexión y reintento")
            pg.evaluate("window.__offline = true")
            pg.fill(f"input[data-log='{key}|0|peso']", "62.5"); pg.click("button[data-act=saveLog]")
            pg.wait_for_selector(".chip:text-is('Pendiente de sincronizar')", timeout=5000)
            ok(pg.locator("text=1 pendiente de sincronizar").count() == 1, "aviso de pendiente con botón Reintentar")
            st = json.loads(pg.evaluate("localStorage.getItem('__fakedb')"))
            ok(st["docs"]["registros/uid-alumna"]["data"]["entradas"][key]["sets"][0]["peso"] == 62.5, "sin conexión con Excel, el dato queda en la app")
            pg.screenshot(path=str(CAP / "3-pendiente.png"), full_page=True)
            pg.evaluate("window.__offline = false")
            pg.click("button[data-act=plReintentar]")
            pg.wait_for_selector("text=Sincronizado con Excel", timeout=5000)
            ok(pg.locator("text=pendiente de sincronizar").count() == 0, "después del reintento queda sincronizado")

            print("Alumna · anamnesis")
            with ctx.expect_page() as pop:
                pg.click("button:has-text('Completar anamnesis')")
            pop.value.wait_for_load_state()
            ok("/forms/d/" in pop.value.url and "/edit" not in pop.value.url, "abre el formulario de respuesta en una pestaña nueva")
            pop.value.close()
            pg.click("button:has-text('Ya la envié')"); pg.wait_for_selector("text=Todavía no veo tu respuesta")
            ok(True, "abrir el formulario no cuenta como completarlo")
            pg.evaluate("window.__anamOk = true"); pg.click("button:has-text('Ya la envié')")
            pg.wait_for_selector("text=Anamnesis completada", timeout=5000)
            ok(pg.locator("button:has-text('Completar anamnesis')").count() == 0, "muestra «Anamnesis completada»")
            pg.screenshot(path=str(CAP / "4-anamnesis-ok.png"), full_page=True)
            ctx.close()
            br.close()
    finally:
        srv.terminate()
    ok(not errores, "sin errores de JavaScript" + (": " + "; ".join(errores) if errores else ""))
    print("Listo.")

if __name__ == "__main__":
    main()
