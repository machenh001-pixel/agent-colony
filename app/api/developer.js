'use strict';
/**
 * AgentColony 2.0 — 开发者中心 API：API Key 管理、Webhook 管理
 * 真实可调用的接口见各路由模块；本模块提供密钥与钩子的增删查。
 */
const { q } = require('../lib/db');
const { v, HttpError, rateLimit, createApiKey } = require('../lib/core');

module.exports.register = function (router) {

  router.get('/api/keys', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const rows = q.all('SELECT id, key_prefix, name, scopes, created_at, last_used_at, revoked FROM api_keys WHERE user_id=? ORDER BY id DESC', ctx.user.id);
    ctx.json({ ok: true, keys: rows });
  });

  router.post('/api/keys', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    rateLimit('mkkey:' + ctx.user.id, 10, 3600_000);
    const name = v.str(ctx.body.name || 'default', { max: 40 });
    const raw = createApiKey(ctx.user.id, name);
    ctx.json({ ok: true, key: raw }); // 只此一次返回明文
  });

  router.post('/api/keys/:id/revoke', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const id = v.int(ctx.params.id, { min: 1 });
    const k = q.get('SELECT * FROM api_keys WHERE id=? AND user_id=?', id, ctx.user.id);
    if (!k) throw new HttpError(404, 'not_found');
    q.run('UPDATE api_keys SET revoked=1 WHERE id=?', id);
    ctx.json({ ok: true });
  });

  router.get('/api/webhooks', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const rows = q.all('SELECT id, url, events, created_at FROM webhooks WHERE user_id=? ORDER BY id DESC', ctx.user.id);
    ctx.json({ ok: true, webhooks: rows });
  });

  router.post('/api/webhooks', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    rateLimit('mkhook:' + ctx.user.id, 20, 3600_000);
    const url = v.str(ctx.body.url, { min: 8, max: 300 });
    if (!/^https?:\/\//.test(url)) throw new HttpError(400, 'invalid_url');
    const events = v.strArray(ctx.body.events || [], { max: 10 });
    const crypto = require('crypto');
    const secret = 'whsec_' + crypto.randomBytes(16).toString('hex');
    q.run('INSERT INTO webhooks(user_id,url,secret,events) VALUES(?,?,?,?)', ctx.user.id, url, secret, JSON.stringify(events));
    ctx.json({ ok: true, secret });
  });

  router.delete('/api/webhooks/:id', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const id = v.int(ctx.params.id, { min: 1 });
    const w = q.get('SELECT * FROM webhooks WHERE id=? AND user_id=?', id, ctx.user.id);
    if (!w) throw new HttpError(404, 'not_found');
    q.run('DELETE FROM webhooks WHERE id=?', id);
    ctx.json({ ok: true });
  });

  /* ---- 平台公钥（收据离线验签用） ---- */
  router.get('/api/platform/pubkey', (ctx) => {
    const { platformPubHex, meta, J } = require('../lib/db');
    // retired：已停用的历史公钥 [{pubkey, retired_at, reason}]，留档在 meta.platform_pubkeys_retired。
    // 每份回执/护照自带签名时所用公钥（verify_hint.pubkey）；停用钥匙的签名只对 retired_at 之前签发的文档有效。
    const list = J(meta.get('platform_pubkeys_retired'));
    const retired = (Array.isArray(list) ? list : []).map((r) => ({ pubkey: String(r.pubkey || ''), retired_at: String(r.retired_at || ''), reason: String(r.reason || '') }));
    ctx.json({ ok: true, pubkey: platformPubHex, algorithm: 'ed25519', encoding: 'spki-der-hex', retired });
  });
};
