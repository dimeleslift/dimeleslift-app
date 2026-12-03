"""Prueba de «Convalidar y cerrar bloque» (alumno y coach) y de la regla del bloque vigente.
Corre la app real con el runtime falso en memoria; no toca Supabase ni Google.
Uso: python3 tests/ui/test_cierre_bloque.py
"""
import datetime as dt, json, pathlib
from playwright.sync_api import sync_playwright

RAIZ = pathlib.Path(__file__).resolve().parents[2]
CAP = RAIZ / "tests" / "ui" / "capturas"; CAP.mkdir(exist_ok=True)
ROD = "alumno-rod"
HOY = dt.date.today()
iso = lambda d: d.isoformat()

def sem(n_dias):
    return {"dias": [{"nombre": f"Día {i+1}", "ejercicios": [{"id": f"r{i}", "ej": "press-pecho-maquina", "series": [{"n": 3, "reps": 8, "t": "RPE", "v": 7}]}]} for i in range(n_dias)]}

def programa(ini1, ini2):
    return {"perfil": "salud", "bloques": [
        {"id": "b1", "nombre": "Adaptación Anatómica 1", "inicio": iso(ini1), "semanas": [sem(2) for _ in range(4)]},
        {"id": "b2", "nombre": "Powerlifting Inicial 1", "inicio": iso(ini2), "semanas": [sem(3) for _ in range(4)]}]}

def registros(faltan=()):
    hechos = {f"b1|{w}|{d}": "2026-11-20" for w in range(4) for d in range(2) if (w, d) not in faltan}
    return {"entradas": {}, "hechos": hechos}

def fixture(coach, ini1, ini2, faltan=((2, 1),)):
    return {"uid": "coach-uid" if coach else ROD, "email": "hola@dimeleslift.com" if coach else "rod@example.com", "coach": coach,
            "docs": {"alumnos": {ROD: {"nombre": "Rodrigo Prueba", "correo": "rod@example.com", "sexo": "M", "anamnesis": "2026-11-01", "bienvenida": "2026-11-01"}},
                     "programas": {ROD: programa(ini1, ini2)},
                     "registros": {ROD: registros(faltan)},
                     "ejercicios": {"press-pecho-maquina": {"nombre": "Press de pecho en máquina"}},
                     "feedback": {}, "coach": {"meta": {}}},
            "tablas": {"planillas": [], "sheet_sync": []}}

fallas = []
def check(cond, msg):
    print(("  OK  " if cond else "  FALLA ") + msg)
    if not cond: fallas.append(msg)

def abrir(p, fx):
    ctx = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"]).new_context(viewport={"width": 1280, "height": 900})
    pg = ctx.new_page()
    pg.on("pageerror", lambda e: fallas.append("error JS: " + str(e)))
    falso = (RAIZ / "tests/ui/fake-runtime.js").read_text()
    pg.route("**/config.js", lambda r: r.fulfill(body="window.DLL_CONFIG={};", content_type="text/javascript"))
    pg.route("**/shim.js*", lambda r: r.fulfill(body=f"window.__FIXTURE={json.dumps(fx)};\n" + falso, content_type="text/javascript"))
    pg.route("**/supabase-js@2", lambda r: r.fulfill(body="window.supabase={};", content_type="text/javascript"))
    for pat in ("**/fonts.googleapis.com/**", "**/fonts.gstatic.com/**", "**/s3.amazonaws.com/**"): pg.route(pat, lambda r: r.abort())
    pg.goto((RAIZ / "index.html").as_uri()); pg.wait_for_timeout(1300)
    return ctx, pg

def titulo(pg):
    return pg.evaluate("(() => { const u = viewUid(); const p = S.prog[u]; return p ? p.bloques[activeBlockIdx(p, u)].nombre : null; })()")

semana4 = HOY - dt.timedelta(days=24)      # el bloque 1 va en su semana 4
futuro = HOY + dt.timedelta(days=4)        # el bloque 2 todavía no empieza

with sync_playwright() as p:
    print("1) Alumno en la última semana, con 1 día sin registro y el bloque siguiente con fecha futura")
    ctx, pg = abrir(p, fixture(False, semana4, futuro))
    pg.evaluate("S.tab = 'entrenar'; render()"); pg.wait_for_timeout(200)
    check(titulo(pg) == "Adaptación Anatómica 1", f"antes del cierre sigue en el bloque 1: {titulo(pg)}")
    check(pg.locator("[data-cierre=ofrecer]").count() == 1, "aparece «Convalidar y cerrar bloque»")
    check("Queda 1 día sin registrar" in pg.locator("[data-cierre=ofrecer]").inner_text(), "avisa cuántos días quedan sin registrar")
    pg.screenshot(path=str(CAP / "cierre-1-oferta.png"), full_page=True)
    pg.locator("[data-act=cerrarBloqueAsk]").click(); pg.wait_for_timeout(200)
    check(pg.locator("[data-cierre=conf]").count() == 1, "pide confirmación antes de cerrar")
    pg.locator("[data-act=cerrarBloqueNo]").click(); pg.wait_for_timeout(200)
    check(pg.locator("[data-cierre=conf]").count() == 0 and not pg.evaluate("window.__writes.length"), "Cancelar no guarda nada")
    pg.locator("[data-act=cerrarBloqueAsk]").click(); pg.wait_for_timeout(150)
    pg.locator("[data-act=cerrarBloque]").click(); pg.wait_for_timeout(500)
    reg = pg.evaluate(f"window.__data.registros['{ROD}']")
    check(reg.get("convalidados", {}).get("b1|2|1", {}).get("por") == "alumno", f"S3 D2 queda convalidado por el alumno: {reg.get('convalidados')}")
    check(reg.get("cierres", {}).get("b1", {}).get("dias") == 1, f"queda registrado el cierre del bloque: {reg.get('cierres')}")
    check(reg.get("entradas") == {} and "b1|2|1" not in reg.get("hechos", {}), "no se inventan kilos, RPE ni sesiones")
    check(titulo(pg) == "Powerlifting Inicial 1", f"después del cierre ve el bloque 2: {titulo(pg)}")
    check(pg.locator("h2", has_text="Powerlifting Inicial 1").count() >= 1, "la pantalla Entrenar muestra el bloque 2, semana 1")
    pg.screenshot(path=str(CAP / "cierre-2-bloque-siguiente.png"), full_page=True)
    ctx.close()

    print("2) Alumno en la semana 1: no puede cerrar el bloque")
    ctx, pg = abrir(p, fixture(False, HOY, HOY + dt.timedelta(days=28), faltan=tuple((w, d) for w in range(4) for d in range(2))))
    pg.evaluate("S.tab = 'entrenar'; render()"); pg.wait_for_timeout(200)
    check(pg.locator("[data-cierre]").count() == 0, "sin opción de cierre fuera de la última semana")
    check(titulo(pg) == "Adaptación Anatómica 1", "sigue en su bloque vigente")
    ctx.close()

    print("3) Bloque completo: pasa solo al siguiente")
    ctx, pg = abrir(p, fixture(False, semana4, futuro, faltan=()))
    pg.evaluate("S.tab = 'entrenar'; render()"); pg.wait_for_timeout(200)
    check(titulo(pg) == "Powerlifting Inicial 1", f"con todos los días registrados abre el bloque siguiente: {titulo(pg)}")
    ctx.close()

    print("4) Sin bloque siguiente: la regla por fecha no cambia")
    fx = fixture(False, semana4, futuro); fx["docs"]["programas"][ROD]["bloques"].pop()
    ctx, pg = abrir(p, fx)
    pg.evaluate("S.tab = 'entrenar'; render()"); pg.wait_for_timeout(200)
    check(pg.locator("[data-cierre]").count() == 0 and titulo(pg) == "Adaptación Anatómica 1", "sin siguiente bloque no se ofrece cerrar")
    ctx.close()

    print("5) Coach: cerrar desde Equipo y reabrir")
    ctx, pg = abrir(p, fixture(True, HOY - dt.timedelta(days=10), futuro))
    pg.evaluate(f"S.tab = 'equipo'; S.cur = '{ROD}'; render()"); pg.wait_for_timeout(600)
    items = pg.locator(".eqlist li").all_inner_texts()
    check(any("Vigente" in i and "Adaptación" in i for i in items), f"bloque 1 vigente: {[i.split(chr(10))[0] for i in items]}")
    btn = pg.locator("[data-act=eqCerrar]")
    check(btn.count() == 1 and "1 sin registro" in btn.inner_text(), "la coach ve «Cerrar bloque (1 sin registro)» aunque no sea la última semana")
    btn.click(); pg.wait_for_timeout(200)
    check(pg.locator("[data-act=eqCerrar]", has_text="Confirmar").count() == 1, "pide confirmar")
    pg.locator("[data-act=eqCerrar]").click(); pg.wait_for_timeout(500)
    reg = pg.evaluate(f"window.__data.registros['{ROD}']")
    check(reg["convalidados"]["b1|2|1"]["por"] == "coach" and reg["cierres"]["b1"]["por"] == "coach", "queda convalidado por la coach")
    items = pg.locator(".eqlist li").all_inner_texts()
    check(any("Vigente" in i and "Powerlifting" in i for i in items) and any("Cerrado" in i and "Adaptación" in i for i in items), f"bloque 2 vigente y bloque 1 cerrado: {[i.split(chr(10))[0] for i in items]}")
    pg.screenshot(path=str(CAP / "cierre-3-coach.png"), full_page=True)
    pg.locator("[data-act=eqReabrir]").click(); pg.wait_for_timeout(500)
    reg = pg.evaluate(f"window.__data.registros['{ROD}']")
    check(not reg.get("convalidados") and not reg.get("cierres") and len(reg["hechos"]) == 7, "Reabrir borra solo las convalidaciones y deja los 7 días reales")
    check(titulo(pg) == "Adaptación Anatómica 1", "al reabrir vuelve al bloque 1")
    ctx.close()

print("\n" + ("TODO OK" if not fallas else f"{len(fallas)} FALLAS:\n - " + "\n - ".join(fallas)))
raise SystemExit(1 if fallas else 0)
