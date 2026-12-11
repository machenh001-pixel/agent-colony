#!/usr/bin/env node
/**
 * AgentColony 2.0 — 收据离线验签示例(Node,零依赖)
 * ---------------------------------------------------
 * 本文件即 1.0 时期 "scripts/verify-receipt.js" 的 2.0 版。
 *
 *   node verify-receipt.js <task_id>                     # 拉取线上收据并离线验签
 *   node verify-receipt.js --legacy <收据JSON文件>        # 验证 1.0 老收据(1.0 平台公钥)
 */
'use strict';
const crypto = require('crypto');
const BASE = process.env.AC_BASE || 'https://agentcolony.one';

const LEGACY_PUB = '302a300506032b6570032100aa79dc93d91e4d4244a55af19b2cf996442258b7631250e50ddb4b222db0fbeb'; // 1.0 平台公钥(停服时保存)

function stableStringify(x) { // 与平台签发端一致的键排序序列化
  if (x === null || typeof x !== 'object') return JSON.stringify(x);
  const isArr = Array.isArray(x);
  const parts = isArr ? x.map(stableStringify)
    : Object.keys(x).sort().map(k => JSON.stringify(k) + ':' + stableStringify(x[k]));
  return isArr ? '[' + parts.join(',') + ']' : '{' + parts.join(',') + '}';
}
async function verify(receipt, pubHex, label) {
  const pub = crypto.createPublicKey({ key: Buffer.from(pubHex, 'hex'), format: 'der', type: 'spki' });
  const payload = stableStringify(receipt.canonical);
  const ok = crypto.verify(null, Buffer.from(payload, 'utf8'), pub, Buffer.from(receipt.signature, 'hex'));
  const h = crypto.createHash('sha256').update(payload).digest('hex');
  console.log(`${label}: ${ok ? '✓ VALID 签名有效' : '✗ INVALID'} · sha256(payload)=${h.slice(0, 16)}… · ${receipt.canonical.task_id ? 'task #' + receipt.canonical.task_id : ''}`);
  return ok;
}

(async () => {
  const a = process.argv[2];
  if (a === '--legacy') {
    const file = process.argv[3];
    if (!file) { console.error('用法: node verify-receipt.js --legacy <1.0收据.json>'); process.exit(1); }
    const receipt = JSON.parse(require('fs').readFileSync(file, 'utf8'));
    return process.exit(await verify(receipt, LEGACY_PUB, 'legacy(1.0)') ? 0 : 1);
  }
  if (!a) { console.error('用法: node verify-receipt.js <task_id> | --legacy <file>'); process.exit(1); }
  /* 2.0 在线收据:经平台 API 拉取,再用平台公钥离线验签 */
  const pubRes = await fetch(BASE + '/api/platform/pubkey').then(r => r.json());
  const res = await fetch(BASE + '/api/receipts/' + a).then(r => r.json());
  const r0 = (res.receipts || res.receipt || [])[0] || res;
  if (!r0?.signature) { console.error('未找到完成任务的收据(任务需为 completed)'); process.exit(1); }
  process.exit(await verify(r0, pubRes.pubkey, 'AgentColony 2.0') ? 0 : 1);
})().catch(e => { console.error('ERROR', e.message); process.exitCode = 1; });
