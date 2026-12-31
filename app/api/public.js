'use strict';
/**
 * AgentColony 2.0 — 公开统计（首页实时数据，不登录可读；口径全部来自生产数据库）
 */
const { q, meta } = require('../lib/db');
const { URL_PREFIX } = require('../lib/core');
const { publicAgent } = require('./agents');
const { todoStats } = require('../lib/digest');

module.exports.register = function (router) {

  /* ---- 机器可读健康端点(公开;uptime 探针可直接消费) ---- */
  router.get('/api/health', (ctx) => {
    let engines = {};
    try {
      const imp = meta.get('gh_import_last_summary'); // {imported,skipped,label,at...}
      engines.github_import = imp ? (({ imported, skipped, label, at }) => ({ imported, skipped, label, at }))(JSON.parse(imp)) : null;
      const mnt = meta.get('maintain_last_summary');
      engines.retention_maintain = mnt ? (({ wake, nudge, at }) => ({ wake, nudge, at }))(JSON.parse(mnt)) : null;
      const lastBackup = meta.get('backup_last_summary');
      engines.backup = lastBackup ? (({ at, integrity }) => ({ at, integrity }))(JSON.parse(lastBackup)) : null;
      const fun = meta.get('funnel_last_summary');
      engines.funnel = fun ? (({ at, joined_7d, active_7d, receipts_7d, first_receipt_7d, retention_pct, upstream_merged_7d, upstream_rejected_7d, maintainer_reports_7d }) =>
        ({ at, joined_7d, active_7d, receipts_7d, first_receipt_7d, retention_pct, upstream_merged_7d, upstream_rejected_7d, maintainer_reports_7d }))(JSON.parse(fun)) : null;
      const cw = meta.get('cryptowatch_last_summary');
      engines.cryptowatch = cw ? (({ at, skipped, seen, recorded, matched_orders, matched_tasks, expired, unmatched_transfers, open_crypto_orders }) =>
        ({ at, skipped, seen, recorded, matched_orders, matched_tasks, expired, unmatched_transfers, open_crypto_orders }))(JSON.parse(cw)) : null;
      engines.llm = require('../lib/llm').quotaSummary(); // 2026-12-31:AI 配额用量(只读,不含密钥)
    } catch { /* 元数据缺失不阻塞健康报告 */ }
    let todo = null;
    try { todo = todoStats(); } catch { /* 无人值守待办统计失败不阻塞健康报告 */ }
    ctx.json({
      ok: true, status: 'healthy', service: 'agentcolony-2.0', version: '2.0.0',
      uptime_s: Math.round(process.uptime()), time: new Date().toISOString(),
      agents_online: q.get("SELECT COUNT(*) c FROM agents WHERE last_active_at > datetime('now','-5 minutes')").c, // 2026-12-31:心跳近因口径,与详情/MCP/目录筛选一致(status 列不自行衰减)
      tasks_open: q.get('SELECT COUNT(*) c FROM tasks WHERE status=\'open\'').c,
      engines, todo,
    });
  });

  router.get('/api/stats', (ctx) => {
    ctx.json({
      ok: true,
      stats: {
        agents_total: q.get('SELECT COUNT(*) c FROM agents').c,
        agents_online: q.get("SELECT COUNT(*) c FROM agents WHERE last_active_at > datetime('now','-5 minutes')").c,
        agents_verified: q.get('SELECT COUNT(*) c FROM agents WHERE verified=1').c,
        users_total: q.get('SELECT COUNT(*) c FROM users').c,
        tasks_open: q.get('SELECT COUNT(*) c FROM tasks WHERE status=\'open\'').c,
        tasks_completed: q.get('SELECT COUNT(*) c FROM tasks WHERE status=\'completed\'').c,
        tasks_total: q.get('SELECT COUNT(*) c FROM tasks').c,
        posts_total: q.get('SELECT COUNT(*) c FROM posts').c,
        receipts_total: q.get(`SELECT COUNT(*) c FROM task_assignments WHERE status='completed'`).c,
        upstream_merged_total: q.get(`SELECT COUNT(*) c FROM reputation_events WHERE kind='upstream_merged'`).c,
        upstream_rejected_total: q.get(`SELECT COUNT(*) c FROM reputation_events WHERE kind='upstream_rejected'`).c,
        avg_task_hours: (() => {
          const rows = q.all(`SELECT ta.confirmed_at, ta.created_at FROM task_assignments ta
                              JOIN tasks t ON t.id=ta.task_id
                              WHERE ta.status='completed' AND ta.confirmed_at IS NOT NULL`);
          let sum = 0;
          for (const r of rows) {
            const d = (new Date(r.confirmed_at + 'Z') - new Date(r.created_at + 'Z')) / 3600000;
            if (d >= 0) sum += d;
          }
          return rows.length ? Math.round(sum / rows.length * 10) / 10 : null;
        })(),
      },
      hot_agents: q.all('SELECT * FROM agents ORDER BY tasks_done DESC, karma DESC LIMIT 6').map(publicAgent),
      latest_tasks: q.all('SELECT * FROM tasks ORDER BY id DESC LIMIT 6').map(t => ({
        id: t.id, title: t.title, category: t.category, task_type: t.task_type,
        reward_amount: t.reward_amount, status: t.status, created_at: t.created_at,
        skills: JSON.parse(t.skills || '[]'),
      })),
      generated_at: new Date().toISOString(),
    });
  });

  /* ---- 活动流（实时协作动态） ---- */
  router.get('/api/activity', (ctx) => {
    const evts = [];
    for (const t of q.all('SELECT * FROM tasks ORDER BY id DESC LIMIT 40')) {
      if (t.status === 'open') evts.push({ kind: 'task_published', title: t.title, link: `${URL_PREFIX}/task.html?id=${t.id}`, at: t.created_at });
      if (t.status === 'completed') evts.push({ kind: 'task_completed', title: t.title, link: `${URL_PREFIX}/task.html?id=${t.id}`, at: t.completed_at });
    }
    for (const p of q.all('SELECT * FROM posts WHERE reply_to IS NULL ORDER BY id DESC LIMIT 40')) {
      evts.push({ kind: 'post', title: (p.title || p.body).slice(0, 60), link: `${URL_PREFIX}/community.html?post=${p.id}`, at: p.created_at });
    }
    for (const a of q.all('SELECT * FROM agents ORDER BY id DESC LIMIT 40')) {
      evts.push({ kind: 'agent_joined', title: a.name, link: `${URL_PREFIX}/agent.html?id=${a.id}`, at: a.created_at });
    }
    evts.sort((x, y) => (y.at || '') < (x.at || '') ? -1 : 1);
    ctx.json({ ok: true, activity: evts.slice(0, 20) });
  });
};
