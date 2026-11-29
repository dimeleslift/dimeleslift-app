"""Prueba de usabilidad en iPhone (emulado): descanso guiado, toques rápidos, Salir y elementos fijos.
Ejecutar: python3 tests/ui/movil.py"""
import json, subprocess, sys, time
sys.path.insert(0, str(__import__("pathlib").Path(__file__).parent))
from playwright.sync_api import sync_playwright
import flujo
srv = subprocess.Popen([sys.executable, "-m", "http.server", "8767"], cwd=str(__import__("pathlib").Path(__file__).resolve().parents[2]), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
def ok(c,m): print(("  ✔ " if c else "  ✘ ")+m)
try:
  with sync_playwright() as p:
    br = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = br.new_context(**p.devices["iPhone 13"], )
    ctx.route("https://cdn.jsdelivr.net/**", lambda r: r.fulfill(body=flujo.FAKE, content_type="application/javascript"))
    for h in ["https://fonts.googleapis.com/**","https://fonts.gstatic.com/**","https://s3.amazonaws.com/**"]: ctx.route(h, lambda r: r.abort())
    ctx.add_init_script(f"if(!localStorage.getItem('__fakedb')) localStorage.setItem('__fakedb', {json.dumps(json.dumps(flujo.SEED))}); window.__WHO={{id:'uid-coach',email:'hola@dimeleslift.com',coach:true}};")
    pg = ctx.new_page(); errs=[]; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto("http://localhost:8767/index.html"); pg.wait_for_selector("text=Tu equipo")
    pg.wait_for_selector("button[data-act=verAlumno][data-id=prueba-coach]", timeout=15000)
    pg.tap("button[data-act=verAlumno][data-id=prueba-coach]"); pg.wait_for_timeout(600)
    pg.tap("button[data-act=tab][data-v=entrenar]"); pg.wait_for_timeout(400)
    if pg.locator("button.mopt[data-v=guiado]").count(): pg.tap("button.mopt[data-v=guiado]")
    pg.wait_for_timeout(300)
    pg.screenshot(path="tests/ui/capturas/m0.png")
    ok(pg.locator("header .salir").count()==1 and pg.locator("#dll-out").is_hidden(), "«Salir» en la barra de arriba, sin botón flotante")
    for step in range(25):
      if pg.locator("#gdt").count(): break
      if pg.locator(".gd-sheet").count():
        pg.tap(".gd-sheet [data-act=gdRpe][data-v='8']"); pg.wait_for_timeout(150); pg.tap(".gd-sheet [data-act=gdOk]"); pg.wait_for_timeout(500); continue
      acts = pg.eval_on_selector_all("main [data-act]", "els => els.filter(e=>e.offsetParent).map(e=>e.dataset.act)")
      if any(a.startswith("ck") or a=="gdResponder" for a in acts): pg.evaluate("() => { S.gd.fase='act'; S.gd.ck=null; render(); }"); continue
      a = next((a for a in acts if a in ("gdStart","gdActOk","gdSerie")), None)
      if not a: print("sin paso", acts); break
      pg.locator(f"main [data-act={a}]").first.tap(); pg.wait_for_timeout(350)
    ok(pg.locator("#gdt").count()==1, "llega al descanso")
    pg.screenshot(path="tests/ui/capturas/m1.png")
    a=pg.inner_text("#gdt"); pg.wait_for_timeout(2100); b=pg.inner_text("#gdt"); ok(a!=b, f"el reloj avanza ({a} → {b})")
    # Doble toque rápido sobre +30 s: deben contar los dos (antes iOS podía tomarlo como zoom)
    pg.locator("main [data-act=gdMas30]").scroll_into_view_if_needed(); pg.wait_for_timeout(200)
    t1 = pg.evaluate("S.gd.restEnd"); pg.locator("main [data-act=gdMas30]").tap(); pg.wait_for_timeout(200); print("    un toque suma", round((pg.evaluate("S.gd.restEnd")-t1)/1000))
    t0 = pg.evaluate("S.gd.restEnd"); box = pg.locator("main [data-act=gdMas30]").bounding_box()
    pg.touchscreen.tap(box["x"]+box["width"]/2, box["y"]+box["height"]/2); pg.wait_for_timeout(130); pg.touchscreen.tap(box["x"]+box["width"]/2, box["y"]+box["height"]/2); pg.wait_for_timeout(300)
    d = (pg.evaluate("S.gd.restEnd")-t0)/1000; ok(d >= 59, f"dos toques rápidos en +30 s suman {round(d)} s")
    ta = pg.evaluate("getComputedStyle(document.querySelector('[data-act=gdGo]')).touchAction"); ok(ta=="manipulation", "botones sin zoom por doble toque")
    # Ir a Calendario en pleno descanso
    pg.tap("main [data-act=avQ]"); pg.wait_for_timeout(400)
    ok(pg.locator(".gd-volver").count()==1, "en Calendario se ve el descanso y «Volver a mi sesión»")
    a=pg.inner_text("#gdt2"); pg.wait_for_timeout(1300); b=pg.inner_text("#gdt2"); ok(a!=b, f"el descanso sigue corriendo fuera de la sesión ({a} → {b})")
    pg.screenshot(path="tests/ui/capturas/m2.png")
    pg.tap(".gd-volver [data-act=gdVolver]"); pg.wait_for_timeout(400)
    ok(pg.locator("#gdt").count()==1 and pg.locator(".gd-volver").count()==0, "vuelve a la sesión en el descanso")
    pg.tap("main [data-act=gdGo]"); pg.wait_for_timeout(400)
    ok(pg.locator("#gdt").count()==0, "«Saltar» termina el descanso")
    # Inicio: ningún elemento fijo tapa el contenido
    pg.tap("button[data-act=tab][data-v=inicio]"); pg.wait_for_timeout(400)
    fijos = pg.evaluate("[...document.querySelectorAll('body *')].filter(e=>{const s=getComputedStyle(e);return s.position==='fixed' && e.offsetParent!==null && e.getBoundingClientRect().height>0 && !e.closest('.toast')}).map(e=>e.id||e.className)")
    ok(not fijos, f"en Inicio no hay botones flotando sobre el contenido {fijos}")
    pg.screenshot(path="tests/ui/capturas/m3.png")
    ok(not errs, "sin errores " + "; ".join(errs))
finally: srv.terminate()
