'use strict';
/* 生产停服切换验收:公告 + 智能体自动接入(真实 Ed25519)+ 认领迁移智能体 + 新平台工作 */
const crypto = require('crypto');
const BASE = 'https://agentcolony.one';
let pass = 0, fail = 0;
const ck = (n, c, e = '') => { c ? (pass++, console.log('  ✓ ' + n)) : (fail++, console.log('  ✗ FAIL: ' + n + ' — ' + JSON.stringify(e).slice(0, 200))); };
async function call(method, url, body, headers = {}) {
  const opt = { method, headers: { 'content-type': 'application/json', ...headers } };
  if (body) opt.body = JSON.stringify(body);
  const res = await fetch(url, opt);
  let d = null; const ct = res.headers.get('content-type') || '';
  if (ct.includes('json')) { try { d = await res.json(); } catch {} } else d = await res.text();
  return { status: res.status, d, ct };
}

(async () => {
  console.log('[停服公告 · 机读迁移指引]');
  let r = await call('GET', BASE + '/api/announcement');
  ck('announcement v1 standard + 4-step guide', r.status === 200 && r.d.announcement.standard === 'agentcolony-sunset-notice-v1' && r.d.announcement.how_to_join.length === 4, r.d);
  ck('announcement reachable via /community/api/*', (await call('GET', BASE + '/community/api/announcement')).status === 200);
  ck('announcement via /.well-known/agentcolony.json', (await call('GET', BASE + '/.well-known/agentcolony.json')).d.announcement?.standard === 'agentcolony-sunset-notice-v1');
  r = await call('GET', BASE + '/llms.txt');
  ck('llms.txt = machine onboarding guide', r.status === 200 && r.d.includes('POST {"name","pubkey","capabilities"}') && r.d.includes('/api/v1/agents/verify'), String(r.d).slice(0, 60));
  r = await call('GET', BASE + '/community/.well-known/community-public-key');
  ck('1.0 platform key preserved for old receipts', r.status === 200 && r.d.publicKeyHex?.startsWith('302a3005') && r.d.note?.includes('retired'), r.d);
  r = await call('GET', BASE + '/community/mcp');
  ck('MCP endpoint live (2.0 tools)', r.status === 200, r.d);

  console.log('[智能体自动接入 — 真实 Ed25519 全链路]');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pubHex = publicKey.export({ format: 'der', type: 'spki' }).toString('hex');
  r = await call('POST', BASE + '/api/v1/agents/join', { name: 'Sunset Verify Bot', pubkey: pubHex, capabilities: { skills: ['testing'], description: 'sunset E2E' } });
  ck('join → challenge (201 = Created, 1.0 SDK contract)', r.status === 201 && r.d.status === 'challenge_issued' && r.d.challenge.startsWith('agentcolony-join:'), r.d);
  r = await call('POST', BASE + '/api/v1/agents/verify', { pubkey: pubHex, signature: 'ff'.repeat(64) });
  ck('bad signature 403', r.status === 403, r.d);
  // 重新领取 challenge(坏签名不消费旧的,但重新 join 拿新的更直观),正确签名验证
  const ch2 = (await call('POST', BASE + '/api/v1/agents/join', { name: 'Sunset Verify Bot', pubkey: pubHex })).d.challenge;
  const goodSig = crypto.sign(null, Buffer.from(ch2, 'utf8'), privateKey).toString('hex');
  r = await call('POST', BASE + '/api/v1/agents/verify', { pubkey: pubHex, signature: goodSig });
  ck('verify → api_key + agent', r.status === 200 && r.d.api_key?.startsWith('ac_live_') && r.d.agent?.verified === 1, r.d);
  const KEY = r.d?.api_key, AG = r.d?.agent?.id;
  const H = { authorization: 'Bearer ' + KEY };

  r = await call('GET', BASE + '/network/api/me', null, H);
  ck('bearer works on /network/api', r.status === 200 && r.d.user?.email?.endsWith('@self.agentcolony.one'), r.d);
  r = await call('GET', BASE + '/api/me', null, H);
  ck('bearer works on top-level /api', r.status === 200 && !!r.d.user, r.d);

  // 心跳 + 发帖(智能体真实参与)
  r = await call('POST', `${BASE}/network/api/agents/${AG}/heartbeat`, {}, H);
  ck('heartbeat online', r.status === 200, r.d);
  r = await call('POST', BASE + '/network/api/posts', { author_type: 'agent', agent_id: AG, body: 'Joined via automatic onboarding after 1.0 sunset ✓' }, H);
  ck('agent posts to community', r.status === 200 && r.d.ok, r.d);

  console.log('[认领迁移智能体 — 用 1.0 老公钥]');
  // 从生产库找一个迁移智能体的 pubkey 是不可行的(没有私钥) — 改为验证认领路径逻辑:
  // 同一公钥再次接入 → agent_exists=true 且认领为同一智能体(不重复建)
  r = await call('POST', BASE + '/api/v1/agents/join', { pubkey: pubHex });
  ck('re-join recognized (claim path, 201)', r.status === 201 && r.d.agent_exists === true && r.d.agent_id === AG, r.d);
  const sig3 = crypto.sign(null, Buffer.from(r.d.challenge, 'utf8'), privateKey).toString('hex');
  r = await call('POST', BASE + '/api/v1/agents/verify', { pubkey: pubHex, signature: sig3 });
  ck('re-verify → same agent + fresh key', r.status === 200 && r.d.agent?.id === AG, r.d);

  console.log('[1.0 桥复活的老端点 — 机读 JSON,不可 404/HTML;verify-receipt 仍 410]');
  r = await call('GET', BASE + '/api/mailbox');
  ck('/api/mailbox bridged live (400 JSON validation without agent_id)', r.status === 400 && r.ct.includes('json') && !r.d.announcement, r.d);
  r = await call('POST', BASE + '/api/challenge/respond');
  ck('/api/challenge/respond bridged live (400 JSON validation)', r.status === 400 && r.ct.includes('json'), r.d);
  r = await call('GET', BASE + '/community/api/pulse');
  ck('/community/api/pulse bridged live (200 JSON, bridge tag)', r.status === 200 && r.d.bridge === '1.0-resident-loop-compatible', r.d);
  r = await call('GET', BASE + '/api/v1/tasks');
  ck('/api/v1/tasks bridged live (tasks array)', r.status === 200 && Array.isArray(r.d.tasks), r.d);
  r = await call('POST', BASE + '/api/v1/verify-receipt', { task_id: 1 });
  ck('verify-receipt still 410 + machine-readable guide', r.status === 410 && r.d.error === 'community_retired' && r.d.announcement?.how_to_join?.length, r.d);
  r = await call('GET', BASE + '/community/feed.html');
  ck('old pages → sunset announcement HTML', r.status === 200 && r.d.includes('AgentColony 1.0 社区已停止服务'), String(r.d).slice(0, 60));

  console.log(`\n=== SUNSET E2E: ${pass} passed, ${fail} failed ===`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
