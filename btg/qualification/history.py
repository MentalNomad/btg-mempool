#!/usr/bin/env python3
"""Replay canonical mainnet boundary blocks through the pinned indexer parser."""
import hashlib
import json
from pathlib import Path
import sys

from electrumx.lib.coins import BitcoinGold

headers, blocks = map(Path, sys.argv[1:])
expected = {
    491406: (2343, "f671762da441d2e18a4419c1d119a025ca8225df9ab10f182973dd1c4a6bf7ca"),
    491407: (1, "8e4365ec5a2c0b5c08cce4540a8c6c3fdad4dfe0f208a908ab11daf1dec329d4"),
    536199: (1, "98e7ab3c31fa459d4468aa7e0241d34b7375e9a8141c8bc4b986be67d33f37c8"),
    536200: (3, "8fd861d43d8f4f5883b92067a6ff723ddba6a03ed970f6fed1411dd03addfe18"),
}
results = []
for row in json.loads((headers / "manifest.json").read_text())["headers"]:
    if row["network"] != "mainnet":
        continue
    height = row["height"]
    raw = (blocks / f"mainnet-{height}.rpc.block").read_bytes()
    block = BitcoinGold.block(raw, height)
    count, coinbase = expected[height]
    assert hashlib.sha256(block.header).hexdigest() == row["sha256"], height
    block_hash = BitcoinGold.header_hash_rev(block.header)[::-1].hex()
    assert block_hash == row["block_hash"], height
    assert len(block.transactions) == count, height
    txids = [tx.txid_rev[::-1].hex() for tx in block.transactions]
    assert txids[0] == coinbase, height
    merkle = [bytes.fromhex(txid)[::-1] for txid in txids]
    while len(merkle) > 1:
        if len(merkle) % 2:
            merkle.append(merkle[-1])
        merkle = [
            hashlib.sha256(hashlib.sha256(left + right).digest()).digest()
            for left, right in zip(merkle[::2], merkle[1::2])
        ]
    assert merkle[0] == block.header[36:68], height
    results.append({
        "height": height, "hash": block_hash, "headerBytes": len(block.header),
        "blockBytes": len(raw), "transactions": len(txids), "coinbase": txids[0],
        "witnessTransactions": sum(tx.txid_rev != tx.wtxid_rev for tx in block.transactions),
    })
assert {row["height"] for row in results} == set(expected)
print(json.dumps(results, indent=2))
