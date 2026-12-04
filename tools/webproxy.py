"""Playwright helper: serve site/ locally and route external fetches (fonts, token
logos, GeckoTerminal public API, Solana RPC) through Python's HTTP stack, for
sandboxes where headless Chromium has no direct internet access."""
import functools, http.server, socketserver, threading, urllib.request

UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"
_cache = {}


def serve(directory, port):
    class Q(http.server.SimpleHTTPRequestHandler):
        extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".mjs": "text/javascript"}
        def log_message(self, *a):
            pass
    socketserver.TCPServer.allow_reuse_address = True
    s = socketserver.TCPServer(("127.0.0.1", port), functools.partial(Q, directory=directory))
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return s


def _handler(route):
    req = route.request
    try:
        if req.method == "OPTIONS":
            return route.fulfill(status=204, headers={"access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,POST,OPTIONS"})
        key = (req.method, req.url, req.post_data)
        if key not in _cache or req.method == "POST":
            data = req.post_data.encode() if req.post_data else None
            hdr = {"user-agent": "scout-dashboard-demo" if "solana.com" in req.url else UA, "accept": req.headers.get("accept", "*/*")}
            for h in ("x-cg-pro-api-key", "x-cg-demo-api-key"):
                if req.headers.get(h):
                    hdr[h] = req.headers[h]
            if data:
                hdr["content-type"] = "application/json"
            r = urllib.request.urlopen(urllib.request.Request(req.url, data=data, headers=hdr, method=req.method), timeout=40)
            _cache[key] = (r.status, r.read(), r.headers.get("content-type", "application/octet-stream"))
        st, body, ct = _cache[key]
        route.fulfill(status=st, body=body, headers={"content-type": ct, "access-control-allow-origin": "*"})
    except urllib.error.HTTPError as e:
        route.fulfill(status=e.code, body=e.read(), headers={"access-control-allow-origin": "*"})
    except Exception:
        route.abort()


def install(page):
    for pat in ["https://fonts.googleapis.com/**", "https://fonts.gstatic.com/**", "https://assets.geckoterminal.com/**",
                "https://coin-images.coingecko.com/**", "https://api.geckoterminal.com/**", "https://pro-api.coingecko.com/**", "https://api.coingecko.com/**", "https://api.mainnet-beta.solana.com/**"]:
        page.route(pat, _handler)
