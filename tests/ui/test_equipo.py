"""Prueba de interfaz de «Mi equipo» compacto (selector con buscador + panel Programación/Acciones).
Corre la app real con el runtime falso en memoria; no toca Supabase ni Google.
Uso: python3 tests/ui/test_equipo.py
"""
import json, pathlib, sys
from playwright.sync_api import sync_playwright

RAIZ = pathlib.Path(__file__).resolve().parents[2]
CAP = RAIZ / "tests" / "ui" / "capturas"; CAP.mkdir(exist_ok=True)
CARLOS = "8d309d4c-8d87-4136-8cf1-ef242e28b5bd"
DAB = "gestion-dabiana-carrero"
GMAIL = "https://mail.google.com/mail/u/hola%40dimeleslift.com/?view=cm&to=dabianacarrero%40gmail.com"

def prog(nombre):
    sem = {"dias": [{"nombre": "Día 1", "ejercicios": [{"id": "r1", "ej": "press-pecho-maquina", "series": [{"n": 3, "reps": 8, "t": "RPE", "v": 7}]}]}]}
    return {"perfil": "salud", "bloques": [
        {"id": "b0", "nombre": "Adaptación", "inicio": "2026-10-05", "semanas": [sem, sem, sem, sem]},
        {"id": "b1", "nombre": nombre, "inicio": "2026-11-23", "semanas": [sem, sem, sem, sem]}]}

def fixture(extra_alumnos=None, mcpResp=None):
    alumnos = {
        CARLOS: {"nombre": "Carlos Horacio Mardones Seguel", "correo": "car.mardones88@gmail.com", "telefono": "+56976650100", "sexo": "M"},
        DAB: {"nombre": "Dabiana Carrero", "correo": "dabianacarrero@gmail.com", "telefono": "+56962936147", "sexo": "F"},
        "gestion-esmeralda-castro": {"nombre": "Esmeralda Castro", "correo": "", "telefono": "+56957985965", "sexo": "F"},
        "63b58e2f-569a-412f-932e-e64af6be3980": {"nombre": "Francisca Zúñiga", "correo": "fzunigal88@gmail.com", "sexo": "F"},
        "pend-maria-elisa-ortiz": {"nombre": "María Elisa Ortiz", "correo": "melyortizo@gmail.com", "pendiente": True},
    }
    alumnos.update(extra_alumnos or {})
    return {"uid": "coach-uid", "email": "hola@dimeleslift.com", "coach": True, "mcpResp": mcpResp or {},
            "docs": {"alumnos": alumnos,
                     "programas": {CARLOS: prog("Fuerza 2"), DAB: prog("Hipertrofia 1"), "pend-maria-elisa-ortiz": {"perfil": "salud", "bloques": []}},
                     "registros": {}, "ejercicios": {"press-pecho-maquina": {"nombre": "Press de pecho en máquina"}},
                     "feedback": {}, "coach": {"meta": {"pagos": {DAB: "2026-12-20"}}}},
            "tablas": {"planillas": [{"alumno_id": DAB, "url": "https://docs.google.com/spreadsheets/d/DAB/edit", "estado": "ok", "nota": "", "titulo": "DABIANA"}], "sheet_sync": []}}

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
    pg.route("**/s3.amazonaws.com/**", lambda r: r.abort())
    pg.goto((RAIZ / "index.html").as_uri()); pg.wait_for_timeout(1300)
    return ctx, pg

def elegir(pg, q):
    pg.locator(".eqsel-btn").click(); pg.wait_for_timeout(150)
    pg.locator("#eqsel-q").fill(q); pg.keyboard.press("Enter"); pg.wait_for_timeout(300)

with sync_playwright() as p:
    print("1) Pantalla inicial compacta")
    ctx, pg = abrir(p, fixture(mcpResp={"send_message": {"ok": True, "modo": "gmail_bloqueado", "href": GMAIL}}))
    check(pg.locator(".eqsel-btn").count() == 1, "hay un solo selector de alumnos")
    check(pg.locator("text=Elige un alumno para ver").count() == 1, "sin alumno elegido no se despliega información individual")
    check(pg.locator("input[data-change=contacto]").count() == 0, "no hay tarjetas con datos de cada alumno")
    pg.screenshot(path=str(CAP / "eq-1-inicio.png"), full_page=True)

    print("2) Selector: orden alfabético y buscador")
    pg.locator(".eqsel-btn").click(); pg.wait_for_timeout(200)
    nombres = pg.locator("#eqsel .eqsel-opt > span").all_inner_texts()
    check(nombres == sorted(nombres, key=lambda x: x.lower()) and len(nombres) >= 5, f"orden alfabético: {nombres}")
    check(pg.evaluate("document.activeElement && document.activeElement.id") == "eqsel-q", "el buscador queda con el foco")
    pg.locator("#eqsel-q").type("zuniga"); pg.wait_for_timeout(150)
    vis = pg.locator("#eqsel li:not([hidden])").all_inner_texts()
    check(len(vis) == 1 and "Zúñiga" in vis[0], f"busca sin tildes: {vis}")
    pg.locator("#eqsel-q").fill("xyz"); pg.wait_for_timeout(100)
    check(pg.locator(".eqsel-none:not([hidden])").count() == 1, "muestra «No hay alumnos» si no hay coincidencias")
    pg.mouse.click(1200, 850); pg.wait_for_timeout(200)
    check(pg.locator(".eqsel-pop").count() == 0, "clic fuera cierra el selector")
    elegir(pg, "dab")
    check("Dabiana Carrero" in pg.locator(".eqsel-btn").inner_text(), "Enter elige a Dabiana")

    print("3) Programación de Dabiana")
    check(pg.locator(".eqhead h3", has_text="Dabiana Carrero").count() == 1, "cabecera con su nombre")
    check(pg.locator("text=Carlos Horacio").count() == 0, "no se muestra información de otros alumnos")
    items = pg.locator(".eqlist li").all_inner_texts()
    check(len(items) == 2 and "Vigente" in items[0] and "Anterior" in items[1], f"planificaciones vigente y anterior: {[i.split(chr(10))[0] for i in items]}")
    check(pg.locator("a:has-text('Abrir planilla')").get_attribute("href").endswith("/DAB/edit"), "respaldo en Google Sheets de SU planilla")
    pg.screenshot(path=str(CAP / "eq-2-programacion.png"), full_page=True)
    pg.locator(".eqlist li").nth(1).locator("[data-act=eqBloque]").click(); pg.wait_for_timeout(300)
    check(pg.evaluate("S.tab") == "programar" and pg.evaluate("S.cur") == DAB and pg.evaluate("S.ed.b") == 0, "«Ver» abre el editor en ese bloque de Dabiana")
    pg.locator("[data-act=tab][data-v=equipo]").click(); pg.wait_for_timeout(300)
    check("Dabiana" in pg.locator(".eqsel-btn").inner_text(), "al volver a Equipo sigue elegida Dabiana")

    print("4) Acciones de Dabiana (vinculadas a su ID)")
    pg.locator("[data-act=eqSec][data-v=acc]").click(); pg.wait_for_timeout(250)
    pg.locator("[data-act=enviarAcceso]").click(); pg.wait_for_timeout(500)
    m = pg.evaluate("window.__mcp")
    check(m and m[-1]["tool"] == "invitar" and m[-1]["args"]["email"] == "dabianacarrero@gmail.com", f"envía el acceso al correo de Dabiana: {m}")
    check(bool(pg.evaluate("window.__data.alumnos['%s'].bienvenida" % DAB)), "queda registrada la fecha del acceso en SU ficha")
    check(pg.locator("[data-act=enviarAcceso]", has_text="Reenviar").count() == 1, "el botón pasa a «Reenviar acceso»")
    pg.locator("[data-act=avisarCorreo]").click(); pg.wait_for_timeout(500)
    m = pg.evaluate("window.__mcp")
    check(m[-1]["tool"] == "send_message" and m[-1]["args"]["to"] == ["dabianacarrero@gmail.com"], f"el correo del programa va a Dabiana: {m[-1]['args'].get('to')}")
    check(pg.locator("a:has-text('Abrir el correo en Gmail')").count() >= 1, "si el envío automático no está activo, aparece el botón de Gmail")
    escribir = pg.locator("a:has-text('Escribir un correo')").get_attribute("href")
    check("dabianacarrero%40gmail.com" in escribir, "«Escribir un correo» va a su dirección")
    check(pg.locator("[data-act=fichaToggle][data-id='%s']" % DAB).count() == 1, "anamnesis (ficha) de Dabiana disponible")
    pg.screenshot(path=str(CAP / "eq-3-acciones.png"), full_page=True)

    print("5) Cambiar de alumno: las acciones usan el nuevo ID")
    elegir(pg, "carlos")
    check(pg.evaluate("S.cur") == CARLOS and pg.evaluate("S.eqSec") == "acc", "cambia a Carlos y mantiene la sección")
    pg.locator("[data-act=enviarAcceso]").click(); pg.wait_for_timeout(400)
    m = pg.evaluate("window.__mcp")
    check(m[-1]["args"]["email"] == "car.mardones88@gmail.com", "el acceso se envía a Carlos, no a Dabiana")
    check(not pg.evaluate("window.__data.alumnos['%s'].bienvenida" % CARLOS), "a un alumno con cuenta no se le cambia la ficha")
    elegir(pg, "esmeralda")
    check(pg.locator("[data-act=enviarAcceso]").count() == 0 and pg.locator("text=Sin correo: agrégalo").count() == 1, "Esmeralda sin correo: avisa en vez de fallar")
    elegir(pg, "maria")
    check(pg.locator("text=Esperando que entre por primera vez").count() == 1, "inscrito pendiente: se ven sus pasos de inscripción")
    ctx.close()

    print("6) Celular")
    ctx, pg = abrir(p, fixture(), 390, 844)
    elegir(pg, "dab")
    check(pg.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"), "sin desplazamiento horizontal en celular")
    pg.screenshot(path=str(CAP / "eq-4-movil-programacion.png"), full_page=True)
    pg.locator("[data-act=eqSec][data-v=acc]").click(); pg.wait_for_timeout(250)
    check(pg.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"), "Acciones sin desplazamiento horizontal")
    pg.screenshot(path=str(CAP / "eq-5-movil-acciones.png"), full_page=True)
    pg.evaluate("window.scrollTo(0, 900)"); pg.wait_for_timeout(200)
    top = pg.evaluate("document.querySelector('.eqsel-wrap').getBoundingClientRect().top")
    check(0 <= top <= 200, f"el selector sigue a la vista al bajar (top={top})")
    ctx.close()

    print("7) Vinculación al entrar con su cuenta")
    nuevo = "11111111-2222-4333-8444-555555555555"
    fx = fixture(extra_alumnos={DAB: {"nombre": "Dabiana Carrero", "correo": "dabianacarrero@gmail.com", "bienvenida": "2026-12-01"},
                               nuevo: {"nombre": "Dabi", "correo": "dabianacarrero@gmail.com"},
                               "gestion-x": {"nombre": "Gestionada sin acceso", "correo": "x@example.com"},
                               "22222222-2222-4333-8444-555555555555": {"nombre": "X real", "correo": "x@example.com"}})
    ctx, pg = abrir(p, fx); pg.wait_for_timeout(800)
    al = pg.evaluate("window.__data.alumnos")
    check(DAB not in al and al.get(nuevo, {}).get("nombre") == "Dabiana Carrero", "la gestionada con acceso enviado se vincula a su cuenta")
    check("gestion-x" in al, "una gestionada sin acceso enviado nunca se vincula")
    check(pg.evaluate("window.__data.programas['%s'].bloques.length" % nuevo) == 2, "su programa pasa a su cuenta")
    ctx.close()

print("\n" + ("TODO OK" if not fallas else f"{len(fallas)} FALLAS:\n - " + "\n - ".join(fallas)))
sys.exit(1 if fallas else 0)
