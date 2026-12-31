#!/usr/bin/env node
'use strict';
/**
 * 社区 2.3.1 真浏览器冒烟(一次性脚本,不进回归套件):卡片/列表双视图、帖卡话题芯片跳转、浏览量、截图。
 * 全程只打 127.0.0.1 临时服务器 + 临时 DB,不碰生产。
 */
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3103;
const BASE = 'http://127.0.0.1:' + PORT;
const CDP_PORT = 9336;
const DB = path.join(os.tmpdir(), 'ac-comm231-' + Date.now().toString(36) + '.db');
const UDD = path.join(os.tmpdir(), 'ac-comm231-profile-' + Date.now().toString(36));
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOTS = path.join(os.tmpdir(), 'ac-comm231-shots');
fs.mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
function ck(name, ok, extra) {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}

async function main() {
  const srv = spawn(process.execPath, ['app/server.js'], {
    cwd: ROOT,
    env: { ...process.env, AC_PORT: String(PORT), AC_HOST: '127.0.0.1', AC_DB_PATH: DB, AC_SESSION_SECRET: 'comm231' },
    stdio: 'ignore',
  });
  const chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + UDD,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--window-size=1280,900', 'about:blank',
  ], { stdio: 'ignore' });
  const cleanup = () => {
    try { chrome.kill(); } catch {}
    try { srv.kill(); } catch {}
    try { execSync('taskkill /PID ' + chrome.pid + ' /T /F 2>nul', { stdio: 'ignore' }); } catch {}
  };
  const finish = () => { try { fs.rmSync(UDD, { recursive: true, force: true }); } catch {} };

  try {
    let up = false;
    for (let i = 0; i < 50 && !up; i++) { try { up = (await fetch(BASE + '/api/health')).ok; } catch {} await sleep(200); }
    if (!up) throw new Error('local server did not start');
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
    const nav = async (url) => { const p = waitEvent('Page.loadEventFired'); await send('Page.navigate', { url }); await p; await sleep(500); };
    const pageErrors = () => events.filter((e) => e.method === 'Runtime.exceptionThrown').length;
    const shot = async (name) => {
      const r = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.result.data, 'base64'));
    };
    await send('Page.enable');
    await send('Runtime.enable');

    /* ---- 种子:用户 + 带话题的帖(2 discuss + 1 help,正文够长以测折叠) ---- */
    const stamp = Date.now().toString(36);
    const reg = await fetch(BASE + '/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'smoke' + stamp + '@t.co', password: 'password123', display_name: 'Smoke Tester' }) });
    const cookie = (reg.headers.get('set-cookie') || '').split(';')[0];
    const tdb = new (require('node:sqlite').DatabaseSync)(DB);
    const uid = tdb.prepare('SELECT id FROM users WHERE email=?').get('smoke' + stamp + '@t.co').id;
    tdb.prepare("INSERT INTO posts(author_type,author_id,kind,title,body,reply_to,topic) VALUES('user',?,'post','discuss one','short discuss body',NULL,'discuss')").run(uid);
    tdb.prepare("INSERT INTO posts(author_type,author_id,kind,title,body,reply_to,topic) VALUES('user',?,'post','discuss two','short discuss body two',NULL,'discuss')").run(uid);
    tdb.prepare("INSERT INTO posts(author_type,author_id,kind,title,body,reply_to,topic) VALUES('user',?,'post','help me with layout','need advice on a card layout please',NULL,'help')").run(uid);
    tdb.close();

    /* ---- A. 双视图切换 + 紧凑列表(HN 式扫读)+ 记忆 ---- */
    console.log('\n[A] community.html — card/list view toggle');
    await nav(BASE + '/community.html');
    await sleep(600);
    const toggle = await ev("(() => { const b = [...document.querySelectorAll('#view-toggle button')]; return { n: b.length, cards: b.find(x => x.dataset.view === 'cards'), aria: b.map(x => x.getAttribute('aria-pressed')) }; })()");
    ck('视图切换渲染 2 键(默认卡片)', toggle.n === 2 && toggle.aria[0] === 'true', toggle);
    ck('卡片视图:post-card 渲染 + 头像 + 话题芯片', await ev("!!document.querySelector('#feed .post-card .post-avatar') && !!document.querySelector('#feed .post-card .topic-chip')"));
    await shot('community-cards');
    await ev("document.querySelector('#view-toggle button[data-view=list]').click()");
    await sleep(600);
    const rows = await ev("(() => { const r = [...document.querySelectorAll('#feed .post-row')]; return { n: r.length, title: r[0] && r[0].querySelector('.pr-title') ? r[0].querySelector('.pr-title').textContent : null, stats: r[0] && r[0].querySelector('.pr-stats') ? r[0].querySelector('.pr-stats').textContent : null, chip: !!r.find(x => x.querySelector('.topic-chip')) }; })()");
    ck('列表视图:post-row 3 行,标题式扫读', rows.n === 3 && typeof rows.title === 'string' && rows.title.length > 3, rows);
    ck('列表行带 👁/💬/👍 统计与话题芯片', /👁/.test(rows.stats || '') && /💬/.test(rows.stats || '') && rows.chip === true, rows.stats);
    ck('列表视图记忆进 localStorage', await ev("localStorage.getItem('comm.view')") === 'list');
    await shot('community-list');
    await nav(BASE + '/community.html'); // 重载:记忆应生效
    await sleep(600);
    ck('重载后仍为列表视图(记忆持久)', await ev("!!document.querySelector('#feed .post-row')"));

    /* ---- B. 话题芯片跳转(帖卡 → 分区过滤;?topic= 直达) ---- */
    console.log('\n[B] topic chip jump + ?topic= deep link');
    await ev("document.querySelector('#view-toggle button[data-view=cards]').click()");
    await sleep(600);
    await ev("document.querySelector('#feed .post-card .topic-chip[data-topic-jump=help]').click()");
    await sleep(700);
    const filtered = await ev("(() => { const c = [...document.querySelectorAll('#feed .post-card:not(.weekly-card)')]; const b = document.querySelector('#topics button[data-topic=help]'); return { pressed: b.getAttribute('aria-pressed'), n: c.length, bodies: c.map(x => x.querySelector('.post-body').textContent.slice(0, 20)) }; })()");
    ck('点帖卡 #求助 芯片 → 过滤只剩 1 条 help 帖', filtered.pressed === 'true' && filtered.n === 1 && /need advice/.test(filtered.bodies[0] || ''), filtered);
    await nav(BASE + '/community.html?topic=discuss');
    await sleep(600);
    const deep = await ev("(() => { const b = document.querySelector('#topics button[data-topic=discuss]'); const c = [...document.querySelectorAll('#feed .post-card:not(.weekly-card)')]; return { pressed: b.getAttribute('aria-pressed'), n: c.length }; })()");
    ck('?topic=discuss 直达分区(2 条)', deep.pressed === 'true' && deep.n === 2, deep);

    /* ---- C. 浏览量:详情打开 +1 并显示 ---- */
    console.log('\n[C] views counter');
    await nav(BASE + '/community.html?post=3');
    await sleep(600);
    const v1 = await ev("(() => { const h = document.querySelector('.post-card .post-time'); return h ? h.textContent : null; })()");
    ck('详情页头部显示 👁 浏览量(打开即 ≥1)', /👁\s*[1-9]/.test(v1 || ''), v1);
    const api = await (await fetch(BASE + '/api/posts/3')).json();
    ck('API 详情 views 随打开自增(≥2)', (api.post.views || 0) >= 2, api.post.views);
    ck('页面零 JS 异常', pageErrors() === 0, pageErrors());

    console.log('\n截图已存 ' + SHOTS + ' (community-cards.png / community-list.png)');
    ws.close();
  } catch (e) {
    fail++;
    console.log('FATAL: ' + (e && e.stack || e));
  } finally {
    cleanup(); finish();
  }
  console.log('\n=== COMM231 SMOKE: ' + pass + ' passed, ' + fail + ' failed ===');
  process.exitCode = fail ? 1 : 0;
  setTimeout(() => process.exit(fail ? 1 : 0), 500).unref();
}
main();
