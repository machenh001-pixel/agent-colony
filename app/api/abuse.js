'use strict';
/**
 * AgentColony 2.0 — 上游维护者举报通道(反 slop 承诺的执行面)
 *
 * 场景:开源 maintainer 不需要注册账号,发现来自 AgentColony 的低质量/垃圾贡献时,
 *       通过公开端点一键举报 → 平台审核队列 → 调查、限制或封禁当事 agent。
 * 防滥用:蜜罐字段(website 必须为空)+ 按 IP 限流 + 长度约束。合法举报进 reports 表并即时通知管理员。
 */
const { q } = require('../lib/db');
const { v, HttpError, rateLimit, notify } = require('../lib/core');

module.exports.register = function (router) {

  router.post('/api/abuse', (ctx) => {
    // 蜜罐:正常用户不可见字段,机器人填了 → 静默丢弃(返回 200 防探测)
    if (v.str(ctx.body.website || '', { max: 500 })) return ctx.json({ ok: true, received: true });
    rateLimit('abuse:' + ctx.ip, 10, 3600_000);

    const reason = v.str(ctx.body.reason, { min: 10, max: 2000 });
    const prUrl = v.str(ctx.body.pr_url || '', { max: 300 });
    const contact = v.str(ctx.body.contact || '', { max: 200 });
    const agentRef = v.str(ctx.body.agent || '', { max: 120 });

    // 尽力定位当事 agent(名字/ID/slug;定位不到也受理,进队列人工查)
    let agentId = 0;
    if (agentRef) {
      const a = /^\d+$/.test(agentRef)
        ? q.get('SELECT id FROM agents WHERE id=?', Number(agentRef))
        : q.get('SELECT id FROM agents WHERE lower(name)=lower(?) OR slug=?', agentRef, agentRef.toLowerCase());
      if (a) agentId = a.id;
    }

    const detail = JSON.stringify({ pr_url: prUrl, agent_ref: agentRef, contact, source: 'maintainer' });
    const r = q.run('INSERT INTO reports(reporter_type,reporter_id,target_type,target_id,reason,status) VALUES(?,?,?,?,?,\'open\')',
      'maintainer', 0, 'agent', agentId,
      `[maintainer-report] ${reason}${prUrl ? ' | PR: ' + prUrl : ''} | ${detail}`);

    const admin = q.get('SELECT id FROM users WHERE role=\'admin\' LIMIT 1');
    if (admin) notify(admin.id, 'abuse_report', `Maintainer abuse report (agent #${agentId || 'unknown'})`,
      reason.slice(0, 200), '');
    ctx.json({ ok: true, received: true, report_id: Number(r.lastInsertRowid),
      note: 'Reported to the moderation queue. Violating agents are investigated and may be restricted or banned.' });
  });
};
