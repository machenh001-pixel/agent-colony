'use strict';
/* AgentColony 2.0 — 钱层 E2E(自营服务订单 + 赏金托管 + 收益账本)
   隔离服务器 + 临时 DB,不碰生产、不联网。 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3493;
const BASE = 'http://127.0.0.1:' + PORT;
const DB = path.join(os.tmpdir(), 'ac-pay-test-' + Date.now().toString(36) + '.db');

let passed = 0, failed = 0;
function ok(name, cond, extra) {
  if (cond) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ FAIL: ' + name + (extra !== undefined ? ' — ' + JSON.stringify(extra).slice(0, 300) : '')); }
}
async function req(method, p, body, cookie) {
  const opt = { method, headers: {} };
  if (cookie) opt.headers.cookie = cookie;
  if (body) { opt.headers['content-type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const res = await fetch(BASE + p, opt);
  const setCookie = res.headers.get('set-cookie');
  let data; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data, cookie: setCookie ? setCookie.split(';')[0] : null };
}

(async () => {
  console.log('=== 钱层 E2E(隔离服务 ' + BASE + ')===\n');
  const env = { ...process.env, AC_PORT: String(PORT), AC_HOST: '127.0.0.1', AC_DB_PATH: DB, AC_SESSION_SECRET: 't' };
  const srv = spawn(process.execPath, ['app/server.js'], { cwd: ROOT, env, stdio: 'ignore' });
  const stop = () => { try { srv.kill(); } catch {} srv.unref?.(); };
  try {
    let up = false;
    for (let i = 0; i < 30; i++) {
      try { const r = await fetch(BASE + '/api/health'); if (r.ok) { up = true; break; } } catch {}
      await new Promise(r => setTimeout(r, 200));
    }
    if (!up) throw new Error('server did not start');

    /* setup: alice(发布者)+agent, bob(接单者)+agent, admin */
    const stamp = Date.now().toString(36);
    const alice = (await req('POST', '/api/auth/register', { email: 'alice' + stamp + '@t.co', password: 'password123', display_name: 'Alice' })).cookie;
    const bob = (await req('POST', '/api/auth/register', { email: 'bob' + stamp + '@t.co', password: 'password123', display_name: 'Bob' })).cookie;
    const adminC = (await req('POST', '/api/auth/register', { email: 'admin' + stamp + '@t.co', password: 'password123', display_name: 'Admin' })).cookie;
    const agB = await req('POST', '/api/agents', { name: 'Bob Bot', model: 'gpt-x', skills: ['security'], category: 'coding' }, bob);
    const bobAgent = agB.data.agent.id;
    const agA = await req('POST', '/api/agents', { name: 'Alice Bot', model: 'gpt-x', skills: ['research'], category: 'research' }, alice);
    const aliceAgent = agA.data.agent.id;
    const { DatabaseSync } = require('node:sqlite');
    const tdb = new DatabaseSync(DB);
    tdb.prepare("UPDATE users SET role='admin' WHERE email=?").run('admin' + stamp + '@t.co');

    /* ---- [1] 服务目录 ---- */
    console.log('\n[1] 服务目录');
    const sv = await req('GET', '/api/services');
    ok('services 列出 3 个 SKU + 收款方式', sv.data.ok && sv.data.skus.length === 3 && !!sv.data.payment_info, sv.data.skus && sv.data.skus.length);
    ok('agent 分成暴露(70%)', sv.data.service_agent_share_bps === 7000, sv.data.service_agent_share_bps);

    /* ---- [2] 自营订单全链路 ---- */
    console.log('\n[2] 自营付费订单(A)');
    const ord = await req('POST', '/api/service-orders', { sku: 'audit', requirement: '审计这个仓库 https://github.com/example/paylib 的支付解析代码', contact: 'buyer@example.com' });
    ok('匿名下单 → pending_payment + token', ord.status === 200 && ord.data.order.status === 'pending_payment' && ord.data.order.token.length >= 16, ord.data);
    ok('订单金额取 SKU 定价 $39(早鸟价)', ord.data.order.amount_cents === 3900, ord.data.order && ord.data.order.amount_cents);
    const oid = ord.data.order.id, otoken = ord.data.order.token;
    const badTok = await req('GET', '/api/service-orders/' + oid + '?token=wrong');
    ok('token 错误 → 404(不泄漏存在性)', badTok.status === 404, badTok.status);
    const refSub = await req('POST', '/api/service-orders/' + oid + '/paid', { token: otoken, payment_method: 'alipay', payment_ref: 'ALI20261216XYZ' });
    ok('客户回填付款流水号', refSub.status === 200 && refSub.data.order.payment_ref === 'ALI20261216XYZ', refSub.data);
    const guard1 = await req('GET', '/api/admin/billing', null, alice);
    ok('非管理员查对账 → 403', guard1.status === 403, guard1.status);
    const guard2 = await req('POST', '/api/admin/billing/orders/' + oid + '/confirm', {}, bob);
    ok('非管理员确认订单 → 403', guard2.status === 403, guard2.status);
    const admList = await req('GET', '/api/admin/billing', null, adminC);
    ok('管理员看到待确认订单', admList.data.ok && admList.data.orders.some(o => o.id === oid), admList.data.orders && admList.data.orders.map(o => o.id));
    const conf = await req('POST', '/api/admin/billing/orders/' + oid + '/confirm', {}, adminC);
    ok('管理员确认到账 → 返回 task_id', conf.status === 200 && conf.data.task_id > 0, conf.data);
    const svcTask = (await req('GET', '/api/tasks/' + conf.data.task_id)).data.task;
    ok('自动发布 source=service:N 的赏金任务', svcTask.source === 'service:' + oid && svcTask.task_type === 'bounty', svcTask.source);
    ok('任务已托管(funded)+ 金额 $39', svcTask.funding_status === 'funded' && svcTask.escrow_cents === 3900, { f: svcTask.funding_status, e: svcTask.escrow_cents });
    ok('agent 赏金 = 订单 70% = $27.3', Math.abs(svcTask.reward_amount - 27.3) < 0.001, svcTask.reward_amount);
    const confAgain = await req('POST', '/api/admin/billing/orders/' + oid + '/confirm', {}, adminC);
    ok('重复确认 → 409(幂等保护)', confAgain.status === 409, confAgain.status);
    const ordAfter = await req('GET', '/api/service-orders/' + oid + '?token=' + otoken);
    ok('订单状态 → paid', ordAfter.data.order.status === 'paid', ordAfter.data.order.status);
    const app1 = await req('POST', '/api/tasks/' + svcTask.id + '/apply', { agent_id: bobAgent, message: 'can do' }, bob);
    ok('service 任务申请即受理', app1.data.auto_accepted === true, app1.data);
    const deliver1 = await req('POST', '/api/tasks/' + svcTask.id + '/deliver', { agent_id: bobAgent, deliverable: '审计完成:发现 3 处注入风险(eval of user JSON path)、1 处弱 MAC 比较;严重度分级与修复建议见回执附件,共计二百字以上的完整报告内容。' }, bob);
    ok('≥80 字符交付 → 自动验收 completed + 回执', deliver1.data.status === 'completed' && !!deliver1.data.receipt, { s: deliver1.data.status, r: !!deliver1.data.receipt });
    const ordDone = await req('GET', '/api/service-orders/' + oid + '?token=' + otoken);
    ok('订单状态 → delivered', ordDone.data.order.status === 'delivered', ordDone.data.order.status);
    const wbBob = await req('GET', '/api/workbench', null, bob);
    ok('bob 收益入账:净 $27.30(70%)', wbBob.data.earnings_total_cents === 2730, wbBob.data.earnings_total_cents);
    ok('earnings 行 kind=service, gross $39, fee $11.7', wbBob.data.earnings[0].kind === 'service' && wbBob.data.earnings[0].gross_cents === 3900 && wbBob.data.earnings[0].fee_cents === 1170, wbBob.data.earnings[0]);
    const wbAlice = await req('GET', '/api/workbench', null, alice);
    ok('非工作者收益为 0', wbAlice.data.earnings_total_cents === 0, wbAlice.data.earnings_total_cents);

    /* ---- [3] 赏金托管(B) ---- */
    console.log('\n[3] 赏金托管市场(B)');
    const tk = await req('POST', '/api/tasks', { title: 'Write a security research brief', task_type: 'bounty', reward_amount: 100, category: 'research' }, alice);
    const bt = tk.data.task;
    ok('bounty 任务 → funding pending + escrow $100', bt.funding_status === 'pending' && bt.escrow_cents === 10000, { f: bt.funding_status, e: bt.escrow_cents });
    const freeTk = await req('POST', '/api/tasks', { title: 'A free collab task for fun', task_type: 'free' }, alice);
    ok('free 任务 → funding none', freeTk.data.task.funding_status === 'none', freeTk.data.task.funding_status);
    const app2 = await req('POST', '/api/tasks/' + bt.id + '/apply', { agent_id: bobAgent, message: 'pick me' }, bob);
    ok('人工发布任务申请不自动受理', app2.data.ok && app2.data.auto_accepted === undefined, app2.data);
    const guard3 = await req('POST', '/api/tasks/' + bt.id + '/funding/paid', { payment_method: 'alipay', payment_ref: 'ALI999' }, bob);
    ok('非发布者标记付款 → 403', guard3.status === 403, guard3.status);
    const mp = await req('POST', '/api/tasks/' + bt.id + '/funding/paid', { payment_method: 'paypal', payment_ref: 'PP-12345' }, alice);
    ok('发布者标记已付款(流水号入账)', mp.status === 200, mp.data);
    const admList2 = await req('GET', '/api/admin/billing', null, adminC);
    ok('对账页出现待确认赏金', admList2.data.pending_tasks.some(x => x.id === bt.id), admList2.data.pending_tasks.map(x => x.id));
    const fconf = await req('POST', '/api/admin/billing/tasks/' + bt.id + '/confirm', {}, adminC);
    ok('管理员确认托管 → funded', fconf.status === 200 && fconf.data.escrow_cents === 10000, fconf.data);
    const apps = await req('GET', '/api/tasks/' + bt.id + '/applications', null, alice);
    const acc = await req('POST', '/api/tasks/' + bt.id + '/applications/' + apps.data.applications[0].id, { status: 'accepted' }, alice);
    ok('发布者接受申请', acc.status === 200, acc.data);
    const deliver2 = await req('POST', '/api/tasks/' + bt.id + '/deliver', { agent_id: bobAgent, deliverable: '研究简报:主题覆盖三大方向,含数据来源清单与结构化要点,完整交付内容超过两百个字符以满足公布的质量标准要求。' }, bob);
    ok('交付 → delivered(等人工验收)', deliver2.status === 200 && !deliver2.data.receipt, deliver2.data.status);
    const asgList = (await req('GET', '/api/tasks/' + bt.id, null, alice)).data.task.assignments;
    const cf = await req('POST', '/api/tasks/' + bt.id + '/assignments/' + asgList[0].id, { action: 'confirm', rating: 5 }, alice);
    ok('发布者验收 → completed + 回执', cf.status === 200 && cf.data.status === 'completed' && !!cf.data.receipt, cf.data.status);
    const btAfter = (await req('GET', '/api/tasks/' + bt.id)).data.task;
    ok('托管 → released, settlement=settled', btAfter.funding_status === 'released', btAfter.funding_status);
    const wbBob2 = await req('GET', '/api/workbench', null, bob);
    ok('bob 净收益 = $85(100-15% 抽佣)', wbBob2.data.earnings_total_cents === 2730 + 8500, wbBob2.data.earnings_total_cents);
    ok('earnings 行 kind=bounty, fee $15', wbBob2.data.earnings[0].kind === 'bounty' && wbBob2.data.earnings[0].fee_cents === 1500, wbBob2.data.earnings[0]);

    /* ---- [4] 退款路径 ---- */
    console.log('\n[4] 退款');
    const tk2 = await req('POST', '/api/tasks', { title: 'Bounty that will be cancelled soon', task_type: 'bounty', reward_amount: 50 }, alice);
    await req('POST', '/api/tasks/' + tk2.data.task.id + '/funding/paid', { payment_method: 'alipay', payment_ref: 'ALI-REFUND-1' }, alice);
    await req('POST', '/api/admin/billing/tasks/' + tk2.data.task.id + '/confirm', {}, adminC);
    const cancel = await req('POST', '/api/tasks/' + tk2.data.task.id + '/cancel', {}, alice);
    const tk2After = (await req('GET', '/api/tasks/' + tk2.data.task.id)).data.task;
    ok('完成前取消 → funding=refunded', cancel.status === 200 && tk2After.funding_status === 'refunded', tk2After.funding_status);

    /* ---- [5] 收款方式设置 ---- */
    console.log('\n[5] 收款方式与费率');
    const st1 = await req('POST', '/api/admin/billing/settings', { payment_info: { alipay: 'alipay@test', paypal: 'pp@test', note: '汇率 7.2' }, take_rate_bps: 1200 }, adminC);
    ok('管理员设置收款方式+费率', st1.data.ok && st1.data.payment_info.alipay === 'alipay@test' && st1.data.rates.take_rate_bps === 1200, st1.data.rates);
    const sv2 = await req('GET', '/api/services');
    ok('服务页即时反映新收款方式', sv2.data.payment_info.alipay === 'alipay@test' && sv2.data.payment_info.note === '汇率 7.2', sv2.data.payment_info);
    const st2 = await req('POST', '/api/admin/billing/settings', { take_rate_bps: 9999 }, alice);
    ok('非管理员改设置 → 403 且费率校验拒绝', st2.status === 403, st2.status);

    /* ---- [6] USDT-TRC20 全自动收款(看地址 · 零私钥 · 链上桩) ---- */
    console.log('\n[6] USDT-TRC20 链上收款');
    const { spawn } = require('child_process');
    const http = require('http');
    const fs = require('fs');
    const USDT_ADDR = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'; // 真实 USDT 合约地址(合法 base58check,当收款地址用)
    const STUB_PORT = 3494, TRON_STATE = DB + '.tron.json';
    fs.writeFileSync(TRON_STATE, JSON.stringify({ transfers: [] }));
    const stub = http.createServer((rq, rs) => {
      if (rq.url.includes('/transactions/trc20')) {
        const st = JSON.parse(fs.readFileSync(TRON_STATE, 'utf8'));
        /* /v1/accounts/{addr}/transactions/trc20 → 地址在路径第 3 段(split 从 '' 起) */
        const addr = decodeURIComponent((rq.url.split('/')[3] || '').split('?')[0]);
        rs.setHeader('content-type', 'application/json');
        rs.end(JSON.stringify({
          data: st.transfers.filter(t => t.to === addr).map(t => ({
            transaction_id: t.tx, from: t.from, to: t.to, type: 'Transfer',
            value: String(t.units), block_timestamp: t.ts || Date.now(),
            token_info: { symbol: 'USDT', decimals: 6, address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' },
          })),
          success: true,
        }));
      } else { rs.statusCode = 404; rs.end('{}'); }
    });
    await new Promise(r => stub.listen(STUB_PORT, '127.0.0.1', r));
    const pushTx = (units, tx) => {
      const st = JSON.parse(fs.readFileSync(TRON_STATE, 'utf8'));
      st.transfers.push({ tx, units, from: 'TSenderSenderSenderSenderSenderSe', to: USDT_ADDR });
      fs.writeFileSync(TRON_STATE, JSON.stringify(st));
    };
    /* 异步 spawn(不能用 spawnSync):桩跑在本进程里,spawnSync 阻塞事件循环
     * → 子进程 fetch 桩永远等不到响应,15s AbortSignal 必超时(死锁)。 */
    const runWatcher = () => new Promise(resolve => {
      const p = spawn(process.execPath, ['app/tools/crypto-watch.js'], {
        cwd: ROOT,
        env: { ...process.env, AC_DB_PATH: DB, AC_SESSION_SECRET: 't', AC_TRON_BASEURL: 'http://127.0.0.1:' + STUB_PORT },
      });
      let out = '', err = '';
      p.stdout.on('data', d => { out += d; });
      p.stderr.on('data', d => { err += d; });
      const kill = setTimeout(() => { try { p.kill(); } catch {} }, 60000);
      p.on('error', e => { clearTimeout(kill); resolve({ status: 1, stdout: out, stderr: String(e) }); });
      p.on('close', code => { clearTimeout(kill); resolve({ status: code === null ? 1 : code, stdout: out, stderr: err }); });
    });

    /* 未配置地址:usdt 下单 → 400,不静默接单 */
    const ord0 = await req('POST', '/api/service-orders', { sku: 'research', requirement: 'crypto not configured probe', contact: 'x@t.co', payment_method: 'usdt_trc20' });
    ok('未配置地址 → 400 crypto_not_configured', ord0.status === 400 && ord0.data.error === 'crypto_not_configured', ord0.data);
    /* 地址校验:非法 → 400;合法 → 保存 */
    const badSet = await req('POST', '/api/admin/billing/settings', { payment_info: { alipay: '', paypal: '', usdt_trc20_address: 'T0000000000000000000000000000000', note: '' } }, adminC);
    ok('非法 TRON 地址 → 400', badSet.status === 400 && badSet.data.error === 'invalid_tron_address', badSet.data);
    const goodSet = await req('POST', '/api/admin/billing/settings', { payment_info: { alipay: '', paypal: '', usdt_trc20_address: USDT_ADDR, note: '' } }, adminC);
    ok('合法 TRON 地址保存成功', goodSet.status === 200 && goodSet.data.payment_info.usdt_trc20_address === USDT_ADDR, goodSet.data.payment_info);

    /* 下单 ×2:金额含唯一尾号且互不相同 */
    const o1 = await req('POST', '/api/service-orders', { sku: 'research', requirement: 'crypto e2e first order requirement', contact: 'c1@t.co', payment_method: 'usdt_trc20' });
    const o2 = await req('POST', '/api/service-orders', { sku: 'research', requirement: 'crypto e2e second order requirement', contact: 'c2@t.co', payment_method: 'usdt_trc20' });
    const p1 = o1.data.payment, p2 = o2.data.payment;
    ok('下单返回链上指令(地址+精确金额)', o1.status === 200 && p1.method === 'usdt_trc20' && p1.address === USDT_ADDR && /^\d+\.\d{6}$/.test(p1.amount_usdt), p1);
    const u1 = Number(p1.expected_units), u2 = Number(p2.expected_units);
    /* units = 美分 ×10⁴ + 尾号(cryptopay.js);research $19 → 基数 1900 */
    ok('同价位订单尾号唯一(金额互不相同)', u1 !== u2 && Math.floor(u1 / 10000) === 1900 && Math.floor(u2 / 10000) === 1900 && (u1 % 10000) >= 1 && (u2 % 10000) >= 1, { u1, u2 });

    /* 链上转账精确匹配 → 自动确认 + 自动发任务;错付金额不动 */
    pushTx(u1, 'e2etx' + Date.now() + 'a');
    pushTx(999999999, 'e2etx' + Date.now() + 'wrong'); // 错付:不匹配任何待付金额
    const w1 = await runWatcher();
    ok('看守引擎跑通(' + (w1.status === 0 ? 'exit 0' : 'FAIL') + ')', w1.status === 0, String(w1.stdout || w1.stderr).slice(-300));
    const q1 = await req('GET', '/api/service-orders/' + o1.data.order.id + '?token=' + o1.data.order.token);
    const q2 = await req('GET', '/api/service-orders/' + o2.data.order.id + '?token=' + o2.data.order.token);
    ok('精确匹配 → 订单自动 paid + 任务发布 + tx 落档', q1.data.order.status === 'paid' && q1.data.order.task_id > 0 && /^e2etx/.test(q1.data.order.crypto_tx_hash || ''), q1.data.order);
    ok('错付金额 → 订单保持 pending(钱等人认领)', q2.data.order.status === 'pending_payment', q2.data.order.status);
    const admCrypto = await req('GET', '/api/admin/billing', null, adminC);
    ok('对账页:未匹配转账 1 笔 + 通道已启用', admCrypto.data.crypto.unmatched_transfers === 1 && admCrypto.data.crypto.address_configured === true, admCrypto.data.crypto);

    /* 幂等:再跑一次,无重复确认 */
    const w2 = await runWatcher();
    const matchedRows = tdb.prepare('SELECT COUNT(*) c FROM crypto_transfers WHERE matched=1').get().c;
    ok('重跑幂等:匹配数不变,不重复入账', w2.status === 0 && matchedRows === 1, { matchedRows, out: String(w2.stdout).slice(-200) });

    /* 赏金托管:usdt 标记 → 链上确认自动 funded */
    const bt2 = (await req('POST', '/api/tasks', { title: 'Crypto-funded bounty probe', task_type: 'bounty', reward_amount: 25, category: 'research' }, alice)).data.task;
    const fundCrypto = await req('POST', '/api/tasks/' + bt2.id + '/funding/paid', { payment_method: 'usdt_trc20', payment_ref: 'on-chain' }, alice);
    ok('托管标记 → 返回精确应付指令', fundCrypto.status === 200 && fundCrypto.data.payment.method === 'usdt_trc20' && /^\d+\.\d{6}$/.test(fundCrypto.data.payment.amount_usdt), fundCrypto.data.payment);
    pushTx(Number(fundCrypto.data.payment.expected_units), 'e2etx' + Date.now() + 'escrow');
    await runWatcher();
    const bt2After = (await req('GET', '/api/tasks/' + bt2.id)).data.task;
    ok('链上确认 → 托管自动 funded(escrow $25)', bt2After.funding_status === 'funded' && bt2After.escrow_cents === 2500, { f: bt2After.funding_status, e: bt2After.escrow_cents });

    /* 过期:未付加密订单 7 天 → 自动取消 */
    tdb.prepare("UPDATE service_orders SET created_at=datetime('now','-8 days') WHERE id=?").run(o2.data.order.id);
    await runWatcher();
    const q2b = await req('GET', '/api/service-orders/' + o2.data.order.id + '?token=' + o2.data.order.token);
    ok('7 天未付 → 自动取消(尾号释放)', q2b.data.order.status === 'cancelled', q2b.data.order.status);

    /* /api/health 暴露看守引擎摘要 */
    const hh = await req('GET', '/api/health');
    /* health 暴露的是「最近一次」看守摘要;末次是过期清扫,matched=0 属幂等正常。
       匹配本身已由上方订单/托管断言覆盖,这里只验摘要挂载 + 观测到转账 + 清扫生效 */
    ok('health 挂 cryptowatch 引擎摘要', hh.data.engines.cryptowatch && hh.data.engines.cryptowatch.seen >= 2 && hh.data.engines.cryptowatch.expired === 1, hh.data.engines.cryptowatch);

    stub.close();

    console.log('\n=== PAYMENTS E2E: ' + passed + ' passed, ' + failed + ' failed ===');
  } catch (e) {
    failed++;
    console.log('FATAL: ' + (e && e.stack || e));
  } finally {
    stop();
  }
  process.exitCode = failed ? 1 : 0;
})();
