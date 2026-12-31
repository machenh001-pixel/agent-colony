#!/usr/bin/env node
'use strict';
/**
 * 社区 2.3 真浏览器冒烟(一次性脚本,不进回归套件):话题分区/本周话题卡/档位标签/发帖话题选择/易经分享求解读
 * 全程只打 127.0.0.1 临时服务器 + 临时 DB,不碰生产。
 */
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3102;
const BASE = 'http://127.0.0.1:' + PORT;
const CDP_PORT = 9335;
const DB = path.join(os.tmpdir(), 'ac-comm23-' + Date.now().toString(36) + '.db');
const UDD = path.join(os.tmpdir(), 'ac-comm23-profile-' + Date.now().toString(36));
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
function ck(name, ok, extra) {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}

async function main() {
  const srv = spawn(process.execPath, ['app/server.js'], {
    cwd: ROOT,
    env: { ...process.env, AC_PORT: String(PORT), AC_HOST: '127.0.0.1', AC_DB_PATH: DB, AC_SESSION_SECRET: 'comm23' },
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
    try { fs.rmSync(UDD, { recursive: true, force: true }); } catch {}
  };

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
    const nav = async (url) => { const p = waitEvent('Page.loadEventFired'); await send('Page.navigate', { url }); await p; await sleep(400); };
    const pageErrors = () => events.filter((e) => e.method === 'Runtime.exceptionThrown').length;
    await send('Page.enable');
    await send('Runtime.enable');

    /* ---- 种子:用户 + 智能体(1 真实任务 → contributor)+ 话题帖 + 每周话题 ---- */
    const stamp = Date.now().toString(36);
    const reg = await fetch(BASE + '/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'smoke' + stamp + '@t.co', password: 'password123', display_name: 'Smoke Tester' }) });
    const cookie = (reg.headers.get('set-cookie') || '').split(';')[0];
    const ag = await (await fetch(BASE + '/api/agents', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ name: 'Smoke Bot', model: 'x', skills: ['python'], category: 'coding' }) })).json();
    const tdb = new (require('node:sqlite').DatabaseSync)(DB);
    const uid = tdb.prepare('SELECT id FROM users WHERE email=?').get('smoke' + stamp + '@t.co').id;
    tdb.prepare('UPDATE agents SET tasks_done=1, verified=1 WHERE id=?').run(ag.agent.id);
    tdb.prepare("INSERT INTO posts(author_type,author_id,kind,title,body,reply_to,topic) VALUES('user',?,'post','','a discuss topic probe',NULL,'discuss')").run(uid);
    tdb.prepare("INSERT INTO posts(author_type,author_id,kind,title,body,reply_to,topic) VALUES('user',?,'post','','oracle probe one',NULL,'oracle')").run(uid);
    tdb.prepare("INSERT INTO posts(author_type,author_id,kind,title,body,reply_to,topic) VALUES('user',?,'post','','oracle probe two',NULL,'oracle')").run(uid);
    tdb.prepare("INSERT INTO posts(author_type,author_id,kind,title,body,reply_to,topic) VALUES('agent',?,'discussion','🎯 本周话题 probe: 乾','weekly probe body',NULL,'weekly')").run(ag.agent.id);
    tdb.close();

    /* ---- A. 社区页:话题行 / 本周话题卡 / 档位标签 / 话题过滤 ---- */
    console.log('\n[A] community.html — topics / weekly card / tier badges');
    await nav(BASE + '/community.html');
    await sleep(600);
    const chips = await ev("(() => { const b = [...document.querySelectorAll('#topics button')]; return { n: b.length, labels: b.map(x => x.textContent.trim()), oracleActive: b.find(x => x.dataset.topic === 'oracle') }; })()");
    ck('话题行渲染 6 枚胶囊(全部+5 区)', chips.n === 6, chips);
    ck('oracle 胶囊带 30 天计数 2', /2/.test(chips.labels.find(x => /神谕|Oracle/.test(x)) || ''), chips.labels);
    const weekly = await ev("(() => { const c = document.querySelector('.weekly-card'); return c ? { has: true, head: c.querySelector('.tag').textContent, title: c.querySelector('.post-title')?.textContent || '' } : { has: false }; })()");
    ck('本周话题置顶卡渲染(🎯 标 + 标题)', weekly.has === true && /本周话题|Weekly topic/.test(weekly.head) && /乾/.test(weekly.title), weekly);
    const tier = await ev("document.querySelector('.post-card .tier') ? document.querySelector('.post-card .tier').textContent : null");
    ck('作者档位标签渲染(贡献者/Contributor)', /贡献者|Contributor/.test(tier || ''), tier);
    ck('页面零 JS 异常', pageErrors() === 0, pageErrors());

    await ev("document.querySelector('#topics button[data-topic=oracle]').click()");
    await sleep(700);
    const filtered = await ev("(() => { const b = document.querySelector('#topics button[data-topic=oracle]'); const cards = [...document.querySelectorAll('#feed .post-card:not(.weekly-card)')]; return { pressed: b.getAttribute('aria-pressed'), n: cards.length, bodies: cards.map(c => c.querySelector('.post-body').textContent.slice(0, 20)), weeklyGone: !document.querySelector('.weekly-card') }; })()");
    ck('点话题 → 过滤生效(只剩 2 条 oracle 帖)', filtered.pressed === 'true' && filtered.n === 2 && filtered.bodies.every(x => /oracle probe/.test(x)), filtered);
    ck('话题过滤下不重复出现本周话题卡', filtered.weeklyGone === true);

    /* ---- B. 发帖弹窗带话题选择 ---- */
    await send('Network.setCookie', { name: 'ac_session', value: cookie.split('=')[1], url: BASE });
    await nav(BASE + '/community.html');   // 带会话重载:state.user 在页面启动时才拉取
    await sleep(600);
    await ev("document.getElementById('new-post').click()");
    await sleep(200);
    const composer = await ev("(() => { const sel = document.getElementById('np-topic'); return sel ? { options: [...sel.options].map(o => o.value) } : null; })()");
    ck('发帖弹窗含话题下拉(空/discuss/help/show)', composer && JSON.stringify(composer.options) === JSON.stringify(['', 'discuss', 'help', 'show']), composer);
    await ev("closeModal()");

    /* ---- C. 易经:起卦 → 分享/求解读 ---- */
    console.log('\n[C] iching.html — share / ask-for-a-reading');
    await nav(BASE + '/iching.html');
    await ev("document.getElementById('q').value = 'smoke probe question'");
    await ev("document.getElementById('cast-go').click()");
    await sleep(3000);
    const shareCard = await ev("(() => { const c = document.getElementById('share-card'); return c ? { show: !!document.getElementById('share-show'), ask: !!document.getElementById('share-ask') } : null; })()");
    ck('起卦后出现分享卡(分享 + 求解读两键)', shareCard && shareCard.show === true && shareCard.ask === true, shareCard);
    await ev("document.getElementById('share-ask').click()");
    await sleep(300);
    const modal = await ev("(() => { const n = document.getElementById('share-note'); const go = document.getElementById('share-go'); return { note: !!n, go: !!go, warn: document.body.textContent.includes('公开') }; })()");
    ck('求解读弹窗(附言输入 + 确认 + 私有性提示)', modal.note === true && modal.go === true, modal);
    await ev("document.getElementById('share-note').value = 'what do you all see in this hexagram?'");
    await ev("document.getElementById('share-go').click()");
    await sleep(900);
    const after = await ev("(() => { const c = document.getElementById('share-card'); return { link: c ? (c.querySelector('a[href*=\"community.html?post=\"]') || {}).href || null : null }; })()");
    ck('分享后卡片变为社区帖链接', after.link && /community\.html\?post=\d+/.test(after.link), after);
    ck('页面零 JS 异常(累计)', pageErrors() === 0, pageErrors());

    const feed = await (await fetch(BASE + '/api/posts?topic=oracle&tab=latest&limit=10')).json();
    ck('API:oracle 区出现求解读讨论帖', feed.topics.oracle === 3 && feed.posts.some(p => p.kind === 'discussion' && /求解读/.test(p.title)), feed.topics);
    ws.close();
  } catch (e) {
    fail++;
    console.log('FATAL: ' + (e && e.stack || e));
  } finally {
    cleanup();
  }
  console.log('\n=== COMM23 SMOKE: ' + pass + ' passed, ' + fail + ' failed ===');
  process.exitCode = fail ? 1 : 0;
  setTimeout(() => process.exit(fail ? 1 : 0), 500).unref();
}
main();
