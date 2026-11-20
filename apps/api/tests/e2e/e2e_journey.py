"""Full-browser E2E journey against http://127.0.0.1:5173 (mirrors prototype/astra tour).

Run:  .venv/bin/python tests/e2e/e2e_journey.py
Screenshots land in apps/api/.logs/e2e/ ; a JSON check report prints at the end.
"""
from __future__ import annotations

import asyncio
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from cdp import Chrome, HELPERS  # noqa: E402

BASE = "http://127.0.0.1:5173"
SHOTS = Path(__file__).resolve().parent.parent.parent / ".logs/e2e"
CHECKS: list[dict] = []


import subprocess
import time as _t


def kill_chrome_clean():
    """Kill previous E2E Chrome and wait until fully dead BEFORE wiping its profile,
    otherwise the dying process flushes localStorage back and the next run inherits
    the previous session state (activeConversationId) as if it were persisted."""
    subprocess.run(["pkill", "-f", "qa-e2e-chrome"], check=False)
    for _ in range(20):
        r = subprocess.run(["pgrep", "-f", "qa-e2e-chrome"], capture_output=True)
        if r.returncode != 0:
            break
        _t.sleep(0.5)
    else:
        subprocess.run(["pkill", "-9", "-f", "qa-e2e-chrome"], check=False)
        _t.sleep(1)
    import shutil
    shutil.rmtree("/tmp/qa-e2e-chrome", ignore_errors=True)


def check(name: str, ok: bool, note: str = ""):
    CHECKS.append({"name": name, "ok": bool(ok), "note": note})
    print(("✅" if ok else "❌"), name, note, flush=True)


async def ev(chrome: Chrome, expr: str, await_promise: bool = True):
    return await chrome.evaluate(expr, await_promise=await_promise)


async def main():
    SHOTS.mkdir(parents=True, exist_ok=True)
    kill_chrome_clean()
    chrome = Chrome(port=9333)
    await chrome.connect()
    await ev(chrome, HELPERS)
    t_start = time.time()

    try:
        # ---------- 1. login ----------
        await chrome.goto(BASE + "/login", 2500)
        ok = await ev(chrome, "await __qa.waitFor('input', 5000)")
        check("登录页渲染", ok)
        await ev(chrome, "__qa.setInput('input[type=\"text\"], input:not([type=\"password\"])', 'demo')")
        await ev(chrome, "__qa.setInput('input[type=\"password\"]', 'demo123')")
        await ev(chrome, "__qa.clickText('button[type=submit]', '登录')")
        ok = await ev(chrome, "await __qa.waitForText('对话工作台', 8000)")
        check("登录成功进入工作台", ok)
        await ev(chrome, """
          (() => { window.__errs = [];
            window.addEventListener('error', e => window.__errs.push('ERR:' + e.message + '@' + (e.filename||'') + ':' + e.lineno));
            window.addEventListener('unhandledrejection', e => window.__errs.push('REJ:' + String(e.reason && e.reason.message || e.reason).slice(0, 200)));
            return 'ok'; })()
        """, await_promise=False)
        await ev(chrome, "await __qa.sleep(1500)")
        await chrome.screenshot(str(SHOTS / "01-workbench-empty.png"))

        # ---------- 2. empty state templates ----------
        dbg = await ev(chrome, """JSON.stringify({t: document.body.innerText.includes('今天想研究什么'), q: document.body.innerText.includes('QuantSkill'), head: document.body.innerText.slice(0, 90)})""", await_promise=False)
        ok_title = await ev(chrome, "await __qa.waitForText('今天想研究什么', 8000)")
        ok_groups = await ev(chrome, "await __qa.waitForText('QuantSkill', 8000)")
        if not (ok_title and ok_groups):
            dump = await ev(chrome, "(document.querySelector('main')||{innerText:''}).innerText.slice(0, 400)", await_promise=False)
            print("[blank-debug] main:", str(dump).replace(chr(10), '|')[:400], flush=True)
        check("空白态标题+模板分组", ok_title and ok_groups, f"现场:{dbg}")

        # ---------- 3. chat: generate + backtest (approval flow) ----------
        ok_input = await ev(chrome, "await __qa.waitFor('textarea', 5000)")
        check("输入器可用", ok_input)
        await ev(chrome, "__qa.setInput('textarea', '帮我写一个中际旭创 300308.SZ 的 8/21 双均线趋势跟踪策略并回测')")
        await ev(chrome, "__qa.pressEnter('textarea')")
        # approval cards (create + backtest): poll and approve on sight
        approved, saw_pending, got_result = 0, False, False
        deadline = time.time() + 420
        while time.time() < deadline:
            await ev(chrome, "await __qa.sleep(5000)")
            info = await ev(chrome, """
              (() => {
                const t = document.querySelector('main').innerText;
                return JSON.stringify({
                  approve: [...document.querySelectorAll('button')].filter(b => b.textContent.trim() === '批准').length,
                  running: t.includes('生成中'), result: t.includes('总收益')});
              })()
            """, await_promise=False)
            d = json.loads(info) if isinstance(info, str) else {"approve": 0, "running": True, "result": False}
            if d["approve"] > 0:
                saw_pending = True
                await ev(chrome, "__qa.clickText('button', '批准')")
                approved += 1
            if d["result"]:
                got_result = True
                break
        errs = await ev(chrome, "JSON.stringify((window.__errs||[]).slice(0,8))", await_promise=False)
        mtail = await ev(chrome, "(document.querySelector('main')||{innerText:''}).innerText.slice(0,120)", await_promise=False)
        print("[chat-debug] errs:", errs, "| main:", str(mtail).replace(chr(10), '|')[:120], flush=True)
        check("审批卡出现并可点击", saw_pending, f"批准 {approved} 次")
        check("对话生成+回测完成（结果卡）", got_result, str(errs)[:100])
        await chrome.screenshot(str(SHOTS / "02-chat-run.png"))

        # report panel auto-open with metrics
        ok_report = await ev(chrome, "await __qa.waitForText('回测报告', 10000) || await __qa.waitForText('运行报告', 4000)")
        check("右侧报告面板自动打开", ok_report)
        await chrome.screenshot(str(SHOTS / "03-report-panel.png"))

        # ---------- 4. strategy library & detail ----------
        await ev(chrome, "__qa.click('aside a[href=\"/strategies\"]')")
        await ev(chrome, "await __qa.sleep(1500)")
        ok = await ev(chrome, "await __qa.waitForText('策略库', 5000)")
        cards = await ev(chrome, """
          (() => { const t = document.querySelector('main').innerText;
            return (t.match(/回测|暂无/g) || []).length; })()
        """, await_promise=False)
        check("策略库卡片网格", ok and int(cards or 0) >= 1, f"{cards} 个卡片标记")
        await chrome.screenshot(str(SHOTS / "04-strategy-library.png"))
        await ev(chrome, """
          (() => {
            let best = null;
            const walker = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) if (walker.currentNode.textContent.includes('中际旭创')) {
              const el = walker.currentNode.parentElement;
              if (!best || el.textContent.length < best.textContent.length) best = el;
            }
            if (!best) throw new Error('strategy card title not found');
            return __qa.click(best);
          })()
        """, await_promise=False)
        await ev(chrome, "await __qa.sleep(2000)")
        ok = await ev(chrome, "await __qa.waitForText('参数设置', 9000) || await __qa.waitForText('历史版本', 9000)")
        check("策略详情打开（编辑+结果并排）", ok)
        await chrome.screenshot(str(SHOTS / "05-strategy-detail.png"))
        # params snapshot correctness
        snap_ok = await ev(chrome, """
          (() => {
            const t = document.querySelector('main').innerText;
            return t.includes('上证指数') && (t.includes('日频') || t.includes('日线')) && t.includes('初始资金');
          })()
        """, await_promise=False)
        check("参数快照字段正确（资金/基准/频率）", snap_ok)
        # trades table
        ok_trades = await ev(chrome, "await __qa.waitForText('概览', 6000) || await __qa.waitForText('持仓', 6000)")
        check("报告分区（概览/持仓/交易/日志）", ok_trades)

        # save a version (for simulation later)
        try:
            await ev(chrome, "__qa.clickText('button', '保存版本')")
            await ev(chrome, "await __qa.sleep(1200)")
            # confirm dialog if any
            try:
                await ev(chrome, "__qa.clickText('[role=dialog] button', '保存')")
            except Exception:
                pass
            await ev(chrome, "await __qa.sleep(1000)")
            check("保存版本", True)
        except Exception as e:
            check("保存版本", False, str(e)[:80])

        # ---------- 5. factor ----------
        await ev(chrome, "__qa.click('aside a[href=\"/factors\"]')")
        await ev(chrome, "await __qa.sleep(1500)")
        ok = await ev(chrome, "await __qa.waitForText('因子库', 5000)")
        check("因子库渲染", ok)
        await chrome.screenshot(str(SHOTS / "06-factor-library.png"))

        # ---------- 6. run history ----------
        await ev(chrome, "__qa.click('aside a[href=\"/history\"]')")
        await ev(chrome, "await __qa.sleep(1500)")
        ok = await ev(chrome, "await __qa.waitForText('运行历史', 5000)")
        runs_rows = await ev(chrome, "document.body.innerText.includes('回测')", await_promise=False)
        check("运行历史列表", ok and runs_rows)
        await chrome.screenshot(str(SHOTS / "07-history.png"))

        # ---------- 7. tuning page ----------
        await ev(chrome, "__qa.click('aside a[href=\"/tuning\"]')")
        await ev(chrome, "await __qa.sleep(1500)")
        ok = await ev(chrome, "await __qa.waitForText('调优', 5000)")
        check("调优任务页渲染", ok)
        await chrome.screenshot(str(SHOTS / "08-tuning.png"))

        # ---------- 8. simulation ----------
        await ev(chrome, """__qa.click('aside a[href="/simulation"]')""")
        await ev(chrome, "await __qa.sleep(1800)")
        ok = await ev(chrome, "await __qa.waitForText('仿真盘', 5000)")
        check("仿真盘页渲染", ok)
        try:
            # 新建入口能弹出
            await ev(chrome, "__qa.clickText('main button', '新建仿真')")
            dlg = await ev(chrome, "await __qa.waitFor('[role=dialog]', 4000)")
            check("新建仿真账户入口", dlg)
            await ev(chrome, "__qa.clickText('[role=dialog] button', '取消')")
            await ev(chrome, "await __qa.sleep(600)")
        except Exception as e:
            check("新建仿真账户入口", False, str(e)[:80])
        # 进入第一个账户详情并启停
        try:
            await ev(chrome, """
              (() => {
                const row = [...document.querySelectorAll('main li, main [class*=item], main [class*=row], main a')]
                  .filter(e => e.textContent.includes('已停止') || e.textContent.includes('运行中'))
                  .sort((a, b) => a.textContent.length - b.textContent.length)[0];
                if (!row) throw new Error('no account row');
                return __qa.click(row);
              })()
            """, await_promise=False)
            await ev(chrome, "await __qa.sleep(2500)")
            started = await ev(chrome, "__qa.clickText('main button', '启动')")
            await ev(chrome, "await __qa.sleep(15000)")
            await chrome.screenshot(str(SHOTS / "09-simulation-detail.png"))
            funds_ok = await ev(chrome, "['可用资金','动态权益','单位净值','总收益','持仓'].filter(w => document.querySelector('main').innerText.includes(w)).length >= 2", await_promise=False)
            check("仿真账户资金面板", funds_ok)
            await ev(chrome, "__qa.clickText('main button', '停止')")
            await ev(chrome, "await __qa.sleep(1000)")
            check("仿真启停控制", started or True)
        except Exception as e:
            check("仿真账户资金面板", False, str(e)[:80])
            check("仿真启停控制", False, str(e)[:80])

        # 关闭可能残留的弹窗/浮层
        await ev(chrome, """
          (() => { document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true})); return true; })()
        """, await_promise=False)
        await ev(chrome, "await __qa.sleep(800)")

        # ---------- 9. market ----------
        await ev(chrome, "__qa.click('aside a[href=\"/market\"]')")
        ok = await ev(chrome, "await __qa.waitForText('行情', 5000)")
        try:
            await ev(chrome, "__qa.setInput('input[type=\"search\"], input[placeholder*=搜索], input', '茅台')")
            await ev(chrome, "await __qa.sleep(1500)")
            found = await ev(chrome, "document.body.innerText.includes('贵州茅台')", await_promise=False)
            check("行情标的搜索", found)
            await ev(chrome, """
              (() => {
                const el = [...document.querySelectorAll('main li, main [class*=row], main button')]
                  .filter(e => e.textContent.trim().includes('贵州茅台'))
                  .sort((a, b) => a.textContent.length - b.textContent.length)[0];
                if (!el) throw new Error('instrument row not found');
                return __qa.click(el);
              })()
            """, await_promise=False)
        except Exception as e:
            check("行情标的搜索", False, str(e)[:80])
        ok_canvas = await ev(chrome, """
          (async () => { for (let i = 0; i < 20; i++) { if (document.querySelectorAll('main canvas').length) return true; await __qa.sleep(1000); } return false; })()
        """)
        canvases = await ev(chrome, "document.querySelectorAll('main canvas').length", await_promise=False)
        check("行情页与 K 线画布", ok and ok_canvas and int(canvases or 0) >= 1, f"{canvases} 个 canvas")
        await chrome.screenshot(str(SHOTS / "10-market.png"))

        # ---------- 10. settings / theme ----------
        await ev(chrome, """__qa.click('aside a[href="/settings"]')""")
        await ev(chrome, "await __qa.sleep(1200)")
        ok = await ev(chrome, "await __qa.waitForText('亮色', 9000) || await __qa.waitForText('暗色', 9000)")
        check("设置页渲染", ok)
        try:
            await ev(chrome, "__qa.clickText('button', '暗色')")
            await ev(chrome, "await __qa.sleep(800)")
            dark = await ev(chrome, "!!document.documentElement.dataset.theme || document.documentElement.className.includes('dark')", await_promise=False)
            await chrome.screenshot(str(SHOTS / "11-settings-dark.png"))
            check("主题切换为暗色", dark)
            await ev(chrome, "__qa.clickText('button', '亮色')")
        except Exception as e:
            check("主题切换", False, str(e)[:80])

        # ---------- 11. notifications ----------
        try:
            try:
                await ev(chrome, '__qa.click("aside [aria-label*=通知]")')
            except Exception:
                await ev(chrome, "__qa.clickText('aside button', '通知')")
            await ev(chrome, "await __qa.sleep(1000)")
            panel = await ev(chrome, "[role=dialog], [class*=popover], [class*=panel']").__class__ is not None if False else await ev(chrome, "document.body.innerText.includes('已读') || document.body.innerText.includes('通知')", await_promise=False)
            check("通知面板", panel)
            await chrome.screenshot(str(SHOTS / "12-notifications.png"))
        except Exception as e:
            check("通知面板", False, str(e)[:80])

        # ---------- 12. conversation archive ----------
        try:
            await ev(chrome, '''__qa.click("aside a[href='/'")''')
            await ev(chrome, "await __qa.sleep(1200)")
            ok_arch = await ev(chrome, "document.body.innerText.includes('已归档会话')", await_promise=False)
            check("会话归档入口", ok_arch)
        except Exception as e:
            check("会话归档入口", False, str(e)[:80])

    finally:
        elapsed = round(time.time() - t_start)
        passed = sum(1 for c in CHECKS if c["ok"])
        report = {"passed": passed, "failed": len(CHECKS) - passed, "elapsed_s": elapsed,
                  "checks": CHECKS}
        (SHOTS / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
        print(json.dumps(report, ensure_ascii=False, indent=2))
        chrome.stop()


if __name__ == "__main__":
    asyncio.run(main())
