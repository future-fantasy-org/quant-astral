"""Multi-viewport Mobile / Tablet / Desktop E2E verification for QuantAstral.

Run:  .venv/bin/python apps/api/tests/e2e/e2e_mobile.py
Screenshots land in apps/api/.logs/e2e-mobile/ ; a JSON report prints at the end.
"""
from __future__ import annotations

import asyncio
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from cdp import Chrome, HELPERS  # noqa: E402

BASE = "http://127.0.0.1:5173"
SHOTS = Path(__file__).resolve().parent.parent.parent / ".logs/e2e-mobile"
CHECKS: list[dict] = []


def kill_chrome_clean():
    subprocess.run(["pkill", "-f", "qa-e2e-chrome"], check=False)
    for _ in range(20):
        r = subprocess.run(["pgrep", "-f", "qa-e2e-chrome"], capture_output=True)
        if r.returncode != 0:
            break
        time.sleep(0.4)
    else:
        subprocess.run(["pkill", "-9", "-f", "qa-e2e-chrome"], check=False)
        time.sleep(0.8)
    shutil.rmtree("/tmp/qa-e2e-chrome", ignore_errors=True)


def check(name: str, ok: bool, note: str = ""):
    CHECKS.append({"name": name, "ok": bool(ok), "note": note})
    print(("✅" if ok else "❌"), name, note, flush=True)


async def ev(chrome: Chrome, expr: str, await_promise: bool = True):
    return await chrome.evaluate(expr, await_promise=await_promise)


async def set_viewport(chrome: Chrome, width: int, height: int, mobile: bool = True, scale: float = 2.0):
    await chrome.send(
        "Emulation.setDeviceMetricsOverride",
        {
            "width": width,
            "height": height,
            "deviceScaleFactor": scale,
            "mobile": mobile,
            "screenWidth": width,
            "screenHeight": height,
        },
    )
    await ev(chrome, "await __qa.sleep(350)")


async def assert_no_overflow(chrome: Chrome, label: str):
    res = await ev(
        chrome,
        """
        (() => {
          const sw = document.documentElement.scrollWidth;
          const iw = window.innerWidth;
          return JSON.stringify({ sw, iw, ok: sw <= iw + 1 });
        })()
        """,
        await_promise=False,
    )
    data = json.loads(res) if isinstance(res, str) else {"sw": 9999, "iw": 0, "ok": False}
    check(f"{label} 无横向溢出", data["ok"], f"scrollWidth={data['sw']} innerWidth={data['iw']}")


async def install_err_hook(chrome: Chrome):
    await ev(
        chrome,
        """
        (() => {
          if (!window.__errs) window.__errs = [];
          if (!window.__errHooked) {
            window.__errHooked = true;
            window.addEventListener('error', e => window.__errs.push('ERR:' + e.message));
            window.addEventListener('unhandledrejection', e => window.__errs.push('REJ:' + String(e.reason && e.reason.message || e.reason).slice(0, 160)));
          }
          return 'ok';
        })()
        """,
        await_promise=False,
    )


async def spa_navigate(chrome: Chrome, path: str):
    await ev(
        chrome,
        f"""
        (() => {{
          window.history.pushState({{}}, '', {json.dumps(path)});
          window.dispatchEvent(new PopStateEvent('popstate'));
          return location.pathname;
        }})()
        """,
        await_promise=False,
    )
    await ev(chrome, "await __qa.sleep(1000)")


async def main():
    SHOTS.mkdir(parents=True, exist_ok=True)
    kill_chrome_clean()
    chrome = Chrome(port=9334, width=390, height=844)
    await chrome.connect()
    await ev(chrome, HELPERS)
    t_start = time.time()

    try:
        # ---------- 1. Mobile 375x667 Login ----------
        await set_viewport(chrome, 375, 667, mobile=True, scale=2)
        await chrome.goto(BASE + "/login", 1800)
        await install_err_hook(chrome)
        ok_login = await ev(chrome, "await __qa.waitFor('input', 5000)")
        check("375x667 登录页渲染", ok_login)
        await assert_no_overflow(chrome, "375x667 登录页")
        await chrome.screenshot(str(SHOTS / "00-mobile-login-375.png"))

        # Switch to 390x844 and login as demo (has seeded strategies, factors, history, tuning, simulation)
        await set_viewport(chrome, 390, 844, mobile=True, scale=3)
        await ev(chrome, "__qa.setInput('input[type=\"text\"], input:not([type=\"password\"])', 'demo')")
        await ev(chrome, "__qa.setInput('input[type=\"password\"]', 'demo123')")
        await ev(chrome, "__qa.clickText('button[type=submit]', '进入工作台')")
        ok_wb = await ev(chrome, "await __qa.waitForText('对话工作台', 8000)")
        check("390x844 演示用户登录进入工作台", ok_wb)
        await ev(chrome, "await __qa.sleep(1200)")
        await install_err_hook(chrome)
        await assert_no_overflow(chrome, "390x844 对话工作台")
        await chrome.screenshot(str(SHOTS / "01-mobile-workbench.png"))

        # ---------- 2. Mobile Nav Drawer & Route Navigation ----------
        has_menu_btn = await ev(chrome, "!!document.querySelector('button[aria-label=\"打开导航菜单\"]')", await_promise=False)
        check("390x844 移动端顶部汉堡菜单可见", has_menu_btn)
        await ev(chrome, "__qa.click('button[aria-label=\"打开导航菜单\"]')")
        await ev(chrome, "await __qa.sleep(500)")
        drawer_ok = await ev(
            chrome,
            """
            (() => {
              const d = document.querySelector('[role="dialog"]');
              if (!d) return false;
              const t = d.innerText;
              return t.includes('会话列表') && t.includes('策略库') && t.includes('星图行情');
            })()
            """,
            await_promise=False,
        )
        check("390x844 左侧导航抽屉展开且含会话与模块", drawer_ok)
        await chrome.screenshot(str(SHOTS / "02-mobile-nav-drawer.png"))

        # Click 策略库 inside drawer -> auto close
        await ev(chrome, "__qa.clickText('[role=\"dialog\"] button', '策略库')")
        await ev(chrome, "await __qa.sleep(1200)")
        drawer_closed = await ev(chrome, "!document.querySelector('[role=\"dialog\"]')", await_promise=False)
        main_w = await ev(chrome, "Math.round(document.querySelector('main').getBoundingClientRect().width)", await_promise=False)
        check("点击模块后抽屉自动收起且主内容占满宽度", drawer_closed and int(main_w or 0) >= 370, f"mainWidth={main_w}")
        await assert_no_overflow(chrome, "390x844 策略库")
        await chrome.screenshot(str(SHOTS / "03-mobile-strategies.png"))

        # ---------- 3. Workbench Modals & Artifact Drawer ----------
        await spa_navigate(chrome, "/")
        await ev(chrome, "__qa.clickText('button', '转写')")
        await ev(chrome, "await __qa.sleep(400)")
        await assert_no_overflow(chrome, "390x844 策略转写弹窗")
        await ev(chrome, "__qa.click('button[aria-label=\"关闭\"]')")
        await ev(chrome, "await __qa.sleep(300)")

        await ev(chrome, "__qa.clickText('button', 'Skill')")
        await ev(chrome, "await __qa.sleep(400)")
        await assert_no_overflow(chrome, "390x844 QuantSkill 弹窗")
        await ev(chrome, "__qa.click('button[aria-label=\"关闭\"]')")
        await ev(chrome, "await __qa.sleep(300)")

        # If there is an existing conversation in drawer, test opening one & artifact if present
        await ev(chrome, "__qa.click('button[aria-label=\"打开导航菜单\"]')")
        await ev(chrome, "await __qa.sleep(400)")
        has_conv = await ev(chrome, "document.querySelectorAll('[role=\"dialog\"] .truncate').length > 0", await_promise=False)
        if has_conv:
            await ev(
                chrome,
                """
                (() => {
                  const items = [...document.querySelectorAll('[role="dialog"] div.cursor-pointer')];
                  if (items[0]) __qa.click(items[0]);
                })()
                """,
                await_promise=False,
            )
            await ev(chrome, "await __qa.sleep(1000)")
            await assert_no_overflow(chrome, "390x844 已有会话消息流")
            await chrome.screenshot(str(SHOTS / "03b-mobile-workbench-chat.png"))
            has_art_btn = await ev(
                chrome,
                "[...document.querySelectorAll('button')].some(b => b.textContent.includes('在右侧展开产物') || b.textContent.includes('展开产物'))",
                await_promise=False,
            )
            if has_art_btn:
                await ev(
                    chrome,
                    """
                    (() => {
                      const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('在右侧展开产物') || x.textContent.includes('展开产物'));
                      if (b) __qa.click(b);
                    })()
                    """,
                    await_promise=False,
                )
                await ev(chrome, "await __qa.sleep(900)")
                art_box = await ev(
                    chrome,
                    """
                    (() => {
                      const a = document.querySelector('main aside');
                      if (!a) return null;
                      const r = a.getBoundingClientRect();
                      return JSON.stringify({ w: Math.round(r.width), h: Math.round(r.height) });
                    })()
                    """,
                    await_promise=False,
                )
                ad = json.loads(art_box) if isinstance(art_box, str) else None
                check("390x844 工作台右侧产物抽屉全屏展开", bool(ad and ad["w"] >= 350 and ad["h"] >= 500), str(ad))
                await chrome.screenshot(str(SHOTS / "03c-mobile-artifact-drawer.png"))
                await ev(chrome, "__qa.clickText('button', '收起产物')")
                await ev(chrome, "await __qa.sleep(300)")
        else:
            await ev(chrome, "__qa.click('button[aria-label=\"关闭面板\"]')")

        # ---------- 4. Strategy Detail & Factor Detail Split-Pane Switcher ----------
        await spa_navigate(chrome, "/strategies")
        await ev(chrome, "await __qa.sleep(800)")
        clicked_strat = await ev(
            chrome,
            """
            (() => {
              const b = [...document.querySelectorAll('main button')].find(x => x.textContent.includes('详情'));
              if (!b) return false;
              __qa.click(b);
              return true;
            })()
            """,
            await_promise=False,
        )
        if clicked_strat:
            await ev(chrome, "await __qa.sleep(1500)")
            await assert_no_overflow(chrome, "390x844 策略详情编辑视图")
            ed_h = await ev(
                chrome,
                "Math.round(document.querySelector('main section:not(.hidden)').getBoundingClientRect().height)",
                await_promise=False,
            )
            check("390x844 策略详情参数与代码面板高度正常", int(ed_h or 0) > 300, f"height={ed_h}")
            await chrome.screenshot(str(SHOTS / "04-mobile-strategy-editor.png"))

            await ev(chrome, "__qa.clickText('main button', '回测报告')")
            await ev(chrome, "await __qa.sleep(900)")
            await assert_no_overflow(chrome, "390x844 策略详情报告视图")
            rep_box = await ev(
                chrome,
                """
                (() => {
                  const sec = document.querySelector('main section:not(.hidden)');
                  const c = sec ? sec.querySelector('canvas') : null;
                  return JSON.stringify({
                    secH: sec ? Math.round(sec.getBoundingClientRect().height) : 0,
                    canvasW: c ? Math.round(c.getBoundingClientRect().width) : null
                  });
                })()
                """,
                await_promise=False,
            )
            rb = json.loads(rep_box) if isinstance(rep_box, str) else {"secH": 0, "canvasW": None}
            ok_rep = rb["secH"] > 300 and (rb["canvasW"] is None or rb["canvasW"] > 260)
            check("390x844 策略详情回测报告面板非零高度且图表完整", ok_rep, str(rb))
            await chrome.screenshot(str(SHOTS / "05-mobile-strategy-results.png"))

        await spa_navigate(chrome, "/factors")
        await ev(chrome, "await __qa.sleep(1000)")
        await assert_no_overflow(chrome, "390x844 因子库")
        clicked_fac = await ev(
            chrome,
            """
            (() => {
              const card = [...document.querySelectorAll('main div.cursor-pointer')].find(el => el.textContent.includes('IC'));
              if (card) { __qa.click(card); return true; }
              const row = document.querySelector('main tbody tr');
              if (row) { __qa.click(row); return true; }
              return false;
            })()
            """,
            await_promise=False,
        )
        check("390x844 因子库存在可进入详情的因子资产", bool(clicked_fac))
        if clicked_fac:
            await ev(chrome, "await __qa.waitForText('分析参数设置', 6000)")
            await ev(chrome, "await __qa.sleep(600)")
            await assert_no_overflow(chrome, "390x844 因子详情编辑视图")
            await ev(chrome, "__qa.clickText('main button', '分析结果')")
            await ev(chrome, "await __qa.sleep(900)")
            await assert_no_overflow(chrome, "390x844 因子详情结果视图")
            f_h = await ev(
                chrome,
                "(() => { const s = document.querySelector('main section:not(.hidden)'); return s ? Math.round(s.getBoundingClientRect().height) : 0; })()",
                await_promise=False,
            )
            check("390x844 因子详情分析结果面板高度正常", int(f_h or 0) > 300, f"height={f_h}")
            await chrome.screenshot(str(SHOTS / "05b-mobile-factor-results.png"))

        # ---------- 5. History / Tuning / Simulation Master-Detail ----------
        for path, name, shot in [
            ("/history", "运行历史", "06-mobile-history.png"),
            ("/tuning", "调优任务", "07-mobile-tuning.png"),
            ("/simulation", "仿真盘", "08-mobile-simulation.png"),
        ]:
            await spa_navigate(chrome, path)
            await ev(chrome, "await __qa.sleep(1000)")
            await assert_no_overflow(chrome, f"390x844 {name}")
            sec_w = await ev(
                chrome,
                """
                (() => {
                  const s = document.querySelector('main section');
                  return s ? Math.round(s.getBoundingClientRect().width) : Math.round(document.querySelector('main').getBoundingClientRect().width);
                })()
                """,
                await_promise=False,
            )
            check(f"390x844 {name} 主工作区不被左侧栏挤压", int(sec_w or 0) >= 360, f"width={sec_w}")
            await chrome.screenshot(str(SHOTS / shot))

        # ---------- 6. Market Terminal & Mobile Instrument Drawer ----------
        await spa_navigate(chrome, "/market")
        ok_canvas = await ev(
            chrome,
            """
            (async () => {
              for (let i = 0; i < 50; i++) {
                if (document.querySelectorAll('main canvas').length) return true;
                await __qa.sleep(500);
              }
              return false;
            })()
            """,
        )
        await ev(chrome, "await __qa.sleep(800)")
        await assert_no_overflow(chrome, "390x844 星图行情")
        mkt_box = await ev(
            chrome,
            """
            (() => {
              const c = document.querySelector('main canvas');
              if (!c) return null;
              const r = c.getBoundingClientRect();
              return JSON.stringify({ top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) });
            })()
            """,
            await_promise=False,
        )
        mb = json.loads(mkt_box) if isinstance(mkt_box, str) else None
        check("390x844 星图行情首屏直接展示 K 线图", bool(ok_canvas and mb and mb["top"] < 720 and mb["w"] > 300), str(mb))
        await chrome.screenshot(str(SHOTS / "09-mobile-market.png"))

        await ev(chrome, "__qa.clickText('main button', '切换标的')")
        await ev(chrome, "await __qa.sleep(600)")
        await ev(chrome, "__qa.setInput('[role=\"dialog\"] input', '茅台')")
        found_maotai = await ev(
            chrome,
            """
            (async () => {
              for (let i = 0; i < 30; i++) {
                const dlg = document.querySelector('[role="dialog"]');
                if (dlg && dlg.innerText.includes('贵州茅台')) return true;
                await __qa.sleep(400);
              }
              return false;
            })()
            """,
        )
        await chrome.screenshot(str(SHOTS / "10-mobile-market-drawer.png"))
        picked = False
        if found_maotai:
            picked = await ev(
                chrome,
                """
                (() => {
                  const row = [...document.querySelectorAll('[role="dialog"] div.cursor-pointer')].find(e => e.textContent.includes('贵州茅台'));
                  if (!row) return false;
                  __qa.click(row);
                  return true;
                })()
                """,
                await_promise=False,
            )
            await ev(chrome, "await __qa.sleep(1500)")
        drawer_gone = await ev(chrome, "!document.querySelector('[role=\"dialog\"]')", await_promise=False)
        has_maotai = await ev(chrome, "document.querySelector('main').innerText.includes('贵州茅台')", await_promise=False)
        check("390x844 行情标的抽屉搜索选股并自动收起", bool(found_maotai and picked and drawer_gone and has_maotai))

        # ---------- 7. Desktop 1440x900 & Tablet 768x1024 Regression (as demo with seeded data) ----------
        await set_viewport(chrome, 768, 1024, mobile=True, scale=2)
        await spa_navigate(chrome, "/market")
        await ev(
            chrome,
            """
            (async () => {
              for (let i = 0; i < 30; i++) {
                if (document.querySelectorAll('main canvas').length) return true;
                await __qa.sleep(400);
              }
              return false;
            })()
            """,
        )
        await ev(chrome, "await __qa.sleep(500)")
        nav_vis_768 = await ev(chrome, "getComputedStyle(document.querySelector('nav[aria-label=\"主导航\"]')).display !== 'none'", await_promise=False)
        check("768x1024 平板保留左侧桌面导航", nav_vis_768)
        tab_canvas_w = await ev(
            chrome,
            "(() => { const c = document.querySelector('main canvas'); return c ? Math.round(c.getBoundingClientRect().width) : 0; })()",
            await_promise=False,
        )
        check("768x1024 平板星图行情 K 线不被挤压", int(tab_canvas_w or 0) > 420, f"canvasW={tab_canvas_w}")
        await assert_no_overflow(chrome, "768x1024 星图行情")
        await chrome.screenshot(str(SHOTS / "14-tablet-market.png"))

        await set_viewport(chrome, 1440, 900, mobile=False, scale=2)
        await spa_navigate(chrome, "/market")
        await ev(
            chrome,
            """
            (async () => {
              for (let i = 0; i < 30; i++) {
                if (document.querySelectorAll('main canvas').length) return true;
                await __qa.sleep(400);
              }
              return false;
            })()
            """,
        )
        await ev(chrome, "await __qa.sleep(400)")
        desk_mkt = await ev(
            chrome,
            """
            (() => {
              const c = document.querySelector('main canvas');
              const txt = document.querySelector('main').innerText;
              const cw = c ? Math.round(c.getBoundingClientRect().width) : 0;
              return JSON.stringify({ cw, hasList: txt.includes('名称 / 代码'), hasBook: txt.includes('五档盘口') });
            })()
            """,
            await_promise=False,
        )
        dm = json.loads(desk_mkt) if isinstance(desk_mkt, str) else {"cw": 0, "hasList": False, "hasBook": False}
        check("1440x900 桌面端星图行情保持三栏并排", bool(dm["cw"] > 400 and dm["hasList"] and dm["hasBook"]), str(dm))

        await spa_navigate(chrome, "/strategies")
        await ev(chrome, "await __qa.sleep(800)")
        await ev(
            chrome,
            """
            (() => {
              const b = [...document.querySelectorAll('main button')].find(x => x.textContent.includes('详情'));
              if (b) __qa.click(b);
            })()
            """,
            await_promise=False,
        )
        await ev(chrome, "await __qa.sleep(1000)")
        both_vis = await ev(
            chrome,
            """
            (() => {
              const secs = [...document.querySelectorAll('main section')];
              return secs.length === 2 && secs.every(s => s.getBoundingClientRect().width > 350 && s.getBoundingClientRect().height > 400);
            })()
            """,
            await_promise=False,
        )
        check("1440x900 桌面端策略详情保持双栏并排", both_vis)
        await chrome.screenshot(str(SHOTS / "15-desktop-strategy-detail.png"))

        # Switch back to 390x844 for Compute, Notifications, Admin & Dark Mode
        await set_viewport(chrome, 390, 844, mobile=True, scale=3)
        await spa_navigate(chrome, "/compute")
        await assert_no_overflow(chrome, "390x844 算力中心")

        await spa_navigate(chrome, "/notifications")
        await assert_no_overflow(chrome, "390x844 通知中心")

        # Logout demo and login as admin to test /admin
        await ev(chrome, "__qa.click('button[aria-label=\"个人中心\"]')")
        await ev(chrome, "await __qa.sleep(400)")
        await ev(chrome, "__qa.clickText('[role=\"dialog\"] button', '退出登录')")
        await ev(chrome, "await __qa.waitFor('input', 5000)")
        await ev(chrome, "__qa.setInput('input[type=\"text\"], input:not([type=\"password\"])', 'admin')")
        await ev(chrome, "__qa.setInput('input[type=\"password\"]', 'admin123')")
        await ev(chrome, "__qa.clickText('button[type=submit]', '进入工作台')")
        await ev(chrome, "await __qa.waitForText('对话工作台', 8000)")
        await ev(chrome, "await __qa.sleep(800)")

        await spa_navigate(chrome, "/admin")
        await ev(chrome, "await __qa.sleep(1000)")
        await assert_no_overflow(chrome, "390x844 系统管理-用户与权限")
        await chrome.screenshot(str(SHOTS / "11-mobile-admin.png"))
        for tab_label in ["角色与菜单矩阵", "大模型动态配置", "安全审计日志"]:
            await ev(chrome, f"__qa.clickText('main [role=\"tab\"]', {json.dumps(tab_label)})")
            await ev(chrome, "await __qa.sleep(400)")
            await assert_no_overflow(chrome, f"390x844 系统管理-{tab_label}")

        # Dark theme + Large font size regression
        await spa_navigate(chrome, "/settings")
        await assert_no_overflow(chrome, "390x844 工作台设置")
        await ev(chrome, "__qa.clickText('main button', 'Obsidian 深墨')")
        await ev(chrome, "__qa.clickText('main button', '大 · 舒适长文阅读')")
        await ev(chrome, "await __qa.sleep(500)")
        await assert_no_overflow(chrome, "390x844 深墨主题+大字号 设置页")
        await chrome.screenshot(str(SHOTS / "12-mobile-settings-dark.png"))

        await spa_navigate(chrome, "/")
        await assert_no_overflow(chrome, "390x844 深墨主题+大字号 工作台")
        await chrome.screenshot(str(SHOTS / "13-mobile-dark-workbench.png"))

        # Smallest 375x667 sweep across key pages
        await set_viewport(chrome, 375, 667, mobile=True, scale=2)
        for p, label in [("/", "工作台"), ("/strategies", "策略库"), ("/market", "星图行情"), ("/simulation", "仿真盘"), ("/admin", "系统管理")]:
            await spa_navigate(chrome, p)
            await assert_no_overflow(chrome, f"375x667 {label}")

        # Reset theme back to light + medium
        await spa_navigate(chrome, "/settings")
        await ev(chrome, "__qa.clickText('main button', 'Atelier 暖白')")
        await ev(chrome, "__qa.clickText('main button', '中 · 默认平衡')")

        errs = await ev(chrome, "JSON.stringify(window.__errs || [])", await_promise=False)
        err_list = json.loads(errs) if isinstance(errs, str) else []
        check("全程无未捕获 JS 运行时异常", len(err_list) == 0, str(err_list[:3]))

    finally:
        elapsed = round(time.time() - t_start)
        passed = sum(1 for c in CHECKS if c["ok"])
        report = {"passed": passed, "failed": len(CHECKS) - passed, "elapsed_s": elapsed, "checks": CHECKS}
        (SHOTS / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
        print(json.dumps(report, ensure_ascii=False, indent=2))
        chrome.stop()


if __name__ == "__main__":
    asyncio.run(main())
