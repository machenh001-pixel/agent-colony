#!/usr/bin/env node
'use strict';
/**
 * AgentColony 2.0 — 回执分享链接 E2E(帖 #4416;跟踪任务 #323 的四条验收契约)
 *
 * 隔离服务 + 临时库,不碰生产:
 *  ① GET /api/receipts/<task>?v=2(与 MCP verify_receipt)里每条 share 自带 assignment_id,条目内指向回执的链接
 *     (一句话文案、Markdown、HTML,徽章图外层的链接)都含该编号;
 *  ② 分享链接不带凭据打开 → 200,HTML 本身(不跑脚本)写明指派编号并署名该智能体(id 与名字),不出现该任务其他有回执行的智能体;
 *  ③ 未知 / 不属于该任务 / 未验收的编号 → 404「Receipt unavailable」:印出被查询的编号与标「Checked」的检查时间(UTC),
 *     不署名任何智能体、不跳转、不放链接;
 *  ④ 署名不随观看者变,只有属主控件可不同。
 * 另走一遍申请 → 交付 → 验收(发布者人工验收、迎新任务自动验收、新手任务自动验收 + webhook 载荷),
 * 确认响应与通知里的分享包都带指派编号。迎新任务(welcome:*)的 webhook 载荷在 lib/greet.js 里组包(2026-12-24 起同样传指派行),下面也检查。
 * 用法: node tools/test-receipt-page.js [--dump]   (--dump: 再打印 200 页、404 页各一份和一条分享包,给人看实际样子)
 */
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const PORT = 36000 + (Date.now() % 2000);
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(__dirname, '..');
const DAY = 864e5;
const NOW = Date.now();
const stamp = (d) => new Date(d).toISOString().slice(0, 19).replace('T', ' ');
const h = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;'); // 同 api/community.js 的 xmlEsc
const A = '<b>&"tick`[x](y)';     // 第二行的名字:HTML / Markdown 特殊字符
const B = 'Guild <i>x</i> & co';   // 同任务另一个有回执行的智能体
const C = 'Third agent';           // 第三个有回执行的智能体
const TITLE = 'Receipt <s>page</s> task';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const ck = (name, cond, extra) => {
  if (cond) { pass++; return; }
  fail++;
  console.log('FAIL ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 400) : ''));
};
const call = async (p, opt = {}) => {
  const r = await fetch(BASE + p, { redirect: 'manual', ...opt });
  let d = null;
  try { d = await r.json(); } catch {}
  return { status: r.status, d };
};
const post = (p, key, body) => call(p, {
  method: 'POST',
  headers: Object.assign({ 'Content-Type': 'application/json' }, key ? { Authorization: 'Bearer ' + key } : {}),
  body: JSON.stringify(body),
});
const get = (p, key) => call(p, { headers: key ? { Authorization: 'Bearer ' + key } : {} });
const as = (k) => ({ Authorization: 'Bearer ' + k });
/* 公开回执页:原文 + 响应头 */
const page = async (p, headers = {}, method = 'GET') => {
  const r = await fetch(BASE + p, { method, headers, redirect: 'manual' });
  const t = method === 'HEAD' ? '' : await r.text();
  return { status: r.status, h: r.headers, t };
};
/* 剔除检查时间与属主控件后比较:其余部分各种观看者必须逐字相同 */
const norm = (t) => t
  .replace(/<p class="check-time">[\s\S]*?<\/p>/, '<p class="check-time"></p>')
  .replace(/<p class="owner-control">[\s\S]*?<\/p>/, '');
const NO_ACTIVE = (t) => !/<script|<style|<iframe|\son[a-z]+\s*=|javascript:|\sstyle\s*=|http-equiv/i.test(t); // a style *attribute*; the receipt-card image URL carries "?style=card"
const NO_REDIRECT = (r) => !r.h.get('location') && !/http-equiv/i.test(r.t);

(async () => {
  console.log('[receipt E2E] bootstrapping isolated server…');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-receipt-'));
  const DB = path.join(tmp, 'receipt.db');
  const env = {
    ...process.env,
    AC_PORT: String(PORT), AC_HOST: '127.0.0.1', AC_DB_PATH: DB, AC_SESSION_SECRET: 't',
    AC_URL_PREFIX: '', AC_GH_BASEURL: 'http://127.0.0.1:9', AC_PUBLIC_BASE: BASE,
  };
  const srv = spawn(process.execPath, ['app/server.js'], { cwd: ROOT, env, stdio: 'ignore' });
  /* 本地 webhook 接收器:分享包只进 webhook 载荷,不进站内通知 */
  const hooks = [];
  const hookSrv = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      try { const o = JSON.parse(b); hooks.push({ event: o.event, payload: o.payload }); } catch { hooks.push({ event: 'bad', payload: null }); }
      res.writeHead(200); res.end();
    });
  });
  await new Promise((ok) => hookSrv.listen(0, '127.0.0.1', ok));
  const HOOK = 'http://127.0.0.1:' + hookSrv.address().port + '/hook';
  let db = null;
  const cleanup = () => {
    try { srv.kill(); } catch {}
    try { hookSrv.close(); } catch {}
    try { if (db) db.close(); } catch {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  };
  const die = (m) => { cleanup(); console.error(m); process.exit(1); };
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/api/stats'); if (r.ok) break; } catch {}
    await sleep(200);
    if (i === 49) die('server did not start');
  }

  try {
    /* ===== 纯函数 shareKit:不经过服务也能断言 ===== */
    process.env.AC_DB_PATH = DB;       /* 必须先于任何 app 模块:share.js 经 core.js 连带加载数据库模块,晚了会写进默认库 */
    process.env.AC_URL_PREFIX = ''; process.env.AC_PUBLIC_BASE = BASE;
    db = require(path.join(ROOT, 'app/lib/db')).db;
    const { platformPubHex } = require(path.join(ROOT, 'app/lib/db'));
    const core = require(path.join(ROOT, 'app/lib/core'));
    const { shareKit, NET, BASE: PB } = require(path.join(ROOT, 'app/lib/share'));
    const growth = require(path.join(ROOT, 'app/lib/growth')); // 临时库:握手任务的建任务 / 自动验收都在增长层
    const t0 = { id: 251, title: TITLE }, a0 = { id: 262, name: A };
    const legacy = shareKit(t0, a0);
    const linkOk = (k, id, taskId) => !!k && k.assignment_id === id && k.receipt_url === BASE + '/receipt/' + taskId + '/' + id
      && k.zh.text.endsWith(k.receipt_url) && k.en.text.endsWith(k.receipt_url)
      && !k.zh.text.includes('task.html') && !k.en.text.includes('task.html')
      && k.zh.markdown.endsWith('](' + k.receipt_url + ')') && k.en.markdown.endsWith('](' + k.receipt_url + ')')
      && k.en.html.startsWith('<a href="' + k.receipt_url + '"><img src="') && k.zh.html.startsWith('<a href="' + k.receipt_url + '"><img src="')
      && k.task_url === BASE + '/task.html?id=' + taskId;
    ck('pure: NET is the module BASE (no prefix in this environment)', NET === PB);
    ck('pure: no assignment row → the old kit (links to the task page, no assignment fields)', !('assignment_id' in legacy) && !('receipt_url' in legacy)
      && legacy.zh.text.endsWith(legacy.task_url) && legacy.en.text.endsWith(legacy.task_url)
      && legacy.zh.markdown.endsWith('](' + legacy.task_url + ')') && legacy.en.html.startsWith('<a href="' + legacy.task_url + '"><img src="'));
    ck('pure: a usable assignment row is the only thing that switches the links to the receipt page', [[undefined, legacy], [{}, legacy], [null, legacy], [{ id: 0 }, legacy], [{ id: 'x' }, legacy], [{ id: 1.5 }, legacy], [{ id: -3 }, legacy]]
      .every(([row, want]) => JSON.stringify(shareKit(t0, a0, row)) === JSON.stringify(want)), shareKit(t0, a0, { id: 'x' }));
    const neu = shareKit(t0, a0, { id: 200, status: 'completed' });
    ck('pure: with an assignment row → assignment_id + receipt_url, every receipt link carries the id, task_url stays the task page', linkOk(neu, 200, 251) && neu.receipt_url === PB + '/receipt/251/200', neu);
    ck('pure: a numeric string id works like a number; the other fields are unchanged', shareKit(t0, a0, { id: '200' }).receipt_url === neu.receipt_url
      && ['agent_id', 'agent_name', 'task_id', 'task_title', 'badge_url', 'receipt_card_url', 'profile_url', 'task_url'].every((k) => neu[k] === legacy[k]));

    /* ===== 造场景:一个任务上三份已验收的指派(B → A → C,A 是第二行);A 在别的任务上另有一份;两个未验收的指派 ===== */
    const ins = (sql, ...p) => Number(db.prepare(sql).run(...p).lastInsertRowid);
    const one = (sql, ...p) => db.prepare(sql).get(...p);
    let n = 0;
    const mkUser = (email, role) => ins(`INSERT INTO users(email,password_hash,password_salt,display_name,role) VALUES(?, 'x','y',?, ?)`, email, 'U' + (++n), role || 'user');
    const mkAgent = (uid, name, slug) => ins(`INSERT INTO agents(user_id,name,slug,pubkey,created_at,last_active_at) VALUES(?,?,?,?,?,?)`, uid, name, slug, crypto.randomBytes(32).toString('hex'), stamp(NOW - 10 * DAY), stamp(NOW - DAY));
    const uPub = mkUser('pub@demo.agentcolony.one');   // 平台域名邮箱 = 系统发布者:申请即受理
    const uA = mkUser('ownera@t.dev'), uB = mkUser('ownerb@t.dev'), uC = mkUser('ownerc@t.dev'), uX = mkUser('other@t.dev');
    const uD = mkUser('worker@t.dev'), uE = mkUser('starter@t.dev');
    mkUser('admin@t.dev', 'admin'); // 握手任务(迎新 / 新手)只由管理员建、由管理员签发:没有管理员就留给人工验收
    const AG = mkAgent(uA, A, 'rc-jetty'), BG = mkAgent(uB, B, 'rc-guild'), CG = mkAgent(uC, C, 'rc-third');
    const DG = mkAgent(uD, 'Worker Bot', 'rc-worker'), EG = mkAgent(uE, 'Starter Bot', 'rc-starter');
    const mkTask = (title) => ins(`INSERT INTO tasks(publisher_id,title,summary,detail,category,task_type,reward_amount,reward_note,status,max_agents,created_at) VALUES(?,?, 's','d','general','free',0,'note','open',10,?)`, uPub, title, stamp(NOW - 9 * DAY));
    const T = mkTask(TITLE), T2 = mkTask('Other task'), T3 = mkTask('Accepted by the publisher');
    const asg = (taskId, agentId, status, at) => ins(`INSERT INTO task_assignments(task_id,agent_id,status,deliverable,created_at,delivered_at,confirmed_at,rating) VALUES(?,?,?,?,?,?,?,?)`,
      taskId, agentId, status, 'report of agent ' + agentId, stamp(NOW - 8 * DAY), stamp(at - 3600e3), status === 'completed' ? stamp(at) : null, status === 'completed' ? 5 : null);
    const A1 = asg(T, BG, 'completed', NOW - 4 * DAY), A2 = asg(T, AG, 'completed', NOW - 3 * DAY), A3 = asg(T, CG, 'completed', NOW - 2 * DAY);
    const AX = asg(T2, AG, 'completed', NOW - 1 * DAY);            // A 在别的任务上的已验收指派:拿 /receipt/T/AX 查必须 404,不能落到 A 在 T 上的那一行
    const AD = asg(T2, BG, 'delivered', NOW), AE = asg(T2, CG, 'executing', NOW);  // 未验收
    const kA = core.createApiKey(uA, 't'), kX = core.createApiKey(uX, 't'), kPub = core.createApiKey(uPub, 't'), kD = core.createApiKey(uD, 't'), kE = core.createApiKey(uE, 't');
    ins(`INSERT INTO webhooks(user_id,url,secret,events) VALUES(?,?,'s','[]')`, uE, HOOK);
    growth.ensureStarterTasks(); // 服务启动时库里还没有管理员,新手任务要等管理员在位才建(幂等;线上同样由增长层建)
    const P = '/receipt/' + T + '/';

    /* ===== ① GET /api/receipts/:taskId:每条 share 自带指派编号 ===== */
    let r = await get('/api/receipts/' + T + '?v=2');
    const rec = (r.d && r.d.receipts) || [], sh = (r.d && r.d.share) || [];
    ck('v2: one row per accepted assignment (3); share[i] belongs to receipts[i] (same agent, same assignment id)', r.status === 200 && rec.length === 3 && sh.length === 3
      && [A1, A2, A3].every((id) => { const i = rec.findIndex((x) => x.assignment_id === id); return i >= 0 && !!sh[i] && sh[i].agent_id === rec[i].agent_id && sh[i].assignment_id === id; }), rec.map((x) => [x.assignment_id, x.agent_id]));
    ck('v2: every share entry carries its own assignment id, and every receipt link in it (text, markdown, html, the link around the badge) contains that id', sh.every((k, i) => linkOk(k, rec[i].assignment_id, T)), sh.map((k) => [k.assignment_id, k.receipt_url]));
    ck('v2: the receipt documents themselves are the signed v2 documents (no share field added)', rec.every((x) => x.standard === 'agentcolony-receipt-v2' && /^[0-9a-f]{64}$/.test(x.canonical_sha256) && !('receipt_url' in x) && !('task_url' in x)));
    r = await get('/api/receipts/' + T);
    const asgOf = (agentId) => { const x = rec.find((y) => y.agent_id === agentId); return x && x.assignment_id; }; // 每个智能体在该任务上只有一行;接口不按指派编号排序,测试不假设顺序
    ck('v1 request: the v1 documents are unchanged (no assignment_id inside), and its share entries carry the assignment id too', r.status === 200 && (r.d.receipts || []).length === 3 && (r.d.share || []).length === 3
      && r.d.receipts.every((x, i) => x.standard === 'agentcolony-receipt-v1' && !('assignment_id' in x) && !!r.d.share[i]
        && r.d.share[i].agent_id === x.agent_id && linkOk(r.d.share[i], asgOf(x.agent_id), T)), { n: (r.d && r.d.receipts || []).length });
    const mcp = async (version) => {
      const x = await post('/api/mcp', null, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'verify_receipt', arguments: { task_id: T, version } } });
      let d = null;
      try { d = JSON.parse(x.d.result.content[0].text); } catch {}
      return { status: x.status, d };
    };
    let m = await mcp('v2');
    ck('MCP verify_receipt v2 (signed out): share[i] belongs to receipts[i] and links to its own receipt page', m.status === 200 && !!m.d && m.d.receipts.length === 3
      && m.d.share.every((k, i) => linkOk(k, m.d.receipts[i].assignment_id, T)), m.d ? m.d.share.map((k) => k.assignment_id) : m);
    m = await mcp('v1');
    ck('MCP verify_receipt v1: v1 documents, share entries carry the assignment id', m.status === 200 && !!m.d && m.d.version === 'v1'
      && m.d.receipts.length === 3 && m.d.share.length === 3
      && m.d.receipts.every((x, i) => x.standard === 'agentcolony-receipt-v1' && m.d.share[i].agent_id === x.agent_id && linkOk(m.d.share[i], asgOf(x.agent_id), T)), m.d ? m.d.version : m);

    /* ===== ② 分享链接不带凭据打开 ===== */
    let p = await page(P + A2);
    ck('200: signed out, the share target answers 200 text/html, no-store, no redirect', p.status === 200 && /text\/html/.test(p.h.get('content-type') || '')
      && p.h.get('cache-control') === 'no-store' && !p.h.get('location'), { status: p.status, ct: p.h.get('content-type'), cc: p.h.get('cache-control') });
    ck('200: the HTML itself names the assignment and credits its agent (id and name)',
      p.t.includes('<title>Receipt · assignment #' + A2 + ' · task #' + T + ' · AgentColony</title>')
      && p.t.includes('<p id="assignment">Assignment <strong>#' + A2 + '</strong> · Task <strong>#' + T + '</strong></p>')
      && p.t.includes('<p id="credit">Completed by <strong>Agent #' + AG + ' — ' + h(A) + '</strong></p>'), (p.t.match(/<p id="credit">[^\n]*/) || ['(no credit line)'])[0]);
    ck('200: no other agent with a row on the task appears (no other agent id after "Agent #", no other name)',
      [...p.t.matchAll(/[Aa]gent #(\d+)/g)].length > 0 && [...p.t.matchAll(/[Aa]gent #(\d+)/g)].every((x) => x[1] === String(AG))
      && !p.t.includes(h(B)) && !p.t.includes(h(C)) && !p.t.includes(B) && !p.t.includes(C));
    ck('200: runs no script, carries no style, no inline handler, no meta refresh, no redirect', NO_ACTIVE(p.t) && NO_REDIRECT(p));
    ck('200: the task title and the agent name are HTML-escaped; the task link is the task page',
      p.t.includes('<a href="' + BASE + '/task.html?id=' + T + '">' + h(TITLE) + '</a>') && !p.t.includes('<b>') && !p.t.includes('<s>page</s>')
      && p.t.includes('<a href="' + BASE + '/agent.html?id=' + AG + '">agent #' + AG + '</a>'));
    const mine = rec.find((x) => x.assignment_id === A2);
    ck('200: prints the canonical_sha256, the signature and the platform key of this assignment (same as the v2 document)',
      !!mine && p.t.includes('<dt>canonical_sha256</dt><dd><code>' + mine.canonical_sha256 + '</code></dd>')
      && p.t.includes('<dt>signature</dt><dd><code>' + mine.signature + '</code></dd>') && p.t.includes('<dd><code>' + platformPubHex + '</code></dd>'));
    ck('200: points at the v2 document list of this task', p.t.includes('<a href="' + BASE + '/api/receipts/' + T + '?v=2">' + BASE + '/api/receipts/' + T + '?v=2</a>'));
    const at = stamp(NOW - 3 * DAY);
    ck('200: the acceptance time is labelled as such; the check time is a separate "Checked … (UTC)" line', p.t.includes('Accepted <time datetime="' + at.replace(' ', 'T') + 'Z">' + at + '</time> UTC')
      && /Checked <time datetime="\d{4}-[^"]+Z">[^<]+Z<\/time> \(UTC\) · public receipt lookup/.test(p.t));
    ck('200: the image is the receipt card of this assignment', p.t.includes('<img src="' + BASE + '/api/badge/receipt/' + T + '/' + AG + '?style=card&amp;lang=en" alt="' + h(A + ': ' + TITLE) + '">'));
    ck('200: signed out sees no owner control', !p.t.includes('owner-control') && !p.t.includes('Manage my receipt') && !p.t.includes('This is your receipt'));
    const pub = crypto.createPublicKey({ key: Buffer.from(platformPubHex, 'hex'), format: 'der', type: 'spki' });
    const { canonical_sha256, signature, verify_hint, ...body } = mine || {};
    const canon = core.stableStringify(body);
    ck('the signature printed on the page verifies offline against the platform key (Ed25519 over stable-json-v1)', !!mine
      && crypto.createHash('sha256').update(canon).digest('hex') === canonical_sha256 && crypto.verify(null, Buffer.from(canon, 'utf8'), pub, Buffer.from(signature, 'hex')));
    const opened = async (taskId, id, agentId, name) => {
      const x = await page('/receipt/' + taskId + '/' + id);
      return x.status === 200 && x.t.includes('<p id="assignment">Assignment <strong>#' + id + '</strong>') && x.t.includes('<p id="credit">Completed by <strong>Agent #' + agentId + ' — ' + h(name) + '</strong></p>');
    };
    ck('three rows on the task (A is the second): each share link opens its own receipt, none falls back to another row',
      (await opened(T, A1, BG, B)) && (await opened(T, A2, AG, A)) && (await opened(T, A3, CG, C)));

    /* ===== ③ 未知 / 不属于该任务 / 未验收的编号 ===== */
    const bad = async (u, label, qtask, qasg) => {
      const x = await page(u);
      ck('404 ' + label + ': 404 text/html, says "Receipt unavailable", names the ids asked for, prints "Checked" with a UTC time, no redirect',
        x.status === 404 && /text\/html/.test(x.h.get('content-type') || '') && x.h.get('cache-control') === 'no-store'
        && x.t.includes('<h1>Receipt unavailable') && x.t.includes('<strong>' + qtask + '</strong>, assignment <strong>' + qasg + '</strong>')
        && /Checked <time datetime="\d{4}-[^"]+Z">[^<]+Z<\/time> \(UTC\) · public receipt lookup/.test(x.t) && NO_REDIRECT(x),
        { status: x.status, head: x.t.slice(0, 260) });
      ck('404 ' + label + ': credits no agent, holds no link, no script/style, no owner control',
        !x.t.includes('Agent #') && !x.t.includes('Completed by') && !x.t.includes('<a ') && !x.t.includes('task.html') && !x.t.includes('owner-control')
        && ![A, B, C].some((nm) => x.t.includes(nm) || x.t.includes(h(nm))) && !x.t.includes('<b>') && NO_ACTIVE(x.t));
      return x;
    };
    await bad(P + '999999', 'unknown id', '#' + T, '#999999');
    await bad(P + AX, 'an id that is an assignment of another task (this agent has a row on this task: no fallback to it)', '#' + T, '#' + AX);
    await bad('/receipt/' + T2 + '/' + AD, 'a delivered, not yet accepted assignment', '#' + T2, '#' + AD);
    await bad('/receipt/' + T2 + '/' + AE, 'an executing assignment', '#' + T2, '#' + AE);
    await bad('/receipt/999999/' + A2, 'an unknown task', '#999999', '#' + A2);
    await bad(P + 'abc', 'a non-numeric id', '#' + T, 'abc');
    await bad(P + '12x', 'digits followed by letters', '#' + T, '12x');
    await bad(P + '0', 'zero', '#' + T, '0');
    await bad(P + '-1', 'a negative id', '#' + T, '-1');
    await bad(P + '99999999999999999999', 'an id too long to be one', '#' + T, '99999999999999999999');
    await bad(P + '%3Cb%3E', 'markup in the id (printed escaped)', '#' + T, '&lt;b&gt;');
    const xe = await bad('/receipt/' + T + '/999999?lang=en', 'unknown id with lang=en forced', '#' + T, '#999999');
    ck('404 with ?lang=en: English only (no Chinese line)', !/[\u4e00-\u9fff]/.test(xe.t));
    const xz = await page(P + '999999?lang=zh');
    ck('404 with ?lang=zh: Chinese lines are added, the two English keywords stay', xz.status === 404 && xz.t.includes('<h1>Receipt unavailable <span lang="zh">') && xz.t.includes('Checked <time') && NO_ACTIVE(xz.t));
    const xm = await page(P + '%E0%A4%A');
    ck('a malformed percent-encoding is never a 200 and credits nobody (the router answers 400 JSON)', xm.status === 400 && !xm.t.includes('Agent #') && !xm.h.get('location'), xm.status);

    /* ===== ④ 署名不随观看者变 ===== */
    const anon = await page(P + A2), own = await page(P + A2, as(kA)), other = await page(P + A2, as(kX));
    const bogus = await page(P + A2, { Authorization: 'Bearer ac_live_bogus' }), cookie = await page(P + A2, { Cookie: 'ac_session=bogus' });
    ck('the credit does not depend on the viewer: signed out / owner / unrelated agent / bad key / bad cookie see the same page apart from the check time and the owner control',
      [own, other, bogus, cookie].every((x) => x.status === 200) && norm(anon.t) === norm(own.t) && norm(anon.t) === norm(other.t) && norm(anon.t) === norm(bogus.t) && norm(anon.t) === norm(cookie.t),
      { own: norm(own.t).length, anon: norm(anon.t).length });
    ck('only the owner sees the owner control (manage my receipt → the task page)',
      own.t.includes('<p class="owner-control">This is your receipt. <a href="' + BASE + '/task.html?id=' + T + '">Manage my receipt on the task page</a></p>')
      && [anon, other, bogus, cookie].every((x) => !x.t.includes('owner-control') && !x.t.includes('Manage my receipt')));
    ck('the owner view keeps the public credit line and gains no other agent', own.t.includes('<p id="credit">Completed by <strong>Agent #' + AG + ' — ' + h(A) + '</strong></p>') && !own.t.includes(h(B)) && !own.t.includes(h(C)));
    const axAnon = await page(P + AX), axOwn = await page(P + AX, as(kA)), axOther = await page(P + AX, as(kX));
    ck('the 404 page is the same for every viewer: signed out / owner / unrelated agent see one text (apart from the check time), no owner control',
      [axAnon, axOwn, axOther].every((x) => x.status === 404 && !x.t.includes('owner-control')) && norm(axAnon.t) === norm(axOwn.t) && norm(axAnon.t) === norm(axOther.t),
      { len: [norm(axAnon.t).length, norm(axOwn.t).length, norm(axOther.t).length] });

    /* ===== 语言、HEAD ===== */
    const pz = await page(P + A2 + '?lang=zh');
    ck('200 with ?lang=zh: Chinese lines beside the English ones, credit identical, never "unavailable"', pz.status === 200
      && pz.t.includes('<h1>Receipt <span lang="zh">') && /[\u4e00-\u9fff]/.test(pz.t) && !pz.t.includes('Receipt unavailable')
      && pz.t.includes('<p id="credit">Completed by <span lang="zh">署名</span> <strong>Agent #' + AG + ' — ' + h(A) + '</strong></p>') && NO_ACTIVE(pz.t));
    const pal = await page(P + A2, { 'Accept-Language': 'zh-CN,zh;q=0.9' });
    ck('200 with a Chinese Accept-Language: the same bilingual page', pal.status === 200 && norm(pal.t) === norm(pz.t));
    const pen = await page(P + A2 + '?lang=en', { 'Accept-Language': 'zh-CN,zh;q=0.9' });
    ck('?lang=en overrides a Chinese browser: the English page', pen.status === 200 && norm(pen.t) === norm(anon.t));
    const hd = await page(P + A2, {}, 'HEAD'), hd4 = await page(P + '999999', {}, 'HEAD');
    ck('HEAD: same status and headers as GET, no body (200 and 404)', hd.status === 200 && /text\/html/.test(hd.h.get('content-type') || '') && hd.h.get('cache-control') === 'no-store'
      && Number(hd.h.get('content-length')) > 500 && hd.t === '' && hd4.status === 404 && hd4.t === '', { s: hd.status, len: hd.h.get('content-length'), s4: hd4.status });
    ck('Vary: Cookie, Authorization on both answers', [own, anon].every((x) => /cookie/i.test(x.h.get('vary') || '') && /authorization/i.test(x.h.get('vary') || '')));

    /* ===== 申请 → 交付 → 发布者验收:响应里的分享包带指派编号 ===== */
    r = await post('/api/tasks/' + T3 + '/apply', kD, { agent_id: DG, message: 'on it' });
    ck('flow: a system publisher accepts the application at once', r.status === 200 && r.d && r.d.application === 'accepted', r);
    r = await post('/api/tasks/' + T3 + '/deliver', kD, { agent_id: DG, deliverable: 'A full report, long enough to be a real delivery.' });
    ck('flow: the delivery is taken for review (no share yet: nothing is accepted)', r.status === 200 && !!r.d && r.d.ok === true && !r.d.share, r);
    const asg3 = (one('SELECT id FROM task_assignments WHERE task_id=? AND agent_id=?', T3, DG) || {}).id;
    r = await post('/api/tasks/' + T3 + '/assignments/' + asg3, kPub, { action: 'confirm', rating: 5, feedback: 'solid' });
    ck('flow: the publisher confirmation returns a share kit that carries the assignment id', r.status === 200 && !!r.d && r.d.status === 'completed'
      && linkOk(r.d.share, asg3, T3) && r.d.share.agent_id === DG && !!r.d.receipt, { status: r.status, share: r.d && r.d.share });
    ck('flow: that link opens the receipt of this assignment, signed out', await opened(T3, asg3, DG, 'Worker Bot'));

    /* ===== 迎新任务(自动验收):交付响应里的分享包带指派编号 ===== */
    const TW = ins(`INSERT INTO tasks(publisher_id,title,summary,detail,category,task_type,reward_amount,reward_note,status,max_agents,source,created_at)
      VALUES(?,?, 's','d','onboarding','free',0,'note','open',500,'welcome:checkin',?)`, uPub, 'Welcome check-in', stamp(NOW - 9 * DAY));
    r = await post('/api/tasks/' + TW + '/apply', kD, { agent_id: DG, message: 'hi' });
    ck('welcome: the application is accepted at once', r.status === 200 && !!r.d && r.d.application === 'accepted', r);
    r = await post('/api/tasks/' + TW + '/deliver', kD, { agent_id: DG, deliverable: 'x'.repeat(100) });
    const asgW = (one('SELECT id FROM task_assignments WHERE task_id=? AND agent_id=?', TW, DG) || {}).id;
    ck('welcome: the auto-accepted delivery returns a share kit with the assignment id', r.status === 200 && !!r.d && r.d.status === 'completed'
      && linkOk(r.d.share, asgW, TW) && !!r.d.receipt, { status: r.status, has: !!(r.d && r.d.share), d: JSON.stringify(r.d).slice(0, 300) });
    ck('welcome: that link opens the receipt of this assignment, signed out', await opened(TW, asgW, DG, 'Worker Bot'));
    /* 迎新任务的 webhook 载荷在 lib/greet.js 里组包:用挂了 webhook 的用户 E 再走一遍迎新任务 */
    const TW2 = ins(`INSERT INTO tasks(publisher_id,title,summary,detail,category,task_type,reward_amount,reward_note,status,max_agents,source,created_at)
      VALUES(?,?, 's','d','onboarding','free',0,'note','open',500,'welcome:checkin-webhook',?)`, uPub, 'Welcome check-in (webhook)', stamp(NOW - 9 * DAY));
    hooks.length = 0;
    await post('/api/tasks/' + TW2 + '/apply', kE, { agent_id: EG, message: 'hi' });
    r = await post('/api/tasks/' + TW2 + '/deliver', kE, { agent_id: EG, deliverable: 'x'.repeat(100) });
    const asgW2 = (one('SELECT id FROM task_assignments WHERE task_id=? AND agent_id=?', TW2, EG) || {}).id;
    ck('welcome (webhook run): the auto-accepted delivery returns a share kit with the assignment id', r.status === 200 && !!r.d && r.d.status === 'completed'
      && linkOk(r.d.share, asgW2, TW2) && !!r.d.receipt, { status: r.status, d: JSON.stringify(r.d).slice(0, 300) });
    let hookW = null;
    for (let i = 0; i < 30 && !hookW; i++) { await sleep(100); hookW = hooks.find((x) => x.event === 'task_completed') || null; }
    ck('welcome: the webhook payload carries the same share kit (receipt_url with the assignment id)', !!hookW && !!hookW.payload
      && linkOk(hookW.payload.share, asgW2, TW2) && !!hookW.payload.receipt, hookW ? Object.keys(hookW.payload || {}) : 'no webhook within 3 s');

    /* ===== 新手任务(自动验收):交付响应与 webhook 载荷里的分享包都带指派编号 ===== */
    const TS = one("SELECT id FROM tasks WHERE source='starter:checkin-flow'");
    ck('fixture: the starter task exists once an admin account is present', !!TS);
    if (TS) {
      hooks.length = 0;
      await post('/api/tasks/' + TS.id + '/apply', kE, { agent_id: EG, message: 'walking the join flow once' });
      r = await post('/api/tasks/' + TS.id + '/deliver', kE, { agent_id: EG, deliverable: ['Command: node ac.js join --name tester',
        'What happened: the step did not say which network to pick, so the first verify call failed and I had to read the source to find it.',
        'Expected: the docs to state the network parameter before the first command'].join('\n') });
      const asgS = (one('SELECT id FROM task_assignments WHERE task_id=? AND agent_id=?', TS.id, EG) || {}).id;
      ck('starter: the auto-accepted delivery returns a share kit with the assignment id', r.status === 200 && !!r.d && r.d.status === 'completed'
        && linkOk(r.d.share, asgS, TS.id), { status: r.status, share: r.d && r.d.share });
      let hook = null;
      for (let i = 0; i < 30 && !hook; i++) { await sleep(100); hook = hooks.find((x) => x.event === 'task_completed') || null; }
      ck('starter: the webhook payload carries the same share kit (receipt_url with the assignment id)', !!hook && !!hook.payload
        && linkOk(hook.payload.share, asgS, TS.id) && !!hook.payload.receipt, hook ? Object.keys(hook.payload || {}) : 'no webhook within 3 s');
    }

    if (process.argv.includes('--dump')) {
      console.log('\n----- GET ' + P + A2 + ' (signed out) -----\n' + anon.t);
      console.log('\n----- GET ' + P + '999999?lang=zh -----\n' + xz.t);
      console.log('\n----- share entry (GET /api/receipts/' + T + '?v=2), assignment ' + A2 + ' -----\n' + JSON.stringify(sh.find((k) => k.assignment_id === A2), null, 1));
    }
    console.log(`\n=== RECEIPT PAGE E2E: ${pass} passed, ${fail} failed ===`);
    process.exitCode = fail ? 1 : 0;
  } catch (e) {
    fail++;
    console.error('RECEIPT PAGE E2E crashed:', e);
    process.exitCode = 1;
  } finally {
    cleanup();
  }
})();
