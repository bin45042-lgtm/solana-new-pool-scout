"""Render README screenshots (1440x900) and the narrated demo video (1920x1080)
from the real dashboard and the real run logs.

    pip install playwright edge-tts && python -m playwright install --with-deps chromium
    python tools/make_media.py shots          # -> docs/screenshots/*.png
    python tools/make_media.py video          # -> docs/demo.mp4 (needs ffmpeg)

Inputs: site/ (dashboard), data/runs/*.json, data/briefs/*.md, rules.yaml and
the captured terminal output of the latest `scout run` (tools/_frames/run.ansi,
saved with `node bin/scout.mjs run | tee tools/_frames/run.ansi`).
Narration uses edge-tts (free Microsoft Edge voices); captions are burned in.
"""
import asyncio, html, json, os, re, shutil, subprocess, sys
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
import webproxy  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
FR = ROOT / "tools" / "_frames"
OUT = ROOT / "docs"
PORT = 8791
CHECK_ADDR = os.environ.get("DEMO_CHECK_POOL", "qkx9v3GqirdFofyfGK4sZPVy88ssDGdo7gLjLTqWqPf")  # a pool that is NOT in the shipped run, to show a live check

CAP_CSS = """
#cap{position:fixed;left:50%;bottom:40px;transform:translateX(-50%);z-index:9999;max-width:1500px;width:max-content;
 background:rgba(4,7,12,.93);border:1px solid rgba(20,241,149,.5);border-radius:16px;padding:16px 28px;color:#eef2f8;
 font:600 27px/1.4 Inter,system-ui,sans-serif;text-align:center;box-shadow:0 14px 40px rgba(0,0,0,.6)}
#cap b{color:#14f195}
.hl{outline:3px solid #14f195 !important;outline-offset:4px;border-radius:12px}
"""


def latest_run():
    runs = sorted((ROOT / "data" / "runs").glob("*.json"))
    return json.loads(runs[-1].read_text())


def page_setup(p, w, h):
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": w, "height": h})
    webproxy.install(pg)
    pg.on("pageerror", lambda e: print("pageerror:", e))
    return b, pg


def cap(pg, text, size=27):
    pg.evaluate("""([css,t])=>{let s=document.getElementById('capcss');if(!s){s=document.createElement('style');s.id='capcss';s.textContent=css;document.head.appendChild(s)}
      let c=document.getElementById('cap');if(!t){if(c)c.remove();return}if(!c){c=document.createElement('div');c.id='cap';document.body.appendChild(c)}c.innerHTML=t}""", [CAP_CSS.replace('600 27px', f'600 {size}px'), text])


def scroll_to(pg, sel, offset=90):
    pg.evaluate("([s,o])=>{const e=document.querySelector(s);window.scrollTo(0,e.getBoundingClientRect().top+window.scrollY-o)}", [sel, offset])
    pg.wait_for_timeout(400)


# ----------------------------------------------------------------- screenshots
def shots():
    d = OUT / "screenshots"
    d.mkdir(parents=True, exist_ok=True)
    srv = webproxy.serve(str(ROOT / "site"), PORT)
    with sync_playwright() as p:
        b, pg = page_setup(p, 1440, 900)
        pg.goto(f"http://127.0.0.1:{PORT}/index.html")
        pg.wait_for_timeout(3000)
        pg.screenshot(path=str(d / "1-brief-funnel.png"))
        scroll_to(pg, "#decisions", 70)
        pg.click("#dbody tr.main >> nth=0")
        rej = pg.locator("#dbody tr.main", has_text="Freeze authority is live").first
        if rej.count():
            rej.click()
        scroll_to(pg, "#decisions", 70)
        pg.click(".filters button[data-f=reject]")
        pg.wait_for_timeout(300)
        first = pg.locator("#dbody tr.main", has_text="Freeze authority is live").first
        if first.count():
            first.click()
            pg.evaluate("()=>{const r=[...document.querySelectorAll('#dbody tr.main')].find(x=>x.textContent.includes('Freeze authority is live'));window.scrollTo(0,r.getBoundingClientRect().top+window.scrollY-330)}")
        pg.wait_for_timeout(500)
        pg.screenshot(path=str(d / "2-decisions.png"))
        pg.click(".filters button[data-f=all]")
        scroll_to(pg, "#passed-sec", 70)
        pg.wait_for_timeout(300)
        pg.screenshot(path=str(d / "3-passed-recheck.png"))
        scroll_to(pg, "#rules", 70)
        try_link = pg.locator("#try a").first
        try_link.click()
        pg.wait_for_timeout(800)
        scroll_to(pg, "#rules", 70)
        pg.screenshot(path=str(d / "4-rules-check.png"))
        b.close()
    srv.shutdown()
    print("screenshots ->", d)


# ----------------------------------------------------------------------- video
def ansi_to_html(text):
    colors = {"1": "font-weight:700;color:#fff", "2": "color:#7d8aa3", "31": "color:#ff5d6c;font-weight:700", "32": "color:#14f195;font-weight:700", "33": "color:#ffb547", "36": "color:#4cc9ff;font-weight:600"}
    out, open_ = [], 0
    for part in re.split(r"(\x1b\[[0-9;]*m)", text):
        m = re.match(r"\x1b\[([0-9;]*)m", part)
        if m:
            code = m.group(1)
            if code in ("0", ""):
                out.append("</span>" * open_); open_ = 0
            elif code in colors:
                out.append(f'<span style="{colors[code]}">'); open_ += 1
        else:
            out.append(html.escape(part))
    return "".join(out) + "</span>" * open_


TERM_HTML = """<!doctype html><html><head><meta charset=utf-8><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800&family=JetBrains+Mono:wght@400;600&display=swap" rel=stylesheet>
<style>body{margin:0;background:radial-gradient(900px 500px at 85% 0%,rgba(153,69,255,.25),transparent 60%),#06080d;font-family:Inter;color:#e8edf6;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;padding-top:46px;box-sizing:border-box}
.win{width:1720px;height:850px;background:#0b0f17;border:1px solid #1f2838;border-radius:16px;box-shadow:0 30px 80px rgba(0,0,0,.6);overflow:hidden;display:flex;flex-direction:column}
.bar{height:44px;background:#121826;display:flex;align-items:center;gap:9px;padding:0 18px;border-bottom:1px solid #1f2838}.bar i{width:13px;height:13px;border-radius:50%;display:block}
.bar span{margin-left:16px;font:500 15px 'JetBrains Mono';color:#7d8aa3}
pre{margin:0;padding:22px 28px;font:400 19px/1.5 'JetBrains Mono',monospace;white-space:pre;flex:1;overflow:hidden;display:flex;flex-direction:column;justify-content:flex-end}pre>div{white-space:pre}
.code{font:400 21px/1.55 'JetBrains Mono',monospace;padding:26px 34px;white-space:pre;flex:1;overflow:hidden}
.k{color:#c792ea}.c{color:#5f6f8a}.v{color:#14f195}.s{color:#ffcb6b}
</style></head><body><div class=win><div class=bar><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i><span>TITLE</span></div>BODY</div></body></html>"""

CARD_HTML = """<!doctype html><html><head><meta charset=utf-8><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800&family=JetBrains+Mono:wght@500;600&display=swap" rel=stylesheet>
<style>body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:22px;text-align:center;font-family:Inter;color:#e8edf6;
background:radial-gradient(1000px 560px at 80% 0%,rgba(153,69,255,.3),transparent 60%),radial-gradient(900px 560px at 0% 100%,rgba(20,241,149,.18),transparent 60%),#06080d;padding:0 140px;box-sizing:border-box}
.tag{font:600 20px 'JetBrains Mono';letter-spacing:.12em;text-transform:uppercase;color:#14f195}
h1{font-size:76px;line-height:1.05;letter-spacing:-.03em;margin:0;max-width:1500px}h1 span{background:linear-gradient(90deg,#9945ff,#14f195);-webkit-background-clip:text;background-clip:text;color:transparent}
p{font-size:31px;color:#a9b4c8;margin:0;max-width:1400px;line-height:1.45}
.row{display:flex;gap:18px;margin-top:18px}.row div{background:#0f1522;border:1px solid #1f2838;border-radius:16px;padding:18px 22px;width:300px;text-align:left;font-size:21px;line-height:1.45;color:#c9d1df}
.row b{display:block;color:#ff5d6c;font:600 17px 'JetBrains Mono';margin-bottom:6px}.small{font-size:22px;color:#7d8aa3}</style></head><body>BODY</body></html>"""


def tts(text, path, voice="en-US-AndrewNeural"):
    # edge-tts in a subprocess (Playwright's sync API owns this process's event loop)
    env = {k: v for k, v in os.environ.items() if k.lower() not in ("https_proxy", "http_proxy", "all_proxy")}
    subprocess.run([sys.executable, "-m", "edge_tts", "--voice", voice, "--rate=+4%", "--text", text, "--write-media", str(path)], check=True, env=env, capture_output=True)
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)], capture_output=True, text=True).stdout
    return float(out.strip())


def video():
    run = latest_run()
    s = run["summary"]
    rc = run.get("recheck") or {}
    top = run["reject_reasons"][0]
    passes = [d for d in run["decisions"] if d["decision"]["verdict"] == "pass"]
    frz = [d for d in run["decisions"] if d["decision"]["verdict"] == "reject" and any(r["rule"] in ("freeze_authority_revoked", "mint_authority_revoked") for r in d["decision"]["reasons"])]
    if FR.exists():
        for f in FR.glob("*.png"):
            f.unlink()
    FR.mkdir(parents=True, exist_ok=True)
    ansi_path = FR / "run.ansi"
    term_text = ansi_path.read_text() if ansi_path.exists() else ""
    term_text = "\n".join(l for l in term_text.splitlines() if "UNDICI" not in l and "trace-warnings" not in l)
    rc_line = f"It also re-checked the previous run's passes: {rc.get('survived', 0)} of {len(rc.get('items', []))} still stand." if rc.get("items") else ""
    rc_cap = f" · re-check: <b>{rc.get('survived', 0)}/{len(rc.get('items', []))}</b> earlier passes still stand" if rc.get("items") else ""
    rule_count = len(run["rules"]["rules"])

    scenes = []  # (narration, caption, renderer)

    def add(narr, capt, fn):
        scenes.append((narr, capt, fn))

    srv = webproxy.serve(str(ROOT / "site"), PORT)
    (FR / "card1.html").write_text(CARD_HTML.replace("BODY", """<div class=tag>Superteam Earn · Long Tail: AI Agents with CoinGecko Data</div>
      <h1>Solana <span>New-Pool Scout</span></h1>
      <p>Hundreds of new Solana pools open every hour. Most are untradeable within minutes.</p>
      <div class=row><div><b>mint authority live</b>supply can still be inflated</div><div><b>freeze authority live</b>your tokens can be frozen</div><div><b>thin liquidity</b>a few dollars in the pool</div><div><b>one-wallet buying</b>fake demand</div></div>"""))
    (FR / "card2.html").write_text(CARD_HTML.replace("BODY", f"""<div class=tag>read-only · deterministic · source-linked</div>
      <h1>No trading. No wallet. <span>Just grounded decisions.</span></h1>
      <p>{s['screened']} pools screened · {s['passed']} passed · {s['rejected']} rejected, each with a reason and a source.</p>
      <p class=small>github.com/bin45042-lgtm/solana-new-pool-scout · bin45042-lgtm.github.io/solana-new-pool-scout</p>
      <p class=small style="color:#8dc63f;font-weight:600">Data provided by CoinGecko</p>"""))
    rules_txt = (ROOT / "rules.yaml").read_text()
    rules_body = rules_txt[rules_txt.index("intake:"):rules_txt.index("  # --- stage: token")]
    def hl(line):
        e = html.escape(line)
        if line.strip().startswith("#"):
            return f'<span class=c>{e}</span>'
        e = re.sub(r"^(\s*-?\s*)([a-z_0-9]+):", r'\1<span class=k>\2</span>:', e)
        e = re.sub(r"(#.*)$", r'<span class=c>\1</span>', e)
        return e
    (FR / "rules.html").write_text(TERM_HTML.replace("TITLE", "rules.yaml  (edit any threshold, re-run, the brief follows)").replace("BODY", '<div class=code>' + "\n".join(hl(l) for l in rules_body.splitlines()[:30]) + "</div>"))
    brief_md = sorted((ROOT / "data" / "briefs").glob("*.md"))[-1]
    brief_html = subprocess.run(["pandoc", "-f", "gfm", "-t", "html", str(brief_md)], capture_output=True, text=True).stdout
    (FR / "brief.html").write_text(f"""<!doctype html><html><head><meta charset=utf-8><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&family=JetBrains+Mono:wght@400&display=swap" rel=stylesheet>
      <style>body{{margin:0;background:#0d1117;color:#e6edf3;font:19px/1.55 Inter;padding:40px 150px 300px}}a{{color:#4cc9ff}}h1{{font-size:38px}}h2{{border-bottom:1px solid #30363d;padding-bottom:6px;margin-top:34px}}
      table{{border-collapse:collapse}}td,th{{border:1px solid #30363d;padding:6px 12px}}code{{font-family:'JetBrains Mono';background:#161b22;padding:2px 6px;border-radius:6px;font-size:.88em}}
      .file{{position:fixed;top:0;left:0;right:0;background:#161b22;border-bottom:1px solid #30363d;padding:10px 150px;font:500 16px 'JetBrains Mono';color:#8b949e;z-index:5}}</style></head>
      <body><div class=file>data/briefs/{brief_md.name}</div><div style="height:30px"></div>{brief_html}</body></html>""")

    def term_frames(pg, base, n_typed=None):
        lines = term_text.splitlines()
        frames = []
        cmd = '<span style="color:#14f195">$</span> node bin/scout.mjs run\n'
        for k in range(0, len(lines) + 1, 3):
            body = "<pre><div>" + cmd + ansi_to_html("\n".join(lines[:k])) + "</div></pre>"
            (FR / "term.html").write_text(TERM_HTML.replace("TITLE", "~/solana-new-pool-scout  -  scout run").replace("BODY", body))
            pg.goto((FR / "term.html").as_uri()); pg.wait_for_timeout(120 if k else 900)
            frames.append(snap(pg, f"{base}_{k:03d}", 0.11))
        return frames

    counter = [0]

    def snap(pg, name, dur):
        path = FR / f"{counter[0]:04d}_{name}.png"
        counter[0] += 1
        pg.screenshot(path=str(path))
        return (path, dur)

    with sync_playwright() as p:
        b, pg0 = page_setup(p, 1920, 1080)
        pgd = b.new_page(viewport={"width": 1440, "height": 810}, device_scale_factor=4 / 3)
        webproxy.install(pgd)
        pg = pg0
        site = f"http://127.0.0.1:{PORT}/index.html"
        segs = []

        def seg(narr, frames_fn):
            segs.append((narr, frames_fn))

        def s1():
            pg.goto((FR / "card1.html").as_uri()); pg.wait_for_timeout(1500)
            return [snap(pg, "card1", 1)]
        seg("Hundreds of new Solana pools open every hour. Most are untradeable within minutes: the mint can still be inflated, accounts can be frozen, the liquidity is a few dollars, or one wallet does all the buying. Solana New-Pool Scout screens them on its own, and shows its work.", s1)

        def s2():
            fr = term_frames(pg, "term")
            cap(pg, "<b>scout run</b>: CoinGecko megafilter intake → one batched Solana RPC read → paid checks only for survivors")
            fr.append(snap(pg, "term_cap", 1))
            return fr
        seg("One command: scout run. The agent pulls brand-new Solana pools from the CoinGecko megafilter, reads every mint account from Solana mainnet in a single batched RPC call, and only spends extra CoinGecko calls, token info and trades, on pools that are still alive. Every pool gets a verdict and a reason.", s2)

        def s3():
            cap(pg, f"<b>{s['screened']}</b> screened · <b>{s['passed']}</b> passed · <b>{s['rejected']}</b> rejected{rc_cap}")
            return [snap(pg, "term_sum", 1)]
        seg(f"This run screened {s['screened']} pools. {s['passed']} passed and {s['rejected']} were rejected. {rc_line} It used {run['sources']['coingecko']['calls']} CoinGecko calls and {run['sources']['solana']['calls']} Solana RPC calls.", s3)

        def s4():
            pg.goto((FR / "rules.html").as_uri()); pg.wait_for_timeout(1200)
            cap(pg, f"<b>{rule_count} rules</b> in rules.yaml · on-chain checks first · missing data is never treated as safe")
            return [snap(pg, "rules", 1)]
        seg("The rules live in a YAML file you can edit. Mint and freeze authority must be revoked, with no risky Token-2022 extensions. Then minimum liquidity and unique buyers, and caps on price spikes, wash-like volume, developer holdings and single-wallet buying. If data is missing, each rule says whether to reject or flag. It is never treated as safe.", s4)

        def s5():
            pg.goto((FR / "brief.html").as_uri()); pg.wait_for_timeout(1500)
            fr = [snap(pg, "brief0", 3)]
            pg.evaluate("()=>{const h=[...document.querySelectorAll('h2')].find(x=>x.textContent.startsWith('Passed'));window.scrollTo(0,h.offsetTop-60)}"); pg.wait_for_timeout(300)
            cap(pg, "Template-written brief: every figure is a link to its source page")
            fr.append(snap(pg, "brief1", 1))
            return fr
        seg("The daily brief is written from a template, not a language model. Every number in it is a stored value, and every number links to the page it came from: GeckoTerminal for market data, Solana Explorer and Solscan for on-chain data.", s5)

        D, CS = pgd, 20  # dashboard scenes: 1440x810 layout rendered at 4/3 scale -> 1920x1080

        def s6():
            D.goto(site); D.wait_for_timeout(3500)
            fr = [snap(D, "dash0", 3)]
            D.evaluate("window.scrollTo(0,300)"); D.wait_for_timeout(300)
            cap(D, f"Funnel <b>{s['screened']} → {s['passed']}</b> · top reason: <b>{html.escape(top['label'].lower())}</b> ({top['primary']} pools)", CS)
            fr.append(snap(D, "dash1", 1))
            return fr
        seg(f"The dashboard shows the latest brief. The funnel goes from {s['screened']} pools down to {s['passed']}, and the chart shows why pools were dropped. The most common primary reason this run was {top['label'].lower()}.", s6)

        def s7():
            cap(D, None)
            scroll_to(D, "#passed-sec", 70)
            cap(D, "Each pass: every figure links to GeckoTerminal (by CoinGecko), Solana Explorer or Solscan", CS)
            fr = [snap(D, "passed", 4.5)]
            cap(D, None)
            D.click(".filters button[data-f=pass]"); D.wait_for_timeout(300)
            D.click("#dbody tr.main >> nth=0")
            scroll_to(D, "#decisions", 70)
            cap(D, "Decision log: observed value · threshold · API path · Solana slot", CS)
            fr.append(snap(D, "passlog", 1))
            return fr
        seg("Each pass shows liquidity, volume, buyers and the largest buyer's share, each one a link to GeckoTerminal or Solscan. Open any decision to see its full log: the observed value, the threshold, the API path, and the Solana slot it was read at.", s7)

        def s8():
            cap(D, None)
            D.click(".filters button[data-f=all]")
            scroll_to(D, "#recheck", 140)
            cap(D, "Watchlist re-check: earlier passes revisited with fresh CoinGecko + on-chain reads", CS)
            return [snap(D, "recheck", 1)]
        seg("The watchlist re-check revisits the previous run's passes and reports which ones survived, using fresh CoinGecko pool data and a fresh read of each mint on-chain.", s8)

        def s9():
            cap(D, None)
            D.click(".filters button[data-f=reject]"); D.wait_for_timeout(300)
            row = D.locator("#dbody tr.main", has_text="authority is live").first
            if row.count():
                row.click()
                D.evaluate("()=>{const r=[...document.querySelectorAll('#dbody tr.main')].find(x=>x.textContent.includes('authority is live'));window.scrollTo(0,r.getBoundingClientRect().top+window.scrollY-200)}")
            else:
                scroll_to(D, "#decisions", 80)
            D.wait_for_timeout(400)
            cap(D, "Rejected: authority still live on-chain → Solana Explorer link to verify", CS)
            return [snap(D, "frz", 1)]
        seg("Every decision is listed with its reasons. Here the agent rejected a pool because an authority is still live on-chain. One click on the explorer link lets anyone verify it.", s9)

        def s10():
            cap(D, None)
            D.click(".filters button[data-f=all]")
            scroll_to(D, "#rules", 70)
            D.select_option("#src", "pro")
            D.fill("#key", "my-own-coingecko-key")
            D.fill("#addr", CHECK_ADDR)
            fr = [snap(D, "chk0", 2.5)]
            D.click("#check-form button")
            D.wait_for_selector("#check-out .res", timeout=60000); D.wait_for_timeout(500)
            scroll_to(D, "#check", 60)
            cap(D, "Check a pool: the same rule engine, live in the browser with your own CoinGecko key", CS)
            fr.append(snap(D, "chk1", 1))
            return fr
        seg("Check a pool runs the same rule engine in the browser. Pools from the latest run answer from stored evidence. Anything else is fetched live, here with a CoinGecko API key, plus a Solana RPC read of the mint.", s10)

        def s11():
            pg.goto((FR / "card2.html").as_uri()); pg.wait_for_timeout(1500)
            return [snap(pg, "card2", 1)]
        seg("No trading, no wallet, no signing. Just grounded decisions you can check. Data provided by CoinGecko.", s11)

        concat, audio = [], []
        total = 0.0
        for i, (narr, fn) in enumerate(segs):
            a = FR / f"n{i:02d}.mp3"
            dur = tts(narr, a) + 0.6
            frames = fn()
            fixed = sum(d for _, d in frames[:-1])
            if fixed > dur - 1:
                scale = (dur - 1) / fixed
                frames = [(f, d * scale) for f, d in frames[:-1]] + [frames[-1]]
                fixed = dur - 1
            frames[-1] = (frames[-1][0], dur - fixed)
            concat += frames
            audio.append((a, dur))
            total += dur
            print(f"segment {i}: {dur:.1f}s, {len(frames)} frames")
        b.close()
    srv.shutdown()
    print(f"total {total:.1f}s")
    lst = FR / "frames.txt"
    lst.write_text("".join(f"file '{f}'\nduration {d:.3f}\n" for f, d in concat) + f"file '{concat[-1][0]}'\n")
    # audio: each narration padded to its segment duration
    parts = []
    for k, (a, d) in enumerate(audio):
        o = FR / f"a{k:02d}.wav"
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(a), "-af", f"apad=whole_dur={d:.3f}", "-ar", "44100", "-ac", "2", str(o)], check=True)
        parts.append(o)
    (FR / "audio.txt").write_text("".join(f"file '{p}'\n" for p in parts))
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", str(FR / "audio.txt"), str(FR / "audio.wav")], check=True)
    OUT.mkdir(exist_ok=True)
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", str(lst), "-i", str(FR / "audio.wav"),
                    "-vf", "fps=30,scale=1920:1080,format=yuv420p", "-c:v", "libx264", "-preset", "medium", "-crf", "20",
                    "-c:a", "aac", "-b:a", "160k", "-shortest", "-movflags", "+faststart", str(OUT / "demo.mp4")], check=True)
    print("video ->", OUT / "demo.mp4")


if __name__ == "__main__":
    {"shots": shots, "video": video}[sys.argv[1] if len(sys.argv) > 1 else "shots"]()
