#!/usr/bin/env python3
"""Check the live BTG Core, address index and Mempool proxy on the regtest fixture."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from urllib.error import HTTPError
from urllib.request import Request, urlopen

rpc_script = Path(__file__).resolve().parents[1] / "deploy" / "core" / "rpc.py"
base = "http://127.0.0.1:18880/api/v1/"
address = "btgrt1qesds0quw8p774ngw2gewr695naxzneyylgr3nz"


def core(method, *args):
    return json.loads(subprocess.check_output(
        [sys.executable, str(rpc_script), method, *(json.dumps(arg) for arg in args)]
    ))


def api(path, raw=False):
    with urlopen(base + path, timeout=30) as response:
        return response.read() if raw else json.load(response)


def expect_status(path, status, method="GET"):
    try:
        with urlopen(Request(base + path, method=method), timeout=15) as response:
            actual = response.status
    except HTTPError as error:
        actual = error.code
    assert actual == status, (path, actual)


def sha256d(value):
    return hashlib.sha256(hashlib.sha256(value).digest()).digest()


def base58_address(version):
    payload = bytes([version]) + bytes(range(1, 21))
    value = int.from_bytes(payload + sha256d(payload)[:4], "big")
    digits = ""
    while value:
        value, remainder = divmod(value, 58)
        digits = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"[remainder] + digits
    return digits


tip = core("getbestblockhash")
assert api("blocks/tip/hash", raw=True).decode() == tip
assert api("address-index/health") == {"status": "ready", "protocol": "1.4", "network": "regtest"}
assert api("backend-info")["coreVersion"] == "/Bitcoin Gold:0.21.3/"
assert core("getindexinfo")["txindex"]["synced"]
headers = {}
for height, expected_size in [(1999, 141), (2000, 177), (2002, 209)]:
    block = core("getblockhash", height)
    header = bytes.fromhex(core("getblockheader", block, False))
    assert len(header) == expected_size
    assert bytes.fromhex(api(f"block/{block}/header", raw=True).decode()) == header
    assert api(f"block/{block}/raw", raw=True) == bytes.fromhex(core("getblock", block, 0))
    headers[height] = {"hash": block, "headerBytes": len(header)}

for addr in [address, base58_address(111), base58_address(196)]:
    assert core("validateaddress", addr)["isvalid"]
    assert api(f"address/{addr}")["address"] == addr
expect_status("address/" + address.replace("btgrt", "bcrt", 1), 400)

txid = core("getblock", core("getblockhash", 1), 1)["tx"][0]
tx = api(f"tx/{txid}")
assert tx["status"]["block_height"] == 1 and tx["status"]["confirmed"]
assert tx["vout"][0]["scriptpubkey_address"] == address
assert tx["vout"][0]["value"] == 5_000_000_000
proof = api(f"tx/{txid}/merkle-proof")
merkle_root = bytes.fromhex(txid)[::-1]
position = proof["pos"]
for entry in proof["merkle"]:
    sibling = bytes.fromhex(entry)[::-1]
    merkle_root = sha256d(sibling + merkle_root if position & 1 else merkle_root + sibling)
    position >>= 1
assert merkle_root[::-1].hex() == core("getblockheader", tx["status"]["block_hash"], True)["merkleroot"]

first = api(f"address/{address}/txs")
second = api(f"address/{address}/txs?after_txid={first[0]['txid']}")
assert len(first) == len(second) == 10 and first[1]["txid"] == second[0]["txid"]

fees = core("getmempoolinfo")
assert fees["mempoolminfee"] >= fees["minrelaytxfee"] > 0
assert "feerate" not in core("estimatesmartfee", 6)
for endpoint in ("fees/recommended", "fees/mempool-blocks", "difficulty-adjustment", "replacements"):
    expect_status(endpoint, 404)
expect_status("txs/package", 404, "POST")
print(json.dumps({"tip": tip, "headers": headers, "coinbase": txid, "address": address,
                  "minRelayBtgPerKvB": fees["minrelaytxfee"],
                  "addressFormats": ["P2WPKH", "P2PKH", "P2SH"], "merkleProof": proof}, indent=2))
