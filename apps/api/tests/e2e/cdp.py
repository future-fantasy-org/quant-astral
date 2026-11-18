"""Minimal Chrome DevTools Protocol driver (system Chrome + websockets)."""
from __future__ import annotations

import base64
import json
import subprocess
import time
from pathlib import Path

import httpx
import websockets


class Chrome:
    def __init__(self, port: int = 9333, headless: bool = True, width: int = 1440, height: int = 900):
        self.port = port
        self.proc = subprocess.Popen([
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            f"--headless=new", f"--remote-debugging-port={port}",
            "--remote-allow-origins=*",
            f"--window-size={width},{height}", "--no-first-run", "--no-default-browser-check",
            "--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage",
            "--user-data-dir=/tmp/qa-e2e-chrome", "about:blank",
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        # wait for devtools endpoint, then create a dedicated page target
        for _ in range(60):
            try:
                httpx.get(f"http://127.0.0.1:{port}/json/version", timeout=2.0)
                break
            except Exception:
                pass
            time.sleep(0.5)
        else:
            raise RuntimeError("chrome devtools not reachable")
        try:
            r = httpx.put(f"http://127.0.0.1:{port}/json/new?about:blank", timeout=5.0)
            self.ws_url = r.json()["webSocketDebuggerUrl"]
        except Exception:
            r = httpx.get(f"http://127.0.0.1:{port}/json/list", timeout=5.0)
            pages = [t for t in r.json() if t["type"] == "page"]
            self.ws_url = pages[0]["webSocketDebuggerUrl"]
        self._id = 0
        self.ws = None

    async def connect(self):
        import asyncio
        self.ws = await websockets.connect(self.ws_url, max_size=64 * 1024 * 1024)
        await self.send("Page.enable")
        await self.send("Runtime.enable")
        # helpers survive navigation: injected into every new document
        await self.send("Page.addScriptToEvaluateOnNewDocument", {"source": HELPERS})
        await self.evaluate(HELPERS)  # also for the current document
        return self

    async def send(self, method: str, params: dict | None = None) -> dict:
        self._id += 1
        mid = self._id
        await self.ws.send(json.dumps({"id": mid, "method": method, "params": params or {}}))
        while True:
            msg = json.loads(await self.ws.recv())
            if msg.get("id") == mid:
                if "error" in msg:
                    raise RuntimeError(f"{method}: {msg['error']}")
                return msg.get("result", {})

    async def goto(self, url: str, wait_ms: int = 1200):
        await self.send("Page.navigate", {"url": url})
        await asyncio_sleep(wait_ms)

    async def evaluate(self, expression: str, await_promise: bool = True):
        expr = expression.strip().rstrip(";").strip() or "undefined"
        if await_promise:
            wrapped = f"(async () => {{ try {{ return ({expr}); }} catch (e) {{ return String(e); }} }})()"
        else:
            wrapped = f"(function(){{ try {{ return ({expr}); }} catch (e) {{ return String(e); }} }})()"
        r = await self.send("Runtime.evaluate", {
            "expression": wrapped, "awaitPromise": True, "returnByValue": True,
            "userGesture": True,
        })
        if r.get("exceptionDetails"):
            detail = r["exceptionDetails"]
            raise RuntimeError(f"eval error: {json.dumps(detail, ensure_ascii=False)[:400]}")
        return r.get("result", {}).get("value")

    async def screenshot(self, path: str):
        r = await self.send("Page.captureScreenshot", {"format": "png"})
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        Path(path).write_bytes(base64.b64decode(r["data"]))
        return path

    def stop(self):
        try:
            self.proc.terminate()
        except Exception:
            pass


async def asyncio_sleep(ms: float):
    import asyncio
    await asyncio.sleep(ms / 1000)


# ------- page-side helpers injected as JS -------

HELPERS = r"""
window.__qa = {
  sleep: (ms) => new Promise(r => setTimeout(r, ms)),
  q: (sel, root=document) => root.querySelector(sel),
  qa: (sel, root=document) => [...root.querySelectorAll(sel)],
  text: (sel) => { const el = document.querySelector(sel); return el ? el.textContent.trim() : null; },
  bodyText: () => document.body.innerText,
  async waitFor(sel, timeout=15000, interval=300) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const el = document.querySelector(sel);
      if (el) return true;
      await this.sleep(interval);
    }
    return false;
  },
  async waitForText(text, timeout=15000, interval=400) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      if (document.body.innerText.includes(text)) return true;
      await this.sleep(interval);
    }
    return false;
  },
  async waitForGone(sel, timeout=15000, interval=400) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      if (!document.querySelector(sel)) return true;
      await this.sleep(interval);
    }
    return false;
  },
  click(selOrEl) {
    const el = typeof selOrEl === 'string' ? document.querySelector(selOrEl) : selOrEl;
    if (!el) throw new Error('click: not found ' + selOrEl);
    el.scrollIntoView({block:'center'});
    el.dispatchEvent(new MouseEvent('mousedown', {bubbles:true}));
    el.dispatchEvent(new MouseEvent('mouseup', {bubbles:true}));
    el.click();
    return true;
  },
  clickText(selector, text) {
    const els = [...document.querySelectorAll(selector)];
    const el = els.find(e => e.textContent.trim().includes(text));
    if (!el) throw new Error(`clickText: "${text}" in ${selector} not found`);
    return this.click(el);
  },
  setInput(sel, value) {
    const el = document.querySelector(sel);
    if (!el) throw new Error('setInput: not found ' + sel);
    const setter = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value').set;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', {bubbles:true}));
    el.dispatchEvent(new Event('change', {bubbles:true}));
    return true;
  },
  typeInto(sel, text) { return this.setInput(sel, text); },
  pressEnter(sel) {
    const el = document.querySelector(sel);
    el.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', code:'Enter', keyCode:13, bubbles:true}));
    return true;
  },
  canvasCount: () => document.querySelectorAll('canvas').length,
  url: () => location.href,
};
"""
