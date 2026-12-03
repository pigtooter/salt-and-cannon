# End-to-end multiplayer check: two (then three) headless Chromium captains on one sea.
# npm run build && npm run peer & npx vite preview --port 4173 &
# python3 test/e2e_multiplayer.py "http://localhost:4173/?peer=localhost:9000"
import sys
from playwright.sync_api import sync_playwright
BASE = sys.argv[1]
ARGS = ["--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader"]
with sync_playwright() as p:
    b = p.chromium.launch(args=ARGS)
    logs = {"host": [], "guest": []}
    def page(tag):
        pg = b.new_context(viewport={"width":1280,"height":720}).new_page()
        pg.on("pageerror", lambda e: logs[tag].append("PAGEERR " + str(e)))
        pg.on("console", lambda m: m.type in ("error",) and logs[tag].append(m.text))
        pg.goto(BASE); pg.wait_for_timeout(2000)
        return pg
    host = page("host"); guest = page("guest")
    host.click("#crew summary"); host.fill("#capName", "Drake"); host.click("#hostBtn")
    host.wait_for_function("document.querySelector('#netMsg b')", timeout=15000)
    code = host.inner_text("#netMsg b"); print("room", code)
    guest.click("#crew summary"); guest.fill("#capName", "Hawkins"); guest.fill("#roomIn", code); guest.click("#joinBtn")
    guest.wait_for_function("document.querySelector('#leaveBtn') && !document.querySelector('#leaveBtn').hidden", timeout=20000)
    print("guest msg:", guest.inner_text("#netMsg"))
    host.click("#startBtn"); guest.click("#startBtn")
    # Hawkins sails off to starboard so the two ships separate
    guest.keyboard.down("d"); guest.wait_for_timeout(1500); guest.keyboard.up("d")
    host.wait_for_timeout(5000)
    for tag, pg in (("host", host), ("guest", guest)):
        info = pg.evaluate("""() => { const n = window.__scNet; return { remotes: [...n.remotes.entries()].map(([id,r]) => ({id, name:r.name, ship: !!r.ship, x: r.ship && +r.ship.x.toFixed(1), z: r.ship && +r.ship.z.toFixed(1)})), badge: document.getElementById('netBadge').textContent, rtt: n.session && Math.round(n.session.rtt) }; }""")
        print(tag, info)
        pg.screenshot(path=f"/tmp/mp_{tag}.png")
    # guest leaves; host should drop the ship
    guest.close(run_before_unload=True)
    host.wait_for_timeout(3000)
    print("after clean leave:", host.evaluate("() => window.__scNet.remotes.size"), "| badge:", host.inner_text("#netBadge"))
    # a guest that vanishes without closing (phone lock): host should drop it via timeout
    g2 = page("guest"); g2.click("#crew summary"); g2.fill("#capName", "Frobisher"); g2.fill("#roomIn", code); g2.click("#joinBtn")
    g2.wait_for_function("!document.querySelector('#leaveBtn').hidden", timeout=20000); g2.click("#startBtn")
    host.wait_for_timeout(3000)
    print("third captain joined:", host.inner_text("#netBadge"))
    g2.evaluate("() => { window.__scNet.session.peer.disconnect(); for (const c of window.__scNet.session.conns.values()) { c.dataChannel && (c.dataChannel.onmessage = null); c.send = () => {}; } }")
    host.wait_for_timeout(16000)
    print("after silent drop:", host.evaluate("() => window.__scNet.remotes.size"), "| badge:", host.inner_text("#netBadge"))
    print("errors:", {k: v[:4] for k, v in logs.items()})
    b.close()
