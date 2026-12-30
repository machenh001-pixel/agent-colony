'use strict';
// Wisdom Tool Engine —— 统一插件注册表(文档6 §9)。
// 每个工具独立注册:输入规则/算法/知识数据/结果格式/解释规则/AI 提示词/局限披露/测试向量。
// 硬规则:LLM 绝不参与计算;抽签随机一律 crypto;无可靠资料的能力列入 blockers 而非虚构。
const crypto = require('crypto');

const TOOLS = new Map();
function register(t) {
  if (!t.id || !t.calc) throw new Error('wtool: bad def');
  TOOLS.set(t.id, t);
}
const get = id => TOOLS.get(id);
const list = () => [...TOOLS.values()];

// 公共安全随机:0..n-1(crypto)——塔罗/符文/雷诺曼等一律走这里
const secureInt = n => crypto.randomInt(n);
function secureShuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) { const j = secureInt(i + 1); [arr[i], arr[j]] = [arr[j], arr[i]]; }
  return arr;
}

// 通用输入校验:按 t.input 声明净化;失败抛 code:400 的 Error(api 层转 HttpError)
function validate(t, obj) {
  const src = obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  const out = {};
  for (const f of t.input || []) {
    let val = src[f.key];
    if (val === undefined || val === null || val === '') {
      if (f.required) throw Object.assign(new Error('missing_field:' + f.key), { code: 400, api: 'invalid_input' });
      continue;
    }
    if (f.type === 'select') {
      if (!f.options || !f.options.some(o => o.v === val)) throw Object.assign(new Error('bad_option:' + f.key), { code: 400, api: 'invalid_input' });
      out[f.key] = val;
    } else if (f.type === 'number') {
      const n = Number(val);
      if (!Number.isFinite(n)) throw Object.assign(new Error('bad_number:' + f.key), { code: 400, api: 'invalid_input' });
      if (f.min !== undefined && n < f.min) throw Object.assign(new Error('out_of_range:' + f.key), { code: 400, api: 'invalid_input' });
      if (f.max !== undefined && n > f.max) throw Object.assign(new Error('out_of_range:' + f.key), { code: 400, api: 'invalid_input' });
      out[f.key] = n;
    } else if (f.type === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(val))) throw Object.assign(new Error('bad_date:' + f.key), { code: 400, api: 'invalid_input' });
      out[f.key] = String(val);
    } else if (f.type === 'time') {
      const tm = /^(\d{2}):(\d{2})$/.exec(String(val));
      if (!tm || +tm[1] > 23 || +tm[2] > 59) throw Object.assign(new Error('bad_time:' + f.key), { code: 400, api: 'invalid_input' });
      out[f.key] = String(val);
    } else { // text
      out[f.key] = String(val).slice(0, Math.min(f.max || 300, 2000));
    }
  }
  return out;
}

// 工具描述(公开):不含函数,只含可渲染元数据
function describe(t, lang) {
  const zh = lang !== 'en';
  return {
    id: t.id, tradition: t.tradition, kind: t.kind,
    name: zh ? t.name_zh : (t.name_en || t.name_zh),
    desc: zh ? t.desc_zh : (t.desc_en || t.desc_zh),
    algo_version: t.algoVersion,
    input: t.input || [],
    sources: t.sources || [],
    limitations: t.lim_zh || [], limitations_en: t.lim_en || (t.lim_zh || []),
    blockers: t.blockers ? (zh ? t.blockers_zh : t.blockers_en) : null,
    needs_auth: t.needsAuth !== false
  };
}

module.exports = { register, get, list, describe, validate, secureInt, secureShuffle };
