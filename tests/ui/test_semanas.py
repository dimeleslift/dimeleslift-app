"""Navegación del alumno entre semanas y bloques (incluye vista previa de semanas futuras).
Uso: python3 tests/ui/test_semanas.py"""
import datetime as dt, json, pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).parent))
from playwright.sync_api import sync_playwright
RAIZ = pathlib.Path(__file__).resolve().parents[2]; CAP = RAIZ / "tests/ui/capturas"; CAP.mkdir(exist_ok=True)
ALU = "alumno-carlos"; HOY = dt.date.today()
iso = lambda d: d.isoformat()
sem = lambda n: {"dias": [{"nombre": f"Día {i+1}", "ejercicios": [{"id": f"r{i}", "ej": "sentadilla", "series": [{"n": 2, "reps": 3, "t": "RPE", "v": 6}]}]} for i in range(n)]}
def fx():
    return {"uid": ALU, "email": "c@example.com", "coach": False,
      "docs": {"alumnos": {ALU: {"nombre": "Carlos Prueba", "correo": "c@example.com", "sexo": "M", "anamnesis": "2026-11-01", "bienvenida": "2026-11-01"}},
               "programas": {ALU: {"perfil": "competidor", "bloques": [
                   {"id": "fe2", "nombre": "Fuerza Específica 2", "inicio": iso(HOY - dt.timedelta(days=21)), "semanas": [sem(4) for _ in range(4)]},
                   {"id": "int", "nombre": "Intensificación SBD", "inicio": iso(HOY + dt.timedelta(days=7)), "semanas": [sem(3)]},
                   {"id": "tst", "nombre": "Pivote 4 + Test SBD 4", "inicio": iso(HOY + dt.timedelta(days=14)), "semanas": [sem(3)]}]}},
               "registros": {ALU: {"entradas": {}, "hechos": {}}}, "ejercicios": {"sentadilla": {"nombre": "Sentadilla", "lift": "S"}}, "feedback": {}, "coach": {"meta": {}}},
      "tablas": {"planillas": [], "sheet_sync": []}}
fallas = []
def check(c, m): print(("  OK  " if c else "  FALLA ") + m); (None if c else fallas.append(m))
with sync_playwright() as p:
    ctx = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"]).new_context(viewport={"width": 420, "height": 900})
    pg = ctx.new_page(); pg.on("pageerror", lambda e: fallas.append("error JS: " + str(e)))
    falso = (RAIZ / "tests/ui/fake-runtime.js").read_text(); f = fx()
    pg.route("**/config.js", lambda r: r.fulfill(body="window.DLL_CONFIG={};", content_type="text/javascript"))
    pg.route("**/shim.js*", lambda r: r.fulfill(body=f"window.__FIXTURE={json.dumps(f)};\n" + falso, content_type="text/javascript"))
    pg.route("**/supabase-js@2", lambda r: r.fulfill(body="window.supabase={};", content_type="text/javascript"))
    for pat in ("**/fonts.googleapis.com/**", "**/fonts.gstatic.com/**", "**/s3.amazonaws.com/**"): pg.route(pat, lambda r: r.abort())
    pg.goto((RAIZ / "index.html").as_uri()); pg.wait_for_timeout(1300)
    for modo in ("planilla", "guiado"):
        print(f"Modo {modo}")
        pg.evaluate(f"S.tab='entrenar'; S.modo='{modo}'; S.modoElegido=true; S.av=null; render()"); pg.wait_for_timeout(250)
        nav = lambda: pg.locator(".semnav-c b").inner_text()
        check(nav() == "Fuerza Específica 2 · Semana 4" and "Semana actual" in pg.locator(".semnav-c").inner_text(), f"abre en la semana actual: {nav()}")
        pg.locator("[data-act=semMover][data-v='1']").click(); pg.wait_for_timeout(200)
        check(nav() == "Intensificación SBD · Semana 1", f"› pasa al bloque siguiente: {nav()}")
        check(pg.locator(".gd-aviso", has_text="Vista previa").count() == 1 and "Próxima" in pg.locator(".semnav-c").inner_text(), "avisa que es una semana futura")
        check(pg.locator("h2", has_text="Intensificación SBD").count() >= 1, "muestra el contenido del bloque futuro")
        if modo == "guiado": pg.screenshot(path=str(CAP / "semanas-1-futura.png"), full_page=True)
        pg.locator("[data-act=semMover][data-v='1']").click(); pg.wait_for_timeout(200)
        check(nav() == "Pivote 4 + Test SBD 4 · Semana 1" and pg.locator("[data-act=semMover][data-v='1'][disabled]").count() == 1, f"llega al último bloque y › se desactiva: {nav()}")
        pg.locator("[data-act=semHoy]").click(); pg.wait_for_timeout(200)
        check(nav() == "Fuerza Específica 2 · Semana 4", "«Volver a la semana actual» vuelve")
        pg.locator("[data-act=semMover][data-v='-1']").click(); pg.wait_for_timeout(200)
        check(nav() == "Fuerza Específica 2 · Semana 3" and "Semana anterior" in pg.locator(".semnav-c").inner_text(), f"‹ va a la semana anterior: {nav()}")
    ctx.close()
print("\n" + ("TODO OK" if not fallas else f"{len(fallas)} FALLAS:\n - " + "\n - ".join(fallas))); raise SystemExit(1 if fallas else 0)
