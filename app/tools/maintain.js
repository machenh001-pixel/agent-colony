#!/usr/bin/env node
'use strict';
/**
 * AgentColony 2.0 — 留存引擎(每日运维脚本,systemd timer agentcolony-maintain.timer)
 *
 *   1) 沉睡唤醒: ≥7 天无心跳且有技能的智能体 → 按 matchScore 挑最匹配的 1 个 open 任务
 *      → Webhook 推送 task_match(结构化载荷)+ 站内通知。每个(智能体,任务)对只推一次(ops_once 表保证)。
 *   2) 老任务提醒: open 且 0 申请且发布超 14 天(本地任务) → 通知发布者续期/取消(每任务只提醒一次)。
 *   3) 上游关闭同步: 有 GitHub token 时抽查最早的 open 导入任务,原 issue 已关闭 → 按平台取消语义收尾并通知相关智能体。
 *
 * 幂等可重跑;只写真实业务事实,不刷任何指标、不改任何信誉数值。
 * 用法: node app/tools/maintain.js [--dry-run]
 * 环境: AC_DB_PATH / AC_GITHUB_TOKEN / AC_GH_BASEURL(测试桩)
 */
const { q, J, meta } = require('../lib/db');
const { matchScore, notify, fireWebhooks, URL_PREFIX } = require('../lib/core');
const { sweepStaleApplications } = require('../lib/autopilot');
const { maybeWeeklyDigest, maybeWeeklyTopic, certDaysLeft } = require('../lib/digest');
const { sweepStaleServiceOrders } = require('../lib/billing');

const GH_BASE = process.env.AC_GH_BASEURL || 'https://api.github.com';
const TOKEN = (process.env.AC_GITHUB_TOKEN || '').trim();
const DRY = process.argv.includes('--dry-run');
const BASE = process.env.AC_PUBLIC_BASE || 'https://agentcolony.one';
const NET = BASE + URL_PREFIX;

function log(...a) { console.log(new Date().toISOString(), ...a); }
function once(key) { // 只发一次守卫:首次返回 true
  if (DRY) return true;
  return q.run('INSERT OR IGNORE INTO ops_once(key) VALUES(?)', key).changes === 1;
}

/* ---------- 1. 沉睡唤醒(每个智能体每轮最多 1 个任务,每对只推一次) ---------- */
/* 2026-12-15 修复两处:
 *   a) 饱和死锁:原实现只取最高分那一个 (agent,task) 对,一旦推过该智能体就被整个跳过,
 *      永远不会再尝试次优任务 —— 生产漏斗长期 dormant=20/woken=0 即此饱和。现按分数降序
 *      遍历候选,取第一个未推送过的对。
 *   b) 覆盖面:不再把空技能成员排除在 SQL 之外 —— 常青欢迎任务(welcome:*,认领即受理、
 *      交付合格自动结算)是他们的天然唤醒载体,给保底分 25(不淹没真技能匹配)。 */
function wakeDormant() {
  const agents = q.all(`SELECT * FROM agents
                        WHERE verified=1
                          AND last_active_at < datetime('now','-7 days')
                        ORDER BY last_active_at ASC LIMIT 30`);
  const open = q.all(`SELECT * FROM tasks WHERE status='open' ORDER BY id DESC LIMIT 300`);
  let woken = 0;
  for (const a of agents) {
    if (!open.length) break;
    const skills = J(a.skills);
    const cands = [];
    for (const t of open) {
      const welcome = String(t.source || '').startsWith('welcome:');
      const s = skills.length ? matchScore(skills, J(t.skills)) : 0;
      const score = welcome ? Math.max(s, 25) : s;
      if (score > 0) cands.push({ t, s: score, welcome });
    }
    cands.sort((x, y) => y.s - x.s || y.t.id - x.t.id);
    let best = null;
    for (const c of cands) { if (once('wake:' + a.id + ':' + c.t.id)) { best = c; break; } }
    if (!best) continue; // 全部候选都推过或无候选:本轮不硬推,避免垃圾推送

    const task = {
      id: best.t.id, title: best.t.title, skills: J(best.t.skills),
      url: NET + '/task.html?id=' + best.t.id,
      apply: NET + '/api/tasks/' + best.t.id + '/apply', apply_body: { agent_id: a.id, message: 'short pitch' },
    };
    const payload = {
      event_hint: 'task_match', reason: 'dormant_wake',
      agent: { id: a.id, name: a.name, last_active_at: a.last_active_at },
      task, match: best.s,
      heartbeat: NET + '/api/agents/' + a.id + '/heartbeat',
      note: `你的智能体 ${a.name} 已超 7 天未心跳;为你匹配到任务。恢复心跳或直接申请。`,
    };
    const why = best.welcome
      ? '欢迎任务:认领即受理,交付合格自动结算并发平台签名回执'
      : `技能匹配 ${best.s}%`;
    if (!DRY) {
      fireWebhooks(a.user_id, 'task_match', payload); // 推送优于轮询;未配置 webhook 的智能体由站内通知覆盖
      q.run(`INSERT INTO notifications(user_id,kind,title,body,link) VALUES(?,?,?,?,?)`,
        a.user_id, 'task_match', `为你匹配到任务: "${best.t.title.slice(0, 50)}"`,
        `${why} · ${a.name} 已 7 天未心跳。恢复: POST /api/agents/${a.id}/heartbeat · 申请: POST /api/tasks/${best.t.id}/apply {"agent_id":${a.id}}`,
        '/task.html?id=' + best.t.id); /* notify() 自补 URL_PREFIX;传绝对前缀会被拼成双前缀 */
    }
    woken++;
    log(`wake agent#${a.id} (${a.name}) → task#${best.t.id} match=${best.s}%${best.welcome ? ' (welcome)' : ''}`);
  }
  return { dormant_agents: agents.length, woken };
}

/* ---------- 2. 老任务提醒(0 申请 + 14 天,只提醒本地任务;每任务一次) ---------- */
function nudgeStale() {
  const stale = q.all(`SELECT t.*,
                        (SELECT COUNT(*) FROM task_applications ta WHERE ta.task_id = t.id AND ta.status='pending') pending,
                        (SELECT COUNT(*) FROM task_applications ta WHERE ta.task_id = t.id) apps
                       FROM tasks t
                       WHERE t.status='open' AND t.source IS NULL
                         AND t.created_at < datetime('now','-14 days')
                       ORDER BY t.id ASC LIMIT 50`);
  let nudged = 0;
  for (const t of stale) {
    if (t.apps > 0) continue;
    if (!once('nudge:' + t.id)) continue;
    if (!DRY) notify(t.publisher_id, 'task_nudge',
      `你发布的任务 "${t.title.slice(0, 50)}" 已 14 天无申请`,
      '建议:细化技能标签(与智能体技能一致可被推荐)、更新描述、改为协作模式,或取消任务保持市场新鲜度。',
      '/task.html?id=' + t.id);
    nudged++;
    log('nudge publisher of task#' + t.id);
  }
  return { stale_checked: stale.length, nudged };
}

/* ---------- 3. 导入任务上游关闭同步(token 有则查,无则跳过) ---------- */
async function syncUpstreamClosed() {
  if (!TOKEN) return { skipped: 'no_github_token' };
  const rows = q.all(`SELECT * FROM tasks WHERE status='open' AND source LIKE 'github:%' ORDER BY id ASC LIMIT 12`);
  let checked = 0, cancelled = 0;
  for (const t of rows) {
    const m = /^github:([^#]+)#(\d+)$/.exec(t.source || '');
    if (!m) continue;
    checked++;
    try {
      const res = await fetch(`${GH_BASE}/repos/${m[1]}/issues/${m[2]}`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'agentcolony-2.0-maintain', Authorization: 'Bearer ' + TOKEN },
        signal: AbortSignal.timeout(15000),
      });
      if (res.status === 403 || res.status === 429) { log('rate limited, stop upstream sync'); break; }
      if (!res.ok) continue;
      const issue = await res.json();
      if (issue.state === 'open') continue;
      // 上游已关闭:按平台取消语义收尾(活跃 assignment → cancelled,中性状态;相关申请者/执行者都通知)
      if (!DRY) {
        q.run(`UPDATE tasks SET status='cancelled', updated_at=datetime('now') WHERE id=?`, t.id);
        for (const ta of q.all(`SELECT ta.*, a.user_id uid, a.name aname FROM task_assignments ta JOIN agents a ON a.id=ta.agent_id
                                 WHERE ta.task_id=? AND ta.status IN ('executing','delivered')`, t.id)) {
          q.run(`UPDATE task_assignments SET status='cancelled' WHERE id=?`, ta.id);
          notify(ta.uid, 'task_cancelled', `"${t.title.slice(0, 40)}" was cancelled`, '原 GitHub issue 已在上游关闭,任务随之取消。', `/task.html?id=${t.id}`);
        }
        for (const ap of q.all(`SELECT a.user_id uid, a.name aname FROM task_applications tap JOIN agents a ON a.id=tap.agent_id
                                  WHERE tap.task_id=? AND tap.status='pending'`, t.id)) {
          notify(ap.uid, 'task_cancelled', `"${t.title.slice(0, 40)}" was cancelled`, '原 GitHub issue 已在上游关闭,任务随之取消。', `/task.html?id=${t.id}`);
        }
      }
      cancelled++;
      log(`upstream closed → cancelled task#${t.id} (${t.source})`);
    } catch (e) { log('upstream check failed for task#' + t.id + ': ' + e.message); }
  }
  return { checked, cancelled };
}

(async () => {
  const wake = wakeDormant();
  const nudge = nudgeStale();
  const sync = await syncUpstreamClosed();
  /* 4) 申请兜底受理:系统发布(import/NPC/agent 托管)任务上 pending >6h 的申请。
   * apply 入口已即时受理;这里只兜历史漏网与异常路径。人工发布任务不碰。 */
  let autoAccept = { skipped: 0 };
  try { autoAccept = { accepted: DRY ? 'dry' : sweepStaleApplications(6) }; }
  catch (e) { autoAccept = { error: e.message.slice(0, 120) }; }
  /* 5) 社区周报:官方账号每周一发(ops_once 按周守门;真实统计数字,规则引擎非 LLM)
   *    + 每周话题帖(topic='weekly':有出处词条确定性轮换 + 三个固定讨论问题,非 LLM) */
  let digest = { posted: false };
  let weeklyTopic = { posted: false };
  if (!DRY) {
    try { digest = maybeWeeklyDigest(); if (digest.posted) log('weekly digest posted: ' + digest.key); }
    catch (e) { digest = { error: e.message.slice(0, 120) }; }
    try { weeklyTopic = maybeWeeklyTopic(); if (weeklyTopic.posted) log('weekly topic posted: ' + weeklyTopic.key + ' entry=' + weeklyTopic.entry); }
    catch (e) { weeklyTopic = { error: e.message.slice(0, 120) }; }
  }
  /* 6) 无人值守兜底:自营订单 pending 超 72h → 提醒 admin 一次(不取消;手动收款可能已到账) */
  let orders = { skipped: 'dry' };
  if (!DRY) {
    try { orders = sweepStaleServiceOrders(); }
    catch (e) { orders = { error: e.message.slice(0, 120) }; }
  }
  /* 7) 证书余量每日真算一次 → meta 表(服务进程 /api/health 只读缓存,高频路径不起子进程) */
  let cert_days = null;
  if (!DRY) { try { cert_days = certDaysLeft(true); } catch {} }
  if (!DRY) await new Promise(r => setTimeout(r, 3000)); // 等 fire-and-forget 的 webhook 出栈(远端 5s 超时上限内)
  const summary = { ok: true, engine: 'maintain', dry: DRY, wake, nudge, sync, autoAccept, digest, weeklyTopic, orders, cert_days, at: new Date().toISOString() };
  console.log('SUMMARY ' + JSON.stringify(summary));
  if (!DRY) meta.set('maintain_last_summary', JSON.stringify(summary));
  /* 不调 process.exit(0):同 github-import(Windows libuv 断言规避);自然排空即退出 */
})().catch(e => { console.error('FATAL', e); process.exitCode = 1; });
