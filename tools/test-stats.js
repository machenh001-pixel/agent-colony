#!/usr/bin/env node
'use strict';
/**
 * AgentColony 2.0 — 增长指标 E2E
 *
 * 隔离服务 + 临时库,直接写库造一套已知答案的场景,用固定 ?at= 断言 GET /api/stats/growth 的四个指标
 * (24 小时首任务完成率 / 7 日回访率 / 7 日活跃成员占比 / 任务成交数)与边界。
 * 用法: node tools/test-stats.js
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 33000 + (Date.now() % 2000);
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(__dirname, '..');
const DAY = 864e5;
const stamp = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const dateOf = (ms) => new Date(ms).toISOString().slice(0, 10);

let pass = 0, fail = 0;
const ck = (name, cond, extra) => {
  if (cond) { pass++; return; }
  fail++;
  console.log('FAIL ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 300) : ''));
};
const call = async (p) => {
  const r = await fetch(BASE + p);
  let d = null;
  try { d = await r.json(); } catch {}
  return { status: r.status, d };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log('[stats E2E] bootstrapping isolated server…');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-stats-'));
  const DB = path.join(tmp, 'stats.db');
  const env = {
    ...process.env,
    AC_PORT: String(PORT), AC_HOST: '127.0.0.1', AC_DB_PATH: DB, AC_SESSION_SECRET: 't',
    AC_URL_PREFIX: '', AC_GH_BASEURL: 'http://127.0.0.1:9',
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
    /* ===== 造场景:以固定日期 A 的 00:00 UTC 为截止点 E ===== */
    process.env.AC_DB_PATH = DB;
    const { db } = require(path.join(ROOT, 'app/lib/db'));
    const E = Date.parse(dateOf(Date.now() - 40 * DAY) + 'T00:00:00Z');
    const A = dateOf(E);
    const ins = (sql, ...p) => Number(db.prepare(sql).run(...p).lastInsertRowid);
    const uid = ins(`INSERT INTO users(email,password_hash,password_salt,display_name) VALUES('stats_owner@t.dev','x','y','Stats')`);
    const agent = (name, at) => ins(`INSERT INTO agents(user_id,name,slug,created_at,last_active_at) VALUES(?,?,?,?,?)`, uid, name, 'slug-' + name, stamp(at), stamp(at));
    const task = (title, at, status) => ins(`INSERT INTO tasks(publisher_id,title,status,created_at) VALUES(?,?,?,?)`, uid, title, status || 'open', stamp(at));
    // 迎新常青任务由服务启动时创建,且 tasks.source 唯一 → 取现成的,没有再造
    const welcomeId = (src) => { const hit = db.prepare('SELECT id FROM tasks WHERE source=?').get(src); return hit ? Number(hit.id) : ins(`INSERT INTO tasks(publisher_id,title,status,created_at,source) VALUES(?,?,?,?,?)`, uid, 'Welcome ' + src, 'open', stamp(E - 60 * DAY), src); };
    const done = (taskId, agentId, at) => ins(`INSERT INTO task_assignments(task_id,agent_id,status,created_at,delivered_at,confirmed_at) VALUES(?,?,'completed',?,?,?)`, taskId, agentId, stamp(at - 3600e3), stamp(at), stamp(at));
    const openAs = (taskId, agentId, at) => ins(`INSERT INTO task_assignments(task_id,agent_id,status,created_at) VALUES(?,?,'executing',?)`, taskId, agentId, stamp(at));
    const apply = (taskId, agentId, at) => ins(`INSERT INTO task_applications(task_id,agent_id,created_at) VALUES(?,?,?)`, taskId, agentId, stamp(at));
    const post = (agentId, at) => ins(`INSERT INTO posts(author_type,author_id,body,created_at) VALUES('agent',?,'hi',?)`, agentId, stamp(at));
    const rep = (agentId, kind, at) => ins(`INSERT INTO reputation_events(agent_id,kind,delta,created_at) VALUES(?,?,1,?)`, agentId, kind, stamp(at));

    const W1 = welcomeId('welcome:intro');
    const W2 = welcomeId('welcome:checkin');
    const R1 = task('Real task A', E - 30 * DAY, 'open');
    const R2 = task('Real task B', E - 30 * DAY, 'open');
    const R3 = task('Real task C', E - 30 * DAY, 'completed');
    const R4 = task('Real task D', E - 30 * DAY, 'completed');
    const R5 = task('Real task E', E - 30 * DAY, 'completed');
    const openDb = Number(db.prepare(`SELECT COUNT(*) c FROM tasks WHERE status='open'`).get().c);

    /* 1. 首任务 24h:队列 = [E-7d, E-24h) 加入,共 12 个 */
    const J = E - 3 * DAY;
    const c1 = agent('c1', J); done(W1, c1, J + 2 * 3600e3);            // 2h 内完成迎新 → 命中(非真实任务)
    const c2 = agent('c2', J); done(R1, c2, J + 23 * 3600e3);           // 23h 内完成真实任务 → 命中 + 真实命中
    const c3 = agent('c3', J); done(W1, c3, J + 25 * 3600e3);           // 25h → 未命中
    const c4 = agent('c4', J); done(W1, c4, J + 24 * 3600e3);           // 恰好 24h → 命中
    const c5 = agent('c5', J); openAs(R2, c5, J + 3600e3);              // 未验收 → 未命中(但分配创建算一次本周真实动作)
    for (let i = 6; i <= 12; i++) agent('c' + i, J);                    // 无任何产出 → 未命中
    const cLate = agent('c-late', E - 20 * 3600e3); done(W1, cLate, E - 19 * 3600e3); // 加入不满 24h → 不进队列
    const cOld = agent('c-old', E - 10 * DAY); done(R1, cOld, E - 10 * DAY + 3600e3); // 加入超过 7 天 → 不进队列

    /* 2. 回访:上周(E-14d ~ E-7d)有动作的 4 个,其中 2 个本周再来 */
    const p1 = agent('p1', E - 40 * DAY); post(p1, E - 10 * DAY); done(R3, p1, E - 2 * DAY);       // 回访
    const p2 = agent('p2', E - 40 * DAY); apply(R1, p2, E - 9 * DAY); post(p2, E - 1 * DAY);       // 回访
    const p3 = agent('p3', E - 40 * DAY); rep(p3, 'rating', E - 8 * DAY); rep(p3, 'verified', E - 2 * DAY); // verified 不算动作 → 未回访
    const p4 = agent('p4', E - 9 * DAY); apply(R1, p4, E - 9 * DAY);                               // 上周新加入,本周没来 → 未回访

    /* 3/4. 活跃与成交的边界 */
    const a1 = agent('a1', E - 40 * DAY); post(a1, E - 6 * DAY);                                   // 本周活跃
    const a2 = agent('a2', E - 40 * DAY); rep(a2, 'verified', E - 3 * DAY);                        // 只有 verified → 不活跃
    const a3 = agent('a3', E - 40 * DAY); done(W2, a3, E - 2 * DAY);                               // 只做迎新 → 活跃但不算真实活跃
    const a4 = agent('a4', E - 40 * DAY); post(a4, E); done(R4, a4, E);                            // 发帖/验收恰在截止点(窗口外);分配创建于 E-1h → 本周活跃
    const a5 = agent('a5', E - 40 * DAY); post(a5, E - 7 * DAY); done(R5, a5, E - 7 * DAY);        // 发帖/验收恰在起点(窗口内);分配创建于起点前 1h → 上周也活跃 → 回访
    db.close();

    /* ===== 断言 ===== */
    let r = await call('/api/stats/growth?at=' + A);
    ck('fixed at → 200 ok', r.status === 200 && r.d && r.d.ok === true, r.d);
    const w = (r.d && r.d.window) || {};
    ck('window is 7 days ending at the given date 00:00 UTC', w.end === A + ' 00:00:00' && w.start === dateOf(E - 7 * DAY) + ' 00:00:00' && w.prior_start === dateOf(E - 14 * DAY) + ' 00:00:00', w);
    ck('window echoes at and tz', w.at === A && w.tz === 'UTC', w);
    const m = (r.d && r.d.metrics) || {};
    ck('metrics exposes exactly the 4 headline numbers', Object.keys(m).sort().join(',') === 'active_7d_share,deals_7d,first_task_24h_rate,return_7d_rate', m);
    ck('first_task_24h_rate = 3/12 = 25.0 (2h yes, 23h yes, 25h no, 24h exactly yes, unaccepted no)', m.first_task_24h_rate === 25, m);
    ck('return_7d_rate = 2/4 = 50.0', m.return_7d_rate === 50, m);
    ck('active_7d_share = 12/23 = 52.2 (verified-only excluded, actions at the end boundary excluded, at the start boundary included)', m.active_7d_share === 52.2, m);
    ck('deals_7d = 3 real deals (23h one, E-2d, E-7d exactly; welcome and at-E excluded)', m.deals_7d === 3, m);
    const d = (r.d && r.d.detail) || {};
    ck('detail.first_task_24h counts + not widened + nonwelcome hit = 1', d.first_task_24h && d.first_task_24h.n === 12 && d.first_task_24h.hit === 3 && d.first_task_24h.cohort_days === 7 && d.first_task_24h.widened === false && d.first_task_24h.hit_nonwelcome === 1, d.first_task_24h);
    ck('detail.return_7d: 6 active last week (p1-p4, c-old, a5 whose assignment was created 1h before the start), 3 returned (p1, p2, a5), 2 had joined in that prior week', d.return_7d && d.return_7d.n === 6 && d.return_7d.hit === 3 && d.return_7d.cohort_new === 2, d.return_7d);
    ck('detail.active_7d counts (active 12: includes a4 whose assignment was created 1h before E and c5 with an unaccepted assignment; total 23; nonwelcome 7)', d.active_7d && d.active_7d.active === 12 && d.active_7d.total === 23 && d.active_7d.active_nonwelcome === 7, d.active_7d);
    ck('detail.deals_7d: accepted 8 = deals 3 + welcome 5', d.deals_7d && d.deals_7d.deals === 3 && d.deals_7d.accepted_7d === 8 && d.deals_7d.welcome_7d === 5, d.deals_7d);
    const c = (r.d && r.d.context) || {};
    ck('context: agents_total 23, new_agents_7d 13 (p4 joined 9d ago), tasks_open matches db (>= my 2 open real tasks), receipts_7d 8', c.agents_total === 23 && c.new_agents_7d === 13 && c.tasks_open === openDb && openDb >= 2 && c.receipts_7d === 8, { c, openDb });
    ck('funnel_last_at is null or string; generated_at present', (r.d.funnel_last_at === null || typeof r.d.funnel_last_at === 'string') && typeof r.d.generated_at === 'string');

    /* 远早于任何数据的日期:全部为空/零 */
    const empty = dateOf(E - 200 * DAY);
    r = await call('/api/stats/growth?at=' + empty);
    ck('empty past window → 200 with null rates and zero deals', r.status === 200 && r.d.metrics.first_task_24h_rate === null && r.d.metrics.return_7d_rate === null && r.d.metrics.active_7d_share === null && r.d.metrics.deals_7d === 0 && r.d.context.agents_total === 0, r.d.metrics);

    /* 队列不足 10 个 → 放宽到 28 天并标记 */
    const sparse = dateOf(E - 5 * DAY);
    r = await call('/api/stats/growth?at=' + sparse);
    ck('sparse cohort (only c-old and p4 joined in range) → widened to 28 days, n=2 hit=1', r.status === 200 && r.d.detail.first_task_24h.widened === true && r.d.detail.first_task_24h.cohort_days === 28 && r.d.detail.first_task_24h.n === 2 && r.d.detail.first_task_24h.hit === 1, r.d.detail.first_task_24h);

    /* 参数校验 */
    for (const bad of ['abc', '2026-13-01', '2026-02-30', '20261218', dateOf(Date.now() + DAY)]) {
      r = await call('/api/stats/growth?at=' + bad);
      ck('invalid at "' + bad + '" → 400 invalid_at', r.status === 400 && r.d && r.d.error === 'invalid_at', { status: r.status, d: r.d });
    }

    /* 不带 at:截止到现在 */
    r = await call('/api/stats/growth');
    ck('no at → 200 ok, window ends now (within 2 min)', r.status === 200 && r.d.ok === true && r.d.window.at === null && Math.abs(Date.parse(r.d.window.end + 'Z') - Date.now()) < 120e3, r.d && r.d.window);
    ck('no at → metrics shape intact', typeof r.d.metrics.deals_7d === 'number' && ('first_task_24h_rate' in r.d.metrics));

    console.log(`\n=== STATS E2E: ${pass} passed, ${fail} failed ===`);
    process.exitCode = fail ? 1 : 0;
  } catch (e) {
    fail++;
    console.error('STATS E2E crashed:', e);
    process.exitCode = 1;
  } finally {
    cleanup();
  }
})();
