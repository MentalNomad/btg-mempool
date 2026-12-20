#!/usr/bin/env python3
"""Prepare and run a private BTG Core -> ElectrumX -> Mempool lifecycle probe.

Run under the retained ElectrumG Linux venv. `prepare` signs and validates a
ForkID spend but does not broadcast or mine. `run` mutates only the explicitly
configured owned regtest: broadcast, confirm, invalidate the confirming tip
block, then reconsider it. RPC credentials are read from a private env file.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
from pathlib import Path
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[2]
sys_path = ROOT.parent / "electrumx-upgrade" / "dependencies" / "electrumg"
import sys
sys.path.insert(0, str(sys_path))
from electrum import bitcoin, constants
from electrum.descriptor import parse_descriptor
from electrum.transaction import PartialTransaction, PartialTxInput, PartialTxOutput, Transaction, TxOutpoint
from electrum_ecc import ECPrivkey

constants.BTGRegtest.set_as_network()

DATADIR = Path("/tmp/btg-mempool-core-regtest")
AUTHFILE = DATADIR / "rpc-client.env"
CANDIDATE = DATADIR / "mempool-lifecycle.json"
MINING_ADDRESS = "btgrt1qesds0quw8p774ngw2gewr695naxzneyylgr3nz"
SOURCE_TXID = "0f6ac6dfaeb2b30e0373e7b7a18b20e327cff0641974117244c6e7cb4a387995"
RPC_URL = "http://127.0.0.1:18389/"
API_URL = "http://127.0.0.1:18999/api/v1/"
TIMEOUT = 180


def read_auth() -> tuple[str, str]:
    values = dict(line.split("=", 1) for line in AUTHFILE.read_text().splitlines() if line)
    return values["BTG_RPC_USER"], values["BTG_RPC_PASSWORD"]


def rpc(method: str, params: list | None = None):
    user, password = read_auth()
    body = json.dumps({"jsonrpc": "1.0", "id": "core-lifecycle", "method": method,
                       "params": params or []}).encode()
    auth = base64.b64encode(f"{user}:{password}".encode()).decode()
    request = Request(RPC_URL, data=body, headers={
        "Authorization": f"Basic {auth}", "Content-Type": "application/json"})
    with urlopen(request, timeout=30) as response:
        result = json.loads(response.read())
    if result.get("error"):
        raise RuntimeError(f"Core {method} failed: {result['error']}")
    return result["result"]


def api(method: str, path: str, body: bytes | None = None):
    headers = {"Accept": "application/json"}
    if body is not None:
        headers["Content-Type"] = "text/plain"
    request = Request(API_URL + path, data=body, headers=headers, method=method)
    with urlopen(request, timeout=30) as response:
        raw = response.read()
    if not raw:
        return None
    decoded = raw.decode()
    try:
        return json.loads(decoded)
    except json.JSONDecodeError:
        return decoded.strip()


def wait_for(label, predicate, timeout: int = TIMEOUT):
    deadline = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < deadline:
        try:
            value = predicate()
            if value:
                return value
        except (OSError, URLError, HTTPError, KeyError, ValueError, RuntimeError) as exc:
            last_error = str(exc)
        time.sleep(0.5)
    raise TimeoutError(f"timed out waiting for {label}; last error/result: {last_error}")


def core_tip() -> tuple[int, str]:
    info = rpc("getblockchaininfo")
    return info["blocks"], info["bestblockhash"]


def wait_core_tip(height: int, block_hash: str):
    return wait_for(f"Core tip {height}/{block_hash}", lambda: core_tip() == (height, block_hash))


def wait_api_tip(height: int, block_hash: str):
    def matches():
        api_height = int(api("GET", "blocks/tip/height"))
        api_hash = str(api("GET", "blocks/tip/hash")).strip('"')
        return (api_height, api_hash) == (height, block_hash)
    return wait_for(f"Mempool API tip {height}/{block_hash}", matches)


def derive_candidate() -> dict:
    source_key = bytes.fromhex("44" * 32)
    source_pub = ECPrivkey(source_key).get_public_key_bytes(compressed=True)
    destination_key = bytes.fromhex("55" * 32)
    destination_pub = ECPrivkey(destination_key).get_public_key_bytes(compressed=True)
    source_address = bitcoin.public_key_to_p2wpkh(source_pub)
    destination = bitcoin.public_key_to_p2wpkh(destination_pub)
    if source_address != MINING_ADDRESS:
        raise RuntimeError(f"expected known funded witness address, got {source_address}")

    previous_raw = rpc("getrawtransaction", [SOURCE_TXID, False])
    previous = Transaction(previous_raw)
    if not previous.outputs() or previous.outputs()[0].value != 50 * 100_000_000:
        raise RuntimeError("known coinbase outpoint no longer has the expected 50 BTG output")
    prevout = rpc("gettxout", [SOURCE_TXID, 0, True])
    if not prevout or prevout["scriptPubKey"]["addresses"] != [source_address]:
        raise RuntimeError("known funded witness output is missing or has the wrong script")

    txin = PartialTxInput(prevout=TxOutpoint(bytes.fromhex(SOURCE_TXID), 0))
    txin.utxo = previous
    txin.script_descriptor = parse_descriptor(f"wpkh({source_pub.hex()})")
    fee = 10_000
    tx = PartialTransaction.from_io(
        [txin], [PartialTxOutput.from_address_and_value(destination, 50 * 100_000_000 - fee)])
    tx.sign({source_pub: source_key})
    if not tx.is_complete():
        raise RuntimeError("ElectrumG did not complete the BTG ForkID witness signature")
    signature = tx.inputs()[0].sigs_ecdsa[source_pub]
    if not signature or signature[-1] != 0x41:
        raise RuntimeError("signed witness does not use SIGHASH_ALL|FORKID (0x41)")

    raw = tx.serialize_to_network()
    txid = tx.txid()
    accept = rpc("testmempoolaccept", [[raw]])[0]
    if not accept.get("allowed"):
        raise RuntimeError(f"Core rejected prepared BTG ForkID transaction: {accept}")
    height, tip = core_tip()
    candidate = {
        "network": "regtest", "core_tip_height": height, "core_tip_hash": tip,
        "source_txid": SOURCE_TXID, "source_vout": 0, "source_address": source_address,
        "receive_address": destination, "txid": txid, "raw_hex": raw,
        "fee_sats": fee, "forkid_sighash_byte": signature[-1],
        "core_testmempoolaccept": accept,
    }
    CANDIDATE.write_text(json.dumps(candidate, indent=2) + "\n")
    os.chmod(CANDIDATE, 0o600)
    return candidate


def load_candidate() -> dict:
    return json.loads(CANDIDATE.read_text())


def outpoint_in_api(address: str, txid: str, vout: int) -> dict | None:
    utxos = api("GET", f"address/{address}/utxo")
    return next((u for u in utxos if u.get("txid") == txid and u.get("vout") == vout), None)


def check_api_state(candidate: dict, height: int, block_hash: str,
                    confirmed: bool, block_height: int | None = None):
    wait_api_tip(height, block_hash)
    def expected_status():
        status = api("GET", f"tx/{candidate['txid']}/status")
        if status.get("confirmed") is not confirmed:
            return None
        if confirmed and status.get("block_height") != block_height:
            return None
        return status
    tx_status = wait_for(f"transaction status confirmed={confirmed}", expected_status)

    def expected_utxo():
        value = outpoint_in_api(candidate["receive_address"], candidate["txid"], 0)
        if not value or bool(value.get("status", {}).get("confirmed")) is not confirmed:
            return None
        if value.get("value") != 50 * 100_000_000 - candidate["fee_sats"]:
            return None
        if confirmed and value.get("status", {}).get("block_height") != block_height:
            return None
        return value
    utxo = wait_for(f"Mempool API UTXO {candidate['txid']}:0 state={confirmed}", expected_utxo)
    if bool(utxo.get("status", {}).get("confirmed")) is not confirmed:
        raise AssertionError(f"wrong Mempool UTXO status: {utxo}")
    core_utxo = rpc("gettxout", [candidate["txid"], 0, True])
    if not core_utxo or round(core_utxo["value"] * 100_000_000) != utxo["value"]:
        raise AssertionError(f"Core/Mempool output UTXO mismatch: {core_utxo} / {utxo}")
    return {"tip_height": height, "tip_hash": block_hash,
            "tx_status": tx_status, "receive_utxo": utxo, "core_utxo": core_utxo}


def save_checkpoint(name: str, value: dict):
    candidate = load_candidate()
    candidate.setdefault("lifecycle", {})[name] = value
    CANDIDATE.write_text(json.dumps(candidate, indent=2) + "\n")
    os.chmod(CANDIDATE, 0o600)


def run_lifecycle(candidate: dict) -> dict:
    base_height, base_hash = candidate["core_tip_height"], candidate["core_tip_hash"]
    height, tip = core_tip()
    states = {}

    if (height, tip) == (base_height, base_hash):
        wait_api_tip(height, tip)
        if candidate["txid"] not in rpc("getrawmempool"):
            if rpc("getrawmempool"):
                raise RuntimeError("refusing to run lifecycle with an unrelated mempool transaction")
            submitted = api("POST", "tx", candidate["raw_hex"].encode())
            if submitted != candidate["txid"]:
                raise RuntimeError(f"Mempool broadcast returned unexpected txid: {submitted}")
        wait_for("Core mempool acceptance", lambda: candidate["txid"] in rpc("getrawmempool"))
        states["mempool"] = check_api_state(candidate, height, tip, False)
        save_checkpoint("mempool", states["mempool"])
        rpc("generatetoaddress", [1, MINING_ADDRESS])
        height, tip = core_tip()
        if height != base_height + 1:
            raise AssertionError(f"Core advanced unexpectedly to height {height}")
    elif height != base_height + 1:
        raise RuntimeError("Core tip changed outside the prepared height or its next block")

    confirmed_height, confirmed_hash = height, tip
    block = rpc("getblock", [confirmed_hash, 2])
    if candidate["txid"] not in [tx["txid"] for tx in block["tx"]]:
        raise AssertionError("Core tip block does not contain the lifecycle transaction")
    states["confirmed"] = check_api_state(
        candidate, confirmed_height, confirmed_hash, True, confirmed_height)
    save_checkpoint("confirmed", states["confirmed"])

    if (height, tip) == (confirmed_height, confirmed_hash):
        rpc("invalidateblock", [confirmed_hash])
    parent_height, parent_hash = core_tip()
    if (parent_height, parent_hash) != (base_height, base_hash):
        raise AssertionError("invalidating the lifecycle block did not restore the prepared parent tip")
    if candidate["txid"] not in rpc("getrawmempool"):
        raise AssertionError("invalidating the mined tip did not restore the transaction to mempool")
    # During a pure retreat ElectrumX intentionally stays at its higher indexed
    # tip until Core supplies a replacement block or reconsiders the old one.
    # The address index must fail closed here instead of serving stale history.
    try:
        api("GET", "address-index/health")
    except HTTPError as exc:
        if exc.code != 503:
            raise AssertionError(f"expected 503 while the address index trails Core, got {exc.code}") from None
        readiness = {"http_status": exc.code, "state": "temporarily unavailable during pure retreat"}
    else:
        raise AssertionError("address-index health should be 503 while Core is below the indexed ElectrumX tip")
    states["invalidated"] = {"tip_height": parent_height, "tip_hash": parent_hash,
                              "tx_in_core_mempool": True, "address_index": readiness}
    save_checkpoint("invalidated", states["invalidated"])

    rpc("reconsiderblock", [confirmed_hash])
    wait_core_tip(confirmed_height, confirmed_hash)
    states["reconsidered"] = check_api_state(
        candidate, confirmed_height, confirmed_hash, True, confirmed_height)
    save_checkpoint("reconsidered", states["reconsidered"])
    return {"txid": candidate["txid"], "receive_address": candidate["receive_address"],
            "forkid_sighash_byte": candidate["forkid_sighash_byte"],
            "block_hash": confirmed_hash, "states": states}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("prepare", "run"), nargs="?", default="prepare")
    parser.add_argument("--confirm-lifecycle", action="store_true",
                        help="required for the run command; broadcasts, mines and invalidates one owned regtest block")
    args = parser.parse_args()
    if args.command == "prepare":
        candidate = derive_candidate()
        print(json.dumps({k: v for k, v in candidate.items() if k != "raw_hex"}, indent=2))
        print(f"candidate saved privately to {CANDIDATE}")
        return
    if not args.confirm_lifecycle:
        parser.error("run requires --confirm-lifecycle to change the owned regtest chain")
    print(json.dumps(run_lifecycle(load_candidate()), indent=2))


if __name__ == "__main__":
    main()
