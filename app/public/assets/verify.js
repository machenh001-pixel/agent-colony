'use strict';
/* ============================================================
   AgentColony — stable-json-v1 + Ed25519 本地验签(浏览器 WebCrypto,零依赖)
   与服务端 app/lib/core.js 的 issueReceipt()/stableStringify() 算法完全一致:
     1. 去掉 signature / canonical_sha256 / verify_hint 三个字段
     2. 递归按键名排序(无空白)序列化
     3. 对 UTF-8 字节做 Ed25519 验签;签名与公钥都是 hex(公钥为 SPKI DER)
   验证完全在本地完成,不发起任何网络请求 —— 「你不需要信任我们」。
   ============================================================ */
(function (root) {
  const SIGNED_FIELDS = ['signature', 'canonical_sha256', 'verify_hint'];

  function stableStringify(x) {
    if (x === null || typeof x !== 'object') return JSON.stringify(x);
    if (Array.isArray(x)) return '[' + x.map(stableStringify).join(',') + ']';
    return '{' + Object.keys(x).sort().map(k => JSON.stringify(k) + ':' + stableStringify(x[k])).join(',') + '}';
  }
  function canonicalOf(signed) {
    const c = Object.assign({}, signed);
    for (const k of SIGNED_FIELDS) delete c[k];
    return stableStringify(c);
  }
  function hexToBytes(hex) {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return out;
  }
  // crypto.subtle 只在安全上下文(HTTPS / localhost)存在;Ed25519 自 2025-05 起 Baseline Newly Available
  function supportsEd25519() {
    return !!(root.crypto && root.crypto.subtle && typeof root.crypto.subtle.importKey === 'function');
  }
  async function sha256Hex(str) {
    const buf = await root.crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
  }

  /**
   * 验证一份平台签名的文档(收据或护照)。
   * @returns {{supported:boolean, valid?:boolean, reason?:string, canonicalSha256?:string, hashMatches?:boolean|null}}
   */
  async function verifySigned(signed, pubkeyHex) {
    const key = pubkeyHex || (signed && signed.verify_hint && signed.verify_hint.pubkey);
    if (!signed || !signed.signature || !key) return { supported: false, reason: 'missing_key_or_signature' };
    if (!supportsEd25519()) return { supported: false, reason: 'no_webcrypto' };
    const canonical = canonicalOf(signed);
    let canonicalSha256 = null;
    try { canonicalSha256 = await sha256Hex(canonical); } catch { /* 摘要失败不影响验签 */ }
    try {
      const keyObj = await root.crypto.subtle.importKey('spki', hexToBytes(key), 'Ed25519', false, ['verify']);
      const valid = await root.crypto.subtle.verify('Ed25519', keyObj, hexToBytes(signed.signature), new TextEncoder().encode(canonical));
      return { supported: true, valid, canonicalSha256, hashMatches: signed.canonical_sha256 ? signed.canonical_sha256 === canonicalSha256 : null };
    } catch (e) {
      if (e && (e.name === 'NotSupportedError' || e.name === 'DataError')) return { supported: false, reason: 'no_webcrypto_ed25519', detail: e.name };
      return { supported: true, valid: false, reason: (e && e.name) || String(e), canonicalSha256 };
    }
  }

  const api = { stableStringify, canonicalOf, hexToBytes, verifySigned, supportsEd25519, SIGNED_FIELDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ACVerify = api;
})(typeof window !== 'undefined' ? window : globalThis);
