#!/usr/bin/env python3
"""Private Testnet3/notarynet fixture and real Mempool qualification.

Mining follows the pinned BTG Core signet miner API used by the separately
qualified explorers. This driver owns only its explicitly named runtime.
"""
import argparse
import base64
import hashlib
import hmac
import importlib.machinery
import importlib.util
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parents[2]
WORK = Path(os.environ.get("BTG_NOTARY_WORK", "/tmp/btg-mempool-notary-20261113"))
INPUTS = ROOT.parent / "btg-explorers" / "runtime" / "notarynet-core-inputs"
FIXTURES = ROOT.parent / "btg-explorers" / "references" / "notarynet" / "btg-mainnet-972514-972568.json"
PORTS = {"notarynet": (28432, 28438, 28999, 28501, 28502, 28316, 28880),
         "testnet": (28433, 28439, 29000, 28511, 28512, 28317, 28881)}


def wait_for(description, check, seconds=180):
    end = time.monotonic() + seconds
    last = None
    while time.monotonic() < end:
        try:
            value = check()
            if value:
                return value
        except (AssertionError, OSError, ValueError, RuntimeError) as error:
            last = str(error)
        time.sleep(0.3)
    raise RuntimeError(f"Timed out waiting for {description}: {last}")


def require(value, message):
    if not value:
        raise AssertionError(message)
    return value


def rpc(method, *params, network="notarynet"):
    secret = WORK / network / "core" / "rpc-client.env"
    values = dict(line.split("=", 1) for line in secret.read_text().splitlines())
    auth = base64.b64encode(f"{values['BTG_RPC_USER']}:{values['BTG_RPC_PASSWORD']}".encode()).decode()
    request = Request(f"http://127.0.0.1:{PORTS[network][0]}/",
                      json.dumps({"jsonrpc": "1.0", "id": "mempool-notary", "method": method, "params": params}).encode(),
                      {"Authorization": "Basic " + auth, "Content-Type": "application/json"})
    try:
        with urlopen(request, timeout=60) as response:
            data = json.load(response)
    except HTTPError as error:
        data = json.load(error)
    if data["error"]:
        raise RuntimeError(f"{method}: {data['error']}")
    return data["result"]


def api(query="", network="notarynet", path="notarizations"):
    with urlopen(f"http://127.0.0.1:{PORTS[network][2]}/api/v1/{path}{query}", timeout=60) as response:
        raw = response.read().decode()
    try:
        return json.loads(raw)
    except ValueError:
        return raw


def fixture_environment(network):
    rpc_port, _, api_port, electrum, admin, database, web = PORTS[network]
    return dict(os.environ, BTG_NETWORK=network, BTG_CORE_DIR=str(WORK / network / "core"),
                BTG_RUN_DIR=str(WORK / network / "run"), BTG_CORE_RPC_PORT=str(rpc_port),
                BTG_API_PORT=str(api_port), BTG_ELECTRUM_PORT=str(electrum),
                BTG_ELECTRUM_ADMIN_PORT=str(admin), BTG_DATABASE_PORT=str(database),
                BTG_FRONTEND_PORT=str(web), BTG_LOCAL_WSL_ROOT="1")


def initialize_core(network):
    directory = WORK / network / "core"
    directory.mkdir(parents=True, exist_ok=False, mode=0o700)
    password = secrets.token_hex(32)
    salt = secrets.token_hex(16)
    digest = hmac.new(salt.encode(), password.encode(), hashlib.sha256).hexdigest()
    secret = directory / "rpc-client.env"
    secret.write_text(f"BTG_RPC_USER=btg_mempool_fixture\nBTG_RPC_PASSWORD={password}\n")
    os.chmod(secret, 0o600)
    rpc_port, p2p, *_ = PORTS[network]
    selection = ["chain=notarynet", "blocksigningchallenge=51"] if network == "notarynet" else ["testnet=1"]
    section = "notarynet" if network == "notarynet" else "test"
    config = directory / "bitcoin.conf"
    config.write_text("\n".join(selection + [
        "server=1", "disablewallet=1", "txindex=1", "prune=0",
        f"rpcauth=btg_mempool_fixture:{salt}${digest}",
        f"[{section}]", "connect=0", "dnsseed=0", "discover=0", "listenonion=0",
        f"bind=127.0.0.1:{p2p}", f"port={p2p}", "rpcbind=127.0.0.1",
        "rpcallowip=127.0.0.1", f"rpcport={rpc_port}", ""]))
    os.chmod(config, 0o600)
    start_core(network)


def start_core(network):
    binary = INPUTS / "bin" / "bgoldd"
    require(hashlib.sha256(binary.read_bytes()).hexdigest() ==
            "a18f0ee2aaae513bc74c375575da4d5103f53d42134e4e2554fa98210556305b", "Core checksum mismatch")
    directory = WORK / network / "core"
    subprocess.run([str(binary), f"-datadir={directory}", f"-conf={directory / 'bitcoin.conf'}", "-daemon"], check=True)
    wait_for(f"{network} Core", lambda: rpc("getblockchaininfo", network=network))


def load_miner():
    sys.dont_write_bytecode = True
    path = WORK / "source" / "contrib" / "signet" / "miner"
    loader = importlib.machinery.SourceFileLoader("mempool_notary_miner", str(path))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


def mine(header=None):
    miner = load_miner()
    template = rpc("getblocktemplate", {"rules": ["signet", "segwit"]})
    reward = bytes.fromhex("0014751e76e8199196d454941c45d1b3a323f1433bd6")
    block = miner.build_candidate(template, reward, lambda tx, prev: tx.serialize().hex())
    if header is not None:
        payload = b"BTGN" + bytes.fromhex(header["header"])
        block.vtx[0].vout.insert(1, miner.CTxOut(0, b"\x6a" + miner.CScriptOp.encode_op_pushdata(payload)))
        block.vtx[0].rehash()
        block.hashMerkleRoot = block.calc_merkle_root()
        block.rehash()
    require(rpc("submitblock", block.serialize().hex()) is None, "Rejected notary block")
    return block.hash


def prepare():
    os.umask(0o077)
    archive = INPUTS / "source-snapshot.tar.gz"
    require(hashlib.sha256(archive.read_bytes()).hexdigest() ==
            "31c86a5d23a05858ea7404a479633589797bcf683d863b33de0ca1a38b4aa0e7",
            "Core source snapshot mismatch")
    require(hashlib.sha256(FIXTURES.read_bytes()).hexdigest() ==
            "1a5d7455a97d6f2cf368c9cfe6ce52e635d0d7bd3ca54b43a192de5f99190b13",
            "BTG fixture mismatch")
    (WORK / "source").mkdir(parents=True, exist_ok=True)
    subprocess.run(["tar", "-xzf", str(archive), "-C", str(WORK / "source")], check=True)
    initialize_core("notarynet")
    initialize_core("testnet")
    fixtures = json.loads(FIXTURES.read_text())
    ordered = fixtures["headers"][:40] + list(reversed(fixtures["headers"][40:]))
    for header in ordered:
        mine(header)
    wait_for("Core evidence index", lambda: rpc("getnotarizationstatus")["status"] == "ready")
    print(json.dumps({"notarynet": rpc("getnotarizationstatus"),
                      "testnet": rpc("getblockchaininfo", network="testnet")}, indent=2))

def aligned():
    snapshot = rpc("getnotarizationstatus")["snapshot"]
    view = api()
    return require(view["status"] == "ready" and view["snapshot"] ==
                   {"height": snapshot["active_height"], "hash": snapshot["active_tip"]},
                   "Notarization snapshot is not aligned") and view


def qualify():
    fixtures = json.loads(FIXTURES.read_text())
    first, tip = fixtures["headers"][0], fixtures["headers"][-1]
    checks = []
    view = wait_for("initial evidence", aligned)
    require(len(view["notes"]) == 50 and view["totalChains"] == 1, "Expected one chain and 50 notes")
    require(view["notes"][0]["height"] == fixtures["headers"][40]["height"], "Display must use first inclusion order")
    def old_weight():
        result = api("?" + urlencode({"chain": tip["hash"], "height": first["height"]}))
        note = result["lookup"]["block"]
        require(note["depth"] == result["snapshot"]["height"], "Duplicate changed first inclusion")
        require(note["weight"] == str(note["depth"] ** 2), "Inexact squared weight")
        return note
    old_weight()
    by_hash = api("?" + urlencode({"hash": first["hash"]}))
    require(by_hash["lookup"]["block"]["hash"] == first["hash"], "Old hash lookup failed")
    gap = api("?" + urlencode({"chain": tip["hash"], "height": first["height"] - 1}))
    require(gap["lookup"]["status"] == "gap", "Missing ancestry was not reported as a gap")
    checks.append("55 real header notes, latest 50 inclusion order, older height and hash, ancestry gap")
    for _ in range(1002):
        mine()
    view = wait_for("empty feed pages", aligned)
    old_weight()
    checks.append("1002 empty notary blocks, bounded feed traversal and exact Weight growth")
    orphan = mine(fixtures["additionalFragment"])
    mine(first)
    wait_for("duplicate and second fragment", lambda: require(aligned()["totalChains"] == 2, "Expected two fragments"))
    old_weight()
    rpc("invalidateblock", orphan)
    for _ in range(3):
        mine()
    view = wait_for("replacement branch", lambda: require(aligned()["totalChains"] == 1, "Orphan note remains"))
    view = api()
    removed = api("?" + urlencode({"hash": fixtures["additionalFragment"]["hash"]}))
    require(removed["lookup"]["status"] == "not_found", "Orphan fragment remains")
    note = old_weight()
    checks.append("Duplicate retains first active inclusion; replacement retracts second fragment")
    for network in PORTS:
        wait_for(f"{network} address index", lambda n=network: api(network=n, path="address-index/health"))
        core_hash = rpc("getbestblockhash", network=network)
        require(api(network=network, path="blocks/tip/hash") == core_hash, "Core/indexed tip mismatch")
        block = api(network=network, path=f"block/{core_hash}")
        require(block["id"] == core_hash, "Block lookup mismatch")
    checks.append("Real Testnet3 genesis and notarynet block/database/address indexing")
    report = {"coreSha256": "a18f0ee2aaae513bc74c375575da4d5103f53d42134e4e2554fa98210556305b",
              "snapshot": view["snapshot"], "first": note, "checks": checks}
    (WORK / "qualification.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))

def install():
    for network in PORTS:
        env = fixture_environment(network)
        wheels = WORK / "package" / "btg-mempool" / "wheelhouse"
        subprocess.run(["bash", str(ROOT / "btg/deploy/electrumx.sh"), "install", str(wheels)], env=env, check=True)
        subprocess.run(["bash", str(ROOT / "btg/deploy/database.sh")], env=env, check=True)

def restart_core():
    for network in PORTS:
        rpc("stop", network=network)
    for network in PORTS:
        cookie = WORK / network / "core" / ("testnet3" if network == "testnet" else "notarynet") / ".cookie"
        def stopped(path=cookie):
            import fcntl
            if path.exists():
                return False
            with (path.parent / ".lock").open("a") as lock:
                try:
                    fcntl.lockf(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    return False
                return True
        wait_for(f"{network} stopped", stopped, seconds=60)
        start_core(network)
        wait_for(f"{network} txindex", lambda n=network: rpc("getindexinfo", network=n)["txindex"]["synced"])


def verify_restart():
    saved = json.loads((WORK / "qualification.json").read_text())
    view = wait_for("restored notarization index", aligned)
    require(view["snapshot"] == saved["snapshot"], "Snapshot changed across restart")
    query = "?" + urlencode({"height": saved["first"]["height"]})
    require(api(query)["lookup"]["block"] == saved["first"], "Old block Weight changed across restart")
    for network in PORTS:
        wait_for(f"{network} Electrum restored", lambda n=network: api(network=n, path="address-index/health"))
    print(json.dumps({"checks": "notarynet snapshot and older block, address-index health on both networks", "snapshot": view["snapshot"],
                      "weight": saved["first"]["weight"]}, indent=2))


def serve(component, network):
    env = fixture_environment(network)
    env["BTG_BUILD_DIR"] = str(WORK / "build")
    args = ["bash", str(ROOT / "btg/deploy" / f"{component}.sh")]
    if component == "electrumx":
        args.append("serve")
    os.execvpe(args[0], args, env)


def verify_address():
    count = rpc("getblockcount")
    block = rpc("getblock", rpc("getblockhash", 1), 2)
    transaction = block["tx"][0]
    output = transaction["vout"][0]
    script = output["scriptPubKey"]
    address = script.get("address") or script["addresses"][0]
    summary = api(path=f"address/{address}")
    utxos = api(path=f"address/{address}/utxo")
    history = api(path=f"address/{address}/txs")
    reward = round(output["value"] * 100000000)
    require(summary["chain_stats"]["tx_count"] == count, "Address history count disagrees with fixture chain")
    require(summary["chain_stats"]["funded_txo_sum"] == count * reward, "Address funded total is wrong")
    require(len(utxos) == count and sum(u["value"] for u in utxos) == count * reward, "UTXO count or amount mismatch")
    oldest = next(u for u in utxos if u["txid"] == transaction["txid"])
    core = rpc("gettxout", transaction["txid"], 0)
    require(oldest["value"] == round(core["value"] * 100000000), "Core UTXO amount mismatch")
    require(oldest["status"]["block_hash"] == block["hash"], "Core UTXO confirmation mismatch")
    require(len(history) == 10 and all(t["status"]["confirmed"] for t in history), "Confirmed history page failed")
    tx = api(path=f"tx/{transaction['txid']}")
    require(tx["txid"] == transaction["txid"] and tx["status"]["block_hash"] == block["hash"], "Transaction lookup mismatch")
    report = {"address": address, "count": count, "utxos": len(utxos), "fundedSatoshis": count * reward,
              "transaction": transaction["txid"], "block": block["hash"], "historyPage": len(history)}
    (WORK / "address.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))


def browser_mutation(action):
    state = WORK / "browser-mutation.json"
    fixtures = json.loads(FIXTURES.read_text())
    if action == "browser-add":
        require(not state.exists(), "Browser mutation state already exists")
        orphan = mine(fixtures["additionalFragment"])
        result = {"orphan": orphan, "anchor": fixtures["additionalFragment"]["hash"],
                  "height": rpc("getblockcount")}
        state.write_text(json.dumps(result, indent=2) + "\n")
    else:
        result = json.loads(state.read_text())
        require(rpc("getbestblockhash") == result["orphan"], "Refusing to invalidate a changed fixture tip")
        rpc("invalidateblock", result["orphan"])
        mine()
        mine()
        result["replacementHeight"] = rpc("getblockcount")
        state.write_text(json.dumps(result, indent=2) + "\n")
    print(json.dumps(result))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["prepare", "status", "install", "electrumx", "backend", "qualify",
                                         "start-core", "restart-core", "verify-restart", "verify-address",
                                         "browser-add", "browser-reorg"])
    parser.add_argument("--network", choices=list(PORTS), default="notarynet")
    args = parser.parse_args()
    if args.action == "prepare":
        prepare()
    elif args.action == "install":
        install()
    elif args.action == "qualify":
        qualify()
    elif args.action == "restart-core":
        restart_core()
    elif args.action == "start-core":
        for network in PORTS:
            start_core(network)
    elif args.action == "verify-restart":
        verify_restart()
    elif args.action == "verify-address":
        verify_address()
    elif args.action in ("browser-add", "browser-reorg"):
        browser_mutation(args.action)
    elif args.action in ("electrumx", "backend"):
        serve(args.action, args.network)
    else:
        print(json.dumps(rpc("getnotarizationstatus"), indent=2))
