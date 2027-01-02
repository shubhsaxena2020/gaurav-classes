"""python scripts/speed/screens.py OUTPUT PAGE-KEY [...] with the local fixture running."""
import json
import sys
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

state = json.loads(Path("test-results/speed/local.json").read_text())
url = state["url"]
assert urlparse(url).hostname == "127.0.0.1"
out = Path(sys.argv[1])
out.mkdir(exist_ok=True, parents=True)
routes = {r["key"]: r for r in state["routes"]}

with sync_playwright() as pw:
    browser = pw.chromium.launch(channel="chrome", args=[
        "--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"])
    try:
        for key in sys.argv[2:]:
            route = routes[key]
            context = browser.new_context(service_workers="block", reduced_motion="reduce", timezone_id="Asia/Kolkata")
            context.add_cookies([dict(name="gc_session", value=state["tokens"][route["role"]], url=url)])
            page = context.new_page()
            page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(url+"/") else r.abort())
            page.set_default_timeout(15000)
            page.set_viewport_size({"width":1280, "height":800})
            target = url+route["path"]
            res = page.goto(target, wait_until="networkidle")
            assert res.ok and page.url == target, page.url
            page.evaluate("document.fonts.ready")
            for width, height in [(1280,800),(390,844)]:
                page.set_viewport_size({"width":width, "height":height})
                page.wait_for_timeout(700)
                text = page.locator("body").inner_text()
                assert "Application error" not in text and len(text)>80, text[:200]
                name = out / f"{key}-{width}"
                name.with_suffix(".txt").write_text(text,encoding="utf-8")
                page.screenshot(path=str(name.with_suffix(".png")), animations="disabled")
                print(name, flush=True)
            context.close()
    finally:
        browser.close()
