#!/usr/bin/env node
'use strict';
/**
 * 起卦动画真浏览器 E2E(一次性诊断脚本,不属于回归套件)
 *   node tools/anim-e2e.js
 * 证据链:
 *   A. 本机自然环境(SPI_GETCLIENTAREAANIMATION=0 → Chrome 报 reduce):
 *      matchMedia=reduce;点起卦 → 铜钱静态亮相(hidden=false、animation-name=none);结果照常渲染
 *   B. CDP 仿真 prefers-reduced-motion=no-preference:
 *      matchMedia=no-preference;点起卦 → 铜钱动画名=coin-toss;结果照常渲染
 * 全程只打 127.0.0.1 临时服务器 + 临时 DB,不碰生产。
 */
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3100;
const BASE = 'http://127.0.0.1:' + PORT;
const CDP_PORT = 9333;
const DB = path.join(os.tmpdir(), 'ac-anim-e2e-' + Date.now().toString(36) + '.db');
const UDD = path.join(os.tmpdir(), 'ac-anim-profile-' + Date.now().toString(36));
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
function ck(name, ok, extra) {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}

async function main() {
  // 1. 本地服务器(临时 DB)
  const srv = spawn(process.execPath, ['app/server.js'], {
    cwd: ROOT,
    env: { ...process.env, AC_PORT: String(PORT), AC_HOST: '127.0.0.1', AC_DB_PATH: DB, AC_SESSION_SECRET: 'anim-e2e' },
    stdio: 'ignore',
  });
  // 2. 无头 Chrome(全新 profile → 继承本机 OS 动画设置)
  const chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + UDD,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--window-size=1280,900', 'about:blank',
  ], { stdio: 'ignore' });

  const cleanup = () => {
    try { chrome.kill(); } catch {}
    try { srv.kill(); } catch {}
    try { execSync('taskkill /PID ' + chrome.pid + ' /T /F 2>nul', { stdio: 'ignore' }); } catch {}
    for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(DB + s); } catch {} }
    try { fs.rmSync(UDD, { recursive: true, force: true }); } catch {}
  };

  try {
    let up = false;
    for (let i = 0; i < 50 && !up; i++) { try { up = (await fetch(BASE + '/api/health')).ok; } catch {} await sleep(200); }
    if (!up) throw new Error('local server did not start');
    let cdp = false;
    for (let i = 0; i < 50 && !cdp; i++) { try { cdp = !!(await fetch('http://127.0.0.1:' + CDP_PORT + '/json/version')).ok; } catch {} await sleep(200); }
    if (!cdp) throw new Error('chrome cdp did not start');

    // 3. 开新标签并连 CDP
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
    const waitEvent = (name, timeout = 15000) => new Promise((res, rej) => {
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
    const nav = async (url) => { const p = waitEvent('Page.loadEventFired'); await send('Page.navigate', { url }); await p; await sleep(300); };

    await send('Page.enable');
    await send('Runtime.enable');

    // ============ A. 自然环境(应 reproduce 用户状况) ============
    console.log('\n[A] natural OS setting (expect prefers-reduced-motion: reduce)');
    await nav(BASE + '/iching.html');
    const rm0 = await ev("matchMedia('(prefers-reduced-motion: reduce)').matches");
    ck('matchMedia reports reduce on this machine', rm0 === true, rm0);

    const reg = await ev("fetch('/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'anim.e2e@example.com', password: 'animtest12345', display_name: 'Anim E2E' }) }).then(r => r.status)");
    ck('local register ok (200)', reg === 200, reg);

    // 拖慢 API 600ms,保证采样窗口能抓到"起卦中"阶段
    await ev("window.fetch = ((f) => (...a) => new Promise(res => setTimeout(() => res(f(...a)), 600)))(window.fetch)");
    await ev("document.getElementById('cast-go').click()");
    await sleep(350);
    const midA = await ev("(() => { const s = document.getElementById('coins-stage'); const c = s.querySelector('.coin'); const cs = getComputedStyle(c); const r = c.getBoundingClientRect(); return { hidden: s.hidden, stageDisplay: getComputedStyle(s).display, animName: cs.animationName, animState: cs.animationPlayState, coinVisible: r.width > 0 && r.height > 0, inViewport: r.top >= 0 && r.bottom <= innerHeight, btnText: document.getElementById('cast-go').textContent.trim() }; })()");
    ck('REDUCE: coins stage VISIBLE during cast (静态亮相)', midA.hidden === false && midA.coinVisible === true && midA.stageDisplay !== 'none', midA);
    ck('REDUCE: coin animation disabled (animation-name none)', midA.animName === 'none', midA.animName);
    ck('REDUCE: button shows casting label', /casting|掷卦/.test(midA.btnText), midA.btnText);

    await sleep(2600);
    const endA = await ev("(() => ({ hidden: document.getElementById('coins-stage').hidden, resultLen: document.getElementById('result').innerHTML.length, histCards: document.querySelectorAll('#history .card, #history [data-view]').length }))()");
    ck('REDUCE: result rendered after cast', endA.resultLen > 100 && endA.hidden === true, endA);

    // ============ B. 仿真 no-preference(完整动画应启用) ============
    console.log('\n[B] emulated prefers-reduced-motion: no-preference');
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await nav(BASE + '/iching.html');
    const rm1 = await ev("matchMedia('(prefers-reduced-motion: reduce)').matches");
    ck('matchMedia now no-preference', rm1 === false, rm1);
    ck('still logged in (session cookie)', (await ev("fetch('/api/me').then(r => r.status)")) === 200, 'me');

    await ev("window.fetch = ((f) => (...a) => new Promise(res => setTimeout(() => res(f(...a)), 600)))(window.fetch)");
    await ev("document.getElementById('cast-go').click()");
    await sleep(350);
    const midB = await ev("(() => { const s = document.getElementById('coins-stage'); const c = s.querySelector('.coin'); const cs = getComputedStyle(c); return { hidden: s.hidden, animName: cs.animationName, animDur: cs.animationDuration, coinVisible: c.getBoundingClientRect().width > 0 }; })()");
    ck('ANIM: coins stage visible', midB.hidden === false && midB.coinVisible === true, midB);
    ck('ANIM: coin-toss animation RUNNING', midB.animName === 'coin-toss', midB.animName);

    await sleep(2600);
    const endB = await ev("(() => ({ hidden: document.getElementById('coins-stage').hidden, resultLen: document.getElementById('result').innerHTML.length }))()");
    ck('ANIM: result rendered after reveal wait', endB.resultLen > 100 && endB.hidden === true, endB);

    ws.close();
  } finally {
    cleanup();
  }
  console.log(`\n=== ANIM E2E: ${pass} passed, ${fail} failed ===`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('E2E crashed:', e.message); process.exit(2); });
