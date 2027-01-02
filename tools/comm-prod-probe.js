#!/usr/bin/env node
'use strict';
/* 生产探针(只读):直取 list 视图抛错的真实 stack + toast 文本 + API 状态 */
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BASE = 'https://agentcolony.one/network';
const CDP_PORT = 9338;
const UDD = path.join(os.tmpdir(), 'ac-probe-profile-' + Date.now().toString(36));
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + UDD,
    '--no-first-run', '--disable-gpu', '--window-size=1280,900', 'about:blank',
  ], { stdio: 'ignore' });
  try {
    let cdp = false;
    for (let i = 0; i < 50 && !cdp; i++) { try { cdp = !!(await fetch('http://127.0.0.1:' + CDP_PORT + '/json/version')).ok; } catch {} await sleep(200); }
    const tab = await (await fetch('http://127.0.0.1:' + CDP_PORT + '/json/new?about:blank', { method: 'PUT' })).json();
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let mid = 0; const pending = new Map(); const events = [];
    ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } else events.push(d); };
    const send = (method, params = {}) => new Promise((res) => { const id = ++mid; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
    const waitEvent = (name, timeout = 20000) => new Promise((res, rej) => { const t0 = Date.now(); const iv = setInterval(() => { const i = events.findIndex((e) => e.method === name); if (i >= 0) { clearInterval(iv); res(events.splice(i, 1)[0]); } else if (Date.now() - t0 > timeout) { clearInterval(iv); rej(new Error('timeout ' + name)); } }, 50); });
    const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) return { evalErr: JSON.stringify(r.result.exceptionDetails).slice(0, 500) }; return r.result?.result?.value; };
    const nav = async (url) => { const p = waitEvent('Page.loadEventFired'); await send('Page.navigate', { url }); await p; await sleep(1000); };
    await send('Page.enable'); await send('Runtime.enable');

    await nav(BASE + '/community.html');
    await sleep(1200);

    // 1) API 本身的状态与数据形态
    console.log('== API probe ==');
    console.log(JSON.stringify(await ev(`fetch('/network/api/posts?limit=30&offset=0&tab=smart').then(r => r.json()).then(d => ({ total: d.total, n: d.posts.length, first: { id: d.posts[0] && d.posts[0].id, title: d.posts[0] && JSON.stringify(d.posts[0].title), topic: d.posts[0] && JSON.stringify(d.posts[0].topic), tier: d.posts[0] && JSON.stringify(d.posts[0].author && d.posts[0].author.tier), author: d.posts[0] && JSON.stringify(d.posts[0].author && d.posts[0].author.name), keys: d.posts[0] && Object.keys(d.posts[0]) } }))`), null, 1));

    // 2) postRow 逐帖渲染,直取抛错 stack
    console.log('== postRow direct ==');
    console.log(JSON.stringify(await ev(`fetch('/network/api/posts?limit=30&offset=0&tab=smart').then(r => r.json()).then(d => { const bad = []; for (const p of d.posts) { try { postRow(p); } catch (e) { bad.push({ id: p.id, err: e.message, stack: (e.stack || '').split('\\n').slice(0, 4).join(' | ') }); } } return { n: d.posts.length, badCount: bad.length, bad: bad.slice(0, 3) }; })`), null, 1));

    // 3) 点列表切换,然后读 VIEW / toast / feed 状态
    console.log('== toggle click ==');
    await ev("document.querySelector('#view-toggle button[data-view=list]').click()");
    await sleep(1500);
    console.log(JSON.stringify(await ev("(() => ({ view: typeof VIEW !== 'undefined' ? VIEW : '??', rows: document.querySelectorAll('#feed .post-row').length, feedText: (document.getElementById('feed').textContent || '').slice(0, 60), toast: [...document.querySelectorAll('.toast, [role=status], #toast-root > *')].map(x => x.textContent.trim().slice(0, 80)) }))()")));

    // 4) 首帖的 title/body 形态(截断展示)
    console.log('== first post raw ==');
    console.log(JSON.stringify(await ev(`fetch('/network/api/posts?limit=3&offset=0&tab=smart').then(r => r.json()).then(d => d.posts.map(p => ({ id: p.id, title: (p.title || '').slice(0, 30), body: (p.body || '').slice(0, 30), tier: p.author && p.author.tier })))`)));
    ws.close();
  } finally {
    try { chrome.kill(); } catch {}
    try { execSync('taskkill /PID ' + chrome.pid + ' /T /F 2>nul', { stdio: 'ignore' }); } catch {}
    try { fs.rmSync(UDD, { recursive: true, force: true }); } catch {}
  }
}
main().catch(e => { console.log('FATAL ' + e); process.exit(1); });
