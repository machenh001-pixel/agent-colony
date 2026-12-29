'use strict';
/**
 * AgentColony 2.0 — 加密货币收款层(USDT-TRC20,全自动,零私钥)
 *
 * 原则:
 *   · 服务器只做「看地址」:监控公开链上转入我们收款地址的 USDT-TRC20,
 *     金额精确匹配则自动确认到账 —— 不碰任何私钥,冷钱包也行。
 *   · 金额唯一尾号:应付金额 = 订单价 + 唯一尾号(0.000001~0.009999 USDT),
 *     同价位待付订单尾号互不相同 → 转账金额本身就是订单号。
 *   · 收款自动,出款不自动:agent 收益进账本(credited),提现仍走人工 ——
 *     没有私钥就没有被盗面,这是能无人值守的安全边界。
 *
 * 链数据源(可换):GET {AC_TRON_BASEURL}/v1/accounts/{addr}/transactions/trc20
 *   默认 https://api.trongrid.io(匿名限速足够:每次 1 请求/15 分钟);
 *   可选 AC_TRON_APIKEY 走 TRON-PRO-API-KEY 头。测试用 AC_TRON_BASEURL 指桩。
 */
const crypto = require('crypto');
const { q, meta } = require('./db');
const { HttpError, notify } = require('./core');

const TRON_BASE = process.env.AC_TRON_BASEURL || 'https://api.trongrid.io';
const TRON_KEY = (process.env.AC_TRON_APIKEY || '').trim();
const USDT_UNITS_DECIMALS = 6; // USDT-TRC20 6 位小数;1 unit = 0.000001 USDT

/* ---------- TRON 地址校验(base58check,零依赖实现) ---------- */
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58decode(s) {
  let n = 0n;
  for (const ch of s) {
    const i = B58.indexOf(ch);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  const bytes = [];
  while (n > 0n) { bytes.unshift(Number(n & 0xffn)); n >>= 8n; }
  for (const ch of s) { if (ch === '1') bytes.unshift(0); else break; } // 前导 '1' = 前导零字节
  return Buffer.from(bytes);
}
function isValidTronAddress(a) {
  a = String(a || '').trim();
  if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a)) return false;
  const raw = b58decode(a);
  if (!raw || raw.length !== 25 || raw[0] !== 0x41) return false; // 0x41 前缀 + 20 字节 + 4 字节校验
  const hash = crypto.createHash('sha256').update(crypto.createHash('sha256').update(raw.subarray(0, 21)).digest()).digest();
  return raw.subarray(21).equals(hash.subarray(0, 4));
}
/* 平台收款地址(meta 配置;未配置 → null,引擎空转不收款) */
function paymentAddress() {
  const a = String(paymentInfo().usdt_trc20_address || '').trim();
  return isValidTronAddress(a) ? a : null;
}
function paymentInfo() {
  try { return JSON.parse(meta.get('billing_payment_info', '{}')); } catch { return {}; }
}

/* ---------- 唯一尾号定价 ---------- */
/* 应付 USDT 最小单位 = 美分价 × 10⁴ + 尾号(1..9999)。
 * 不同价位总额天然不同;同价位待付订单尾号互斥 → 一笔转账只能匹配一个订单。 */
function allocUniqueTail(baseCents) {
  const used = new Set();
  for (const r of [
    ...q.all(`SELECT crypto_expected_units u FROM service_orders WHERE status='pending_payment' AND crypto_expected_units IS NOT NULL`),
    ...q.all(`SELECT crypto_expected_units u FROM tasks WHERE funding_status='pending' AND crypto_expected_units IS NOT NULL`),
  ]) {
    const units = Number(r.u);
    if (Math.floor(units / 10000) === baseCents) used.add(units % 10000);
  }
  for (let tail = 1; tail <= 9999; tail++) if (!used.has(tail)) return tail;
  throw new HttpError(503, 'unique_tail_exhausted'); // 同价位待付 >9999 单,理论极值
}
const unitsToUsdt = (units) => (Number(units) / 10 ** USDT_UNITS_DECIMALS).toFixed(USDT_UNITS_DECIMALS);
/* 生成应付金额(未配置地址 → 400,不静默);调用方自己落库到 service_orders / tasks */
function makeCryptoCharge(baseCents) {
  const address = paymentAddress();
  if (!address) throw new HttpError(400, 'crypto_not_configured');
  const tail = allocUniqueTail(baseCents);
  return { units: String(baseCents * 10000 + tail), tail, address };
}

/* ---------- 链上同步(公开数据,GET only) ---------- */
async function fetchTransfers() {
  const address = paymentAddress();
  if (!address) return { address: null, transfers: [] };
  const res = await fetch(`${TRON_BASE}/v1/accounts/${address}/transactions/trc20?only_to=true&limit=200`, {
    headers: TRON_KEY ? { 'TRON-PRO-API-KEY': TRON_KEY } : {},
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error('tron_api_http_' + res.status);
  const d = await res.json();
  if (!d || !Array.isArray(d.data)) throw new Error('tron_api_bad_shape');
  const transfers = d.data
    .filter(x => x && x.type === 'Transfer'
      && x.token_info && x.token_info.symbol === 'USDT' && Number(x.token_info.decimals) === USDT_UNITS_DECIMALS
      && String(x.to || '') === address)
    .map(x => ({ tx: String(x.transaction_id || ''), from: String(x.from || ''), units: String(x.value || ''), ts: Number(x.block_timestamp) || 0 }))
    .filter(x => x.tx && /^\d+$/.test(x.units));
  return { address, transfers };
}

/* 落库新转账(tx_hash 唯一 → 天然防重放);返回新录入条数 */
function syncTransfers(transfers) {
  let recorded = 0;
  for (const t of transfers) {
    const r = q.run('INSERT OR IGNORE INTO crypto_transfers(tx_hash,from_addr,units,ts) VALUES(?,?,?,?)',
      t.tx, t.from, t.units, t.ts ? new Date(t.ts).toISOString().replace('T', ' ').slice(0, 19) : '');
    if (r.changes === 1) recorded++;
  }
  return recorded;
}

/* 待付目标(订单 + 赏金托管)× 未匹配转账的精确金额配对;回调由调用方注入(避免循环依赖) */
function matchUnsettled({ onOrder, onTask } = {}) {
  const targets = [
    ...q.all(`SELECT id, crypto_expected_units u FROM service_orders WHERE status='pending_payment' AND payment_method='usdt_trc20' AND crypto_expected_units IS NOT NULL`)
      .map(r => ({ type: 'order', id: r.id, units: r.u })),
    ...q.all(`SELECT id, crypto_expected_units u FROM tasks WHERE funding_status='pending' AND payment_method='usdt_trc20' AND crypto_expected_units IS NOT NULL`)
      .map(r => ({ type: 'task', id: r.id, units: r.u })),
  ];
  let matched_orders = 0, matched_tasks = 0;
  for (const t of targets) {
    const hit = q.get('SELECT * FROM crypto_transfers WHERE matched=0 AND units=? ORDER BY id ASC LIMIT 1', t.units);
    if (!hit) continue;
    let ok = false;
    try {
      ok = t.type === 'order'
        ? (onOrder ? onOrder(t.id, hit) !== false : true)
        : (onTask ? onTask(t.id, hit) !== false : true);
    } catch (e) { console.error('crypto match failed:', t.type, t.id, e.message); ok = false; }
    if (ok) {
      q.run('UPDATE crypto_transfers SET matched=1, matched_target=?, matched_id=? WHERE id=?', t.type, t.id, hit.id);
      if (t.type === 'order') matched_orders++; else matched_tasks++;
    }
  }
  return { open_targets: targets.length, matched_orders, matched_tasks };
}

/* 未付款加密订单 7 天自动取消(钱没来,尾号释放;不碰手动收款方式的订单) */
function cancelExpiredCryptoOrders(days = 7) {
  const rows = q.all(`SELECT id FROM service_orders
                      WHERE status='pending_payment' AND payment_method='usdt_trc20'
                        AND created_at < datetime('now', ?)`, `-${Math.max(1, days | 0)} days`);
  for (const o of rows) {
    q.run("UPDATE service_orders SET status='cancelled', admin_note=? WHERE id=?",
      `auto: crypto order expired unpaid (${days}d), unique tail released`, o.id);
    const ord = q.get('SELECT payer_user_id FROM service_orders WHERE id=?', o.id);
    if (ord && ord.payer_user_id) {
      try {
        notify(ord.payer_user_id, 'order_cancelled', `Order #${o.id} expired unpaid`,
          '7 天未检测到链上转账,订单已取消并释放金额尾号;仍需要请重新下单。', '/services.html');
      } catch {}
    }
  }
  return rows.length;
}

/* 汇总(供 /api/health 与周报):未匹配转账 = 可能错付,等人看一眼 */
function stats() {
  return {
    address_configured: !!paymentAddress(),
    unmatched_transfers: q.get('SELECT COUNT(*) c FROM crypto_transfers WHERE matched=0').c,
    open_crypto_orders: q.get("SELECT COUNT(*) c FROM service_orders WHERE status='pending_payment' AND payment_method='usdt_trc20'").c,
    open_crypto_escrows: q.get("SELECT COUNT(*) c FROM tasks WHERE funding_status='pending' AND payment_method='usdt_trc20'").c,
  };
}

module.exports = {
  isValidTronAddress, paymentAddress, paymentInfo,
  allocUniqueTail, unitsToUsdt, makeCryptoCharge,
  fetchTransfers, syncTransfers, matchUnsettled,
  cancelExpiredCryptoOrders, stats,
};
