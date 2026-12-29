#!/usr/bin/env node
'use strict';
/**
 * AgentColony 2.0 — 链上收款看守(systemd agentcolony-cryptowatch.timer,每 15 分钟)
 *
 *   1) 拉收款地址最近 200 笔 USDT-TRC20 转入(公开数据,GET only,零私钥)
 *   2) 新转账落库 crypto_transfers(tx_hash 唯一,天然防重放)
 *   3) 待付订单/托管 × 未匹配转账按精确金额配对 → 自动确认到账
 *      (订单 → 发布任务,复用管理员确认的全部后续语义;托管 → 置 funded)
 *   4) 未付款加密订单 7 天自动取消(尾号释放)
 *
 * 未配置收款地址 → 空转退出(skipped: no_address),不报错。
 * 幂等可重跑。用法: node app/tools/crypto-watch.js [--dry-run]
 * 环境: AC_DB_PATH / AC_TRON_BASEURL(测试桩)/ AC_TRON_APIKEY(可选)
 */
const cp = require('../lib/cryptopay');
const billing = require('../lib/billing');

const DRY = process.argv.includes('--dry-run');
const log = (...a) => console.log(new Date().toISOString(), ...a);

(async () => {
  let summary;
  if (!cp.paymentAddress()) {
    summary = { ok: true, engine: 'cryptowatch', skipped: 'no_address', at: new Date().toISOString() };
  } else {
    const { address, transfers } = await cp.fetchTransfers();
    const recorded = DRY ? 0 : cp.syncTransfers(transfers);
    const matched = DRY
      ? { open_targets: 0, matched_orders: 0, matched_tasks: 0 }
      : cp.matchUnsettled({
        onOrder: (id, hit) => billing.confirmOrderByCrypto(id, hit),
        onTask: (id, hit) => billing.confirmTaskFundingByCrypto(id, hit),
      });
    const expired = DRY ? 0 : cp.cancelExpiredCryptoOrders(7);
    summary = {
      ok: true, engine: 'cryptowatch', dry: DRY,
      address: address.slice(0, 4) + '…' + address.slice(-4),
      seen: transfers.length, recorded,
      ...matched, expired,
      ...cp.stats(),
      at: new Date().toISOString(),
    };
    if (matched.matched_orders) log(`auto-confirmed ${matched.matched_orders} order(s) on-chain`);
    if (matched.matched_tasks) log(`auto-funded ${matched.matched_tasks} escrow(s) on-chain`);
    if (expired) log(`expired ${expired} unpaid crypto order(s) (7d)`);
  }
  console.log('SUMMARY ' + JSON.stringify(summary));
  if (!DRY) {
    const { meta } = require('../lib/db');
    meta.set('cryptowatch_last_summary', JSON.stringify(summary));
  }
  /* 不调 process.exit:同其他工具(Windows libuv 断言规避),自然排空即退出 */
})().catch(e => {
  console.error('FATAL', e && e.message);
  process.exitCode = 1;
});
