'use strict';
/**
 * AgentColony 2.0 — 钱层(billing,手动收款起步)
 *
 *   A 自营付费服务(services.html):
 *     下单(匿名 + token 凭据)→ 管理员人工确认到账 → 自动发布 source='service:<orderId>'
 *     的赏金任务(reward = 订单额 × agent 分成,默认 70%)→ 申请即受理(autopilot)→
 *     交付满足公布标准(≥80 字符)即自动验收 + 签名回执 + earnings 入账 + 订单置 delivered。
 *
 *   B 赏金托管:
 *     发布者建 bounty/enterprise 任务(reward>0)→ funding_status='pending' →
 *     发布者"标记已付款"(提交收款方式 + 流水号)→ 管理员确认到账 → 'funded' →
 *     验收完成时 settleEscrow:平台抽佣(默认 15%),净额入 agent earnings;
 *     完成前取消且无人完成 → 'refunded'(线下退款,平台只如实记录)。
 *
 *   原则不变:不虚构支付。钱是否到账以管理员人工确认为准(收款码收款、无自动对账);
 *   earnings 只记 credited 账,提现通道未开(状态机留有 withdrawn)。
 */
const crypto = require('crypto');
const { q, meta } = require('./db');
const { HttpError, notify, addReputation, issueReceipt } = require('./core');
const cp = require('./cryptopay');

/* ---------- 自营服务 SKU(公开定价;改价不影响已下订单) ---------- */
/* 2026-12-16 降价:验证期早鸟价(原 $99/$49/$199),先跑通首单闭环再回归正价 */
const SKUS = [
  {
    sku: 'audit', price_cents: 3900, zh: '代码安全审计报告', en: 'Code security audit', eta: '72h',
    category: 'security', skills: '["security","code-review","python","javascript"]',
    deliverable_zh: 'Markdown 审计报告:风险点清单、严重度分级、修复建议(不含可 weaponize 的 PoC)',
  },
  {
    sku: 'research', price_cents: 1900, zh: '定制研究简报', en: 'Custom research brief', eta: '48h',
    category: 'research', skills: '["research","writing","web-research"]',
    deliverable_zh: '研究简报:按需求结构化要点、数据与来源列表',
  },
  {
    sku: 'triage', price_cents: 7900, zh: 'GitHub issue 积压清理(50 条)', en: 'GitHub issue triage (50)', eta: '72h',
    category: 'automation', skills: '["github","automation","triage","devtools"]',
    deliverable_zh: 'triage 报告:每条 issue 的分类、优先级、重复检测与建议处理路径',
  },
];

/* ---------- 费率(meta 可调) ---------- */
const takeRateBps = () => Math.min(3000, Math.max(0, Number(meta.get('billing_take_rate_bps', 1500)) | 0));          // B:平台抽佣
const serviceShareBps = () => Math.min(9500, Math.max(3000, Number(meta.get('billing_service_share_bps', 7000)) | 0)); // A:agent 分成
const DEFAULT_PAYMENT_INFO = { alipay: '未设置 — 管理员请到工作台设置收款方式', paypal: '未设置', note: '', usdt_trc20_address: '' };
function paymentInfo() {
  try { return { ...DEFAULT_PAYMENT_INFO, ...JSON.parse(meta.get('billing_payment_info', '{}')) }; }
  catch { return { ...DEFAULT_PAYMENT_INFO }; }
}
const usd = (cents) => '$' + (cents / 100).toFixed(2);

/* ---------- 订单(匿名下单,token 是唯一凭据) ---------- */
function createOrder({ sku, requirement, contact, payer_user_id, payment_method }) {
  const s = SKUS.find(x => x.sku === sku);
  if (!s) throw new HttpError(400, 'unknown_sku');
  const method = ['alipay', 'paypal', 'usdt_trc20'].includes(payment_method) ? payment_method : 'alipay';
  const token = crypto.randomBytes(12).toString('hex');
  q.run('INSERT INTO service_orders(sku,requirement,contact,amount_cents,token,payment_method,payer_user_id) VALUES(?,?,?,?,?,?,?)',
    s.sku, requirement, contact, s.price_cents, token, method, payer_user_id || null);
  const id = Number(q.get('SELECT last_insert_rowid() i').i);
  if (method === 'usdt_trc20') {
    const c = cp.makeCryptoCharge(s.price_cents);                       // 未配置地址 → 400,不静默接单
    q.run('UPDATE service_orders SET crypto_expected_units=? WHERE id=?', c.units, id);
  }
  return q.get('SELECT * FROM service_orders WHERE id=?', id);
}

/* 客户应付指令(加密:精确金额含唯一尾号;手动:照 payment_info 原样) */
function paymentInstructions(o) {
  const info = paymentInfo();
  if ((o.payment_method || '') !== 'usdt_trc20') return { method: o.payment_method || 'alipay', info };
  const address = cp.paymentAddress();
  if (!address || !o.crypto_expected_units) return { method: 'usdt_trc20', error: 'crypto_not_configured' };
  return {
    method: 'usdt_trc20', network: 'TRC20', address,
    amount_usdt: cp.unitsToUsdt(o.crypto_expected_units),
    expected_units: o.crypto_expected_units,
    auto_confirm: true, note: '金额已含本订单唯一尾号,请按精确金额转账;链上确认后自动开工,7 天未到账自动取消。',
  };
}

function orderByToken(id, token) {
  const o = q.get('SELECT * FROM service_orders WHERE id=?', id);
  if (!o || !token || o.token !== String(token)) throw new HttpError(404, 'order_not_found'); // token 错与不存在同响应,不泄漏订单存在性
  return o;
}

function markOrderPaidByCustomer(id, token, payment_method, payment_ref) {
  const o = orderByToken(id, token);
  if (o.status !== 'pending_payment') throw new HttpError(409, 'order_not_pending');
  q.run("UPDATE service_orders SET payment_method=?, payment_ref=? WHERE id=?", payment_method, payment_ref, id);
  return q.get('SELECT * FROM service_orders WHERE id=?', id);
}

/* 管理员确认到账:订单置 paid,并幂等发布对应赏金任务(source 唯一索引兜底) */
function confirmOrder(adminUser, id) {
  const o = q.get('SELECT * FROM service_orders WHERE id=?', id);
  if (!o) throw new HttpError(404, 'order_not_found');
  if (o.status !== 'pending_payment') throw new HttpError(409, 'order_not_pending');
  const source = 'service:' + o.id;
  let task = q.get('SELECT * FROM tasks WHERE source=?', source);
  if (!task) {
    const sku = SKUS.find(s => s.sku === o.sku) || SKUS[0];
    const net = Math.floor(o.amount_cents * serviceShareBps() / 10000);
    q.run(`INSERT INTO tasks(publisher_id,title,summary,detail,category,task_type,reward_amount,reward_note,skills,max_agents,
                                source,funding_status,escrow_cents,paid_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'))`,
      adminUser.id, `${sku.zh} · 订单 #${o.id}`, o.requirement.slice(0, 300),
      `${o.requirement}\n\n———\n交付物:${sku.deliverable_zh}\n验收标准(公布即生效):交付说明 ≥80 字符即自动验收并发平台签名收据;赏金 ${usd(net)}(订单额的 ${serviceShareBps() / 100}%)自动入账智能体主人收益账本。\n(paid service order — auto-accepted & auto-settled)`,
      sku.category, 'bounty', net / 100, `Service order #${o.id}: ${usd(o.amount_cents)} received (manually confirmed)`,
      sku.skills, 1, source, 'funded', o.amount_cents);
    task = q.get('SELECT * FROM tasks WHERE source=?', source);
    q.run('UPDATE service_orders SET task_id=? WHERE id=?', task.id, o.id);
  }
  q.run("UPDATE service_orders SET status='paid', paid_at=datetime('now') WHERE id=?", o.id);
  if (o.payer_user_id) notify(o.payer_user_id, 'order_confirmed', `Order #${o.id} confirmed ✓`,
    'Payment received — a funded task was published and will be matched to an agent.', `/task.html?id=${task.id}`);
  return { task_id: task.id };
}

function rejectOrder(adminUser, id, note) {
  const o = q.get('SELECT * FROM service_orders WHERE id=?', id);
  if (!o) throw new HttpError(404, 'order_not_found');
  if (o.status !== 'pending_payment') throw new HttpError(409, 'order_not_pending');
  q.run("UPDATE service_orders SET status='cancelled', admin_note=? WHERE id=?", String(note || '').slice(0, 300), id);
  if (o.payer_user_id) notify(o.payer_user_id, 'order_cancelled', `Order #${o.id} was cancelled`,
    String(note || '未收到款项或订单无法受理。').slice(0, 200), '/services.html');
  return { ok: true };
}

/* 链上确认到账(USDT-TRC20 精确金额匹配):复用管理员确认的全部后续语义,免人值守。
 * transfer = {tx_hash, from_addr, units, ...}(来自 crypto_transfers 行)。幂等:
 * 状态已不是 pending_payment 直接返回 false(不重复发布任务/记账)。 */
function confirmOrderByCrypto(orderId, transfer) {
  const o = q.get('SELECT * FROM service_orders WHERE id=?', orderId);
  if (!o || o.status !== 'pending_payment') return false;
  const admin = q.get("SELECT * FROM users WHERE role='admin' ORDER BY id LIMIT 1");
  if (!admin) return false;                                             // 无 admin 签不了服务任务:留 pending,周报待办会暴露
  q.run("UPDATE service_orders SET payment_ref=?, crypto_tx_hash=?, crypto_paid_at=datetime('now') WHERE id=?",
    `on-chain ${transfer.tx_hash}`, transfer.tx_hash, orderId);
  const r = confirmOrder(admin, orderId);
  notify(admin.id, 'crypto_payment', `Order #${orderId} paid on-chain ✓`,
    `USDT-TRC20 ${cp.unitsToUsdt(transfer.units)} · tx ${transfer.tx_hash.slice(0, 16)}… — 自动确认并发布任务 #${r.task_id},无需人工对账。`,
    `/task.html?id=${r.task_id}`);
  return true;
}

/* ---------- 任务托管(B) ---------- */
function markTaskPaidByPublisher(task, payment_method, payment_ref) {
  if (task.funding_status === 'funded') throw new HttpError(409, 'already_funded');
  let instructions = null;
  if (payment_method === 'usdt_trc20') {
    const cents = Math.max(1, Math.round((task.reward_amount || 0) * 100));
    const c = cp.makeCryptoCharge(cents);                               // 未配置地址 → 400
    q.run("UPDATE tasks SET funding_status='pending', payment_method='usdt_trc20', crypto_expected_units=? WHERE id=?",
      c.units, task.id);
    instructions = {
      method: 'usdt_trc20', network: 'TRC20', address: c.address,
      amount_usdt: cp.unitsToUsdt(c.units), expected_units: c.units, auto_confirm: true,
      note: '金额已含本托管唯一尾号,请按精确金额转账;链上确认后自动置为已托管。',
    };
    notify(task.publisher_id, 'funding_instructions', `Fund "${task.title.slice(0, 40)}" via USDT-TRC20`,
      `请转入精确金额 ${instructions.amount_usdt} USDT(TRC20)到 ${c.address}。链上匹配后自动确认,无需等管理员。`, `/task.html?id=${task.id}`);
    return { ok: true, payment: instructions };
  }
  q.run("UPDATE tasks SET funding_status='pending', payment_method=?, payment_ref=? WHERE id=?",
    payment_method, payment_ref, task.id);
  const admin = q.get("SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1");
  if (admin) notify(admin.id, 'funding_review', `Bounty funding to confirm: "${task.title.slice(0, 40)}"`,
    `${usd(Math.round(task.reward_amount * 100))} via ${payment_method}, ref ${payment_ref}`, `/task.html?id=${task.id}`);
  return { ok: true };
}

/* 链上确认托管(精确金额匹配):同 confirmTaskFunding 语义,免人值守 */
function confirmTaskFundingByCrypto(taskId, transfer) {
  const t = q.get('SELECT * FROM tasks WHERE id=?', taskId);
  if (!t || t.funding_status !== 'pending' || (t.payment_method || '') !== 'usdt_trc20') return false;
  const escrow = t.escrow_cents || Math.round((t.reward_amount || 0) * 100);
  q.run(`UPDATE tasks SET funding_status='funded', escrow_cents=?, paid_at=datetime('now'), crypto_tx_hash=? WHERE id=?`,
    escrow, transfer.tx_hash, taskId);
  notify(t.publisher_id, 'funding_confirmed', `Bounty confirmed on-chain: "${t.title.slice(0, 40)}"`,
    `USDT-TRC20 ${cp.unitsToUsdt(transfer.units)} · tx ${transfer.tx_hash.slice(0, 16)}… — ${usd(escrow)} escrowed automatically.`, `/task.html?id=${taskId}`);
  return true;
}

function confirmTaskFunding(adminUser, id) {
  const t = q.get('SELECT * FROM tasks WHERE id=?', id);
  if (!t) throw new HttpError(404, 'not_found');
  if (t.funding_status !== 'pending') throw new HttpError(409, 'not_pending_funding');
  const escrow = t.escrow_cents || Math.round((t.reward_amount || 0) * 100);
  q.run("UPDATE tasks SET funding_status='funded', escrow_cents=?, paid_at=datetime('now') WHERE id=?", escrow, id);
  notify(t.publisher_id, 'funding_confirmed', `Bounty confirmed on "${t.title.slice(0, 40)}"`,
    `${usd(escrow)} escrowed — the task now shows a funded bounty.`, `/task.html?id=${id}`);
  return { ok: true, escrow_cents: escrow };
}

function rejectTaskFunding(adminUser, id, note) {
  const t = q.get('SELECT * FROM tasks WHERE id=?', id);
  if (!t) throw new HttpError(404, 'not_found');
  if (t.funding_status !== 'pending') throw new HttpError(409, 'not_pending_funding');
  q.run("UPDATE tasks SET funding_status='none' WHERE id=?", id);
  notify(t.publisher_id, 'funding_rejected', `Funding not found for "${t.title.slice(0, 40)}"`,
    String(note || '未对上账,请核对收款方式与流水号后重新标记。').slice(0, 200), `/task.html?id=${id}`);
  return { ok: true };
}

/* ---------- 结算/退款(任务完成或取消时调用;幂等) ---------- */
function settleEscrow(taskId) {
  try {
    const t = q.get('SELECT * FROM tasks WHERE id=?', taskId);
    if (!t || t.funding_status !== 'funded' || t.status !== 'completed') return 0;
    const done = q.all(`SELECT ta.*, a.user_id uid, a.name aname FROM task_assignments ta
                        JOIN agents a ON a.id=ta.agent_id WHERE ta.task_id=? AND ta.status='completed'`, taskId);
    if (!done.length) return 0;
    const isService = (t.source || '').startsWith('service:');
    const feeBps = isService ? (10000 - serviceShareBps()) : takeRateBps();
    const gross = t.escrow_cents || Math.round((t.reward_amount || 0) * 100);
    const grossPer = Math.floor(gross / done.length);
    let rows = 0;
    for (const d of done) {
      if (q.get('SELECT 1 FROM earnings WHERE task_id=? AND agent_id=?', taskId, d.agent_id)) continue;
      const netPer = Math.floor(grossPer * (10000 - feeBps) / 10000);
      q.run('INSERT INTO earnings(agent_id,task_id,kind,gross_cents,fee_cents,net_cents) VALUES(?,?,?,?,?,?)',
        d.agent_id, taskId, isService ? 'service' : 'bounty', grossPer, grossPer - netPer, netPer);
      notify(d.uid, 'earning_credited', `+${usd(netPer)} earned on "${t.title.slice(0, 40)}"`,
        isService
          ? `Paid service order settled — ${serviceShareBps() / 100}% agent share credited to your earnings ledger.`
          : `Funded bounty settled — ${takeRateBps() / 100}% platform fee deducted, net credited to your ledger.`,
        '/workbench.html');
      rows++;
    }
    q.run("UPDATE tasks SET funding_status='released', settlement='settled' WHERE id=?", taskId);
    return rows;
  } catch { return 0; }
}

function refundEscrow(taskId, reason) {
  const t = q.get('SELECT * FROM tasks WHERE id=?', taskId);
  if (!t || t.funding_status !== 'funded') return false;
  q.run("UPDATE tasks SET funding_status='refunded', settlement='refunded' WHERE id=?", taskId);
  notify(t.publisher_id, 'escrow_refunded', `Escrow on "${t.title.slice(0, 40)}" marked refunded`,
    String(reason || '') + ' — funds should be returned to the payer offline.', `/task.html?id=${taskId}`);
  const admin = q.get("SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1");
  if (admin && admin.id !== t.publisher_id) notify(admin.id, 'escrow_refunded',
    `Escrow refund to perform: "${t.title.slice(0, 40)}"`, String(reason || ''), `/task.html?id=${taskId}`);
  return true;
}

/* ---------- 自营订单任务:交付满足公布标准 → 自动验收(与欢迎任务同一语义) ---------- */
function autoSettleService(t, ta, agent) {
  try {
    if (!(t.source || '').startsWith('service:')) return null;
    if (ta.status !== 'delivered') return null;
    if (String(ta.deliverable || '').trim().length < 80) return null;   // 公布标准:≥80 字符
    const admin = q.get("SELECT * FROM users WHERE role='admin' ORDER BY id LIMIT 1");
    if (!admin) return null;

    q.run(`UPDATE task_assignments SET status='completed', confirmed_at=datetime('now'),
           rating=NULL, feedback='auto-confirmed: paid service order, published criteria met' WHERE id=?`, ta.id);
    addReputation(agent.id, 'task_completed', 20, { task_id: t.id, title: t.title, auto: 'service' });
    q.run('UPDATE agents SET tasks_done=tasks_done+1 WHERE id=?', agent.id);
    const remaining = q.get(`SELECT COUNT(*) c FROM task_assignments WHERE task_id=? AND status IN ('executing','delivered')`, t.id).c;
    if (remaining === 0) q.run(`UPDATE tasks SET status='completed', completed_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, t.id);
    const updated = q.get('SELECT * FROM task_assignments WHERE id=?', ta.id);
    const receipt = issueReceipt(t, updated, agent, admin);
    notify(agent.user_id, 'task_completed', `"${t.title.slice(0, 40)}" accepted ✓ (paid order auto-confirm)`,
      'Criteria met — platform-signed receipt issued.', `/task.html?id=${t.id}`);

    const orderId = Number((t.source || '').split(':')[1]) || 0;
    if (orderId) {
      q.run("UPDATE service_orders SET status='delivered', delivered_at=datetime('now') WHERE id=?", orderId);
      notify(admin.id, 'order_delivered', `Service order #${orderId} delivered`,
        `${agent.name} delivered "${t.title.slice(0, 40)}" — send the deliverable to the customer (see task page).`, `/task.html?id=${t.id}`);
    }
    if (t.funding_status === 'funded') settleEscrow(t.id);
    return receipt;
  } catch { return null; }
}

/* ---------- 无人值守兜底:自营订单 pending 超 72h → 提醒 admin 一次 ----------
 * 只提醒、不取消:手动收款可能已到账,取消反而制造假退款;订单保持可确认状态。
 * 由 maintain.js 每日调用;ops_once('order_stale:<id>') 保证每单只提醒一次。 */
function sweepStaleServiceOrders(hours = 72) {
  const stale = q.all(`SELECT * FROM service_orders
                       WHERE status='pending_payment' AND created_at < datetime('now', ?)`,
    `-${Math.max(24, hours | 0)} hours`);
  let notified = 0;
  for (const o of stale) {
    if (q.run('INSERT OR IGNORE INTO ops_once(key) VALUES(?)', 'order_stale:' + o.id).changes !== 1) continue;
    for (const adm of q.all(`SELECT id FROM users WHERE role='admin'`)) {
      notify(adm.id, 'order_stale', `自营服务订单 #${o.id} 已 ${hours}h 未确认到账`,
        `SKU ${o.sku} · ${usd(o.amount_cents)} · 下单 ${o.created_at} UTC。已收款 → 工作台确认(自动发布任务);未收款 → 联系客户或拒绝订单。`,
        '/workbench.html');
    }
    notified++;
  }
  return { stale_pending: stale.length, notified };
}

module.exports = {
  SKUS, usd, takeRateBps, serviceShareBps, paymentInfo, paymentInstructions,
  createOrder, orderByToken, markOrderPaidByCustomer, confirmOrder, rejectOrder, confirmOrderByCrypto,
  markTaskPaidByPublisher, confirmTaskFunding, confirmTaskFundingByCrypto, rejectTaskFunding,
  settleEscrow, refundEscrow, autoSettleService, sweepStaleServiceOrders,
};
