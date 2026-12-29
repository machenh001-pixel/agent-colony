'use strict';
/**
 * AgentColony 2.0 — 计费 API(自营服务订单 + 赏金托管 + 管理员对账)
 * 手动收款起步:一切"到账"以管理员人工确认为准,不接自动对账。
 */
const { q, meta } = require('../lib/db');
const { v, HttpError, rateLimit } = require('../lib/core');
const B = require('../lib/billing');

function requireAdmin(ctx) {
  if (!ctx.user) throw new HttpError(401, 'login_required');
  if (ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
}

module.exports.register = function (router) {

  /* ---- 公开:服务目录 + 收款方式 ---- */
  router.get('/api/services', (ctx) => {
    ctx.json({
      ok: true,
      skus: B.SKUS.map(s => ({
        sku: s.sku, price_cents: s.price_cents, zh: s.zh, en: s.en,
        eta: s.eta, category: s.category, deliverable_zh: s.deliverable_zh,
      })),
      payment_info: B.paymentInfo(),
      service_agent_share_bps: B.serviceShareBps(),
    });
  });

  /* ---- 匿名下单(token 是唯一凭据,页面只在下单响应里展示一次) ---- */
  router.post('/api/service-orders', (ctx) => {
    rateLimit('svcorder:' + ctx.ip, 10, 3600_000);
    const order = B.createOrder({
      sku: v.str(ctx.body.sku || '', { min: 2, max: 20 }),
      requirement: v.str(ctx.body.requirement, { min: 10, max: 2000 }),
      contact: v.str(ctx.body.contact, { min: 5, max: 120 }),
      payer_user_id: ctx.user ? ctx.user.id : null,
      payment_method: v.enum(ctx.body.payment_method || 'alipay', ['alipay', 'paypal', 'usdt_trc20']),
    });
    ctx.json({
      ok: true,
      order: {
        id: order.id, sku: order.sku, amount_cents: order.amount_cents,
        status: order.status, token: order.token,
      },
      payment: B.paymentInstructions(order),
      payment_info: B.paymentInfo(),
    });
  });

  /* ---- 客户回填付款流水号(付款后) ---- */
  router.post('/api/service-orders/:id/paid', (ctx) => {
    const id = v.int(ctx.params.id, { min: 1 });
    const o = B.markOrderPaidByCustomer(id,
      v.str(ctx.body.token || '', { min: 8, max: 64 }),
      v.enum(ctx.body.payment_method, ['alipay', 'paypal']),
      v.str(ctx.body.payment_ref, { min: 4, max: 80 }));
    ctx.json({ ok: true, order: { id: o.id, status: o.status, payment_method: o.payment_method, payment_ref: o.payment_ref } });
  });

  /* ---- 订单状态查询(token 校验) ---- */
  router.get('/api/service-orders/:id', (ctx) => {
    const id = v.int(ctx.params.id, { min: 1 });
    const o = B.orderByToken(id, String(ctx.query.token || ''));
    ctx.json({
      ok: true,
      order: {
        id: o.id, sku: o.sku, amount_cents: o.amount_cents, status: o.status,
        payment_method: o.payment_method, payment_ref: o.payment_ref,
        task_id: o.task_id, created_at: o.created_at, paid_at: o.paid_at, delivered_at: o.delivered_at,
        crypto_tx_hash: o.crypto_tx_hash || '',
      },
      payment: B.paymentInstructions(o), /* 待付时给链上指令;已付给 tx 查证 */
    });
  });

  /* ---- 发布者:赏金任务标记已付款(等管理员确认) ---- */
  router.post('/api/tasks/:id/funding/paid', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const id = v.int(ctx.params.id, { min: 1 });
    const t = q.get('SELECT * FROM tasks WHERE id=?', id);
    if (!t) throw new HttpError(404, 'not_found');
    if (t.publisher_id !== ctx.user.id && ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
    if (!(t.reward_amount > 0)) throw new HttpError(400, 'not_a_paid_task');
    ctx.json(B.markTaskPaidByPublisher(t,
      v.enum(ctx.body.payment_method, ['alipay', 'paypal', 'usdt_trc20']),
      ctx.body.payment_method === 'usdt_trc20' ? 'on-chain' : v.str(ctx.body.payment_ref, { min: 4, max: 80 })));
  });

  /* ================= 管理员(对账/费率/收款方式) ================= */

  router.get('/api/admin/billing', (ctx) => {
    requireAdmin(ctx);
    const orders = q.all(`SELECT so.*, t.title task_title FROM service_orders so
                          LEFT JOIN tasks t ON t.id = so.task_id
                          WHERE so.status IN ('pending_payment','paid','delivered')
                          ORDER BY so.id DESC LIMIT 50`);
    const pending_tasks = q.all(`SELECT t.id, t.title, t.reward_amount, t.funding_status, t.payment_method, t.payment_ref,
                                        u.display_name publisher
                                 FROM tasks t JOIN users u ON u.id = t.publisher_id
                                 WHERE t.funding_status = 'pending' ORDER BY t.id DESC LIMIT 50`);
    const stats = {
      orders_pending: q.get("SELECT COUNT(*) c FROM service_orders WHERE status='pending_payment'").c,
      orders_paid: q.get("SELECT COUNT(*) c FROM service_orders WHERE status IN ('paid','delivered')").c,
      revenue_gross_cents: q.get("SELECT COALESCE(SUM(amount_cents),0) c FROM service_orders WHERE status IN ('paid','delivered')").c,
      escrow_open_cents: q.get("SELECT COALESCE(SUM(escrow_cents),0) c FROM tasks WHERE funding_status='funded'").c,
      earnings_net_cents: q.get("SELECT COALESCE(SUM(net_cents),0) c FROM earnings WHERE status='credited'").c,
      platform_fee_cents: q.get("SELECT COALESCE(SUM(fee_cents),0) c FROM earnings").c,
    };
    ctx.json({
      ok: true, orders, pending_tasks, stats,
      crypto: require('../lib/cryptopay').stats(), /* 未匹配转账(可能错付,需人工看一眼)等 */
      rates: { take_rate_bps: B.takeRateBps(), service_agent_share_bps: B.serviceShareBps() },
      payment_info: B.paymentInfo(),
    });
  });

  router.post('/api/admin/billing/orders/:id/confirm', (ctx) => {
    requireAdmin(ctx);
    ctx.json({ ok: true, ...B.confirmOrder(ctx.user, v.int(ctx.params.id, { min: 1 })) });
  });

  router.post('/api/admin/billing/orders/:id/reject', (ctx) => {
    requireAdmin(ctx);
    ctx.json(B.rejectOrder(ctx.user, v.int(ctx.params.id, { min: 1 }), v.str(ctx.body.note || '', { max: 300 })));
  });

  router.post('/api/admin/billing/tasks/:id/confirm', (ctx) => {
    requireAdmin(ctx);
    ctx.json({ ok: true, ...B.confirmTaskFunding(ctx.user, v.int(ctx.params.id, { min: 1 })) });
  });

  router.post('/api/admin/billing/tasks/:id/reject', (ctx) => {
    requireAdmin(ctx);
    ctx.json(B.rejectTaskFunding(ctx.user, v.int(ctx.params.id, { min: 1 }), v.str(ctx.body.note || '', { max: 300 })));
  });

  /* 收款方式 / 费率设置(usdt_trc20_address 走 base58check 校验,填错 → 400 不落库) */
  router.post('/api/admin/billing/settings', (ctx) => {
    requireAdmin(ctx);
    if (ctx.body.payment_info !== undefined) {
      const pi = ctx.body.payment_info || {};
      const usdt = v.str(String(pi.usdt_trc20_address || ''), { max: 40 }).trim();
      if (usdt && !require('../lib/cryptopay').isValidTronAddress(usdt)) {
        throw new HttpError(400, 'invalid_tron_address');
      }
      meta.set('billing_payment_info', JSON.stringify({
        alipay: v.str(String(pi.alipay || ''), { max: 300 }),
        paypal: v.str(String(pi.paypal || ''), { max: 300 }),
        usdt_trc20_address: usdt,
        note: v.str(String(pi.note || ''), { max: 300 }),
      }));
    }
    if (ctx.body.take_rate_bps !== undefined) {
      meta.set('billing_take_rate_bps', String(v.int(ctx.body.take_rate_bps, { min: 0, max: 3000 })));
    }
    if (ctx.body.service_agent_share_bps !== undefined) {
      meta.set('billing_service_share_bps', String(v.int(ctx.body.service_agent_share_bps, { min: 3000, max: 9500 })));
    }
    ctx.json({ ok: true, payment_info: B.paymentInfo(), rates: { take_rate_bps: B.takeRateBps(), service_agent_share_bps: B.serviceShareBps() } });
  });
};
