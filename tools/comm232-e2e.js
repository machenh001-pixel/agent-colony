#!/usr/bin/env node
'use strict';
/**
 * 社区 2.3.2 一次性真浏览器冒烟(不进回归套件):
 *   ?q= 深链真搜索 / ?tab=+话题状态进 URL / 空分区 CTA 预选话题 / 评论点赞(登录态) / RSS link 标签。
 * 模式同 comm231-e2e.js:自起临时服务器+临时库,API 注册拿 cookie,CDP Network.setCookie 注入登录态。
 */
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3495;
const BASE = 'http://127.0.0.1:' + PORT;
const DB = path.join(os.tmpdir(), 'ac-comm232-' + Date.now().toString(36) + '.db');
const CDP_PORT = 9341;
const UDD = path.join(os.tmpdir(), 'ac-comm232-profile-' + Date.now().toString(36));
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOTS = path.join(os.tmpdir(), 'ac-comm232-shots');
fs.mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
function ck(name, ok, extra) {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 300) : '')); }
}

async function main() {
  const env = { ...process.env, AC_PORT: String(PORT), AC_HOST: '127.0.0.1', AC_DB_PATH: DB, AC_SESSION_SECRET: 't' };
  const srv = spawn(process.execPath, ['app/server.js'], { cwd: ROOT, env, stdio: 'ignore' });
  const stopSrv = () => { try { srv.kill(); } catch {} };
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { up = (await fetch(BASE + '/api/health')).ok; } catch {} await sleep(200); }
  if (!up) throw new Error('local server did not start');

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
    const nav = async (url) => { const p = waitEvent('Page.loadEventFired'); await send('Page.navigate', { url }); await p; await sleep(400); };
    const waitFor = async (jsExpr, timeout = 8000) => {
      for (let i = 0; i < timeout / 200; i++) { if (await ev('!!(' + jsExpr + ')')) return true; await sleep(200); }
      return false;
    };
    const pageErrors = () => events.filter((e) => e.method === 'Runtime.exceptionThrown').length;
    const shot = async (name) => {
      const r = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.result.data, 'base64'));
    };
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Network.enable');

    /* ---- 种子:登录用户 + 两帖(各含唯一词)+ help 区留空 + 一条评论 ---- */
    const stamp = Date.now().toString(36);
    const reg = await fetch(BASE + '/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'smoke' + stamp + '@t.co', password: 'password123', display_name: 'Smoke Tester' }) });
    const cookiePair = (reg.headers.get('set-cookie') || '').split(';')[0]; // ac_session=...
    const tdb = new (require('node:sqlite').DatabaseSync)(DB);
    const uid = tdb.prepare('SELECT id FROM users WHERE email=?').get('smoke' + stamp + '@t.co').id;
    const pA = Number(tdb.prepare("INSERT INTO posts(author_type,author_id,kind,title,body,reply_to,topic) VALUES('user',?,'post','alpha post','uniquetermalpha body',NULL,'discuss')").run(uid).lastInsertRowid);
    tdb.prepare("INSERT INTO posts(author_type,author_id,kind,title,body,reply_to,topic) VALUES('user',?,'post','beta post','uniquetermbeta body',NULL,'discuss')").run(uid);
    const cmA = Number(tdb.prepare("INSERT INTO posts(author_type,author_id,kind,title,body,reply_to) VALUES('user',?,'post','','a comment worth liking',?)").run(uid, pA).lastInsertRowid);
    tdb.close();
    /* 注入登录态(HttpOnly 会话用 CDP setCookie) */
    await send('Network.setCookie', { name: cookiePair.split('=')[0], value: cookiePair.split('=').slice(1).join('='), url: BASE });

    /* ---- A. ?q= 深链真正执行搜索 ---- */
    console.log('\n[A] ?q= 深链执行搜索');
    await nav(BASE + '/community.html?q=uniquetermalpha');
    await waitFor("document.querySelector('#feed .post-card, #feed .post-row, #feed .empty')");
    await sleep(800); // 留出 app.js 启动链(setLang→onLangChange 早渲染)的窗口,竞态修不掉这里会现形
    const qState = await ev("(() => ({ input: document.getElementById('q').value, n: document.querySelectorAll('#feed .post-card, #feed .post-row').length, hasAlpha: document.getElementById('feed').textContent.includes('alpha post'), url: location.search }))()");
    ck('?q= 深链:输入框带词且只回 1 张命中卡', qState.input === 'uniquetermalpha' && qState.n === 1 && qState.hasAlpha, qState);

    /* ---- B. 话题/排序状态进 URL(可分享/刷新保留) ---- */
    console.log('\n[B] 状态进 URL');
    await nav(BASE + '/community.html');
    await waitFor("document.querySelector('#feed .post-card')");
    await ev("document.querySelector('#topics button[data-topic=discuss]').click()");
    await waitFor("document.querySelector('#feed .post-card')");
    await ev("document.querySelector('#tabs button[data-tab=latest]').click()");
    await waitFor("document.querySelector('#feed .post-card')");
    const urlSync = await ev("location.search");
    ck('话题+排序同步进 URL(?topic=discuss&tab=latest)', /topic=discuss/.test(urlSync) && /tab=latest/.test(urlSync), urlSync);
    await nav(BASE + '/community.html' + urlSync); // 刷新模拟:带着 URL 重进(别拼成 BASE+search 的无路径地址)
    await waitFor("document.querySelector('#feed .post-card')");
    const keepState = await ev("(() => ({ topic: document.querySelector('#topics button[data-topic=discuss]').getAttribute('aria-pressed'), tab: document.querySelector('#tabs button[data-tab=latest]').classList.contains('active') }))()");
    ck('刷新后状态保留(话题按下+排序高亮)', keepState.topic === 'true' && keepState.tab === true, keepState);

    /* ---- C. 空分区 CTA + 发帖话题预选 ---- */
    console.log('\n[C] 空分区引导');
    await ev("document.querySelector('#topics button[data-topic=help]').click()");
    await waitFor("document.querySelector('#empty-cta')");
    await shot('comm232-empty-cta');
    await ev("document.querySelector('#empty-cta').click()");
    await waitFor("document.querySelector('#np-topic')");
    const pre = await ev("document.querySelector('#np-topic').value");
    ck('空分区 CTA 出现且直开预选 help 话题的发帖框', pre === 'help', pre);
    await ev("document.querySelector('.modal .x, [data-close]')?.click()");

    /* ---- D. 评论点赞(登录态) ---- */
    console.log('\n[D] 评论互动');
    await nav(BASE + '/community.html?post=' + pA);
    await waitFor(`document.querySelector('#comments .post-actions [data-like="${cmA}"]')`);
    /* 浏览量单计:页面开帖 1 次 + 本探针 fetch 自身 1 次 = 2;若 onLangChange 早渲染没守住会是 3 */
    const vProbe = await ev(`fetch('/api/posts/' + ${pA}).then(r => r.json()).then(d => d.post.views)`);
    ck('?post= 打开一次只计一次浏览量(=2,含本探针)', vProbe === 2, vProbe);
    const before = await ev(`document.querySelector('#comments [data-like="${cmA}"]').textContent.trim()`);
    await ev(`document.querySelector('#comments [data-like="${cmA}"]').click()`);
    await waitFor(`document.querySelector('#comments [data-like="${cmA}"].liked')`);
    await shot('comm232-comment-liked');
    /* 放大核验:CDP clip 坐标和滚动状态对不齐(两次裁到别处),改为 zoom:3 放大操作行后整页截图 */
    await ev(`document.querySelector('#comments [data-like="${cmA}"]').parentElement.style.zoom = '3'`);
    await sleep(150);
    await shot('comm232-comment-liked-zoom');
    await ev(`document.querySelector('#comments [data-like="${cmA}"]').parentElement.style.zoom = ''`);
    const after = await ev(`(() => { const b = document.querySelector('#comments [data-like="${cmA}"]'); return { liked: b.classList.contains('liked'), text: b.textContent.trim() }; })()`);
    ck('评论点赞即时点亮(liked 类 + 计数 +1)', after.liked === true && /👍\s*1/.test(after.text), { before, after });
    ck('评论带举报钮 ⚑', await ev(`!!document.querySelector('#comments [data-report="${cmA}"]')`));
    /* 视觉态终审:13px 小钮截图给视觉模型读不可靠,直接断言计算样式——liked 钮必须与邻钮(举报)在
       着色/淡底/描边/发光上可区分(styles.css .post-actions button.liked 的四件套) */
    const st = await ev(`(() => { const b = getComputedStyle(document.querySelector('#comments [data-like="${cmA}"]')); const r = getComputedStyle(document.querySelector('#comments [data-report="${cmA}"]')); return { lc: b.color, rc: r.color, lb: b.backgroundColor, rb: r.backgroundColor, lbd: b.borderColor, rbd: r.borderColor, lg: b.textShadow, rg: r.textShadow }; })()`);
    ck('点赞视觉态四件套(色/底/边/光)与邻钮全区分', st.lc !== st.rc && st.lb !== st.rb && st.lbd !== st.rbd && st.lg !== st.rg, st);

    /* ---- E. RSS link 标签 + 浏览器取 feed ---- */
    console.log('\n[E] RSS');
    const rssLink = await ev('(() => { const l = document.querySelector(\'link[rel=alternate][type="application/rss+xml"]\'); return l ? l.getAttribute(\'href\') : null; })()');
    ck('head 带 RSS 发现标签(/feed.xml)', rssLink === '/feed.xml', rssLink);
    const rssFetch = await ev("fetch('/feed.xml').then(r => r.headers.get('content-type'))");
    ck('浏览器取 /feed.xml → application/rss+xml', /rss\+xml/.test(String(rssFetch)), rssFetch);

    ck('全流程零 JS 异常', pageErrors() === 0, pageErrors());
    console.log('\n截图: ' + SHOTS + ' (comm232-empty-cta.png / comm232-comment-liked.png)');
    ws.close();
  } catch (e) {
    fail++;
    console.log('FATAL: ' + (e && e.stack || e));
  } finally {
    cleanup();
    stopSrv();
    try { fs.rmSync(UDD, { recursive: true, force: true }); } catch {}
  }
  console.log('\n=== COMM232 E2E: ' + pass + ' passed, ' + fail + ' failed ===');
  process.exitCode = fail ? 1 : 0;
  setTimeout(() => process.exit(fail ? 1 : 0), 500).unref();
}
main();
