"""Check the authenticated production fixture while holding the next RSC response."""
import json
import time
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

state = json.loads(Path("test-results/speed/local.json").read_text())
url = state["url"]
assert urlparse(url).hostname == "127.0.0.1"
with sync_playwright() as pw:
    browser = pw.chromium.launch(channel="chrome", args=[
        "--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"])
    try:
        for role, start, target in [
            ("owner", "/dashboard", "/students"), ("teacher", "/portal", "/attendance"),
            ("student", "/home", "/learn/attendance"), ("parent", "/parent/fees", "/home")
        ]:
            ctx = browser.new_context(service_workers="block", reduced_motion="reduce")
            ctx.add_cookies([dict(name="gc_session", value=state["tokens"][role], url=url)])
            page = ctx.new_page()
            page.set_default_timeout(15000)
            intercepted = []
            painted = []
            gate = False
            def route_request(route):
                if not route.request.url.startswith(url+"/"):
                    route.abort()
                elif gate and urlparse(route.request.url).path == target:
                    intercepted.append(route.request.url)
                    time.sleep(1.5)
                    route.continue_()
                else:
                    route.continue_()
            page.route("**/*", route_request)
            assert page.goto(url+start, wait_until="networkidle").ok
            if role in ("owner", "teacher"):
                section, card = ("more-charts", "trend-attendance") if role == "owner" else ("teacher-batches-section", "teacher-batches")
                assert page.get_by_test_id(card).count() == 0
                page.get_by_test_id(section).locator("summary").click()
                expect(page.get_by_test_id(card)).to_be_visible(timeout=12000)
                print(role, "loaded", card, flush=True)
            # Locators wait for document navigation before resolving, which misses
            # the outgoing frame on links between the Pages and App routers.
            page.on("console", lambda msg: painted.append(msg.text) if msg.text == "loading frame" else None)
            page.evaluate("""() => {
              const observer = new MutationObserver(() => {
                const el = document.querySelector('[data-testid=page-skeleton]');
                if (!el) return;
                observer.disconnect();
                requestAnimationFrame(() => requestAnimationFrame(() => {
                  if (el.getBoundingClientRect().height > 0) console.log('loading frame');
                }));
              });
              observer.observe(document.body, {childList: true, subtree: true});
            }""")
            gate = True
            page.locator(f'a[href="{target}"]:visible').first.click(no_wait_after=True)
            loading = page.get_by_test_id("page-skeleton")
            page.wait_for_url(url+target)
            gate = False
            assert intercepted and painted, (role, target, len(intercepted), len(painted))
            expect(loading).to_be_hidden(timeout=12000)
            assert "Application error" not in page.locator("body").inner_text()
            print(role, start, "to", target, "passed", flush=True)
            ctx.close()
    finally:
        browser.close()
