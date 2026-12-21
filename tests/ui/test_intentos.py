"""Prueba del Test SBD guiado: aproximaciones con carga planificada e intentos 2.º y 3.º elegidos (A/B)
según la validez y el RPE del intento anterior, con confirmación consciente del alumno.
Corre la app real con el runtime falso en memoria; no toca Supabase ni Google.
Uso: python3 tests/ui/test_intentos.py
"""
import datetime as dt, json, pathlib
from playwright.sync_api import sync_playwright

RAIZ = pathlib.Path(__file__).resolve().parents[2]
CAP = RAIZ / "tests" / "ui" / "capturas"; CAP.mkdir(exist_ok=True)
ALU = "alumno-carlos"
HOY = dt.date.today().isoformat()
S1 = lambda reps, kg: {"n": 1, "t": "RPE", "reps": reps, "kg": kg}
def dia():
    return {"tipo": "Test SBD", "nombre": "Día 3 · Test SBD", "ejercicios": [
        {"id": "cal", "ej": "calentamiento-general", "seccion": "Activación / calentamiento", "nota": "Activación", "series": [{"n": 1, "t": "RPE", "v": 3, "reps": 10}]},
        {"id": "sqa", "ej": "sentadilla", "seccion": "Bloque principal", "tipoFila": "aproximaciones", "descanso": 5, "nota": "Aproximaciones", "series": [S1(5, 60), S1(3, 80), S1(2, 102.5), S1(1, 115)]},
        {"id": "sqi", "ej": "sentadilla", "seccion": "Bloque principal", "descanso": 5, "nota": "Intentos", "series": [{"n": 3, "t": "RPE", "v": 10, "reps": 1}], "intentos": {"abre": 127.5, "A": [135, 142.5], "B": [137.5, 145]}},
        {"id": "bpi", "ej": "press-banca", "seccion": "Bloque principal", "descanso": 5, "nota": "Intentos banca", "series": [{"n": 3, "t": "RPE", "v": 10, "reps": 1}], "intentos": {"abre": 72.5, "A": [75, 80], "B": [77.5, 82.5]}},
        {"id": "calma", "ej": "vuelta-a-la-calma-elongacion", "seccion": "Vuelta a la calma", "nota": "Calma", "series": [{"n": 1, "t": "RPE", "v": 2, "reps": 5}]}]}
def fixture():
    return {"uid": ALU, "email": "carlos@example.com", "coach": False,
            "docs": {"alumnos": {ALU: {"nombre": "Carlos Prueba", "correo": "carlos@example.com", "sexo": "M", "anamnesis": "2026-11-01", "bienvenida": "2026-11-01", "disciplina": "Powerlifting"}},
                     "programas": {ALU: {"perfil": "competidor", "bloques": [{"id": "bt", "nombre": "Pivote 4 + Test SBD 4", "inicio": HOY, "semanas": [{"dias": [dia()]}]}]}},
                     "registros": {ALU: {"entradas": {}, "hechos": {}}},
                     "ejercicios": {"sentadilla": {"nombre": "Sentadilla", "lift": "S"}, "press-banca": {"nombre": "Press banca", "lift": "B"},
                                    "calentamiento-general": {"nombre": "Calentamiento y movilidad"}, "vuelta-a-la-calma-elongacion": {"nombre": "Vuelta a la calma"}},
                     "feedback": {}, "coach": {"meta": {}}},
            "tablas": {"planillas": [], "sheet_sync": []}}

fallas = []
def check(cond, msg):
    print(("  OK  " if cond else "  FALLA ") + msg)
    if not cond: fallas.append(msg)

def abrir(p, fx):
    ctx = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"]).new_context(viewport={"width": 420, "height": 900})
    pg = ctx.new_page()
    pg.on("pageerror", lambda e: fallas.append("error JS: " + str(e)))
    falso = (RAIZ / "tests/ui/fake-runtime.js").read_text()
    pg.route("**/config.js", lambda r: r.fulfill(body="window.DLL_CONFIG={};", content_type="text/javascript"))
    pg.route("**/shim.js*", lambda r: r.fulfill(body=f"window.__FIXTURE={json.dumps(fx)};\n" + falso, content_type="text/javascript"))
    pg.route("**/supabase-js@2", lambda r: r.fulfill(body="window.supabase={};", content_type="text/javascript"))
    for pat in ("**/fonts.googleapis.com/**", "**/fonts.gstatic.com/**", "**/s3.amazonaws.com/**"): pg.route(pat, lambda r: r.abort())
    pg.goto((RAIZ / "index.html").as_uri()); pg.wait_for_timeout(1300)
    return ctx, pg

act = lambda pg, a, **kw: pg.locator("[data-act=%s]%s" % (a, "".join(f"[data-{k}='{v}']" for k, v in kw.items()))).first.click()
def peso(pg): return pg.locator("input[data-gd=peso]").input_value()
def serie(pg, rpe):
    act(pg, "gdSerie"); pg.wait_for_timeout(120); act(pg, "gdRpe", v=rpe); pg.wait_for_timeout(80); act(pg, "gdOk"); pg.wait_for_timeout(250)
def sets(pg, rid):
    return pg.evaluate(f"(window.__data.registros['{ALU}'].entradas['bt|0|0|{rid}']||{{}}).sets || []")

with sync_playwright() as p:
    print("1) Modo guiado: aproximaciones con la carga de la coach")
    ctx, pg = abrir(p, fixture())
    pg.evaluate(f"S.tab='entrenar'; S.modo='guiado'; S.modoElegido=true; S.av={{b:0,w:0,d:0,uid:'{ALU}'}}; render()"); pg.wait_for_timeout(250)
    act(pg, "gdStart"); pg.wait_for_timeout(250)
    pg.evaluate("if(S.gd.fase==='introCheckin'||S.gd.fase==='checkin'){S.gd.fase='act'; gdSave(); render();}"); pg.wait_for_timeout(150)
    if pg.locator("[data-act=gdActOk]").count(): act(pg, "gdActOk"); pg.wait_for_timeout(200)
    vistos = []
    for k, esperado in enumerate(["60", "80", "102,5", "115"]):
        vistos.append(peso(pg)); serie(pg, 4)
        if k < 3: act(pg, "gdGo"); pg.wait_for_timeout(200)
    check(vistos == ["60", "80", "102,5", "115"], f"cada aproximación trae su carga: {vistos}")
    check(pg.locator(".gd-aviso", has_text="series de aproximación").count() == 0, "no repite el aviso genérico de aproximaciones")
    act(pg, "gdGo"); pg.wait_for_timeout(250)

    print("2) 1.º intento fijo y elección del 2.º")
    check(peso(pg) == "127,5", f"1.º intento precargado en 127,5: {peso(pg)}")
    check(pg.locator(".pillchip", has_text="Intento 1 de 3").count() == 1, "dice «Intento 1 de 3»")
    serie(pg, 8)
    check(pg.locator(".int-card").count() == 1, "en el descanso aparece «Elige tu 2.º intento»")
    check(pg.locator("[data-act=gdGo].gd-cta[disabled]").count() == 1, "no deja seguir sin elegir")
    check(pg.locator("[data-act=gdGo]", has_text="Saltar").count() == 0, "sin botón «Saltar» mientras falta elegir")
    check(pg.locator(".int-op").count() == 0, "antes de decir si fue válido no muestra opciones")
    act(pg, "intValido", v=1); pg.wait_for_timeout(200)
    rec = pg.locator(".int-op.rec").inner_text()
    check("Opción B" in rec and "137,5" in rec, f"RPE 8 válido → recomienda B 137,5: {rec!r}")
    pg.screenshot(path=str(CAP / "intentos-1-recomendacion.png"), full_page=True)
    act(pg, "intElegir", op="A"); pg.wait_for_timeout(200)
    check(pg.locator(".int-conf").count() == 1, "elegir A (no recomendada) pide confirmación")
    pg.screenshot(path=str(CAP / "intentos-2-confirmar-desvio.png"), full_page=True)
    act(pg, "intCancelar"); pg.wait_for_timeout(150)
    check(pg.locator(".int-conf").count() == 0, "«Volver a la recomendación» cancela")
    act(pg, "intElegir", op="B"); pg.wait_for_timeout(300)
    check(pg.locator(".int-card").count() == 0 and pg.locator("[data-act=gdGo].gd-cta:not([disabled])").count() == 1, "al elegir B se habilita seguir")
    act(pg, "gdGo"); pg.wait_for_timeout(250)
    check(peso(pg) == "137,5", f"2.º intento carga 137,5: {peso(pg)}")

    print("3) 3.º intento: RPE 9 recomienda A; elegir B exige confirmar y queda anotado")
    serie(pg, 9); act(pg, "intValido", v=1); pg.wait_for_timeout(200)
    rec = pg.locator(".int-op.rec").inner_text()
    check("Opción A" in rec and "142,5" in rec, f"RPE 9 → recomienda A 142,5: {rec!r}")
    act(pg, "intElegir", op="B"); pg.wait_for_timeout(150); act(pg, "intConfirmar", op="B"); pg.wait_for_timeout(300)
    act(pg, "gdGo"); pg.wait_for_timeout(250)
    check(peso(pg) == "145", f"3.º intento carga 145: {peso(pg)}")
    serie(pg, 10); pg.wait_for_timeout(300)
    s = sets(pg, "sqi")
    check([x.get("peso") for x in s] == [127.5, 137.5, 145], f"intentos guardados: {[x.get('peso') for x in s]}")
    check(s[0].get("valido") is True and s[1].get("valido") is True, "validez guardada en los intentos")
    e2, e3 = s[1].get("eleccion", {}), s[2].get("eleccion", {})
    check(e2.get("op") == "B" and e2.get("rec") == "B" and e2.get("desvio") is False, f"2.º: B recomendado y elegido: {e2}")
    check(e3.get("op") == "B" and e3.get("rec") == "A" and e3.get("desvio") is True and e3.get("rpePrev") == 9, f"3.º: se salió de la recomendación (A → B): {e3}")

    print("4) Banca: intento nulo → recomienda repetir; «Cerrar aquí» termina el levantamiento")
    act(pg, "gdGo"); pg.wait_for_timeout(250)
    check(peso(pg) == "72,5", f"apertura de banca 72,5: {peso(pg)}")
    serie(pg, 7); act(pg, "intValido", v=0); pg.wait_for_timeout(200)
    rec = pg.locator(".int-op.rec").inner_text()
    check("Repetir" in rec and "72,5" in rec, f"nulo → recomienda repetir 72,5: {rec!r}")
    act(pg, "intElegir", op="cerrar"); pg.wait_for_timeout(150)
    check(pg.locator(".int-conf").count() == 1, "cerrar (no recomendado) también pide confirmar")
    act(pg, "intConfirmar", op="cerrar"); pg.wait_for_timeout(300)
    b = sets(pg, "bpi")
    check(len(b) == 3 and b[0].get("valido") is False and b[1]["eleccion"]["op"] == "cerrar" and b[2]["eleccion"].get("arrastre"), f"banca cerrada tras el 1.º: {b}")
    check(pg.evaluate("S.gd.fase") in ("siguiente", "cierre"), f"pasa al cierre: {pg.evaluate('S.gd.fase')}")
    marcas = pg.evaluate(f"realMarks('{ALU}').out")
    check((marcas.get("S") or {}).get("kg") == 145, f"la marca de sentadilla es 145 (las aproximaciones no la ensucian): {marcas.get('S')}")
    check((marcas.get("B") or {}).get("kg") is None, f"el intento nulo de banca no cuenta como marca: {marcas.get('B')}")
    ctx.close()

    print("5) Modo libre: la misma elección aparece en la lista de series")
    fx = fixture(); fx["docs"]["registros"][ALU]["entradas"] = {"bt|0|0|sqi": {"ej": "sentadilla", "b": "bt", "w": 0, "d": 0, "fecha": HOY, "sets": [{"peso": 127.5, "reps": 1, "rpe": 7, "hecho": True}], "nota": "", "videos": []}}
    ctx, pg = abrir(p, fx)
    pg.evaluate(f"S.tab='entrenar'; S.modo='libre'; S.modoElegido=true; S.av={{b:0,w:0,d:0,uid:'{ALU}'}}; S.openEj['bt|0|0|sqi']=true; render()"); pg.wait_for_timeout(300)
    check(pg.locator(".lset-int .int-card").count() == 1, "modo libre: tarjeta «Elige tu 2.º intento»")
    act(pg, "intValido", v=1); pg.wait_for_timeout(200)
    check("Opción B" in pg.locator(".int-op.rec").inner_text(), "RPE 7 válido → B")
    act(pg, "intElegir", op="B"); pg.wait_for_timeout(300)
    v = pg.locator("input[data-log='bt|0|0|sqi|1|peso']").input_value()
    check(v == "137.5" or v == "137,5", f"el 2.º intento queda con 137,5 kg: {v}")
    ph3 = pg.locator("input[data-log='bt|0|0|sqi|2|peso']").get_attribute("placeholder")
    check(ph3 == "kg", f"el 3.º intento no muestra un peso antes de elegirlo: {ph3!r}")
    aprox = pg.locator("input[data-log='bt|0|0|sqa|0|peso']")
    pg.evaluate("S.openEj['bt|0|0|sqa']=true; render()"); pg.wait_for_timeout(200)
    check(aprox.input_value() in ("60",), f"aproximación 1 prellenada con 60: {aprox.input_value()}")
    pg.screenshot(path=str(CAP / "intentos-3-modo-libre.png"), full_page=True)
    ctx.close()

print("\n" + ("TODO OK" if not fallas else f"{len(fallas)} FALLAS:\n - " + "\n - ".join(fallas)))
raise SystemExit(1 if fallas else 0)
