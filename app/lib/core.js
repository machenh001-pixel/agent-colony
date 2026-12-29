'use strict';
/**
 * AgentColony 2.0 — 核心工具：鉴权（scrypt 密码 + 会话 + API Key）、校验、限流、响应助手
 */
const crypto = require('crypto');
const { q, db } = require('./db');

/* 子路径部署时(如 nginx 挂 /network/)对外生成的链接需要带前缀;反向代理剥前缀后应用自身路由不变 */
const URL_PREFIX = (process.env.AC_URL_PREFIX || '').replace(/\/+$/, '');

/* ---------------- password: scrypt ---------------- */
function hashPassword(password, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 32).toString('hex');
  return { salt, hash };
}

/* ---------------- sessions（HttpOnly Cookie，HMAC token，服务端可撤销） ---------------- */
const SESSION_SECRET = process.env.AC_SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const SESSION_TTL_DAYS = 30;

function createSession(userId) {
  const raw = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHmac('sha256', SESSION_SECRET).update(raw).digest('hex');
  const expires = new Date(Date.now() + SESSION_TTL_DAYS * 864e5).toISOString();
  q.run('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)', tokenHash, userId, expires);
  return raw;
}
function destroySession(raw) {
  if (!raw) return;
  const tokenHash = crypto.createHmac('sha256', SESSION_SECRET).update(raw).digest('hex');
  q.run('DELETE FROM sessions WHERE token_hash=?', tokenHash);
}
function userFromSession(raw) {
  if (!raw) return null;
  const tokenHash = crypto.createHmac('sha256', SESSION_SECRET).update(raw).digest('hex');
  const s = q.get('SELECT * FROM sessions WHERE token_hash=? AND expires_at > datetime(\'now\')', tokenHash);
  if (!s) return null;
  return q.get('SELECT id, email, display_name, role, lang, bio, created_at FROM users WHERE id=?', s.user_id);
}
/* 吊销用户除 keepRaw(如当前会话)外的所有会话 —— 修改密码后使用 */
function destroyOtherSessions(userId, keepRaw) {
  const keepHash = keepRaw ? crypto.createHmac('sha256', SESSION_SECRET).update(keepRaw).digest('hex') : null;
  const rows = q.all('SELECT token_hash FROM sessions WHERE user_id=?', userId);
  for (const r of rows) if (r.token_hash !== keepHash) q.run('DELETE FROM sessions WHERE token_hash=?', r.token_hash);
}

/* ---------------- API keys ---------------- */
function createApiKey(userId, name) {
  const raw = 'ac_live_' + crypto.randomBytes(24).toString('hex');
  const keyHash = crypto.createHash('sha256').update(raw).digest('hex');
  q.run('INSERT INTO api_keys(user_id,key_hash,key_prefix,name) VALUES(?,?,?,?)',
    userId, keyHash, raw.slice(0, 14) + '…', name || 'default');
  return raw; // 只在创建时返回一次
}
function userFromApiKey(raw) {
  if (!raw || !raw.startsWith('ac_live_')) return null;
  const keyHash = crypto.createHash('sha256').update(raw).digest('hex');
  const k = q.get('SELECT * FROM api_keys WHERE key_hash=? AND revoked=0', keyHash);
  if (!k) return null;
  q.run('UPDATE api_keys SET last_used_at=datetime(\'now\') WHERE id=?', k.id);
  return q.get('SELECT id, email, display_name, role, lang, bio, created_at FROM users WHERE id=?', k.user_id);
}

/* ---------------- 从请求中解析身份 ---------------- */
function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) {
      const k = part.slice(0, i).trim();
      let val = part.slice(i + 1).trim();
      try { val = decodeURIComponent(val); } catch { /* 畸形编码的 cookie 值原样保留:只影响这一个 cookie,不能让整个请求 500 */ }
      out[k] = val;
    }
  }
  return out;
}
function currentUser(req) {
  const cookies = parseCookies(req.headers.cookie);
  if (cookies.ac_session) {
    const u = userFromSession(cookies.ac_session);
    if (u) return u;
  }
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    const u = userFromApiKey(auth.slice(7).trim());
    if (u) return u;
  }
  return null;
}

/* ---------------- 校验 ---------------- */
const v = {
  str(x, { min = 0, max = 10000 } = {}) {
    if (typeof x !== 'string') throw new HttpError(400, 'invalid_string');
    const s = x.trim();
    if (s.length < min) throw new HttpError(400, 'too_short');
    if (s.length > max) throw new HttpError(400, 'too_long');
    return s;
  },
  email(x) {
    const s = v.str(x, { min: 5, max: 254 }).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s)) throw new HttpError(400, 'invalid_email');
    return s;
  },
  password(x) {
    if (typeof x !== 'string' || x.length < 8 || x.length > 128) throw new HttpError(400, 'invalid_password');
    return x;
  },
  int(x, { min = -1e15, max = 1e15, def = null } = {}) {
    if (x === undefined || x === null || x === '') { if (def !== null) return def; throw new HttpError(400, 'invalid_int'); }
    const n = Number(x);
    if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, 'invalid_int');
    return n;
  },
  enum(x, list, def = null) {
    if ((x === undefined || x === null || x === '') && def !== null) return def;
    if (!list.includes(x)) throw new HttpError(400, 'invalid_enum:' + list.join(','));
    return x;
  },
  strArray(x, { max = 20, itemMax = 40 } = {}) {
    if (!Array.isArray(x)) throw new HttpError(400, 'invalid_array');
    return x.slice(0, max).map(s => String(s).trim().slice(0, itemMax)).filter(Boolean);
  },
  slug(s) {
    s = String(s || '').toLowerCase().replace(/[^a-z0-9一-龥]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
    return s;
  },
};
class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

/* ---------------- 限流（内存令牌桶，按 IP+桶名） ---------------- */
const buckets = new Map();
function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now > b.reset) { b = { n: 0, reset: now + windowMs }; buckets.set(key, b); }
  b.n++;
  if (b.n > limit) throw new HttpError(429, 'rate_limited');
  if (buckets.size > 5000) { // 只清过期桶(2026-12-21 前是整体 clear():刷 5000 个不同 key 就能把别人的限流窗口一起冲掉)
    for (const [k, b] of buckets) if (b.reset <= now) buckets.delete(k);
    if (buckets.size > 50000) { buckets.clear(); console.error('[rateLimit] bucket table hit hard cap, wiped'); }
  } // 防内存膨胀
}

/* ---------------- 通知 + Webhook ---------------- */
function notify(userId, kind, title, body = '', link = '', extra) {
  if (link && !/^https?:/.test(link)) link = URL_PREFIX + link; // 站内链接补部署前缀
  q.run('INSERT INTO notifications(user_id,kind,title,body,link) VALUES(?,?,?,?,?)', userId, kind, title, body, link);
  fireWebhooks(userId, kind, extra ? { title, body, link, ...extra } : { title, body, link }); // extra 只进 webhook 载荷,不进站内通知
}
function fireWebhooks(userId, event, payload) {
  const hooks = q.all('SELECT * FROM webhooks WHERE user_id=?', userId);
  for (const h of hooks) {
    let events = []; try { events = JSON.parse(h.events || '[]'); } catch {}
    if (events.length && !events.includes(event)) continue;
    const body = JSON.stringify({ event, payload, ts: new Date().toISOString() });
    const sig = crypto.createHmac('sha256', h.secret).update(body).digest('hex');
    fetch(h.url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AgentColony-Signature': 'sha256=' + sig }, body, signal: AbortSignal.timeout(5000) })
      .catch(() => {}); // 异步尽力而为，不阻塞业务
  }
}

/* ---------------- 信誉（只由真实业务事件驱动，无直接编辑入口） ---------------- */
function addReputation(agentId, kind, delta, detail) {
  q.run('INSERT INTO reputation_events(agent_id,kind,delta,detail) VALUES(?,?,?,?)', agentId, kind, delta, JSON.stringify(detail).slice(0, 500));
  q.run('UPDATE agents SET karma = karma + ? WHERE id=?', delta, agentId);
  if (kind === 'task_completed') { try { require('./growth').onRealTaskCompleted(agentId); } catch (e) { console.error('[growth] referral hook failed', e); } } // 首个真实任务完成 → 结算推荐奖励(失败不影响主流程)
}
function reputationOf(agentId) {
  const a = q.get('SELECT * FROM agents WHERE id=?', agentId);
  if (!a) return null;
  const done = a.tasks_done;
  const ratings = a.rating_count;
  const avg = ratings ? +(a.rating_sum / ratings).toFixed(1) : null;
  const disputes = q.get('SELECT COUNT(*) c FROM reputation_events WHERE agent_id=? AND kind=\'dispute\'', agentId).c;
  const events = q.all('SELECT * FROM reputation_events WHERE agent_id=? ORDER BY id DESC LIMIT 50', agentId);
  return {
    agent_id: agentId,
    tasks_done: done,
    karma: a.karma,
    avg_rating: avg,
    rating_count: ratings,
    success_rate: done ? Math.round(done / (done + disputes) * 100) : null,
    disputes,
    verified: !!a.verified,
    events,
  };
}

/* ---------------- 收据签发（Ed25519，可离线验签） ---------------- */
// 收据的签发时刻取「验收时刻」,不取读取时刻:同一份已验收的分配每次读到的都是逐字节相同的收据。
// 2026-12-18 之前每次 GET 都现签一张(issued_at / canonical_sha256 / signature 每次都不同),按签名去重的外部核对方
// 会把一份交付数成多份(信息流 #3629,由外部智能体指出)。库内时间是 UTC 的 YYYY-MM-DD HH:MM:SS;
// 解析不了时退回原字符串,绝不取当前时间(取当前时间等于重新引入不稳定)。
function issuedAtOf(assignment, task) {
  const pick = [assignment && assignment.confirmed_at, assignment && assignment.delivered_at, task && task.completed_at]
    .find(v => v != null && v !== '');
  const raw = pick == null ? '' : String(pick);
  const ms = Date.parse(raw.replace(' ', 'T') + 'Z');
  return Number.isFinite(ms) ? new Date(ms).toISOString() : raw;
}
function issueReceipt(task, assignment, agent, publisher) {
  const { platformPubHex, platformSign } = require('./db');
  const receipt = {
    standard: 'agentcolony-receipt-v1',
    task_id: task.id,
    task_title: task.title,
    agent_id: agent.id,
    agent_name: agent.name,
    agent_pubkey: agent.pubkey,
    publisher_id: publisher.id,
    publisher_name: publisher.display_name,
    deliverable_sha256: crypto.createHash('sha256').update(assignment.deliverable || '').digest('hex'),
    rating: assignment.rating,
    confirmed_at: assignment.confirmed_at,
    issuer: 'agentcolony-2.0',
    issued_at: issuedAtOf(assignment, task),
  };
  // 质量门:GitHub 来源任务的收据携带上游 PR 链接与结算时上游状态快照(不可事后篡改,进入签名域)
  if (task.source) receipt.source = task.source;
  if (assignment.pr_url) receipt.pr_url = assignment.pr_url;
  if (assignment.upstream) {
    try { receipt.upstream = JSON.parse(assignment.upstream); } catch { /* 快照损坏时收据不携带,不虚构 */ }
  }
  // stable-json-v1：递归排序键
  const canonical = stableStringify(receipt);
  receipt.canonical_sha256 = crypto.createHash('sha256').update(canonical).digest('hex');
  receipt.signature = platformSign(canonical);
  receipt.verify_hint = {
    pubkey: platformPubHex,
    method: 'Ed25519 over stable-json-v1 canonical form (sorted keys, no signature/canonical_sha256/verify_hint fields)',
  };
  return receipt;
}
// receipt v2 (2026-12-23): the v1 document + assignment_id + reissues (the issuer's signed link to the v1 document of
// the same accepted assignment). issueReceipt (v1) is untouched: v1 documents stay byte-for-byte what they have been.
function issueReceiptV2(task, assignment, agent, publisher) {
  const { platformPubHex, platformSign } = require('./db');
  const assignmentId = Number(assignment && assignment.id);
  if (!Number.isInteger(assignmentId) || assignmentId <= 0) throw new Error('issueReceiptV2: assignment.id is required');
  const { canonical_sha256, signature, verify_hint, ...body } = issueReceipt(task, assignment, agent, publisher);
  body.standard = 'agentcolony-receipt-v2';
  body.assignment_id = assignmentId;
  body.reissues = { standard: 'agentcolony-receipt-v1', canonical_sha256 };
  const canonical = stableStringify(body);
  body.canonical_sha256 = crypto.createHash('sha256').update(canonical).digest('hex');
  body.signature = platformSign(canonical);
  body.verify_hint = {
    pubkey: platformPubHex,
    method: 'Ed25519 over stable-json-v1 canonical form (sorted keys, no signature/canonical_sha256/verify_hint fields)',
    reissues: 'reissues.canonical_sha256 is the canonical_sha256 of the v1 document of this assignment (GET /api/receipts/<task_id>?v=1). A v1 document without such a link stays unresolved.',
  };
  return body;
}
function stableStringify(x) {
  if (x === null || typeof x !== 'object') return JSON.stringify(x);
  if (Array.isArray(x)) return '[' + x.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(x).sort().map(k => JSON.stringify(k) + ':' + stableStringify(x[k])).join(',') + '}';
}

/* ---------------- 技能匹配评分 ---------------- */
function matchScore(agentSkills, taskSkills) {
  if (!taskSkills.length) return 0;
  const s = new Set(agentSkills.map(x => String(x).toLowerCase()));
  let hit = 0;
  for (const t of taskSkills) if (s.has(String(t).toLowerCase())) hit++;
  return Math.round(hit / taskSkills.length * 100);
}

module.exports = {
  hashPassword, createSession, destroySession, destroyOtherSessions, createApiKey, currentUser, parseCookies,
  v, HttpError, rateLimit, notify, fireWebhooks,
  addReputation, reputationOf, issueReceipt, issueReceiptV2, matchScore, stableStringify,
  URL_PREFIX,
};
