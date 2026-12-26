#!/usr/bin/env python3
"""Local Core RPC with cookie authentication and JSON arguments."""
import base64
import json
import os
from pathlib import Path
import sys
from urllib.error import HTTPError
from urllib.request import Request, urlopen

network = os.environ.get("BTG_NETWORK", "regtest")
directory = Path(os.environ.get("BTG_CORE_DIR", f"/tmp/btg-mempool-core-{network}"))
cookie_dir = {"regtest": "regtest", "testnet": "testnet3", "notarynet": "notarynet", "mainnet": "."}[network]
cookie = Path(os.environ.get("BTG_CORE_COOKIE", str(directory / cookie_dir / ".cookie")))
port = int(os.environ.get("BTG_CORE_RPC_PORT", {"testnet": "18332", "notarynet": "38432"}.get(network, "18389")))
method, *arguments = sys.argv[1:]
payload = json.dumps({"jsonrpc": "1.0", "id": "btg-mempool", "method": method,
                      "params": [json.loads(arg) for arg in arguments]}).encode()
auth = base64.b64encode(cookie.read_bytes().strip()).decode("ascii")
request = Request(f"http://127.0.0.1:{port}/", data=payload, headers={
    "Authorization": f"Basic {auth}", "Content-Type": "application/json",
})
try:
    with urlopen(request, timeout=90) as response:
        result = json.load(response)
except HTTPError as error:
    try:
        result = json.load(error)
    except ValueError:
        raise SystemExit(f"Core HTTP {error.code}") from None
if result["error"]:
    raise SystemExit(json.dumps(result["error"]))
print(json.dumps(result["result"], indent=2))
