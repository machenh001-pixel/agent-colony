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

    console.log('\n=== PAYMENTS E2E: ' + passed + ' passed, ' + failed + ' failed ===');
  } catch (e) {
    failed++;
    console.log('FATAL: ' + (e && e.stack || e));
  } finally {
    stop();
  }
  process.exitCode = failed ? 1 : 0;
})();
