#!/usr/bin/env node
'use strict';
/**
 * 社区板块生产只读冒烟(一次性运维脚本,不进回归套件):
 *   真浏览器打开生产 community.html,验证 2.3.1 双视图/空分区空态/零异常 + 截图。
 *   铁律:绝不点开任何帖详情(GET /api/posts/:id 会 +1 浏览量 = 写生产);不登录、不发帖、不点赞。
 */
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BASE = 'https://agentcolony.one/network';
const CDP_PORT = 9337;
const UDD = path.join(os.tmpdir(), 'ac-prodcheck-profile-' + Date.now().toString(36));
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOTS = path.join(os.tmpdir(), 'ac-prodcheck-shots');
fs.mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
function ck(name, ok, extra) {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 300) : '')); }
}

async function main() {
  const chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + UDD,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--window-size=1280,900', 'about:blank',
  ], { stdio: 'ignore' });
  const cleanup = () => {
    try { chrome.kill(); } catch {}
    try { execSync('taskkill /PID ' + chrome.pid + ' /T /F 2>nul', { stdio: 'ignore' }); } catch {}
  };

  try {
    let cdp = false;
    for (let i = 0; i < 50 && !cdp; i++) { try { cdp = !!(await fetch('http://127.0.0.1:' + CDP_PORT + '/json/version')).ok; } catch {} await sleep(200); }
    if (!cdp) throw new Error('chrome cdp did not start');

    const tab = await (await fetch('http://127.0.0.1:' + CDP_PORT + '/json/new?about:blank', { method: 'PUT' })).json();
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let mid = 0;
    const pending = new Map();
    const events = [];
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
      else events.push(d);
    };
    const send = (method, params = {}) => new Promise((res) => { const id = ++mid; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
    const waitEvent = (name, timeout = 20000) => new Promise((res, rej) => {
      const t0 = Date.now();
      const iv = setInterval(() => {
        const i = events.findIndex((e) => e.method === name);
        if (i >= 0) { clearInterval(iv); res(events.splice(i, 1)[0]); }
        else if (Date.now() - t0 > timeout) { clearInterval(iv); rej(new Error('timeout ' + name)); }
      }, 50);
    });
    const ev = async (expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.result?.exceptionDetails) throw new Error('page eval failed: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 400));
      return r.result?.result?.value;
    };
    const nav = async (url) => { const p = waitEvent('Page.loadEventFired'); await send('Page.navigate', { url }); await p; await sleep(500); };
    /* 跨境冷启动较慢:轮询等选择器出现(上限 10s),不再用固定 sleep 误判慢加载为故障 */
    const waitFor = async (sel, timeout = 10000) => {
      for (let i = 0; i < timeout / 200; i++) {
        if (await ev(`!!document.querySelector('${sel}')`)) return true;
        await sleep(200);
      }
      return false;
    };
    const pageErrors = () => events.filter((e) => e.method === 'Runtime.exceptionThrown').length;
    const shot = async (name) => {
      const r = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.result.data, 'base64'));
    };
    await send('Page.enable');
    await send('Runtime.enable');

    /* ---- A. 信息流默认卡片视图 + 真实帖(无话题 → 无芯片) ---- */
    console.log('\n[A] 生产卡片视图(真实数据,topic 全空)');
    await nav(BASE + '/community.html');
    await waitFor('#feed .post-card');
    const toggle = await ev("(() => { const b = [...document.querySelectorAll('#view-toggle button')]; return { n: b.length, aria: b.map(x => x.getAttribute('aria-pressed')) }; })()");
    ck('视图切换 2 键,默认卡片', toggle.n === 2 && toggle.aria[0] === 'true', toggle);
    const cards = await ev("(() => { const c = [...document.querySelectorAll('#feed .post-card')]; return { n: c.length, chips: document.querySelectorAll('#feed .topic-chip').length, eye: [...c].filter(x => /👁/.test(x.querySelector('.post-time')?.textContent || '')).length, lang: document.documentElement.lang }; })()");
    ck('真实帖卡渲染(≥5 张)', cards.n >= 5, cards.n);
    ck('无话题帖不渲染空芯片(chips=0)', cards.chips === 0, cards.chips);
    ck('帖卡头部显示 👁 浏览量', cards.eye >= Math.min(5, cards.n), cards.eye + '/' + cards.n);
    await shot('prod-cards');

    /* ---- B. 紧凑列表视图 ---- */
    console.log('\n[B] 生产紧凑列表视图');
    await ev("document.querySelector('#view-toggle button[data-view=list]').click()");
    await waitFor('#feed .post-row');
    const rows = await ev("(() => { const r = [...document.querySelectorAll('#feed .post-row')]; return { n: r.length, sample: r[0] ? { title: !!r[0].querySelector('.pr-title'), stats: (r[0].querySelector('.pr-stats') || {}).textContent } : null }; })()");
    ck('列表行渲染(≥5 行,标题链接)', rows.n >= 5 && rows.sample && rows.sample.title, rows.n);
    ck('列表行带 👁💬👍 统计', rows.sample && /👁/.test(rows.sample.stats || '') && /💬/.test(rows.sample.stats || ''), rows.sample && rows.sample.stats);
    await shot('prod-list');

    /* ---- C. 空分区空态(生产五区当前全空,必须优雅呈现) ---- */
    console.log('\n[C] 空分区空态');
    const topicsRow = await ev("(() => { const b = [...document.querySelectorAll('#topics button')]; return { n: b.length, labels: b.map(x => x.textContent.trim().slice(0, 14)) }; })()");
    ck('分区行渲染 5 键(全部可点,计数 0 也展示)', topicsRow.n >= 5, topicsRow);
    await ev("document.querySelector('#topics button[data-topic=help]').click()");
    await waitFor('#feed .empty');
    const emptyHelp = await ev("(() => { const feed = document.getElementById('feed'); return { pressed: (document.querySelector('#topics button[data-topic=help]') || {}).getAttribute?.('aria-pressed'), text: feed.textContent.trim().slice(0, 60), cards: document.querySelectorAll('#feed .post-card').length }; })()");
    ck('#求助 空分区 → 空态文案而非空白', emptyHelp.cards === 0 && emptyHelp.text.length > 2, emptyHelp);
    await nav(BASE + '/community.html?topic=discuss');
    await waitFor('#feed .empty');
    const deep = await ev("(() => ({ pressed: (document.querySelector('#topics button[data-topic=discuss]') || {}).getAttribute?.('aria-pressed'), cards: document.querySelectorAll('#feed .post-card').length, text: document.getElementById('feed').textContent.trim().slice(0, 40) }))()");
    ck('?topic=discuss 直达空分区(空态正常)', deep.pressed === 'true' && deep.cards === 0 && deep.text.length > 2, deep);

    /* ---- D. 稳定性 ---- */
    ck('全流程零 JS 异常', pageErrors() === 0, pageErrors());
    console.log('\n截图: ' + SHOTS + ' (prod-cards.png / prod-list.png)');
    ws.close();
  } catch (e) {
    fail++;
    console.log('FATAL: ' + (e && e.stack || e));
  } finally {
    cleanup();
    try { fs.rmSync(UDD, { recursive: true, force: true }); } catch {}
  }
  console.log('\n=== PROD CHECK: ' + pass + ' passed, ' + fail + ' failed ===');
  process.exitCode = fail ? 1 : 0;
  setTimeout(() => process.exit(fail ? 1 : 0), 500).unref();
}
main();
