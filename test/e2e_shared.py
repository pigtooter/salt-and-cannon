# Shared-world check: storms, crates, kegs, quest ships and captain-vs-captain damage.
# npm run build && npm run peer & npx vite preview --port 4173 &
# python3 test/e2e_shared.py "http://localhost:4173/?peer=localhost:9000"
import sys, json
from playwright.sync_api import sync_playwright
BASE = sys.argv[1]
ARGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
ok = True
def check(name, cond, detail=""):
    global ok
    ok &= bool(cond); print(("PASS " if cond else "FAIL ") + name, detail)
A = "window.__scNet.api"
def wait_until(pg, js, timeout_s=12):
    """Polls pg until js is truthy; game time can run slower than real time on a busy machine."""
    for _ in range(int(timeout_s * 4)):
        if pg.evaluate(js): return True
        pg.wait_for_timeout(250)
    return False
with sync_playwright() as p:
    b = p.chromium.launch(args=ARGS)
    errs = {"host": [], "guest": []}
    def page(tag):
        pg = b.new_context(viewport={"width": 1000, "height": 600}).new_page()
        pg.on("pageerror", lambda e: errs[tag].append(str(e)))
        pg.goto(BASE); pg.wait_for_timeout(1500); return pg
    host, guest = page("host"), page("guest")
    host.click("#crew summary"); host.fill("#capName", "Drake"); host.click("#hostBtn")
    host.wait_for_function("document.querySelector('#netMsg b')", timeout=15000)
    code = host.inner_text("#netMsg b")
    guest.click("#crew summary"); guest.fill("#capName", "Hawkins"); guest.fill("#roomIn", code); guest.click("#joinBtn")
    guest.wait_for_function("!document.querySelector('#leaveBtn').hidden", timeout=20000)
    check("guest is told the rules", "fire on each other" in guest.inner_text("#netMsg"))
    host.click("#startBtn"); guest.click("#startBtn"); host.wait_for_timeout(3000)
    # keep everyone alive and still for the tests
    for pg in (host, guest): pg.evaluate(f"() => {{ const G = {A}.G; G.player.maxHull = 400; G.player.hull = 400; }}")

    # --- storms
    host.evaluate(f"() => {{ const G = {A}.G; G.wx.phase = 'storm'; G.wx.t = 80; }}")
    guest.wait_for_timeout(4000)
    w = guest.evaluate(f"() => {{ const G = {A}.G; return [G.wx.phase, +G.storm.toFixed(2)]; }}")
    hs = host.evaluate(f"() => +{A}.G.storm.toFixed(2)")
    check("guest's weather follows the host's storm", w[0] == "storm" and w[1] > 0.05 and abs(w[1] - hs) < 0.08, f"(phase {w[0]}, storm guest {w[1]} / host {hs})")
    guest.evaluate(f"() => {{ const G = {A}.G; G.wx.phase = 'fair'; G.wx.t = 0.1; }}")  # guest can't end it on its own
    guest.wait_for_timeout(1500)
    check("guest can't change the weather by itself", guest.evaluate(f"() => {A}.G.wx.phase") == "storm")
    host.evaluate(f"() => {{ const G = {A}.G; G.wx.phase = 'fair'; G.wx.t = 300; G.storm = 0; }}")

    # --- quest ship started by the guest
    guest.evaluate(f"() => {A}.spawnGalleon(true)")
    guest.wait_for_timeout(2500)
    gq = guest.evaluate(f"() => {{ const g = {A}.G.galleon; return g ? {{puppet: !!g.puppet, id: g.netId}} : null; }}")
    hq = host.evaluate(f"() => {A}.G.enemies.filter(e => e.kind === 'galleon').map(e => ({{id: e.netId, owner: e.ownerCap}}))")
    check("guest's treasure galleon is handed to the host", gq and gq["puppet"] and any(h["id"] == gq["id"] and h["owner"] == 1 for h in hq), f"(guest {gq}, host {hq})")
    check("galleon's escort came along", host.evaluate(f"() => {A}.G.enemies.filter(e => e.ownerCap === 1).length") == 2)

    # --- crates: guest sinks a merchant; her cargo floats on both screens; the host picks one up
    tgt = host.evaluate(f"() => {A}.G.enemies.find(e => e.kind === 'merchant' && !e.sinking).netId")
    for _ in range(14):
        guest.evaluate(f"() => {{ const a = {A}, e = a.G.enemies.find(x => x.netId === {tgt}); if (e && !e.sinking) a.damage(e, 9, e.x, e.y + 1.5, e.z, false); }}")
        guest.wait_for_timeout(200)
    guest.wait_for_timeout(1500)
    gc = guest.evaluate(f"() => {A}.G.crates.map(c => c.cid)"); hc = host.evaluate(f"() => {A}.G.crates.map(c => c.cid)")
    check("cargo from the guest's kill floats on both screens", len(gc) > 0 and sorted(gc) == sorted(hc), f"({len(gc)} guest / {len(hc)} host)")
    if hc:
        cid = hc[0]
        host.evaluate(f"""() => {{ const G = {A}.G, c = G.crates.find(c => c.cid === '{cid}'); G.player.x = c.x; G.player.z = c.z; G.player.speed = 0; }}""")
        host.wait_for_timeout(1500)
        check("host scoops up a crate", not host.evaluate(f"() => {A}.G.crates.some(c => c.cid === '{cid}')"))
        check("...and it disappears for the guest", not guest.evaluate(f"() => {A}.G.crates.some(c => c.cid === '{cid}')"))

    # line the ships up: host 25 m off the guest's starboard beam, same heading, both stopped
    def line_up():
        for pg in (host, guest): pg.keyboard.press("KeyS"); pg.keyboard.press("KeyS")
        guest.wait_for_timeout(2500)
        g = guest.evaluate(f"() => {{ const p = {A}.G.player; p.speed = 0; return [p.x, p.z, p.h]; }}")
        host.evaluate(f"""() => {{ const p = {A}.G.player; p.x = {g[0]} + Math.cos({g[2]}) * 25; p.z = {g[1]} - Math.sin({g[2]}) * 25; p.h = {g[2]}; p.speed = 0; }}""")
        for pg in (host, guest):  # furl sails so neither ship drifts while the balls fly
            pg.keyboard.press("KeyS"); pg.keyboard.press("KeyS")
        host.wait_for_timeout(1200)
    host.evaluate(f"() => {{ {A}.G.enemies.forEach(e => {{ if (!e.ownerCap) {{ e.x += 5000; }} }}); }}")  # clear the field

    # --- keg: guest drops one, host sits on it, it goes off
    guest.keyboard.press("KeyX"); guest.wait_for_timeout(1200)
    kid = guest.evaluate(f"() => {{ const k = {A}.G.kegList.find(k => !k.remote); return k && k.kid; }}")
    hk = host.evaluate(f"() => {A}.G.kegList.filter(k => k.remote).map(k => k.kid)")
    check("guest's powder keg floats on the host's screen", kid and kid in hk)
    k = guest.evaluate(f"() => {{ const k = {A}.G.kegList.find(k => k.kid === '{kid}'); return [k.x, k.z]; }}")
    host.evaluate(f"() => {{ const p = {A}.G.player; p.x = {k[0]} + 4; p.z = {k[1]}; p.speed = 0; }}")
    hull0 = host.evaluate(f"() => {A}.G.player.hull"); host.wait_for_timeout(600)
    guest.evaluate(f"() => {{ const k = {A}.G.kegList.find(k => k.kid === '{kid}'); k.life = 0; }}")
    host.wait_for_timeout(1500)
    hull1 = host.evaluate(f"() => {A}.G.player.hull")
    check("the keg blows up under the host and hurts", hull1 < hull0 and not host.evaluate(f"() => {A}.G.kegList.some(k => k.kid === '{kid}')"), f"(hull {hull0} -> {hull1})")

    # --- broadsides between captains
    line_up()
    h0 = host.evaluate(f"() => {A}.G.player.hull")
    for key in ("KeyE", "KeyQ"):
        guest.keyboard.down(key); guest.wait_for_timeout(400); guest.keyboard.up(key); guest.wait_for_timeout(1500)
    wait_until(host, f"() => {A}.G.player.hull < {h0}")
    h1 = host.evaluate(f"() => {A}.G.player.hull")
    check("guest's broadside damages the host", h1 < h0, f"(hull {h0} -> {h1})")

    # --- pvp off: shots pass through
    host.click("#overlay") if host.is_visible("#overlay") else None
    host.evaluate("() => { const c = document.getElementById('pvpChk'); c.checked = false; c.dispatchEvent(new Event('change')); }")
    guest.wait_for_timeout(800)
    check("guest hears that fighting is off", guest.evaluate("() => !document.getElementById('pvpChk').checked"))
    line_up(); h0 = host.evaluate(f"() => {A}.G.player.hull")
    guest.evaluate(f"() => {{ const p = {A}.G.player; p.reload['1'] = 0; p.reload['-1'] = 0; }}")
    for key in ("KeyE", "KeyQ"):
        guest.keyboard.down(key); guest.wait_for_timeout(400); guest.keyboard.up(key); guest.wait_for_timeout(1500)
    host.wait_for_timeout(6000)
    h1 = host.evaluate(f"() => {A}.G.player.hull")
    check("with fighting off, the host takes no damage", h1 == h0, f"(hull {h0} -> {h1})")
    host.evaluate("() => { const c = document.getElementById('pvpChk'); c.checked = true; c.dispatchEvent(new Event('change')); }")
    guest.wait_for_timeout(800)

    # --- guest sinks the host and takes half her purse
    line_up()
    host.evaluate(f"() => {{ const G = {A}.G; G.gold = 200; G.player.hull = 4; }}")
    g0 = guest.evaluate(f"() => {A}.G.gold")
    guest.evaluate(f"() => {{ const p = {A}.G.player; p.reload['1'] = 0; p.reload['-1'] = 0; }}")
    for key in ("KeyE", "KeyQ"):
        guest.keyboard.down(key); guest.wait_for_timeout(400); guest.keyboard.up(key); guest.wait_for_timeout(1500)
    wait_until(guest, f"() => {A}.G.gold >= {g0} + 100")
    over = host.evaluate(f"() => {A}.G.over"); g1 = guest.evaluate(f"() => {A}.G.gold")
    check("host goes down", over)
    check("guest is credited with half the host's gold", g1 - g0 == 100, f"(guest gold {g0} -> {g1})")
    host.screenshot(path="/tmp/shared_host.png"); guest.screenshot(path="/tmp/shared_guest.png")
    check("no page errors", not errs["host"] and not errs["guest"], json.dumps(errs)[:500])
    b.close()
sys.exit(0 if ok else 1)
