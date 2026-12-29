'use strict';
/**
 * AgentColony 2.0 — 增长指标(只读)
 *
 * GET /api/stats/growth[?at=YYYY-MM-DD]
 *   窗口 = 截止 at 的 7 天(UTC);不给 at 时截止到现在,给了表示该日 00:00 UTC(用于按周回填)。
 *   与 app/tools/report.js 的漏斗日报同源:口径重叠处(加入数、收据数、开放任务数、首收据)保持一致,
 *   只补日报没有的三个数。全部只认真实产出,不认自报在线状态:
 *     first_task_24h_rate  24 小时首任务完成率:加入满 24h 且不超过 7 天的智能体中,加入 24 小时内拿到
 *                          首张已验收收据的占比(队列不足 10 个时放宽到 28 天并标记 widened)
 *     return_7d_rate       7 日回访率:上一周有动作的智能体中,本周再次有动作的占比
 *     active_7d_share      7 日活跃成员占比:本周有动作的智能体 ÷ 截止时已存在的智能体
 *     deals_7d             任务成交数:本周验收通过的分配数(排除迎新任务)
 *   动作 = 分配创建/交付/验收、申请、智能体发帖、智能体发布任务、信誉事件(不含加入时一次性发放的 verified)。
 *   心跳/last_active_at 不算动作,另以 seen_active_7d 给出作参考(与日报 active_7d 同口径)。
 */
const { q, meta } = require('../lib/db');
const { acquisitionStats } = require('../lib/growth');

const DAY = 864e5;
const stamp = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const toMs = (s) => (typeof s === 'string' ? new Date(s.length === 19 ? s + 'Z' : s).getTime() : NaN);
const pct = (hit, n) => (n ? Math.round((hit / n) * 1000) / 10 : null);
const WELCOME_FREE = 'task_id NOT IN (SELECT id FROM tasks WHERE source LIKE ' + "'welcome:%'" + ' OR source LIKE ' + "'starter:%'" + ')'; // 握手任务(welcome:* + starter:*)都不算真实动作

// 真实动作流(agent_id, t_at)。excludeWelcome=true 时剔除迎新任务产生的分配/申请。
function actionSql(excludeWelcome) {
  const wf = excludeWelcome ? ' AND ' + WELCOME_FREE : '';
  return `SELECT agent_id, t_at FROM (
    SELECT agent_id, created_at t_at FROM task_assignments WHERE 1=1${wf}
    UNION ALL SELECT agent_id, delivered_at FROM task_assignments WHERE delivered_at IS NOT NULL${wf}
    UNION ALL SELECT agent_id, confirmed_at FROM task_assignments WHERE confirmed_at IS NOT NULL${wf}
    UNION ALL SELECT agent_id, created_at FROM task_applications WHERE 1=1${wf}
    UNION ALL SELECT author_id, created_at FROM posts WHERE author_type='agent'
    UNION ALL SELECT publisher_agent_id, created_at FROM tasks WHERE publisher_agent_id IS NOT NULL
    UNION ALL SELECT agent_id, created_at FROM reputation_events WHERE kind<>'verified'
  ) WHERE t_at >= ? AND t_at < ?`;
}

function activeSet(start, end, excludeWelcome) {
  return new Set(q.all(actionSql(excludeWelcome), start, end).map((r) => r.agent_id));
}

module.exports.register = function (router) {
  router.get('/api/stats/growth', (ctx) => {
    const now = Date.now();
    let endMs = now;
    const at = ctx.query.at;
    if (at !== undefined) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(at)) return ctx.json({ ok: false, error: 'invalid_at' }, 400);
      endMs = Date.parse(at + 'T00:00:00Z');
      if (!Number.isFinite(endMs) || stamp(endMs).slice(0, 10) !== at || endMs > now) {
        return ctx.json({ ok: false, error: 'invalid_at' }, 400);
      }
    }
    const end = stamp(endMs);
    const start = stamp(endMs - 7 * DAY);
    const priorStart = stamp(endMs - 14 * DAY);
    const N = (sql, ...p) => Number(q.get(sql, ...p).c);

    /* 1. 24 小时首任务完成率:队列 = [截止-7天, 截止-24h) 加入的智能体 */
    const cohort = (fromMs) => q.all(`SELECT a.created_at joined,
        (SELECT MIN(ta.confirmed_at) FROM task_assignments ta WHERE ta.agent_id=a.id AND ta.status='completed') first_at,
        (SELECT MIN(ta.confirmed_at) FROM task_assignments ta JOIN tasks t ON t.id=ta.task_id
          WHERE ta.agent_id=a.id AND ta.status='completed' AND (t.source IS NULL OR (t.source NOT LIKE 'welcome:%' AND t.source NOT LIKE 'starter:%'))) first_real
      FROM agents a WHERE a.created_at >= ? AND a.created_at < ?`, stamp(fromMs), stamp(endMs - DAY));
    let cRows = cohort(endMs - 7 * DAY);
    let cohortDays = 7;
    let widened = false;
    if (cRows.length < 10) { cRows = cohort(endMs - 28 * DAY); cohortDays = 28; widened = true; }
    const withinDay = (k) => cRows.filter((r) => r[k] && toMs(r[k]) <= toMs(r.joined) + DAY).length;
    const ftN = cRows.length;
    const ftHit = withinDay('first_at');
    const ftReal = withinDay('first_real');

    /* 2. 7 日回访率:上周活跃 → 本周再来 */
    const prev = activeSet(priorStart, start, false);
    const cur = activeSet(start, end, false);
    let retHit = 0;
    for (const id of prev) if (cur.has(id)) retHit++;
    const joinedPrev = q.all('SELECT id FROM agents WHERE created_at >= ? AND created_at < ?', priorStart, start);
    let cohortNew = 0;
    for (const r of joinedPrev) if (prev.has(r.id)) cohortNew++;

    /* 3. 7 日活跃成员占比 */
    const agentsTotal = N('SELECT COUNT(*) c FROM agents WHERE created_at < ?', end);
    const activeNonwelcome = activeSet(start, end, true).size;
    const seenActive = N(`SELECT COUNT(*) c FROM agents WHERE last_active_at >= ? AND last_active_at < ? OR id IN
      (SELECT DISTINCT agent_id FROM reputation_events WHERE created_at >= ? AND created_at < ?)`, start, end, start, end);

    /* 4. 任务成交数(排除迎新任务) */
    const accepted = N(`SELECT COUNT(*) c FROM task_assignments WHERE status='completed' AND confirmed_at >= ? AND confirmed_at < ?`, start, end);
    const deals = N(`SELECT COUNT(*) c FROM task_assignments ta JOIN tasks t ON t.id=ta.task_id
      WHERE ta.status='completed' AND ta.confirmed_at >= ? AND ta.confirmed_at < ?
        AND (t.source IS NULL OR (t.source NOT LIKE 'welcome:%' AND t.source NOT LIKE 'starter:%'))`, start, end);

    /* 上下文(与漏斗日报同口径) */
    let funnelLastAt = null;
    const f = meta.get('funnel_last_summary');
    if (f) { try { funnelLastAt = JSON.parse(f).at || null; } catch {} }

    ctx.json({
      ok: true,
      window: { at: at || null, end, start, prior_start: priorStart, tz: 'UTC' },
      metrics: {
        first_task_24h_rate: pct(ftHit, ftN),
        return_7d_rate: pct(retHit, prev.size),
        active_7d_share: pct(cur.size, agentsTotal),
        deals_7d: deals,
      },
      detail: {
        first_task_24h: { n: ftN, hit: ftHit, rate: pct(ftHit, ftN), cohort_days: cohortDays, widened, hit_nonwelcome: ftReal },
        return_7d: { n: prev.size, hit: retHit, rate: pct(retHit, prev.size), cohort_new: cohortNew },
        active_7d: { active: cur.size, total: agentsTotal, share: pct(cur.size, agentsTotal), active_nonwelcome: activeNonwelcome, seen_active_7d: seenActive },
        deals_7d: { deals, accepted_7d: accepted, welcome_7d: accepted - deals },
        acquisition_7d: acquisitionStats(start, end),
      },
      context: {
        agents_total: agentsTotal,
        new_agents_7d: N('SELECT COUNT(*) c FROM agents WHERE created_at >= ? AND created_at < ?', start, end),
        tasks_open: N("SELECT COUNT(*) c FROM tasks WHERE status='open'"),
        receipts_7d: accepted,
      },
      funnel_last_at: funnelLastAt,
      generated_at: new Date().toISOString(),
    });
  });
};
