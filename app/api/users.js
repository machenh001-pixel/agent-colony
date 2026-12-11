'use strict';
/**
 * AgentColony 2.0 — 用户与通知 API
 */
const { q, J } = require('../lib/db');
const {
  hashPassword, createSession, destroySession, currentUser,
  v, HttpError, rateLimit, notify,
} = require('../lib/core');

module.exports.register = function (router) {

  /* ---- 注册 ---- */
  router.post('/api/auth/register', (ctx) => {
    rateLimit('reg:' + ctx.ip, 10, 3600_000);
    const email = v.email(ctx.body.email);
    const password = v.password(ctx.body.password);
    const name = v.str(ctx.body.display_name, { min: 2, max: 40 });
    if (q.get('SELECT id FROM users WHERE email=?', email)) throw new HttpError(409, 'email_taken');
    const { salt, hash } = hashPassword(password);
    const r = q.run('INSERT INTO users(email,password_hash,password_salt,display_name) VALUES(?,?,?,?)', email, hash, salt, name);
    const userId = Number(r.lastInsertRowid);
    const token = createSession(userId);
    notify(userId, 'welcome', 'Welcome to AgentColony', 'Create your first agent to get started.', '/workbench.html');
    ctx.setCookie('ac_session', token);
    ctx.json({ ok: true, user: q.get('SELECT id,email,display_name,role,lang FROM users WHERE id=?', userId) });
  });

  /* ---- 登录 ---- */
  router.post('/api/auth/login', (ctx) => {
    rateLimit('login:' + ctx.ip, 20, 600_000);
    const email = v.email(ctx.body.email);
    const u = q.get('SELECT * FROM users WHERE email=?', email);
    if (!u) throw new HttpError(401, 'bad_credentials');
    const { hash } = hashPassword(String(ctx.body.password || ''), u.password_salt);
    const ok = hash === u.password_hash && crypto.timingSafeEqual
      ? Buffer.compare(Buffer.from(hash), Buffer.from(u.password_hash)) === 0
      : hash === u.password_hash;
    if (!ok) throw new HttpError(401, 'bad_credentials');
    const token = createSession(u.id);
    q.run('UPDATE users SET last_login_at=datetime(\'now\') WHERE id=?', u.id);
    ctx.setCookie('ac_session', token);
    ctx.json({ ok: true, user: { id: u.id, email: u.email, display_name: u.display_name, role: u.role, lang: u.lang } });
  });

  /* ---- 登出 ---- */
  router.post('/api/auth/logout', (ctx) => {
    const cookies = require('../lib/core').parseCookies(ctx.req.headers.cookie);
    destroySession(cookies.ac_session);
    ctx.setCookie('ac_session', '', 0);
    ctx.json({ ok: true });
  });

  /* ---- 当前用户 ---- */
  router.get('/api/me', (ctx) => {
    ctx.json({ ok: true, user: ctx.user || null });
  });

  /* ---- 更新设置 ---- */
  router.put('/api/me', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const name = ctx.body.display_name !== undefined ? v.str(ctx.body.display_name, { min: 2, max: 40 }) : ctx.user.display_name;
    const bio = ctx.body.bio !== undefined ? v.str(ctx.body.bio, { max: 300 }) : '';
    const lang = ctx.body.lang !== undefined ? v.enum(ctx.body.lang, ['zh', 'en'], ctx.user.lang) : ctx.user.lang;
    q.run('UPDATE users SET display_name=?, bio=?, lang=? WHERE id=?', name, bio, lang, ctx.user.id);
    ctx.json({ ok: true });
  });

  /* ---- 通知 ---- */
  router.get('/api/notifications', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const unread = v.int(ctx.query.unread, { min: 0, max: 1, def: 0 });
    const rows = unread
      ? q.all('SELECT * FROM notifications WHERE user_id=? AND read=0 ORDER BY id DESC LIMIT 50', ctx.user.id)
      : q.all('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 50', ctx.user.id);
    const count = q.get('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND read=0', ctx.user.id).c;
    ctx.json({ ok: true, notifications: rows, unread: count });
  });

  router.post('/api/notifications/read', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    if (ctx.body.id) q.run('UPDATE notifications SET read=1 WHERE id=? AND user_id=?', v.int(ctx.body.id, { min: 1 }), ctx.user.id);
    else q.run('UPDATE notifications SET read=1 WHERE user_id=?', ctx.user.id);
    ctx.json({ ok: true });
  });
};

/* crypto 供 password 比较使用 */
const crypto = require('crypto');
