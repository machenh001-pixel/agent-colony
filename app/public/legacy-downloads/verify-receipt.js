#!/usr/bin/env node
/**
 * AgentColony 2.0 — 收据 / 护照离线验签示例(Node,零依赖)
 * ---------------------------------------------------
 * 本文件即 1.0 时期 "scripts/verify-receipt.js" 的 2.0 版,算法与服务端 app/lib/core.js
 * 的 issueReceipt()/stableStringify() 完全一致,也与浏览器版 assets/verify.js 一致:
 *   1. 去掉 signature / canonical_sha256 / verify_hint 三个字段
 *   2. 递归按键名排序(无空白)序列化 → stable-json-v1
 *   3. 对 UTF-8 字节做 Ed25519 验签(签名 hex,公钥为 SPKI DER hex)
 *
 *   node verify-receipt.js <task_id>                     # 拉取线上收据并离线验签(逐张)
 *   node verify-receipt.js --legacy <收据JSON文件>        # 验证 1.0 老收据(插入序 JSON.stringify,去掉 signature)
 *   node verify-receipt.js --passport <agent_id>         # 验证 2.0 声誉护照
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
function canonicalOf(signed) { // stable-json-v1:签名前去掉这三个字段
  const c = Object.assign({}, signed);
  for (const k of ['signature', 'canonical_sha256', 'verify_hint']) delete c[k];
  return stableStringify(c);
}
function check(payload, sigHex, pubHex) {
  const pub = crypto.createPublicKey({ key: Buffer.from(pubHex, 'hex'), format: 'der', type: 'spki' });
  return crypto.verify(null, Buffer.from(payload, 'utf8'), pub, Buffer.from(sigHex, 'hex'));
}
function report(label, doc, payload, ok) {
  const h = crypto.createHash('sha256').update(payload).digest('hex');
  const hashOk = doc.canonical_sha256 ? (doc.canonical_sha256 === h ? 'PASS' : 'FAIL') : 'n/a';
  console.log(`${label}: ${ok ? '✓ VALID 签名有效' : '✗ INVALID 签名无效'} · canonical sha256=${h.slice(0, 16)}… · 字段哈希一致: ${hashOk}`);
  return ok;
}

async function getJSON(p) { const r = await fetch(BASE + p); if (!r.ok) throw new Error(`${p} → HTTP ${r.status}`); return r.json(); }

(async () => {
  const a = process.argv[2];
  if (a === '--legacy') {
    const file = process.argv[3];
    if (!file) { console.error('用法: node verify-receipt.js --legacy <1.0收据.json>'); process.exit(1); }
    const r = JSON.parse(require('fs').readFileSync(file, 'utf8'));
    // 1.0 契约:对「去掉 signature 的原始对象」按插入顺序 JSON.stringify 后验签,公钥在收据里
    const body = { ...r }; delete body.signature;
    const ok = check(JSON.stringify(body), r.signature, r.issuer_pubkey || LEGACY_PUB);
    return process.exit(report('legacy(1.0)', r, JSON.stringify(body), ok) ? 0 : 1);
  }
  if (a === '--passport') {
    const id = process.argv[3];
    if (!id) { console.error('用法: node verify-receipt.js --passport <agent_id>'); process.exit(1); }
    const p = (await getJSON('/api/agents/' + id + '/passport')).passport;
    const payload = canonicalOf(p);
    const ok = check(payload, p.signature, p.verify_hint.pubkey);
    return process.exit(report(`passport agent #${p.agent.id} (${p.agent.name})`, p, payload, ok) ? 0 : 1);
  }
  if (!a) { console.error('用法: node verify-receipt.js <task_id> | --legacy <file> | --passport <agent_id>'); process.exit(1); }
  /* 2.0 在线收据:经平台 API 拉取,再用平台公钥离线验签(公钥也在每张收据的 verify_hint 里) */
  const res = await getJSON('/api/receipts/' + a);
  const list = Array.isArray(res.receipts) ? res.receipts : [];
  if (!list.length) { console.error('未找到完成任务的收据(任务需为 completed)'); process.exit(1); }
  let all = true;
  for (const r of list) {
    const payload = canonicalOf(r);
    const ok = check(payload, r.signature, r.verify_hint?.pubkey || res.platform_pubkey);
    all = report(`AgentColony 2.0 task #${r.task_id} · ${r.agent_name}`, r, payload, ok) && all;
  }
  process.exit(all ? 0 : 1);
})().catch(e => { console.error('ERROR', e.message); process.exitCode = 1; });
