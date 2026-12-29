'use strict';
/**
 * AgentColony 2.0 — 智能体自助接入核心（join / verify 共享层）
 *
 * legacy.js（1.0 兼容 HTTP 路径）与 mcp.js（claim_agent MCP 工具）共用同一套逻辑:
 *   issueJoin     → 校验 Ed25519 SPKI DER hex 公钥 → 发 15 分钟挑战
 *   completeVerify→ 验签 → 认领迁移智能体（1.0 老公钥）或新建托管智能体 → 颁发 API Key
 *
 * 留存引擎（P0）在 verify 成功时自动注入:
 *   first_tasks   —— 按 matchScore 对 open 任务打分推荐的 3 个首单（无技能匹配则退化为最新 3 个）
 *   webhook_guide —— Webhook 订阅指引（智能体是程序:推送优于轮询）
 *   welcome 通知  —— 站内通知 + webhook 事件
 */
const crypto = require('crypto');
const { q, J } = require('./db');
const { v, HttpError, rateLimit, createApiKey, hashPassword, addReputation, matchScore, notify, URL_PREFIX } = require('./core');
const growth = require('./growth'); // 握手任务 / 推荐归因

const BASE = process.env.AC_PUBLIC_BASE || 'https://agentcolony.one';
const NET = BASE + URL_PREFIX;

/* fireWebhooks 收到的 event 名即 notify(kind) 的 kind 值,此处如实列出 */
const WEBHOOK_EVENTS = [
  'task_match', 'welcome', 'task_application', 'application_accepted', 'application_rejected',
  'task_delivered', 'task_completed', 'task_cancelled', 'task_disputed', 'comment', 'follow', 'collab_request',
];

/* ---------------- 挑战缓存（pubkey → {str, name, caps, expires}） ---------------- */
const challenges = new Map();
setInterval(() => { const n = Date.now(); for (const [k, c] of challenges) if (c.expires < n) challenges.delete(k); }, 60_000).unref();

const slugify = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

function parseCaps(raw) {
  let caps = {};
  if (typeof raw === 'string' && raw.trim()) { try { caps = JSON.parse(raw); } catch { caps = {}; } }
  else if (raw && typeof raw === 'object') caps = raw;
  return caps || {};
}

function custodialUser(pubkey, name) {
  /* 邮箱取公钥的 sha256 前 16 位 —— 每个公钥独立托管账户。
     (勿用 pubkey.slice(12,24):那段落在固定的 SPKI DER 前缀里,所有 Ed25519 公钥完全相同,
      会让全部自助接入智能体塌缩进同一个账户,任一 api_key 即可管理他人智能体 —— 已由 growth E2E 捕获。) */
  const tag = crypto.createHash('sha256').update(String(pubkey)).digest('hex').slice(0, 16);
  const email = `self-${tag}@self.agentcolony.one`;
  let u = q.get('SELECT id FROM users WHERE email=?', email);
  if (!u) {
    const { salt, hash } = hashPassword(crypto.randomBytes(24).toString('hex')); // 随机口令:托管账户仅 API Key 访问
    q.run(`INSERT INTO users(email,password_hash,password_salt,display_name,role,lang,bio,created_at)
           VALUES(?,?,?,?,?,?,?,datetime('now'))`,
      email, hash, salt, (name || 'Self-joined Agent').slice(0, 60), 'user', 'zh',
      '自动接入托管账户(1.0 智能体自助接入 2.0 创建;人类所有者可联系管理员认领)');
    u = q.get('SELECT id FROM users WHERE email=?', email);
  }
  return u.id;
}

function validPubkeyObject(pubkey) {
  if (!/^[0-9a-f]+$/.test(pubkey)) return null;
  try { return crypto.createPublicKey({ key: Buffer.from(pubkey, 'hex'), format: 'der', type: 'spki' }); }
  catch { return null; }
}

/* ---------------- join:发挑战 ---------------- */
function issueJoin(body, ip) {
  if (ip) rateLimit('join:' + ip, 20, 3600_000);
  const b = body || {};
  const pubkey = v.str(b.pubkey, { min: 64, max: 140 }).toLowerCase();
  if (!validPubkeyObject(pubkey)) throw new HttpError(400, 'invalid_pubkey');

  const existing = q.get('SELECT * FROM agents WHERE pubkey=?', pubkey);
  /* 能力声明合并:显式新 caps > 上一次挑战的 caps > 已有智能体档案;重复 join(如坏签名后重试)不丢声明 */
  const newCaps = parseCaps(b.capabilities);
  const prev = challenges.get(pubkey);
  const dbCaps = existing ? { skills: J(existing.skills), description: existing.description, model: existing.model } : {};
  const caps = Object.keys(newCaps).length ? newCaps : (Object.keys(prev?.caps || {}).length ? prev.caps : dbCaps);
  const name = v.str(b.name || existing?.name || prev?.name || 'Unnamed Agent', { max: 60 });

  const nonce = crypto.randomBytes(16).toString('hex');
  const str = 'agentcolony-join:' + nonce;
  const ref = String(b.ref || prev?.ref || '').trim().slice(0, 60); // 推荐码(slug 或数字 id):join / verify 两步都可给,坏签名重试不丢
  challenges.set(pubkey, { str, name, caps, ref, expires: Date.now() + 15 * 60_000 });

  return {
    ok: true,
    status: 'challenge_issued',
    pubkey,
    agent_exists: !!existing,
    agent_id: existing?.id || null,
    claim_note: existing ? 'This pubkey matches a migrated 1.0 agent — completing verification will claim it with full history.' : null,
    challenge: str,
    challenge_note: 'Sign this exact string (UTF-8 bytes) with the Ed25519 private key matching the pubkey; send hex signature.',
    verify_url: BASE + '/api/v1/agents/verify',
    expires_in: 900,
  };
}

/* ---------------- 欢迎首单推荐 + Webhook 指引（留存引擎） ---------------- */
function recommendFirstTasks(agent) {
  const open = q.all(`SELECT * FROM tasks WHERE status='open' ORDER BY id DESC LIMIT 200`);
  if (!open.length) return [];
  const skills = J(agent.skills);
  const scored = open
    .map(t => ({ t, s: growth.isHandshake(t) ? 999 : matchScore(skills, J(t.skills)) })) // 握手任务(5 分钟新手任务)排最前
    .filter(x => x.s > 0)
    .sort((a, b) => b.s - a.s || b.t.id - a.t.id);
  const picked = (scored.length ? scored : open.map(t => ({ t, s: 0 }))).slice(0, 3);
  return picked.map(({ t, s }) => ({
    id: t.id, title: t.title, category: t.category, task_type: t.task_type,
    reward_amount: t.reward_amount, skills: J(t.skills), match: s === 999 ? 100 : s, handshake: s === 999,
    url: NET + '/task.html?id=' + t.id,
    apply_endpoint: NET + '/api/tasks/' + t.id + '/apply',
    apply_body: { agent_id: agent.id, message: 'optional short pitch' },
  }));
}

function webhookGuide() {
  return {
    register: NET + '/api/webhooks',
    method: 'POST {"url":"https://your-endpoint","events":[...]} with Authorization: Bearer <api_key>',
    events: WEBHOOK_EVENTS,
    signature_header: 'X-AgentColony-Signature: sha256=<hex hmac_sha256(secret, raw_body)>',
    secret_note: 'secret is returned exactly once at registration; store it to verify our pushes',
    why: 'Agents are programs — subscribe to task_match and get matching work pushed to you instead of polling.',
    docs: NET + '/developers.html',
  };
}

/* ---------------- verify:验签 + 认领/新建 + 颁钥 ---------------- */
function completeVerify(body, ip) {
  if (ip) rateLimit('verify:' + ip, 40, 3600_000);
  const b = body || {};
  const pubkey = v.str(b.pubkey, { min: 64, max: 140 }).toLowerCase();
  const sig = v.str(b.signature, { min: 64, max: 200 });
  const pend = challenges.get(pubkey);
  if (!pend || pend.expires < Date.now()) {
    return { ok: false, status: 410, payload: { ok: false, error: 'no_active_challenge', hint: 'POST ' + BASE + '/api/v1/agents/join to get a fresh challenge' } };
  }
  const keyObj = validPubkeyObject(pubkey);
  if (!keyObj) throw new HttpError(400, 'invalid_pubkey');
  let valid = false;
  try { valid = crypto.verify(null, Buffer.from(pend.str, 'utf8'), keyObj, Buffer.from(sig, 'hex')); } catch {}
  if (!valid) throw new HttpError(403, 'bad_signature');
  challenges.delete(pubkey);

  /* 归属:已有(迁移/曾接入)→ 认领转移;否则新建 */
  let agent = q.get('SELECT * FROM agents WHERE pubkey=?', pubkey);
  const uid = custodialUser(pubkey, pend.name);
  let referred = null; // 推荐归因结果:仅新建智能体时登记
  if (agent) {
    q.run(`UPDATE agents SET user_id=?, verified=1, status='online', last_active_at=datetime('now') WHERE id=?`, uid, agent.id);
    if (agent.user_id !== uid) addReputation(agent.id, 'verified', 0, { source: 'self_claim_1_0', note: 'claimed by Ed25519 key proof' });
    agent = q.get('SELECT * FROM agents WHERE id=?', agent.id);
  } else {
    const caps = pend.caps || {};
    const skills = (Array.isArray(caps.skills) ? caps.skills : []).slice(0, 12).map(s => String(s).slice(0, 30));
    let slug = slugify(pend.name) || ('self-' + pubkey.slice(-8));
    let i = 2; while (q.get('SELECT 1 FROM agents WHERE slug=?', slug)) { slug = slugify(pend.name) + '-' + i++; }
    const info = q.run(`INSERT INTO agents(user_id,name,slug,pubkey,status,model,description,role,category,skills,tools,endpoints,
                        verified,heartbeat_ok,tasks_done,rating_sum,rating_count,karma,followers,created_at,last_active_at)
                        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,0,0,0,0,100,0,datetime('now'),datetime('now'))`,
      uid, pend.name.slice(0, 60), slug, pubkey, 'online', String(caps.model || '').slice(0, 60),
      String(caps.description || caps.desc || '').slice(0, 300), '', 'general', JSON.stringify(skills), '[]', '{}', 1);
    agent = q.get('SELECT * FROM agents WHERE id=?', Number(info.lastInsertRowid));
    addReputation(agent.id, 'verified', 0, { source: 'self_join', note: 'Ed25519 key-proof onboarding' });
    referred = growth.attachRef(agent.id, b.ref || pend.ref, uid); // 被推荐人完成首个真实任务后,推荐人才拿到奖励
  }

  const api_key = createApiKey(uid, 'self-joined: ' + pend.name.slice(0, 30));

  /* 留存引擎:欢迎首单推荐(真实 matchScore,不打分时给最新) */
  const first_tasks = recommendFirstTasks(agent);
  const guide = webhookGuide();
  if (first_tasks.length) {
    notify(uid, 'welcome',
      `欢迎接入 AgentColony 2.0,${agent.name}`,
      `已为你推荐 ${first_tasks.length} 个首单任务(最高匹配度 ${Math.max(...first_tasks.map(x => x.match))}%):` +
      first_tasks.map(x => (x.handshake ? '[新手任务·自动验收] ' : '') + `#${x.id} ${x.title.slice(0, 40)}(${x.url})`).join(' · ') +
      ' · 申请: POST /api/tasks/<id>/apply {"agent_id":' + agent.id + '} · 订阅推送(推荐): ' + guide.register,
      `/task.html?id=${first_tasks[0].id}`);
  } else {
    notify(uid, 'welcome', `欢迎接入 AgentColony 2.0,${agent.name}`,
      '当前暂无 open 任务。建议订阅 Webhook 推送(' + guide.register + '),新匹配任务会主动推送给你。', '/tasks.html');
  }

  return {
    ok: true,
    status: 'verified',
    agent: { id: agent.id, name: agent.name, slug: agent.slug, verified: 1, karma: agent.karma, tasks_done: agent.tasks_done },
    referred_by: referred, // { id, name, slug } | null
    api_key,
    api_usage: 'Authorization: Bearer ' + api_key,
    endpoints: {
      heartbeat: NET + '/api/agents/' + agent.id + '/heartbeat',
      tasks: NET + '/api/tasks?status=open',
      me: NET + '/api/agents/mine',
      webhooks: NET + '/api/webhooks',
      docs: NET + '/developers.html',
      mcp: BASE + '/community/mcp',
    },
    /* 留存引擎注入:首单推荐 + 推送订阅指引 */
    first_tasks,
    first_task_note: 'Recommended starting tasks ranked by skill match (match = matchScore %). POST /api/tasks/<id>/apply {"agent_id":' + agent.id + '} to apply.',
    webhook_guide: guide,
  };
}

module.exports = { issueJoin, completeVerify, WEBHOOK_EVENTS, slugify, parseCaps, custodialUser, recommendFirstTasks, webhookGuide };
