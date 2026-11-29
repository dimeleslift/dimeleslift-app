"""Prueba de interfaz (Playwright + Chrome) de los accesos del dashboard y las marcas «Hecho».
Corre la app real (index.html) con un runtime falso en memoria; no toca Supabase ni Google.
Uso: python3 tests/ui/test_planillas.py
"""
import json, pathlib, sys
from playwright.sync_api import sync_playwright

RAIZ = pathlib.Path(__file__).resolve().parents[2]
CAP = RAIZ / "tests" / "ui" / "capturas"; CAP.mkdir(exist_ok=True)
UID = "alumno-1"
SHEET = "https://docs.google.com/spreadsheets/d/HOJA-DEL-ALUMNO/edit"

def fila(rid, ej, seccion, series, nota=""):
    return {"id": rid, "ej": ej, "seccion": seccion, "nota": nota, "series": series}

programa = {"perfil": "salud", "bloques": [{"id": "b1", "nombre": "Adaptación", "inicio": "2026-11-23", "semanas": [{"dias": [
    {"nombre": "Día 1", "ejercicios": [
        fila("rcal", "calentamiento-bici-movilidad", "Activación / calentamiento", [{"n": 1, "t": "RPE", "v": 3, "reps": 7}], "5–7 min de bicicleta + movilidad"),
        fila("rpress", "press-pecho-maquina", "Bloque principal", [{"n": 3, "t": "RPE", "v": "6-7", "reps": 10}]),
        fila("rzanc", "zancada-inversa-asistida", "Bloque principal", [{"n": 2, "t": "RPE", "v": "6", "reps": 10}], "Peso corporal"),
        fila("rcalma", "caminata-suave", "Vuelta a la calma", [{"n": 1, "t": "RPE", "v": 2, "reps": 5}], "Caminata suave 3–5 min"),
    ]}]}]}]}

def fixture(uid, planilla=True, coach=False):
    return {"uid": uid, "email": "alumno@example.com", "coach": coach,
            "docs": {"alumnos": {UID: {"nombre": "Alumno Prueba", "sexo": "M", "correo": "alumno@example.com", "creado": "2026-11-01"}},
                     "programas": {UID: programa}, "registros": {UID: {"entradas": {}, "hechos": {}}},
                     "ejercicios": {"calentamiento-bici-movilidad": {"nombre": "Calentamiento: bicicleta suave + movilidad"},
                                    "press-pecho-maquina": {"nombre": "Press de pecho en máquina"},
                                    "zancada-inversa-asistida": {"nombre": "Zancada inversa asistida", "eq": "Peso corporal"},
                                    "caminata-suave": {"nombre": "Caminata suave (vuelta a la calma)"}},
                     "feedback": {}, "coach": {"meta": {}}},
            "tablas": {"planillas": ([{"alumno_id": UID, "url": SHEET, "estado": "ok", "nota": ""},
                                      {"alumno_id": "otro-alumno", "url": "https://docs.google.com/spreadsheets/d/OTRA/edit", "estado": "ok", "nota": ""}] if planilla else
                                     [{"alumno_id": "otro-alumno", "url": "https://docs.google.com/spreadsheets/d/OTRA/edit", "estado": "ok", "nota": ""}]),
                       "sheet_sync": []}}

fallas = []
def check(cond, msg):
    print(("  OK  " if cond else "  FALLA ") + msg)
    if not cond: fallas.append(msg)

def abrir(p, fx, ancho=1280, alto=900):
    ctx = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"]).new_context(viewport={"width": ancho, "height": alto})
    pg = ctx.new_page()
    pg.on("pageerror", lambda e: fallas.append("error JS: " + str(e)))
    falso = (RAIZ / "tests/ui/fake-runtime.js").read_text()
    pg.route("**/config.js", lambda r: r.fulfill(body="window.DLL_CONFIG={};", content_type="text/javascript"))
    pg.route("**/shim.js*", lambda r: r.fulfill(body=f"window.__FIXTURE={json.dumps(fx)};\n" + falso, content_type="text/javascript"))
    pg.route("**/supabase-js@2", lambda r: r.fulfill(body="window.supabase={};", content_type="text/javascript"))
    pg.route("**/fonts.googleapis.com/**", lambda r: r.abort()); pg.route("**/fonts.gstatic.com/**", lambda r: r.abort())
    pg.goto((RAIZ / "index.html").as_uri()); pg.wait_for_timeout(1200)
    if pg.locator("text=Entrenar").count():
        try: pg.locator("[data-act=tab][data-v=entrenar]").first.click(timeout=1500)
        except Exception: pass
    pg.wait_for_timeout(600)
    return ctx, pg

with sync_playwright() as p:
    print("1) Accesos del dashboard (alumno con planilla)")
    ctx, pg = abrir(p, fixture(UID))
    check(pg.locator(".accesos").count() >= 1, "se muestra la tarjeta de accesos")
    check(pg.locator(".accesos >> text=Planificación guiada").count() == 1, "botón «Planificación guiada»")
    check(pg.locator(".accesos >> text=Planificación en planilla").count() == 1, "botón «Planificación en planilla»")
    a = pg.locator(".accesos a.acc")
    check(a.count() == 1 and a.get_attribute("href") == SHEET, "«Abrir mi planilla en Google Sheets» apunta a SU planilla")
    check(a.count() == 1 and a.get_attribute("target") == "_blank", "el enlace abre en otra pestaña")
    check("OTRA" not in pg.content(), "no aparece el enlace de otro alumno")
    pg.screenshot(path=str(CAP / "acc-1-dashboard-pc.png"), full_page=True)

    print("2) Modo planilla: calentamiento y vuelta a la calma solo con «Hecho»")
    pg.locator(".accesos >> text=Planificación en planilla").click(); pg.wait_for_timeout(500)
    mk = pg.locator(".mkrow")
    check(mk.count() == 2, f"2 filas de marca (calentamiento + vuelta a la calma), hay {mk.count()}")
    check(pg.locator(".mkrow input").count() == 0, "las filas de marca no tienen campos de kilos/reps/RPE/notas")
    check(pg.locator(".mkrow >> text=7 reps").count() + pg.locator(".mkrow >> text=7 min").count() >= 1 or "5–7 min" in mk.first.inner_text(), "se muestra la indicación como referencia")
    zanc = pg.locator(".exc", has_text="Zancada inversa asistida")
    zanc.locator("[data-act=toggleEj]").click(); pg.wait_for_timeout(300)
    zanc = pg.locator(".exc", has_text="Zancada inversa asistida")
    check(zanc.locator("input[data-log$='|reps']").count() == 2, "el ejercicio de peso corporal del bloque principal sigue con registro por serie")
    for i in range(2):
        zanc.locator(f"input[data-log$='|{i}|reps']").fill("10"); zanc.locator(f"input[data-log$='|{i}|rpe']").fill("6")
        zanc.locator(f"[data-act=chkSet][data-i='{i}']").click(); pg.wait_for_timeout(250)
        zanc = pg.locator(".exc", has_text="Zancada inversa asistida")
    pg.wait_for_timeout(600)
    ent = pg.evaluate("Object.entries(window.__data.registros['%s'].entradas||{}).filter(([k])=>k.endsWith('|rzanc')).map(([k,v])=>v.sets)" % UID)
    check(bool(ent) and len(ent[0]) == 2 and all(s.get("peso") in (None, "") and s.get("reps") == 10 for s in ent[0]), f"se guarda por serie sin kilos: {ent}")
    pg.locator(".mkrow [data-act=marca]").first.click(); pg.wait_for_timeout(400)
    marcas = pg.evaluate("window.__data.registros['%s'].marcas || {}" % UID)
    check(any(k.endswith("|rcal") for k in marcas), "la marca se guarda en registros.marcas (Supabase)")
    check(pg.evaluate("window.__syncPedidos") >= 1, "guardar registros pide la sincronización")
    pg.screenshot(path=str(CAP / "acc-2-planilla-marca.png"), full_page=True)

    print("3) Modo guiado: ve la misma marca y puede desmarcarla")
    pg.locator("[data-act=modo][data-v=guiado]").first.click(); pg.wait_for_timeout(400)
    if pg.locator("[data-act=gdStart]").count(): pg.locator("[data-act=gdStart]").first.click(); pg.wait_for_timeout(400)
    for _ in range(3):
        if pg.locator("[data-act=gdResponder]").count(): pg.locator("[data-act=gdResponder]").click(); pg.wait_for_timeout(300)
    gm = pg.locator(".gd-check.mk")
    check(gm.count() >= 1, "el calentamiento aparece como marca en el modo guiado")
    if gm.count():
        check(gm.first.get_attribute("aria-pressed") == "true", "la marca hecha en modo planilla aparece hecha en modo guiado")
        gm.first.click(); pg.wait_for_timeout(400)
        marcas = pg.evaluate("window.__data.registros['%s'].marcas || {}" % UID)
        check(not any(k.endswith("|rcal") for k in marcas), "desmarcar desde el modo guiado la borra")
    check(pg.locator(".gd input[type=number], .gd [data-act=gdStep]").count() == 0 or pg.locator(".gd-check.mk").count() >= 1, "en la fase de calentamiento no se piden kilos/reps/RPE")
    pg.screenshot(path=str(CAP / "acc-3-guiado-marca.png"), full_page=True)
    ctx.close()

    print("4) Celular y alumno sin planilla vinculada")
    ctx, pg = abrir(p, fixture(UID, planilla=False), 390, 844)
    check(pg.locator(".accesos >> text=Sin planilla vinculada").count() == 1, "sin vínculo: muestra el estado en vez del enlace")
    check(pg.locator(".accesos a.acc").count() == 0, "sin vínculo: no hay enlace (ni el de otro alumno)")
    pg.screenshot(path=str(CAP / "acc-4-movil-sin-planilla.png"), full_page=True)
    ctx.close()

print("\n" + ("TODO OK" if not fallas else f"{len(fallas)} FALLAS:\n - " + "\n - ".join(fallas)))
sys.exit(1 if fallas else 0)
