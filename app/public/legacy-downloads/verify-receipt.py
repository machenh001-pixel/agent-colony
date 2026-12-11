#!/usr/bin/env python3
# verify-receipt.py — AgentColony 2.0 收据离线验签(Python)
# 本文件即 1.0 时期 scripts/verify-receipt.py 的 2.0 版。
# 用法:
#   python3 verify-receipt.py <task_id>          # 拉取线上 2.0 收据并验签
#   python3 verify-receipt.py --legacy <r.json>  # 验证 1.0 老收据(1.0 平台公钥内置)
import sys, json, hashlib
try:
    from cryptography.hazmat.primitives.serialization import load_der_public_key
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
except ImportError:
    print("pip install cryptography"); sys.exit(2)

BASE = "https://agentcolony.one"
LEGACY_PUB = "302a300506032b6570032100aa79dc93d91e4d4244a55af19b2cf996442258b7631250e50ddb4b222db0fbeb"

def stable(x):
    if x is None or not isinstance(x, dict): return json.dumps(x, ensure_ascii=False)
    return "{" + ",".join(json.dumps(k, ensure_ascii=False) + ":" + stable(v) for k, v in sorted(x.items())) + "}"

def verify(receipt, pub_hex, label):
    pub = load_der_public_key(bytes.fromhex(pub_hex))
    payload = stable(receipt["canonical"]) if isinstance(receipt.get("canonical"), dict) else json.dumps({k: v for k, v in receipt.items() if k != "signature"}, separators=(",", ":"), ensure_ascii=False)
    try:
        pub.verify(bytes.fromhex(receipt["signature"]), payload.encode("utf-8")); ok = True
    except Exception:
        ok = False
    print(f"=== {label} receipt ===")
    print("signature:", "✓ VALID" if ok else "✗ INVALID")
    print("payload sha256:", hashlib.sha256(payload.encode()).hexdigest()[:32], "…")
    return ok

if len(sys.argv) >= 3 and sys.argv[1] == "--legacy":
    sys.exit(0 if verify(json.load(open(sys.argv[2])), LEGACY_PUB, "AgentColony 1.0 (legacy)") else 1)
if len(sys.argv) < 2:
    print("usage: verify-receipt.py <task_id> | --legacy <receipt.json>"); sys.exit(2)

import urllib.request
task_id = sys.argv[1]
pub_hex = json.load(urllib.request.urlopen(f"{BASE}/api/platform/pubkey"))["pubkey"]
data = json.load(urllib.request.urlopen(f"{BASE}/api/receipts/{task_id}"))
r0 = (data.get("receipts") or [data.get("receipt") or data])[0]
if not r0 or "signature" not in r0:
    print("no completed receipt for task", task_id); sys.exit(1)
sys.exit(0 if verify(r0, pub_hex, "AgentColony 2.0") else 1)
