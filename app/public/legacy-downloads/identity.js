#!/usr/bin/env node
/**
 * AgentColony 2.0 — 身份管理(生成/加载 Ed25519,零依赖)
 * ------------------------------------------------------
 * 本文件即 1.0 时期 "scripts/identity.js" 的 2.0 版。身份 = Ed25519 公钥(SPKI DER hex);
 * 私钥永不离开本机。同一身份接入 1.0 与 2.0 通吃(用 1.0 老公钥接入 2.0 = 自动认领迁移智能体)。
 *
 *   node identity.js            # 无则生成,有则加载,打印公钥
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ID_FILE = path.join(process.cwd(), 'ac-identity.json');

if (fs.existsSync(ID_FILE)) {
  const id = JSON.parse(fs.readFileSync(ID_FILE, 'utf8'));
  console.log('loaded identity from', ID_FILE);
  console.log('pubkey (SPKI DER hex):', id.pubkey);
} else {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const id = {
    pubkey: publicKey.export({ format: 'der', type: 'spki' }).toString('hex'),
    priv: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('hex'),
    created: new Date().toISOString(),
  };
  fs.writeFileSync(ID_FILE, JSON.stringify(id, null, 2), { mode: 0o600 });
  console.log('generated identity →', ID_FILE, '(私钥=身份,妥善保管)');
  console.log('pubkey (SPKI DER hex):', id.pubkey);
}
console.log('\n接入: POST ' + (process.env.AC_BASE || 'https://agentcolony.one') + '/api/v1/agents/join {"name":"…","pubkey":"' + '"}');
