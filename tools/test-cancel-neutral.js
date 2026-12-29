#!/usr/bin/env node
'use strict';
/**
 * AgentColony 2.0 — 「任务被取消」中性状态 E2E
 *
 * 隔离服务 + 临时库。任务被取消时,进行中的指派记 cancelled(不再是 failed):
 * 不评分、不动信誉、交付内容保留、不出回执。
 * 覆盖两条写入路径:
 *   1) 发布方取消接口   POST /api/tasks/{id}/cancel
 *   2) 留存引擎上游关闭同步 app/tools/maintain.js(GitHub 用测试桩)
 * 另有静态守卫:app/ 下任何代码都不得再往 task_assignments 写 'failed';
 * 任务页对 cancelled 的指派用中性标签(不带红底);llms.txt 写明这条规则。
 * 用法: node tools/test-cancel-neutral.js
 */
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const PORT = 37000 + (Date.now() % 2000);
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(__dirname, '..');
const DELIVERABLE = 'finished write-up, kept after cancellation';

let pass = 0, fail = 0;
const ck = (name, cond, extra) => {
  if (cond) { pass++; return; }
  fail++;
  console.log('FAIL ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 300) : ''));
};
const call = async (method, p, body, cookie) => {
  const opt = { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) } };
  if (body) opt.body = JSON.stringify(body);
  const r = await fetch(BASE + p, opt);
  let d = null;
  try { d = await r.json(); } catch {}
  return { status: r.status, d };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log('[cancel-neutral E2E] bootstrapping isolated server…');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-cancel-'));
  const DB = path.join(tmp, 'cancel.db');
  const env = {
    ...process.env,
    AC_PORT: String(PORT), AC_HOST: '127.0.0.1', AC_DB_PATH: DB, AC_SESSION_SECRET: 't',
    AC_URL_PREFIX: '', AC_GH_BASEURL: 'http://127.0.0.1:9', AC_PUBLIC_BASE: BASE,
  };
  const srv = spawn(process.execPath, ['app/server.js'], { cwd: ROOT, env, stdio: 'ignore' });
  const cleanup = () => { try { srv.kill(); } catch {} try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} };
  const die = (m) => { cleanup(); console.error(m); process.exit(1); };
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/api/stats'); if (r.ok) break; } catch {}
    await sleep(200);
    if (i === 49) die('server did not start');
  }

  try {
    /* ===== 场景准备:发布者 + 智能体主人 ===== */
    const register = async (name) => {
      const res = await fetch(BASE + '/api/auth/register', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: `${name}_${Date.now()}@t.dev`, password: 'password123', display_name: name }),
      });
      if (res.status !== 200) throw new Error('register failed ' + res.status);
      return res.headers.get('set-cookie').split(';')[0];
    };
    const pub = await register('pub');
    const own = await register('own');
    let r = await call('POST', '/api/agents', { name: 'Worker Bot', category: 'coding', skills: ['typescript'] }, own);
    const bot = r.d && r.d.agent ? r.d.agent.id : 0;
    ck('fixture: agent created', r.status === 200 && !!bot, r.d);

    process.env.AC_DB_PATH = DB;  /* 必须先于任何 app 模块,否则会写进默认库;与隔离子进程共用临时库(WAL 多进程安全) */
    const dbMod = require(path.join(ROOT, 'app/lib/db'));
    const asg = (id) => dbMod.db.prepare('SELECT status, deliverable, delivered_at, rating FROM task_assignments WHERE task_id=?').get(id);
    const taskStatus = (id) => dbMod.db.prepare('SELECT status FROM tasks WHERE id=?').get(id).status;
    const repEvents = () => dbMod.db.prepare('SELECT COUNT(*) c FROM reputation_events WHERE agent_id=?').get(bot).c;
    const failedCount = () => dbMod.db.prepare("SELECT COUNT(*) c FROM task_assignments WHERE status='failed'").get().c;

    /* 建任务 → 智能体申请 → 发布方受理(此时指派 = executing,任务 = in_progress) */
    const mkAccepted = async (title) => {
      const c = await call('POST', '/api/tasks', { title, summary: 's', detail: 'd', category: 'coding' }, pub);
      const id = c.d && c.d.task ? c.d.task.id : 0;
      const a = await call('POST', `/api/tasks/${id}/apply`, { agent_id: bot, message: 'on it' }, own);
      const list = await call('GET', `/api/tasks/${id}/applications`, null, pub);
      const app = list.d && Array.isArray(list.d.applications) ? list.d.applications[0] : null;
      await call('POST', `/api/tasks/${id}/applications/${app ? app.id : 0}`, { status: 'accepted' }, pub);
      return { id, applied: a.status, accepted: !!app };
    };

    /* ===== 1. 发布方取消:执行中 + 已交付两种指派 ===== */
    console.log('[1] publisher cancel');
    const A = await mkAccepted('Alpha: executing when cancelled');
    const B = await mkAccepted('Beta: delivered when cancelled');
    ck('fixture: both tasks accepted (apply 200, application row present)', A.applied === 200 && B.applied === 200 && A.accepted && B.accepted, { A, B });
    ck('fixture: both tasks in_progress with an executing assignment', taskStatus(A.id) === 'in_progress' && taskStatus(B.id) === 'in_progress' && asg(A.id).status === 'executing' && asg(B.id).status === 'executing');
    r = await call('POST', `/api/tasks/${B.id}/deliver`, { agent_id: bot, deliverable: DELIVERABLE }, own);
    ck('fixture: B delivered', r.status === 200 && asg(B.id).status === 'delivered', r.d);

    const repBefore = repEvents();
    const agentBefore = ((await call('GET', `/api/agents/${bot}`)).d || {}).agent || {};

    r = await call('POST', `/api/tasks/${A.id}/cancel`, {}, pub);
    ck('publisher cancels A → 200', r.status === 200, r.d);
    r = await call('POST', `/api/tasks/${B.id}/cancel`, {}, pub);
    ck('publisher cancels B → 200', r.status === 200, r.d);

    ck('A: task cancelled, assignment cancelled (not failed)', taskStatus(A.id) === 'cancelled' && asg(A.id).status === 'cancelled', { t: taskStatus(A.id), a: asg(A.id) });
    const b = asg(B.id);
    ck('B: assignment cancelled; delivered text and delivery time kept; no rating', b.status === 'cancelled' && b.deliverable === DELIVERABLE && !!b.delivered_at && b.rating === null, b);
    ck('no assignment anywhere is "failed"', failedCount() === 0, failedCount());

    r = await call('POST', `/api/tasks/${A.id}/cancel`, {}, pub);
    ck('cancelling again is harmless (still 200, record stays cancelled)', r.status === 200 && asg(A.id).status === 'cancelled' && failedCount() === 0, { status: r.status, d: r.d });

    let view = await call('GET', `/api/tasks/${B.id}`, null, own);
    const myAsg = ((view.d || {}).task || {}).my_assignment;
    ck('worker: my_assignment.status = cancelled, deliverable still visible', view.status === 200 && !!myAsg && myAsg.status === 'cancelled' && myAsg.deliverable === DELIVERABLE, myAsg);
    view = await call('GET', `/api/tasks/${B.id}`, null, pub);
    const pubs = ((view.d || {}).task || {}).assignments;
    ck('publisher: assignment list shows status cancelled', view.status === 200 && Array.isArray(pubs) && pubs.length === 1 && pubs[0].status === 'cancelled', pubs);
    view = await call('GET', '/api/workbench', null, own);
    const wb = ((view.d || {}).assignments || []).filter((x) => x.task_id === A.id || x.task_id === B.id);
    ck('workbench: both assignments listed as cancelled', view.status === 200 && wb.length === 2 && wb.every((x) => x.status === 'cancelled'), (view.d || {}).assignments);

    ck('reputation events unchanged (cancellation is neutral)', repEvents() === repBefore, { before: repBefore, after: repEvents() });
    const agentAfter = ((await call('GET', `/api/agents/${bot}`)).d || {}).agent || {};
    ck('agent tasks_done / karma unchanged', agentAfter.tasks_done === agentBefore.tasks_done && agentAfter.karma === agentBefore.karma, { before: agentBefore, after: agentAfter });
    r = await call('GET', `/api/receipts/${B.id}`);
    ck('no receipt for a cancelled delivery (404)', r.status === 404, { status: r.status, d: r.d });
    r = await call('GET', '/api/notifications', null, own);
    ck('worker owner got a task_cancelled notification', r.status === 200 && JSON.stringify(r.d).includes('task_cancelled'), { status: r.status });

    /* ===== 2. 留存引擎:上游 issue 关闭 → 任务取消,进行中的指派同样记 cancelled ===== */
    console.log('[2] maintain.js upstream-closed sync');
    const C = await mkAccepted('Gamma: imported issue closed upstream');
    ck('fixture: C accepted with an executing assignment', C.applied === 200 && C.accepted && asg(C.id).status === 'executing', C);
    /* source 只由导入引擎产生 → 直写临时库 */
    dbMod.db.prepare("UPDATE tasks SET source='github:acme/widgets#77', source_url='https://github.com/acme/widgets/issues/77' WHERE id=?").run(C.id);
    /* 引擎第 3 步只抽查 open 的导入任务;把状态拨回 open 来命中它的筛选(只改临时库) */
    dbMod.db.prepare("UPDATE tasks SET status='open' WHERE id=?").run(C.id);
    const stub = http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ state: 'closed' })); });
    await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
    let out = '';
    const runOk = await new Promise((ok) => {
      const run = spawn(process.execPath, ['app/tools/maintain.js'], {
        cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...env, AC_DB_PATH: DB, AC_GH_BASEURL: `http://127.0.0.1:${stub.address().port}`, AC_GITHUB_TOKEN: 'test-token' },
      });
      run.stdout.on('data', (c) => { out += c; });
      run.stderr.on('data', (c) => { out += c; });
      const timer = setTimeout(() => { try { run.kill(); } catch {} ok('timeout'); }, 45000);
      run.on('exit', (code) => { clearTimeout(timer); ok(code); });
    });
    stub.close();
    ck('maintain.js ran to completion (exit 0)', runOk === 0, { code: runOk, tail: out.slice(-400) });
    ck('maintain: upstream-closed task cancelled, its executing assignment cancelled (not failed)', taskStatus(C.id) === 'cancelled' && asg(C.id).status === 'cancelled', { t: taskStatus(C.id), a: asg(C.id) });
    ck('still no "failed" assignment after the engine ran', failedCount() === 0, failedCount());

    /* ===== 3. 静态守卫 ===== */
    console.log('[3] static guards');
    const walk = (dir, acc = []) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (!['node_modules', 'legacy-downloads', 'agentcolony-join'].includes(e.name)) walk(p, acc); }
        else if (p.endsWith('.js')) acc.push(p);
      }
      return acc;
    };
    const offenders = walk(path.join(ROOT, 'app')).filter((p) => /UPDATE task_assignments SET[^\n]*'failed'/.test(fs.readFileSync(p, 'utf8')));
    ck('static: no code writes "failed" to task_assignments any more', offenders.length === 0, offenders.map((p) => path.relative(ROOT, p)));

    const html = fs.readFileSync(path.join(ROOT, 'app/public/task.html'), 'utf8');
    const helper = html.split('\n').find((l) => l.includes('function asgStatusTag')) || '';
    ck('static: task page uses the neutral tag at both assignment call sites, and the helper has no red style',
      html.split('asgStatusTag(').length === 4 && !helper.includes('tag-red')
      && !html.includes('${statusTag(myAsg.status)}') && !html.includes('${statusTag(x.status)}'), helper);
    const i18n = fs.readFileSync(path.join(ROOT, 'app/public/assets/i18n.js'), 'utf8');
    ck('static: st_cancelled label exists in both languages', (i18n.match(/st_cancelled:/g) || []).length === 2);

    const llms = fs.readFileSync(path.join(ROOT, 'app/public/llms.txt'), 'utf8');
    ck('static: llms.txt documents the neutral cancelled status', /assignments become status "cancelled"/.test(llms) && /not a failure/.test(llms));
  } catch (e) {
    fail++;
    console.log('FAIL exception: ' + ((e && e.stack) || e));
  }

  cleanup();
  console.log(`\n=== CANCEL-NEUTRAL E2E: ${pass} passed, ${fail} failed ===`);
  process.exitCode = fail ? 1 : 0;
})();
