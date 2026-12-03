# Co-op combat check: host runs the enemy ships, the guest mirrors them, the
# guest's hits sink a host ship with credit to the guest, and AI fire aimed at
# the guest is replayed on the guest's screen.
# npm run build && npm run peer & npx vite preview --port 4173 &
# python3 test/e2e_coop.py "http://localhost:4173/?peer=localhost:9000"
import sys, json
from playwright.sync_api import sync_playwright
BASE = sys.argv[1]
ARGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
ok = True
def check(name, cond, detail=""):
    global ok
    ok &= bool(cond); print(("PASS " if cond else "FAIL ") + name, detail)
with sync_playwright() as p:
    b = p.chromium.launch(args=ARGS)
    errs = {"host": [], "guest": []}
    def page(tag):
        pg = b.new_context(viewport={"width": 1100, "height": 640}).new_page()
        pg.on("pageerror", lambda e: errs[tag].append(str(e)))
        pg.goto(BASE); pg.wait_for_timeout(1500); return pg
    host, guest = page("host"), page("guest")
    host.click("#crew summary"); host.fill("#capName", "Drake"); host.click("#hostBtn")
    host.wait_for_function("document.querySelector('#netMsg b')", timeout=15000)
    code = host.inner_text("#netMsg b")
    guest.click("#crew summary"); guest.fill("#capName", "Hawkins"); guest.fill("#roomIn", code); guest.click("#joinBtn")
    guest.wait_for_function("!document.querySelector('#leaveBtn').hidden", timeout=20000)
    host.click("#startBtn"); guest.click("#startBtn"); host.wait_for_timeout(4000)

    world = lambda pg: pg.evaluate("() => window.__scNet.api.G.enemies.map(e => ({id: e.netId, kind: e.kind, x: Math.round(e.x), z: Math.round(e.z), puppet: !!e.puppet}))")
    hw, gw = world(host), world(guest)
    print("host ships:", hw); print("guest ships:", gw)
    check("guest mirrors every host ship", len(hw) > 0 and sorted(e["id"] for e in hw) == sorted(e["id"] for e in gw if e["puppet"]))
    gp = {e["id"]: e for e in gw}
    drift = max(abs(e["x"] - gp[e["id"]]["x"]) + abs(e["z"] - gp[e["id"]]["z"]) for e in hw if e["id"] in gp)
    check("puppets sit where the host's ships are", drift < 25, f"(max drift {drift} m)")
    check("guest spawned no ships of its own", all(e["puppet"] for e in gw))

    # guest shoots a merchant to pieces (call the game's own damage() as a ball hit would)
    tgt = next(e["id"] for e in hw if e["kind"] == "merchant")
    gold0 = guest.evaluate("() => window.__scNet.api.G.gold")
    hgold0 = host.evaluate("() => window.__scNet.api.G.gold")
    for _ in range(12):
        guest.evaluate(f"""() => {{ const a = window.__scNet.api, e = a.G.enemies.find(x => x.netId === {tgt});
            if (e && !e.sinking) a.damage(e, 9, e.x, e.y + 1.5, e.z, false); }}""")
        guest.wait_for_timeout(250)
    guest.wait_for_timeout(1200)
    hs = host.evaluate(f"() => {{ const e = window.__scNet.api.G.enemies.find(x => x.netId === {tgt}); return e ? {{hull: e.hull, sinking: e.sinking, struck: e.struck}} : null; }}")
    gs = guest.evaluate(f"() => {{ const e = window.__scNet.api.G.enemies.find(x => x.netId === {tgt}); return e ? {{sinking: e.sinking}} : 'gone'; }}")
    gold1 = guest.evaluate("() => window.__scNet.api.G.gold"); hgold1 = host.evaluate("() => window.__scNet.api.G.gold")
    print("host merchant:", hs, "| guest merchant:", gs)
    check("guest's hits sank the host's merchant", hs is None or hs["sinking"])
    check("guest sees her go down", gs == "gone" or gs["sinking"])
    check("guest got the sinking reward", gold1 > gold0, f"(gold {gold0} -> {gold1})")
    check("host got nothing for the guest's kill", hgold1 == hgold0, f"(host gold {hgold0} -> {hgold1})")

    # a navy frigate on the guest's beam should fire at the guest, and the guest should see the balls
    host.evaluate("""() => { const a = window.__scNet.api, G = a.G, n = window.__scNet;
        const g = [...n.remotes.values()][0].ship; const e = G.enemies.find(x => x.kind === 'navy' && !x.sinking);
        e.x = g.x + Math.cos(g.h) * 45; e.z = g.z - Math.sin(g.h) * 45; e.h = g.h; window.__navy = e.netId; }""")
    guest.evaluate("() => { const G = window.__scNet.api.G; G.player.hull = G.player.maxHull; window.__enemyBalls = 0; const push = G.balls.push.bind(G.balls); G.balls.push = (...bs) => { for (const x of bs) if (x.owner === 'enemy') window.__enemyBalls++; return push(...bs); }; }")
    guest.wait_for_timeout(9000)
    eb = guest.evaluate("() => window.__enemyBalls"); gh = guest.evaluate("() => { const p = window.__scNet.api.G.player; return Math.round(p.hull) + '/' + p.maxHull; }")
    check("enemy broadsides aimed at the guest appear on the guest's screen", eb > 0, f"({eb} balls, guest hull {gh})")

    # guest fires a broadside; host sees the balls
    host.evaluate("() => { const G = window.__scNet.api.G; window.__remoteBalls = 0; const push = G.balls.push.bind(G.balls); G.balls.push = (...bs) => { for (const x of bs) if (x.owner === 'remote') window.__remoteBalls++; return push(...bs); }; }")
    guest.keyboard.down("KeyE"); guest.wait_for_timeout(500); guest.keyboard.up("KeyE"); host.wait_for_timeout(2000)
    rb = host.evaluate("() => window.__remoteBalls")
    check("host sees the guest's broadside", rb > 0, f"({rb} balls)")
    # guest batters a merchant until she strikes, gets the message, boards and burns her
    m2 = next(e["id"] for e in hw if e["kind"] == "merchant" and e["id"] != tgt)
    guest.evaluate("() => { const a = window.__scNet.api; window.__toasts = []; const el = document.getElementById('toast'); new MutationObserver(() => window.__toasts.push(el.textContent)).observe(el, {childList: true, characterData: true, subtree: true}); }")
    for _ in range(20):
        st = host.evaluate(f"() => {{ const e = window.__scNet.api.G.enemies.find(x => x.netId === {m2}); return e && e.struck; }}")
        if st: break
        guest.evaluate(f"""() => {{ const a = window.__scNet.api, e = a.G.enemies.find(x => x.netId === {m2}); if (e) a.damage(e, 5, e.x, e.y + 1.5, e.z, false); }}""")
        guest.wait_for_timeout(250)
    guest.wait_for_timeout(800)
    gstruck = guest.evaluate(f"() => {{ const e = window.__scNet.api.G.enemies.find(x => x.netId === {m2}); return e && e.struck; }}")
    toasts = guest.evaluate("() => window.__toasts.join(' | ')")
    check("guest sees the merchant strike", gstruck)
    check("guest is told she struck to them", "strikes her colors" in toasts, f"({toasts[:120]})")
    guest.evaluate(f"() => window.__scNet.session.send({{type: 'prize', id: {m2}, o: 'burn'}})")
    host.wait_for_timeout(800)
    hb = host.evaluate(f"() => {{ const e = window.__scNet.api.G.enemies.find(x => x.netId === {m2}); return e ? !!e.sinking : 'gone'; }}")
    check("host burns the prize the guest boarded", hb is True or hb == "gone")
    host.screenshot(path="/tmp/coop_host.png"); guest.screenshot(path="/tmp/coop_guest.png")
    check("no page errors", not errs["host"] and not errs["guest"], json.dumps(errs)[:400])
    b.close()
sys.exit(0 if ok else 1)
