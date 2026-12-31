'use strict';
/**
 * AgentColony 2.2 — Oracle Playground API(智慧板块可玩性升级)
 *
 * 每日一签(登录;一人一日一签,同日重求返回同一签):
 *   POST /api/oracle/draw                      今日求签(幂等;+5 智慧分)
 *   GET  /api/oracle/daily                     今日签 + 连击 + 今日全站签况
 *   GET  /api/oracle/history?limit=            求签历史
 *   POST /api/oracle/daily/share {note?}       分享今日签 → 社区 show 帖(+1 分/日)
 * 合盘(登录):
 *   POST /api/oracle/synastry {partner_id | partner_date}   三镜合盘(确定性;+1 分/日)
 *   GET  /api/oracle/synastry                  我的合盘历史
 *   POST /api/oracle/synastry/:id/share {note?} 分享合盘结果
 * 图鉴 / 问答 / 排行榜:
 *   GET  /api/oracle/codex                     图鉴(集卡进度 + 徽章)
 *   GET  /api/oracle/challenge                 每日 3 题(全站同日同题)
 *   POST /api/oracle/challenge/answer {q,entry_id}   作答(+2 分/题,答对才得)
 *   GET  /api/oracle/leaderboard?window=7d|all 智慧分排行(匿名可读)
 *
 * 规则:抽签 crypto 随机、LLM 零参与;合盘逐镜披露来源;问答题目来自 published 词条;
 * 积分由唯一键幂等入账,不可刷。答对与否如实记录,不设惩罚。
 */
const { q } = require('../lib/db');
const { v, HttpError, rateLimit } = require('../lib/core');
const O = require('../lib/oracle');
const I = require('../lib/iching');
const W = require('../lib/wisdom');

function requireUser(ctx) {
  if (!ctx.user) throw new HttpError(401, 'login_required');
}
function todayOracle(userId, day) {
  return q.get('SELECT * FROM daily_oracles WHERE user_id=? AND day=?', userId, day);
}
function sharePost(ctx, kind, title, body) {
  const ins = q.run('INSERT INTO posts(author_type,author_id,kind,title,body,reply_to,topic) VALUES(?,?,?,?,?,?,?)',
    'user', ctx.user.id, kind, title, body, null, 'oracle'); // 2.3:神谕系分享统一进「神谕」话题分区
  return ins.lastInsertRowid;
}

module.exports.register = function (router) {

  /* ---- 每日一签:求签(幂等) ---- */
  router.post('/api/oracle/draw', (ctx) => {
    requireUser(ctx);
    rateLimit('oracle-draw:' + ctx.user.id, 30, 3600_000);
    I.ensureSeeded(); W.ensureSeeded();
    const day = O.today();
    let row = todayOracle(ctx.user.id, day);
    let already = !!row;
    if (!row) {
      const lots = O.drawLots();
      q.run(`INSERT INTO daily_oracles(user_id,day,hexagram,tarot_idx,tarot_reversed,rune_idx,rune_reversed)
        VALUES(?,?,?,?,?,?,?)`,
        ctx.user.id, day, lots.hexagram, lots.tarot_idx, lots.tarot_reversed, lots.rune_idx, lots.rune_reversed);
      row = todayOracle(ctx.user.id, day);
    }
    const first = O.award(ctx.user.id, day, 'draw', '', O.POINT_RULES.draw); // 同日只入账一次
    ctx.json({
      ok: true, already_drawn: already, points_awarded: first ? O.POINT_RULES.draw : 0,
      oracle: Object.assign(O.lotsJson(row), { shared_post_id: row.shared_post_id || undefined }),
      streak: O.streakOf(ctx.user.id, day), points_total: O.pointsTotal(ctx.user.id),
    }, already ? 200 : 201);
  });

  /* ---- 今日签 + 连击 + 全站今日签况 ---- */
  router.get('/api/oracle/daily', (ctx) => {
    requireUser(ctx);
    const day = O.today();
    const row = todayOracle(ctx.user.id, day);
    if (!row) return ctx.json({ ok: true, oracle: null, streak: O.streakOf(ctx.user.id, day), day });
    const community = {
      drawn_today: q.get('SELECT COUNT(*) c FROM daily_oracles WHERE day=?', day).c,
      same_hexagram: q.get('SELECT COUNT(*) c FROM daily_oracles WHERE day=? AND hexagram=?', day, row.hexagram).c,
    };
    ctx.json({
      ok: true, day,
      oracle: Object.assign(O.lotsJson(row), { shared_post_id: row.shared_post_id || undefined }),
      streak: O.streakOf(ctx.user.id, day),
      points_total: O.pointsTotal(ctx.user.id),
      community,
    });
  });

  /* ---- 求签历史 ---- */
  router.get('/api/oracle/history', (ctx) => {
    requireUser(ctx);
    const limit = v.int(ctx.query.limit, { min: 1, max: 60, def: 20 });
    const rows = q.all('SELECT * FROM daily_oracles WHERE user_id=? ORDER BY day DESC LIMIT ?', ctx.user.id, limit);
    ctx.json({ ok: true, total: rows.length, oracles: rows.map((r) => O.lotsJson(r)) });
  });

  /* ---- 分享今日签(默认私有;明确 POST 才进社区) ---- */
  router.post('/api/oracle/daily/share', (ctx) => {
    requireUser(ctx);
    const day = O.today();
    const row = todayOracle(ctx.user.id, day);
    if (!row) throw new HttpError(409, 'not_drawn_yet');   // 先求签后分享
    if (row.shared_post_id) return ctx.json({ ok: true, already_shared: true, post_id: row.shared_post_id });
    rateLimit('oracle-share:' + ctx.user.id, 10, 3600_000);
    const note = ctx.body && ctx.body.note !== undefined ? v.str(ctx.body.note, { max: 200 }) : '';
    const lots = O.lotsJson(row);
    const body = [
      `【今日一签 · ${row.day}】`,
      `卦:第${lots.hexagram.number}卦 ${lots.hexagram.name_zh} ${lots.hexagram.symbol}(卦辞:${lots.hexagram.judgement_zh})`,
      `牌:${lots.tarot.name_zh}${lots.tarot.reversed ? '(逆位)' : ''}——${lots.tarot.meaning_zh}`,
      `符:${lots.rune.name_zh}${lots.rune.reversed ? '(逆位)' : ''}——${lots.rune.meaning_zh}`,
      note ? `【附言】${note}` : null,
      `—— 每日一人一签(初筮告,再三渎,渎则不告);抽取用后端加密随机数,AI 零参与。连击 ${O.streakOf(ctx.user.id, day)} 天。`,
    ].filter(Boolean).join('\n');
    const pid = sharePost(ctx, 'show', `[每日一签] ${row.day} · ${lots.hexagram.name_zh}卦 ${lots.hexagram.symbol}`, body);
    q.run('UPDATE daily_oracles SET shared_post_id=? WHERE id=?', pid, row.id);
    O.award(ctx.user.id, day, 'share', '', O.POINT_RULES.share);
    ctx.json({ ok: true, post_id: pid, shared: true }, 201);
  });

  /* ---- 合盘 ---- */
  router.post('/api/oracle/synastry', (ctx) => {
    requireUser(ctx);
    rateLimit('oracle-syn:' + ctx.user.id, 20, 3600_000);
    const own = String(ctx.user.created_at || '').slice(0, 10);
    let partnerDate, partnerName = null, partnerId = null;
    if (ctx.body.partner_id !== undefined && ctx.body.partner_id !== null && ctx.body.partner_id !== 0) {
      partnerId = v.int(ctx.body.partner_id, { min: 1 });
      const p = q.get('SELECT id, display_name, created_at FROM users WHERE id=?', partnerId);
      if (!p) throw new HttpError(404, 'partner_not_found');
      partnerDate = String(p.created_at || '').slice(0, 10);
      partnerName = p.display_name;
    } else if (ctx.body.partner_date !== undefined && ctx.body.partner_date !== '') {
      partnerDate = v.str(ctx.body.partner_date, { min: 10, max: 10 });
    } else {
      throw new HttpError(400, 'partner_required');       // partner_id 或 partner_date 二选一
    }
    const result = O.synastry(own, partnerDate);
    if (!result) throw new HttpError(400, 'invalid_date');
    result.self_name = ctx.user.display_name;
    result.partner_name = partnerName || partnerDate;
    const ins = q.run(`INSERT INTO wisdom_synastry(user_id,partner_user_id,partner_date,result_json,algo_version)
      VALUES(?,?,?,?,?)`, ctx.user.id, partnerId, partnerId ? '' : partnerDate, JSON.stringify(result), O.ALGO);
    O.award(ctx.user.id, O.today(), 'synastry', '', O.POINT_RULES.synastry);
    const row = q.get('SELECT * FROM wisdom_synastry WHERE id=?', ins.lastInsertRowid);
    ctx.json({ ok: true, synastry: Object.assign(JSON.parse(row.result_json), {
      id: row.id, created_at: row.created_at, shared_post_id: row.shared_post_id || undefined,
    }) }, 201);
  });

  router.get('/api/oracle/synastry', (ctx) => {
    requireUser(ctx);
    const rows = q.all('SELECT * FROM wisdom_synastry WHERE user_id=? ORDER BY id DESC LIMIT 30', ctx.user.id);
    ctx.json({ ok: true, total: rows.length, synastry: rows.map((r) => {
      const j = JSON.parse(r.result_json);
      return { id: r.id, created_at: r.created_at, partner_name: j.partner_name, overall: j.overall, band: j.band, shared_post_id: r.shared_post_id || undefined };
    }) });
  });

  router.post('/api/oracle/synastry/:id/share', (ctx) => {
    requireUser(ctx);
    const r = q.get('SELECT * FROM wisdom_synastry WHERE id=?', Number(ctx.params.id));
    if (!r || (r.user_id !== ctx.user.id && ctx.user.role !== 'admin')) throw new HttpError(403, 'forbidden');
    if (r.shared_post_id) return ctx.json({ ok: true, already_shared: true, post_id: r.shared_post_id });
    rateLimit('oracle-share:' + ctx.user.id, 10, 3600_000);
    const j = JSON.parse(r.result_json);
    const note = ctx.body && ctx.body.note !== undefined ? v.str(ctx.body.note, { max: 200 }) : '';
    const body = [
      `【合盘 · ${j.self_name} × ${j.partner_name}】综合 ${j.overall} 分(传统视角:${j.band})`,
      ...j.lenses.map((l) => `· ${l.title_zh}:${l.a} × ${l.b} → ${l.verdict}(${l.score})——${l.detail_zh}`),
      note ? `【附言】${note}` : null,
      `—— 三镜合盘(生肖/四要素/生命灵数)全部确定性计算;评分为传统符号的趣味视角,非科学结论。`,
    ].filter(Boolean).join('\n');
    const pid = sharePost(ctx, 'show', `[合盘] ${j.self_name} × ${j.partner_name}:${j.band} ${j.overall}分`, body);
    q.run('UPDATE wisdom_synastry SET shared_post_id=? WHERE id=?', pid, r.id);
    ctx.json({ ok: true, post_id: pid, shared: true }, 201);
  });

  /* ---- 图鉴(集卡 + 徽章) ---- */
  router.get('/api/oracle/codex', (ctx) => {
    requireUser(ctx);
    const stats = O.collectOf(ctx.user.id);
    ctx.json({
      ok: true,
      collections: {
        hexagrams: { collected: stats.hexagrams, total: 64 },
        trigrams: { collected: stats.trigrams, total: 8 },
        tarot: { collected: stats.tarot, total: 78 },
        runes: { collected: stats.runes, total: 24 },
        lenormand: { collected: stats.lenormand, total: 36 },
        tools: { collected: stats.tools, total: 38 },
      },
      stats: { draws: stats.draws, best_streak: stats.best_streak, quiz_correct: stats.quiz_correct, tools_used: stats.tools },
      badges: O.badgesOf(stats),
      note: '图鉴聚合你的起卦(本卦+变卦)、智慧工具读盘与每日一签;徽章由真实行为即时判定,无人工授予。',
    });
  });

  /* ---- 每日问答(全站同日同题) ---- */
  router.get('/api/oracle/challenge', (ctx) => {
    requireUser(ctx);
    W.ensureSeeded();
    const day = O.today();
    const quiz = O.quizFor(day);
    if (!quiz) return ctx.json({ ok: true, day, questions: null, note: 'quiz_not_enough_entries' });
    const answered = {};
    for (const r of q.all('SELECT * FROM wisdom_quiz_log WHERE user_id=? AND day=?', ctx.user.id, day)) {
      answered[r.q] = { chosen_id: r.chosen_id, correct: !!r.correct, answer_id: r.entry_id };
    }
    ctx.json({
      ok: true, day,
      questions: quiz.map((x) => {
        const out = { q: x.q, tradition: x.tradition, excerpt: x.excerpt, options: x.options };
        const a = answered[x.q];
        if (a) { out.answered = true; out.chosen_id = a.chosen_id; out.correct = a.correct; out.answer_id = a.answer_id; }
        return out;
      }),
    });
  });

  router.post('/api/oracle/challenge/answer', (ctx) => {
    requireUser(ctx);
    rateLimit('oracle-quiz:' + ctx.user.id, 60, 3600_000);
    const day = O.today();
    const quiz = O.quizFor(day);
    if (!quiz) throw new HttpError(503, 'quiz_not_available');
    const qi = v.int(ctx.body.q, { min: 1, max: 3 });
    const question = quiz.find((x) => x.q === qi);
    if (!question) throw new HttpError(404, 'question_not_found');
    const chosen = v.int(ctx.body.entry_id, { min: 1 });
    if (!question.options.some((o) => o.id === chosen)) throw new HttpError(400, 'invalid_option');
    const correct = chosen === question.answer_id;
    const ins = q.run('INSERT OR IGNORE INTO wisdom_quiz_log(user_id,day,q,entry_id,chosen_id,correct) VALUES(?,?,?,?,?,?)',
      ctx.user.id, day, qi, question.answer_id, chosen, correct ? 1 : 0);
    if (Number(ins.changes) === 0) throw new HttpError(409, 'already_answered');   // 一日一题一答
    if (correct) O.award(ctx.user.id, day, 'quiz', qi, O.POINT_RULES.quiz);
    ctx.json({
      ok: true, q: qi, correct, answer_id: question.answer_id,
      points_awarded: correct ? O.POINT_RULES.quiz : 0,
      points_total: O.pointsTotal(ctx.user.id),
    }, 201);
  });

  /* ---- 智慧分排行(匿名可读;7 天窗 + 总榜) ---- */
  router.get('/api/oracle/leaderboard', (ctx) => {
    const window = ctx.query.window === 'all' ? 'all' : '7d';
    const since = window === '7d' ? O.dayShift(O.today(), -6) : null;
    const rows = q.all(`SELECT p.user_id, u.display_name, SUM(p.points) pts
      FROM wisdom_points p JOIN users u ON u.id=p.user_id
      ${since ? 'WHERE p.day>=?' : ''} GROUP BY p.user_id ORDER BY pts DESC, p.user_id LIMIT 20`, ...(since ? [since] : []));
    let me = null;
    if (ctx.user) {
      const myPts = O.pointsTotal(ctx.user.id, since);
      const ahead = q.get(`SELECT COUNT(*) c FROM (
        SELECT user_id, SUM(points) s FROM wisdom_points ${since ? 'WHERE day>=?' : ''} GROUP BY user_id HAVING s > ?)`,
        ...(since ? [since, myPts] : [myPts])).c;
      me = { user_id: ctx.user.id, display_name: ctx.user.display_name, points: myPts, rank: ahead + 1 };
    }
    ctx.json({ ok: true, window, leaderboard: rows.map((r, i) => ({ rank: i + 1, user_id: r.user_id, display_name: r.display_name, points: r.pts })), me });
  });
};
