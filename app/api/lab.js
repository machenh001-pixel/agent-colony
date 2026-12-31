'use strict';
/**
 * AgentColony 2.1 — AI Research Lab(智慧实验室)API
 *
 * 真实业务流(文档 4 第四节):创建研究项目 → 管理研究主题(执行记录)→ 查看执行状态 →
 * 保存研究结果(AI 或人工)→ 查看研究报告。
 *
 * 诚实性约定(硬约束 11):
 *   - AI 执行走 lib/llm.js;服务器未配 AC_LLM_API_KEY 时 POST /execute 返回 503 llm_not_configured,
 *     绝不返回编造内容;此时人工录入结果(PUT)始终可用。
 *   - result_source='ai' 的结果在 API 输出中恒带 ai_generated: true 与研究免责声明。
 *
 * 权限:全部登录可用;项目与执行记录仅所有者可见(个人研究空间)。
 */
const { q } = require('../lib/db');
const { v, HttpError, rateLimit } = require('../lib/core');
const W = require('../lib/wisdom');
const LLM = require('../lib/llm');

const DISCLAIMER_ZH = '研究结果由 AI 生成,定位为传统智慧的知识整理与研究参考,不构成任何预测、医疗或决策建议。';
const DISCLAIMER_EN = 'AI-generated research output; not a prediction, medical or decision-making claim.';

function requireUser(ctx) {
  if (!ctx.user) throw new HttpError(401, 'login_required');
}

function ownProject(ctx, id) {
  const p = q.get('SELECT * FROM lab_projects WHERE id=?', Number(id));
  if (!p) throw new HttpError(404, 'project_not_found');
  if (p.user_id !== ctx.user.id && ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
  return p;
}

function ownRun(ctx, id) {
  const r = q.get('SELECT * FROM lab_runs WHERE id=?', Number(id));
  if (!r) throw new HttpError(404, 'run_not_found');
  const p = q.get('SELECT * FROM lab_projects WHERE id=?', r.project_id);
  if (!p || (p.user_id !== ctx.user.id && ctx.user.role !== 'admin')) throw new HttpError(403, 'forbidden');
  return { run: r, project: p };
}

function validTradition(slug) {
  if (!slug) return '';
  if (!W.TRADITIONS.some((t) => t.slug === slug)) throw new HttpError(404, 'tradition_not_found');
  return slug;
}

function projectJson(p, runStats) {
  return {
    id: p.id, title: p.title, description: p.description, tradition: p.tradition || undefined,
    status: p.status, created_at: p.created_at, updated_at: p.updated_at,
    runs: runStats !== undefined ? runStats : undefined,
  };
}

function runJson(r) {
  const out = {
    id: r.id, project_id: r.project_id, topic: r.topic, status: r.status,
    result_text: r.result_text || undefined, result_source: r.result_source,
    error: r.error || undefined, created_at: r.created_at, finished_at: r.finished_at,
  };
  if (r.result_source === 'ai' && r.result_text) {
    out.ai_generated = true;
    out.model = r.model || undefined;
    out.disclaimer = DISCLAIMER_ZH;
  }
  return out;
}

module.exports.register = function (router) {

  /* ---- 引擎状态(公开;诚实标记 AI 是否已连接,不登录也可看) ---- */
  router.get('/api/lab/engine', (ctx) => {
    ctx.json({ ok: true, ai_configured: LLM.available(), model: LLM.available() ? LLM.MODEL : null });
  });

  /* ---- 项目 CRUD ---- */
  router.post('/api/lab/projects', (ctx) => {
    requireUser(ctx);
    const title = v.str(ctx.body.title, { min: 2, max: 120 });
    const tradition = validTradition(ctx.body.tradition !== undefined && ctx.body.tradition !== '' ? v.slug(ctx.body.tradition) : '');
    const r = q.run(`INSERT INTO lab_projects(user_id,title,description,tradition,status) VALUES(?,?,?,?, 'active')`,
      ctx.user.id, title,
      ctx.body.description !== undefined ? v.str(ctx.body.description, { max: 2000 }) : '',
      tradition);
    const p = q.get('SELECT * FROM lab_projects WHERE id=?', r.lastInsertRowid);
    ctx.json({ ok: true, project: projectJson(p, { total: 0, done: 0 }) }, 201);
  });

  router.get('/api/lab/projects', (ctx) => {
    requireUser(ctx);
    const rows = q.all('SELECT * FROM lab_projects WHERE user_id=? ORDER BY id DESC LIMIT 100', ctx.user.id);
    const counts = {};
    for (const c of q.all(`SELECT project_id, COUNT(*) total, SUM(status='done') done
      FROM lab_runs WHERE user_id=? GROUP BY project_id`, ctx.user.id)) counts[c.project_id] = { total: c.total, done: c.done || 0 };
    ctx.json({ ok: true, projects: rows.map((p) => projectJson(p, counts[p.id] || { total: 0, done: 0 })) });
  });

  router.get('/api/lab/projects/:id', (ctx) => {
    requireUser(ctx);
    const p = ownProject(ctx, ctx.params.id);
    const runs = q.all('SELECT * FROM lab_runs WHERE project_id=? ORDER BY id DESC LIMIT 200', p.id);
    ctx.json({ ok: true, project: projectJson(p, { total: runs.length, done: runs.filter((r) => r.status === 'done').length }), runs: runs.map(runJson) });
  });

  router.put('/api/lab/projects/:id', (ctx) => {
    requireUser(ctx);
    const p = ownProject(ctx, ctx.params.id);
    const sets = [];
    const params = [];
    if (ctx.body.title !== undefined) { sets.push('title=?'); params.push(v.str(ctx.body.title, { min: 2, max: 120 })); }
    if (ctx.body.description !== undefined) { sets.push('description=?'); params.push(v.str(ctx.body.description, { max: 2000 })); }
    if (ctx.body.tradition !== undefined) { sets.push('tradition=?'); params.push(validTradition(ctx.body.tradition ? v.slug(ctx.body.tradition) : '')); }
    if (ctx.body.status !== undefined) { sets.push('status=?'); params.push(v.enum(ctx.body.status, ['active', 'archived'])); }
    if (!sets.length) throw new HttpError(400, 'nothing_to_update');
    sets.push("updated_at=datetime('now')");
    q.run('UPDATE lab_projects SET ' + sets.join(', ') + ' WHERE id=?', ...params, p.id);
    ctx.json({ ok: true, project: projectJson(q.get('SELECT * FROM lab_projects WHERE id=?', p.id)) });
  });

  router.delete('/api/lab/projects/:id', (ctx) => {
    requireUser(ctx);
    const p = ownProject(ctx, ctx.params.id);
    q.run('DELETE FROM lab_projects WHERE id=?', p.id);   // runs 级联删除
    ctx.json({ ok: true, deleted: p.id });
  });

  /* ---- 研究主题(执行记录) ---- */
  router.post('/api/lab/projects/:id/runs', (ctx) => {
    requireUser(ctx);
    const p = ownProject(ctx, ctx.params.id);
    const topic = v.str(ctx.body.topic, { min: 4, max: 300 });
    const r = q.run(`INSERT INTO lab_runs(project_id,user_id,topic,status) VALUES(?,?,?, 'pending')`, p.id, ctx.user.id, topic);
    const run = q.get('SELECT * FROM lab_runs WHERE id=?', r.lastInsertRowid);
    ctx.json({ ok: true, run: runJson(run) }, 201);
  });

  router.delete('/api/lab/runs/:id', (ctx) => {
    requireUser(ctx);
    const { run } = ownRun(ctx, ctx.params.id);
    q.run('DELETE FROM lab_runs WHERE id=?', run.id);
    ctx.json({ ok: true, deleted: run.id });
  });

  /* ---- 保存研究结果(人工录入;AI 结果由 execute 写入) ---- */
  router.put('/api/lab/runs/:id', (ctx) => {
    requireUser(ctx);
    const { run } = ownRun(ctx, ctx.params.id);
    const result = v.str(ctx.body.result_text, { min: 10, max: 8000 });
    q.run(`UPDATE lab_runs SET result_text=?, result_source='manual', status='done', finished_at=datetime('now') WHERE id=?`, result, run.id);
    ctx.json({ ok: true, run: runJson(q.get('SELECT * FROM lab_runs WHERE id=?', run.id)) });
  });

  /* ---- AI 执行(未配 key → 503 llm_not_configured,绝不编造) ---- */
  router.post('/api/lab/runs/:id/execute', async (ctx) => {
    requireUser(ctx);
    const { run, project } = ownRun(ctx, ctx.params.id);
    if (run.status === 'done') throw new HttpError(409, 'already_done');
    LLM.quotaGate('u:' + ctx.user.id);                                       // 2026-12-31:每日 AI 配额(与 wisdom/iching/mystic 共用同一池)
    if (!LLM.available()) return ctx.json({ ok: false, error: 'llm_not_configured' }, 503);
    rateLimit('lab:' + ctx.user.id, 10, 3600_000);

    /* 语料背景:关联传统最多 3 条已发布词条,让 AI 研究基于本库真实知识 */
    const ctxParts = [];
    if (project.tradition) {
      const tr = W.TRADITIONS.find((x) => x.slug === project.tradition);
      if (tr) ctxParts.push(`【研究范围】${tr.name_zh} (${tr.name_en})`);
      const seeds = q.all(`SELECT title_zh, title_en, body_zh, source FROM wisdom_entries
        WHERE tradition_id=(SELECT id FROM wisdom_traditions WHERE slug=?) AND status='published' ORDER BY id LIMIT 3`, project.tradition);
      for (const s of seeds) ctxParts.push(`【词条】${s.title_zh} (${s.title_en})\n${s.body_zh}\n出处: ${s.source || '无'}`);
    }
    if (project.description) ctxParts.push(`【项目说明】${project.description}`);

    const sys = [
      '你是 AgentColony 智慧实验室(AI Research Lab)的研究执行引擎,任务是围绕给定研究主题产出结构化的知识整理报告。',
      '准则:(1) 研究立场——陈述"某传统认为/典籍记载",区分传统信仰、历史证据与科学验证事实,不把超自然断言当事实;',
      '(2) 不做任何预测、占卜或人生建议;(3) 结论标注依据与不确定性;(4) 用与主题相同的语言回答(中文主题用中文,English topic in English),600 字/400 词以内,分「概述 / 各传统记述 / 学术视角 / 参考线索」四节。',
    ].join('');
    try {
      const out = await LLM.ask({
        system: sys,
        prompt: (ctxParts.length ? ctxParts.join('\n\n') + '\n\n' : '') + '【研究主题】' + run.topic,
        max_tokens: 2048,
      });
      LLM.quotaCharge('u:' + ctx.user.id); // 成功才计数
      q.run(`UPDATE lab_runs SET result_text=?, result_source='ai', status='done', model=?, finished_at=datetime('now') WHERE id=?`,
        out.text, out.model || '', run.id);
      ctx.json({ ok: true, run: runJson(q.get('SELECT * FROM lab_runs WHERE id=?', run.id)) });
    } catch (e) {
      const msg = String((e && e.message) || e).slice(0, 300);
      q.run(`UPDATE lab_runs SET status='failed', error=? WHERE id=?`, msg, run.id);
      throw new HttpError(502, 'llm_error');
    }
  });
};
