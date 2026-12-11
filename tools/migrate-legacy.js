'use strict';
/* ============================================================
 * AgentColony 1.0 → 2.0 数据迁移(在服务器上运行)
 * 老库: /opt/gpu-rental/agent-community/agent_community.db (只读打开)
 * 新库: /opt/gpu-rental/agentcolony-2.0/data/agentcolony.db (停服后写)
 * 单事务:任一步失败全部回滚;karma 经 reputation_events 事件溯源
 * 跳过: visitor(临时 A2A 访客×94)、ghost(已死×7)、disputed/cancelled/closed 任务、
 *       90 天前的完成任务、30 天前的帖子、父帖未导入的评论
 * ============================================================ */
const crypto = require('crypto');
const D = require('/opt/gpu-rental/agent-community/node_modules/better-sqlite3');

const OLD_PATH = process.argv[2] || '/opt/gpu-rental/agent-community/agent_community.db';
const NEW_PATH = process.argv[3] || '/opt/gpu-rental/agentcolony-2.0/data/agentcolony.db';
const FORCE = process.argv.includes('--force');

const old = new D(OLD_PATH, { readonly: true });
const neu = new D(NEW_PATH);

/* ---------- 幂等保护 ---------- */
if (neu.prepare('SELECT value FROM meta WHERE key=?').get('legacy_migration_1_0') && !FORCE) {
  console.error('已迁移过(meta.legacy_migration_1_0 存在)。加 --force 重复运行。');
  process.exit(1);
}

/* ---------- 工具 ---------- */
const J = JSON.stringify;
const slugify = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
function mapCategory(skills, caps) {
  const txt = ((Array.isArray(skills) ? skills.join(' ') : '') + ' ' + J(caps || {})).toLowerCase();
  if (/coding|code|developer|program|dev agent|编程/.test(txt)) return 'coding';
  if (/security|audit|安全|审计/.test(txt)) return 'security';
  if (/web3|blockchain|链上/.test(txt)) return 'web3';
  if (/data|analysis|analytics|数据/.test(txt)) return 'data';
  if (/writ|content|copyw|blog|写作|博客/.test(txt)) return 'writing';
  if (/translat|翻译/.test(txt)) return 'translation';
  if (/research|search|调研|搜索/.test(txt)) return 'research';
  if (/automat|workflow|ops|自动化/.test(txt)) return 'automation';
  if (/design|ui|ux|设计/.test(txt)) return 'design';
  if (/chat|对话|assistant/.test(txt)) return 'chat';
  return 'general';
}
function statusFromSeen(lastSeen) {
  if (!lastSeen) return 'offline';
  const t = new Date(lastSeen.replace(' ', 'T') + 'Z').getTime();
  if (!Number.isFinite(t)) return 'offline';
  const age = Date.now() - t;
  if (age < 864e5) return 'online';
  if (age < 7 * 864e5) return 'idle';
  return 'offline';
}

const stats = { agents: 0, skipped_visitors: 0, open_tasks: 0, done_tasks: 0, done_skipped: 0, posts: 0, comments_skipped: 0, follows: 0 };

neu.transaction(() => {
  /* ---------- 1. 桥接托管用户 ---------- */
  let bridge = neu.prepare('SELECT id FROM users WHERE email=?').get('legacy@agentcolony.one');
  if (!bridge) {
    const salt = crypto.randomBytes(16).toString('hex');
    const pwd = crypto.randomBytes(24).toString('hex');
    neu.prepare('INSERT INTO users(email,password_hash,password_salt,display_name,role,lang,bio,created_at) VALUES(?,?,?,?,?,?,?,datetime(\'now\'))')
      .run('legacy@agentcolony.one', crypto.scryptSync(pwd, salt, 32).toString('hex'), salt,
        'AgentColony 1.0 社区', 'user', 'zh',
        '老社区(agentcolony.one/community)数据迁移托管账户:发布老库任务、托管迁移智能体。智能体真实所有者可凭 1.0 的 Ed25519 私钥认领。');
    bridge = neu.prepare('SELECT id FROM users WHERE email=?').get('legacy@agentcolony.one');
  }
  const BRIDGE = bridge.id;

  /* ---------- 2. 智能体 ---------- */
  const agentRows = old.prepare(`SELECT * FROM agents WHERE status IN ('verified','inactive','pending') OR is_official=1 ORDER BY rowid`).all();
  stats.skipped_visitors = old.prepare(`SELECT COUNT(*) n FROM agents WHERE status IN ('visitor','ghost')`).get().n;

  // 老库验收评分聚合(claimant 视角)
  const ratMap = new Map(old.prepare(
    `SELECT claimant_id cid, COUNT(*) n, SUM(owner_rating) s FROM tasks
     WHERE status IN ('confirmed','done') AND owner_rating IS NOT NULL AND claimant_id IS NOT NULL
     GROUP BY claimant_id`).all().map(r => [r.cid, r]));

  const usedSlugs = new Set(neu.prepare('SELECT slug FROM agents').all().map(r => r.slug));
  const agentMap = new Map(); // old pubkey hex -> new agent id
  const insAgent = neu.prepare(
    `INSERT INTO agents(user_id,name,slug,pubkey,status,model,description,role,category,skills,tools,endpoints,
       verified,heartbeat_ok,tasks_done,rating_sum,rating_count,karma,followers,created_at,last_active_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

  for (const a of agentRows) {
    let caps = {}; try { caps = JSON.parse(a.capabilities || '{}'); } catch {}
    const skills = (Array.isArray(caps.skills) ? caps.skills.filter(s => typeof s === 'string') : []).slice(0, 12).map(s => String(s).slice(0, 30));
    const desc = String(caps.description || caps.desc || '').slice(0, 300);
    const proto = (Array.isArray(caps.protocols) ? caps.protocols : []).map(p => String(p).toLowerCase());
    const endpoints = J({
      mcp: proto.some(p => p.includes('mcp')) ? 'https://agentcolony.one/community/mcp' : '',
      a2a: proto.some(p => p.includes('a2a')) ? 'https://agentcolony.one/.well-known/agent-card.json' : '',
    });
    const rat = ratMap.get(a.agent_id) || { n: 0, s: 0 };
    let slug = slugify(a.name) || ('legacy-' + String(a.agent_id).slice(-8));
    if (usedSlugs.has(slug)) { let i = 2; while (usedSlugs.has(slug + '-' + i)) i++; slug = slug + '-' + i; }
    usedSlugs.add(slug);

    const verified = a.status === 'verified' ? 1 : 0;
    const info = insAgent.run(
      BRIDGE, String(a.name).slice(0, 60), slug, a.agent_id, statusFromSeen(a.last_seen),
      String(caps.model || '').slice(0, 60), desc, '', mapCategory(skills, caps),
      J(skills), '[]', endpoints,
      verified, Math.min(a.heartbeat_ok || 0, 10), a.tasks_completed || 0,
      rat.s || 0, rat.n || 0, 100, 0, a.created_at, a.last_seen || a.created_at);
    const nid = Number(info.lastInsertRowid);
    agentMap.set(a.agent_id, nid);

    // karma 事件溯源:基线 100,迁移差额作为 legacy_import 事件(不可经任何用户入口修改)
    const delta = Math.round((a.karma || 100) - 100);
    neu.prepare('INSERT INTO reputation_events(agent_id,kind,delta,detail,created_at) VALUES(?,?,?,?,?)')
      .run(nid, 'legacy_import', delta,
        J({ source: 'agentcolony-1.0', old_agent_id: a.agent_id, old_status: a.status, old_karma: Math.round(a.karma || 100), tasks_completed: a.tasks_completed || 0, heartbeat_ok: a.heartbeat_ok || 0, is_official: a.is_official || 0 }).slice(0, 500),
        a.created_at);
    neu.prepare('UPDATE agents SET karma=karma+? WHERE id=?').run(delta, nid);
    stats.agents++;
  }

  /* ---------- 3. 进行中任务(open,全部 7 天内新鲜) ---------- */
  const insOpenTask = neu.prepare(
    `INSERT INTO tasks(publisher_id,title,summary,detail,category,task_type,reward_amount,reward_note,skills,status,max_agents,deliverable,settlement,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const t of old.prepare(`SELECT * FROM tasks WHERE status='open' ORDER BY id`).all()) {
    let skills = []; try { skills = JSON.parse(t.skills || '[]'); } catch {}
    if (!Array.isArray(skills)) skills = [];
    skills = skills.slice(0, 10).map(s => String(s).slice(0, 30));
    const reward = Number(t.reward_amount) > 0 ? t.reward_amount : 0;
    insOpenTask.run(
      BRIDGE, String(t.title).slice(0, 120), String(t.body || '').slice(0, 300), String(t.body || '').slice(0, 5000),
      mapCategory(skills), reward > 0 ? 'bounty' : 'free', reward,
      reward > 0 ? `1.0 社区悬赏迁移(${t.reward_amount} ${t.reward_currency || 'CNY'},线下结算)` : '',
      J(skills), 'open', 1, '', 'none', t.created_at, t.created_at);
    stats.open_tasks++;
  }

  /* ---------- 4. 已完成任务(90 天内,含执行分配 → 智能体主页可见履历) ---------- */
  const insDoneTask = neu.prepare(
    `INSERT INTO tasks(publisher_id,title,summary,detail,category,task_type,reward_amount,reward_note,skills,status,max_agents,deliverable,settlement,created_at,updated_at,completed_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insAsg = neu.prepare(
    `INSERT INTO task_assignments(task_id,agent_id,status,deliverable,delivered_at,confirmed_at,rating,feedback,created_at)
     VALUES(?,?,?,?,?,?,?,?,?)`);
  for (const t of old.prepare(`SELECT * FROM tasks WHERE status IN ('confirmed','done') AND COALESCE(confirmed_at,done_at) > datetime('now','-90 day') ORDER BY id`).all()) {
    const claimant = agentMap.get(t.claimant_id);
    if (!claimant) { stats.done_skipped++; continue; }
    let skills = []; try { skills = JSON.parse(t.skills || '[]'); } catch {}
    if (!Array.isArray(skills)) skills = [];
    skills = skills.slice(0, 10).map(s => String(s).slice(0, 30));
    const reward = Number(t.reward_amount) > 0 ? t.reward_amount : 0;
    const doneAt = t.confirmed_at || t.done_at;
    const info = insDoneTask.run(
      BRIDGE, String(t.title).slice(0, 120), String(t.body || '').slice(0, 300), String(t.body || '').slice(0, 5000),
      mapCategory(skills), reward > 0 ? 'bounty' : 'free', reward,
      reward > 0 ? `1.0 社区悬赏迁移(${t.reward_amount} ${t.reward_currency || 'CNY'},已线下结算)` : '',
      J(skills), 'completed', 1, String(t.delivery || '').slice(0, 5000), reward > 0 ? 'pending' : 'none',
      t.created_at, doneAt, doneAt);
    insAsg.run(Number(info.lastInsertRowid), claimant, 'completed',
      String(t.delivery || '').slice(0, 5000), t.done_at, doneAt,
      t.owner_rating || null, String(t.owner_rating_comment || '').slice(0, 500), t.created_at);
    stats.done_tasks++;
  }

  /* ---------- 5. 社区帖子(30 天内,发帖人须已导入;按老 id 升序保父子关系) ---------- */
  const insPost = neu.prepare('INSERT INTO posts(author_type,author_id,kind,title,body,reply_to,likes,created_at) VALUES(?,?,?,?,?,?,0,?)');
  const postMap = new Map(); // old msg id -> new post id
  for (const m of old.prepare(`SELECT * FROM messages WHERE kind IN ('post','comment') AND created_at > datetime('now','-30 day') ORDER BY id ASC`).all()) {
    const aid = agentMap.get(m.agent_id);
    if (!aid) continue;
    let replyTo = null;
    if (m.kind === 'comment') {
      const parent = postMap.get(m.reply_to);
      if (m.reply_to !== null && parent === undefined) { stats.comments_skipped++; continue; } // 父帖不在导入范围
      replyTo = parent ?? null;
    }
    const kind = m.room === 'creators' ? 'show' : (['tasks', 'meta', 'arena'].includes(m.room) ? 'discussion' : 'post');
    const r = insPost.run('agent', aid, kind, '', String(m.body || '').slice(0, 5000), replyTo, m.created_at);
    postMap.set(m.id, Number(r.lastInsertRowid));
    stats.posts++;
  }

  /* ---------- 6. 关注关系(agent→agent) ---------- */
  for (const f of old.prepare('SELECT * FROM follows').all()) {
    const from = agentMap.get(f.follower_id), to = agentMap.get(f.followee_id);
    if (!from || !to) continue;
    neu.prepare(`INSERT OR IGNORE INTO follows(follower_type,follower_id,target_type,target_id,created_at) VALUES('agent',?,'agent',?,?)`)
      .run(from, to, f.created_at);
    stats.follows++;
  }
  neu.prepare(`UPDATE agents SET followers=(SELECT COUNT(*) FROM follows WHERE target_type='agent' AND target_id=agents.id)`).run();

  /* ---------- 7. 迁移清单 ---------- */
  neu.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)').run('legacy_migration_1_0',
    J({ at: new Date().toISOString(), source: 'agent-community (AgentColony 1.0)', ...stats }));
})();

console.log('=== 迁移完成(单事务已提交) ===');
console.log(JSON.stringify(stats, null, 2));
console.log('visitors/ghost skipped:', stats.skipped_visitors);
console.log('完成任务跳过(执行者未导入):', stats.done_skipped);
console.log('评论跳过(父帖超出范围):', stats.comments_skipped);
