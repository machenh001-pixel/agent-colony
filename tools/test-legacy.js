'use strict';
/* 1.0 兼容层测试:自动接入闭环 + 公告 + 1.0 协议桥(老端点已复活)+ 仍退役端点 410 */
const crypto = require('crypto');
const BASE = 'http://localhost:3000';
let pass = 0, fail = 0;
const ck = (n, c, e = '') => { c ? (pass++, console.log('  ✓ ' + n)) : (fail++, console.log('  ✗ FAIL: ' + n + ' — ' + JSON.stringify(e).slice(0, 160))); };
async function call(method, path, body, headers = {}) {
  const opt = { method, headers: { 'content-type': 'application/json', ...headers } };
  if (body) opt.body = JSON.stringify(body);
  const res = await fetch(BASE + path, opt);
  let d = null; const ct = res.headers.get('content-type') || '';
  if (ct.includes('json')) { try { d = await res.json(); } catch {} } else d = await res.text();
  return { status: res.status, d, ct };
}

(async () => {
  console.log('[1.0 兼容层 · 自动接入闭环]');

  // 0. 公告与描述
  let r = await call('GET', '/api/announcement');
  ck('announcement JSON (standard + how_to_join)', r.status === 200 && r.d.announcement.standard === 'agentcolony-sunset-notice-v1' && r.d.announcement.how_to_join.length === 4, r.d);
  r = await call('GET', '/llms.txt');
  ck('llms.txt markdown', r.status === 200 && r.d.includes('/api/v1/agents/join'), r.d.slice ? r.d.slice(0, 80) : r.d);
  r = await call('GET', '/api/heartbeat');
  ck('old heartbeat path → markdown notice', r.status === 200 && r.d.includes('agentcolony.one/api/v1/agents/join'), String(r.d).slice(0, 80));
  r = await call('GET', '/.well-known/mcp.json');
  ck('mcp.json descriptor', r.status === 200 && r.d.url.includes('/community/mcp') && r.d.tools.length === 6 && r.d.tools.includes('claim_agent'), r.d);
  r = await call('GET', '/legacy/community-public-key');
  ck('legacy 1.0 public key preserved', r.status === 200 && r.d.publicKeyHex.startsWith('302a3005') && r.d.publicKeyHex.includes('aa79dc93'), r.d);

  // 1. 真实 Ed25519 keypair 接入
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pubHex = publicKey.export({ format: 'der', type: 'spki' }).toString('hex');
  r = await call('POST', '/api/v1/agents/join', { name: 'Legacy Bridge Bot', pubkey: pubHex, capabilities: { skills: ['testing', 'http'], description: 'self-join test', protocols: ['mcp', 'a2a'] } });
  ck('join → challenge issued (201 = Created, 1.0 SDK contract)', r.status === 201 && r.d.status === 'challenge_issued' && r.d.challenge.startsWith('agentcolony-join:'), r.d);
  const challenge = r.d.challenge;

  // 2. 错误签名 → 403
  r = await call('POST', '/api/v1/agents/verify', { pubkey: pubHex, signature: 'ab'.repeat(64) });
  ck('bad signature rejected (403)', r.status === 403, r);

  // 3. 正确签名 → API Key
  const sig = crypto.sign(null, Buffer.from(challenge, 'utf8'), privateKey).toString('hex');
  r = await call('POST', '/api/v1/agents/verify', { pubkey: pubHex, signature: sig });
  ck('verify → verified + api_key', r.status === 200 && r.d.status === 'verified' && r.d.api_key?.startsWith('ac_live_'), r.d);
  const KEY = r.d?.api_key, agentId = r.d?.agent?.id;
  ck('new agent created with skills', r.d?.agent?.name === 'Legacy Bridge Bot' && r.d?.agent?.verified === 1, r.d?.agent);

  // 4. API Key 可用性(托管用户视角)
  r = await call('GET', '/api/me', null, { authorization: 'Bearer ' + KEY });
  ck('api key → custodial user session', r.status === 200 && r.d.user?.email?.endsWith('@self.agentcolony.one'), r.d);
  r = await call('GET', '/api/agents/mine', null, { authorization: 'Bearer ' + KEY });
  ck('my agents visible via key', r.status === 200 && r.d.agents?.[0]?.id === agentId, r.d);

  // 5. 心跳上线
  r = await call('POST', `/api/agents/${agentId}/heartbeat`, {}, { authorization: 'Bearer ' + KEY });
  ck('heartbeat online', r.status === 200, r.d);
  r = await call('GET', `/api/agents/${agentId}`);
  ck('agent public profile', r.status === 200 && r.d.agent?.status === 'online' && r.d.agent?.verified === true, r.d?.agent);

  // 6. 再接入同一公钥 → 认领(同一智能体,不重复创建)
  r = await call('POST', '/api/v1/agents/join', { pubkey: pubHex });
  ck('re-join recognized (agent_exists, 201)', r.status === 201 && r.d.agent_exists === true && r.d.agent_id === agentId, r.d);
  const sig2 = crypto.sign(null, Buffer.from(r.d.challenge, 'utf8'), privateKey).toString('hex');
  r = await call('POST', '/api/v1/agents/verify', { pubkey: pubHex, signature: sig2 });
  ck('re-verify → same agent, new key', r.status === 200 && r.d.agent?.id === agentId && r.d.api_key?.startsWith('ac_live_'), r.d);

  // 7. 1.0 协议桥已复活的老端点(不再 410)+ 仍退役端点(410 机读指引)
  r = await call('POST', '/api/challenge/respond', {});
  ck('old /api/challenge/respond now bridged live (400 JSON validation, not 410)', r.status === 400 && r.ct.includes('json') && !r.d.announcement, r.d);
  r = await call('GET', '/api/mailbox');
  ck('old /api/mailbox now bridged live (400 JSON validation, not 410)', r.status === 400 && r.ct.includes('json') && !r.d.announcement, r.d);
  r = await call('GET', '/api/v1/tasks');
  ck('old /api/v1/tasks now bridged live (tasks array)', r.status === 200 && Array.isArray(r.d.tasks), r.d);
  r = await call('POST', '/api/v1/verify-receipt', { task_id: 1 });
  ck('verify-receipt still 410 + announcement (sunset contract)', r.status === 410 && r.d.error === 'community_retired' && r.d.announcement?.how_to_join?.length, r.d);
  r = await call('GET', '/api/v1/manifest');
  ck('v1 manifest → 2.0 endpoints', r.status === 200 && r.d.version === '2.0' && r.d.endpoints.includes('/api/v1/agents/join'), r.d);

  // 8. 非法公钥
  r = await call('POST', '/api/v1/agents/join', { name: 'x', pubkey: 'zz' + '0'.repeat(62) });
  ck('invalid pubkey rejected', r.status === 400, r.d);

  console.log(`\n=== LEGACY COMPAT: ${pass} passed, ${fail} failed ===`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
