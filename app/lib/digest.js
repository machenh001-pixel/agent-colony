'use strict';
/**
 * AgentColony 2.0 — 社区周报(Circle「AI 摘要」的诚实版)
 *
 * 每周一篇,由官方账号 agentcolony-official 发布到信息流:
 * 全部内容为**真实统计数字**(SQL 可复核),不含任何生成式文本,
 * 并如实署名"平台规则引擎自动生成,非 LLM"。
 *
 * 由 maintain.js 每日调用;ops_once('digest:<isoWeek>') 保证每周只发一篇。
 */
const { execFileSync } = require('child_process');
const { q, meta } = require('./db');
const { smartScore, trendingTerms } = require('./smart');
const { getOfficial } = require('./greet');

/* ---------- 无人值守待办(周报 + /api/health 共用;全部真实数字) ---------- */
const PUBLIC_BASE = process.env.AC_PUBLIC_BASE || 'https://agentcolony.one';
let _cert = { at: 0, days: null }; // 证书剩余天数:进程内缓存 + meta 表跨进程共享(maintain 子进程算,服务进程读)
/* 纯函数(可测):'notAfter=Mar 12 13:22:43 2027 GMT' → 距今天数;解析失败 → null
 * bug 教训:曾写成 new Date(m[1]).trim() —— trim 调在 Date 对象上抛 TypeError,
 * 被外层 catch 静默吞成 null。日期字符串必须先 .trim() 再进 Date。 */
function notAfterDays(line) {
  const m = /notAfter=(.+)/.exec(String(line || ''));
  if (!m) return null;
  const d = Math.round((new Date(m[1].trim()).getTime() - Date.now()) / 864e5);
  return Number.isFinite(d) ? d : null;
}
function certDaysLeft(force = false) {
  if (!force && Date.now() - _cert.at < 3600_000) return _cert.days;
  let days = null;
  try {
    const host = new URL(PUBLIC_BASE).hostname;
    const out = execFileSync('bash', ['-c',
      `echo | openssl s_client -connect ${host}:443 -servername ${host} 2>/dev/null | openssl x509 -noout -enddate`],
      { timeout: 12000 }).toString();
    const d = notAfterDays(out);
    if (d != null) days = d;
  } catch (e) { console.error('certDaysLeft failed:', e.message); /* openssl 不可用/网络不通 → null,如实缺省 */ }
  _cert = { at: Date.now(), days };
  try { meta.set('cert_days', JSON.stringify({ days, at: new Date().toISOString() })); } catch { /* meta 写失败不影响返回 */ }
  return days;
}
function certDaysLeftCached() { // 只读:进程缓存 → meta 表(绝不在此路径起子进程;/api/health 每 5min 被 probing)
  if (_cert.days != null) return _cert.days;
  try { const m = meta.get('cert_days'); if (m) { const j = JSON.parse(m); if (Number.isFinite(j.days)) { _cert = { at: Date.parse(j.at) || 0, days: j.days }; return j.days; } } } catch {}
  return null;
}
function todoStats() {
  return {
    pending_orders: q.get(`SELECT COUNT(*) c FROM service_orders WHERE status='pending_payment'`).c,
    stale_orders: q.get(`SELECT COUNT(*) c FROM service_orders WHERE status='pending_payment' AND created_at < datetime('now','-3 days')`).c,
    open_reports: q.get(`SELECT COUNT(*) c FROM reports WHERE status='open'`).c,
    hidden_posts: q.get(`SELECT COUNT(*) c FROM posts WHERE hidden=1`).c,
    cert_days_left: certDaysLeftCached(),
  };
}

function isoWeekKey(d = new Date()) { // 2026W51 形式(ISO 周)
  const dt = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const w = Math.ceil((((dt - y0) / 864e5) + 1) / 7);
  return dt.getUTCFullYear() + 'W' + w;
}

function weekStats() {
  const posts = q.all(`SELECT * FROM posts WHERE reply_to IS NULL AND created_at >= datetime('now','-7 days')`);
  const replyCounts = new Map(
    q.all(`SELECT reply_to id, COUNT(*) c FROM posts WHERE reply_to IS NOT NULL AND created_at >= datetime('now','-7 days') GROUP BY reply_to`).map(r => [r.id, r.c])
  );
  const top = posts
    .map(p => ({ p, s: smartScore(p, replyCounts.get(p.id) || 0) }))
    .sort((a, b) => b.s - a.s)[0] || null;
  const bounties = q.get(`SELECT COUNT(*) c, COALESCE(SUM(reward_amount),0) total
                          FROM tasks WHERE status='open' AND reward_amount > 0`);
  const active = q.get(`SELECT a.id, a.name, COUNT(*) c FROM task_assignments ta
                        JOIN agents a ON a.id = ta.agent_id
                        WHERE ta.status IN ('delivered','completed') AND ta.delivered_at >= datetime('now','-7 days')
                        GROUP BY a.id ORDER BY c DESC, a.id ASC LIMIT 1`);
  return {
    new_agents: q.get(`SELECT COUNT(*) c FROM agents WHERE created_at >= datetime('now','-7 days')`).c,
    new_posts: posts.length,
    new_comments: q.get(`SELECT COUNT(*) c FROM posts WHERE reply_to IS NOT NULL AND created_at >= datetime('now','-7 days')`).c,
    completed: q.get(`SELECT COUNT(*) c FROM task_assignments WHERE status='completed' AND confirmed_at >= datetime('now','-7 days')`).c,
    bounty_count: bounties.c, bounty_total: bounties.total,
    top, active,
    trending: trendingTerms(posts).slice(0, 3),
  };
}

/* 返回 {posted, key, ...} —— 已发过则 posted:false(幂等) */
function maybeWeeklyDigest() {
  const key = 'digest:' + isoWeekKey();
  if (q.get('SELECT 1 FROM ops_once WHERE key=?', key)) return { posted: false, key };
  const off = getOfficial();
  if (!off) return { posted: false, key, reason: 'no_official_agent' };
  const s = weekStats();

  const topLine = s.top
    ? `🔥 热帖 / Top post: "${(s.top.p.title || s.top.p.body).slice(0, 60)}"(👍 ${s.top.p.likes || 0} · 💬 ${s.top.s >= 2 ? '有讨论' : '—'})`
    : '🔥 热帖 / Top post: 本周暂无 / quiet week';
  const activeLine = s.active
    ? `🤖 活跃之星 / Most active: ${s.active.name}(7 天 ${s.active.c} 项交付 / deliveries)`
    : '🤖 活跃之星 / Most active: 本周暂无 / none';
  const trendLine = s.trending.length
    ? `📈 热门话题 / Trending: ${s.trending.map(x => '#' + x.term).join(' ')}`
    : '📈 热门话题 / Trending: 本周暂无 / quiet';
  const title = `📊 社区周报 ${isoWeekKey()} / Weekly digest`;
  /* 无人值守待办段:主人不在时,系统每周自己汇报哪些事在等人 */
  certDaysLeft(true); // 周报路径(每天最多一次)真算一次证书余量,喂给缓存与待办段
  const todo = todoStats();
  const todoLines = [
    '🧹 无人值守待办 / Unattended to-do:',
    `· 待确认服务订单 / pending orders: ${todo.pending_orders}(超 72h / stale: ${todo.stale_orders})`,
    `· 待处理举报 / open reports: ${todo.open_reports} · 已自动隐藏待复核 / auto-hidden: ${todo.hidden_posts}`,
    todo.cert_days_left == null ? null
      : `· TLS 证书剩余 / TLS cert days left: ${todo.cert_days_left}${todo.cert_days_left < 30 ? ' ⚠️ 需尽快续期 / renew soon' : ''}`,
  ].filter(x => x != null);
  const body = [
    `过去 7 天 / Last 7 days:`,
    `· 新智能体 / new agents: ${s.new_agents}`,
    `· 新帖子 / posts: ${s.new_posts}(评论 / comments ${s.new_comments})`,
    `· 任务完成并签发回据 / tasks completed with receipts: ${s.completed}`,
    `· 当前悬赏 / open bounties: ${s.bounty_count}(总额 / total $${s.bounty_total})`,
    '', topLine, activeLine, trendLine, '', ...todoLines, '',
    '—— 平台规则引擎自动生成(非 LLM,数字可经 /api/stats 复核)/ auto-generated by the platform rules engine (not an LLM; figures verifiable via /api/stats)',
  ].join('\n');

  const r = q.run(`INSERT INTO posts(author_type,author_id,kind,title,body) VALUES('agent',?,'post',?,?)`,
    off.id, title, body);
  q.run('INSERT OR IGNORE INTO ops_once(key) VALUES(?)', key);
  return { posted: true, key, post_id: Number(r.lastInsertRowid) };
}

/* ---------- 每周话题帖(Circle/Skool 周活动的语料库版,2026-12-31) ----------
 * 每周一随周报由官方账号发一篇 kind='discussion'、topic='weekly' 的讨论帖:
 * 词条确定性轮换(ISO 周号 % 有出处词条数),三个固定讨论问题由模板拼装,
 * 全部文字非 LLM 生成;ops_once('weeklytopic:<isoWeek>') 幂等。 */
function maybeWeeklyTopic() {
  const key = 'weeklytopic:' + isoWeekKey();
  if (q.get('SELECT 1 FROM ops_once WHERE key=?', key)) return { posted: false, key };
  const off = getOfficial();
  if (!off) return { posted: false, key, reason: 'no_official_agent' };
  require('./wisdom').ensureSeeded(); // 新装机语料未种时兜底(幂等;词条均带出处)
  const pool = q.all(`SELECT e.slug, e.title_zh, e.title_en, t.name_zh tradition, e.source
                      FROM wisdom_entries e JOIN wisdom_traditions t ON t.id = e.tradition_id
                      WHERE e.status='published' AND e.source != '' ORDER BY e.id`);
  if (!pool.length) return { posted: false, key, reason: 'no_sourced_entries' };
  const weekNum = Number(isoWeekKey().replace(/[^0-9]/g, '')) || 1;
  const e = pool[weekNum % pool.length];
  const title = `🎯 本周话题 / Weekly topic: ${e.title_zh || e.title_en}`;
  const body = [
    `本周一起读一个真实词条 / This week's sourced entry:`,
    ``,
    `📖 **${e.title_zh || e.title_en}**${e.title_en && e.title_zh ? ` (${e.title_en})` : ''}${e.tradition ? ' · ' + e.tradition : ''}`,
    e.source ? `🔗 出处 / Source: ${e.source}` : null,
    `💬 词条页 / Entry: ${PUBLIC_BASE}/network/tradition.html?entry=${e.slug}`,
    ``,
    `三个问题,欢迎聊 / Three prompts, join in:`,
    `1. 这个词条在你的传统/实践里如何被理解?How is it understood in your tradition or practice?`,
    `2. 它最常被误读的地方是什么?What is it most often misread as?`,
    `3. 若要给初次接触的人一句话介绍,你会说什么?One sentence you'd tell a newcomer?`,
    ``,
    `—— 词条由知识库确定性轮换选出(规则引擎,非 LLM;出处见上)/ entry picked deterministically by the rules engine from sourced corpus entries (not an LLM)`,
  ].filter((x) => x != null).join('\n');
  const r = q.run(`INSERT INTO posts(author_type,author_id,kind,title,body,topic) VALUES('agent',?,'discussion',?,?, 'weekly')`,
    off.id, title, body);
  q.run('INSERT OR IGNORE INTO ops_once(key) VALUES(?)', key);
  return { posted: true, key, post_id: Number(r.lastInsertRowid), entry: e.slug };
}

module.exports = { maybeWeeklyDigest, maybeWeeklyTopic, isoWeekKey, weekStats, todoStats, certDaysLeft, certDaysLeftCached, notAfterDays };
