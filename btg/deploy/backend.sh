#!/usr/bin/env bash
set -euo pipefail

network=${BTG_NETWORK:-regtest}
case "$network" in
  regtest) suffix=; cookie_dir=regtest ;;
  mainnet) suffix=-mainnet; cookie_dir=. ;;
  testnet) suffix=-testnet; cookie_dir=testnet3 ;;
  notarynet) suffix=-notarynet; cookie_dir=notarynet ;;
  *) exit 2 ;;
esac
run=${BTG_RUN_DIR:-/tmp/btg-mempool-run$suffix}
build=${BTG_BUILD_DIR:-/tmp/btg-mempool-build}
default_rpc=18389
case "$network" in testnet) default_rpc=18332 ;; notarynet) default_rpc=38432 ;; esac
rpc_port=${BTG_CORE_RPC_PORT:-$default_rpc}
cookie=${BTG_CORE_COOKIE:-${BTG_CORE_DIR:-/tmp/btg-mempool-core-$network}/$cookie_dir/.cookie}

umask 077
mkdir -p -- "$run/backend-$network"
python3 - "$run" "$network" "$rpc_port" "$cookie" <<'PY'
import json
import os
from pathlib import Path
import sys

run, network, rpc_port, cookie = sys.argv[1:]
run = Path(run)
config = {
    "MEMPOOL": {
        "BTG": True, "NETWORK": network, "BACKEND": "electrum", "ENABLED": True,
        "HTTP_HOST": "127.0.0.1", "HTTP_PORT": int(os.environ.get("BTG_API_PORT", "18999")),
        "RUST_GBT": False, "AUDIT": False, "CPFP_INDEXING": False,
        "INDEXING_BLOCKS_AMOUNT": 2048, "CACHE_DIR": str(run / f"backend-{network}"),
        "EXTERNAL_ASSETS": [], "POOLS_JSON_URL": "", "POOLS_JSON_TREE_URL": "",
        "STDOUT_LOG_MIN_PRIORITY": "info",
    },
    "CORE_RPC": {
        "HOST": "127.0.0.1", "PORT": int(rpc_port), "USERNAME": "", "PASSWORD": "",
        "COOKIE": True, "COOKIE_PATH": cookie,
    },
    "BTG_NOTARYNET": {"CHALLENGE": os.environ.get("BTG_NOTARYNET_CHALLENGE", "51")},
    "ELECTRUM": {"HOST": "127.0.0.1", "PORT": int(os.environ.get("BTG_ELECTRUM_PORT", "15001")), "TLS_ENABLED": False},
    "DATABASE": {
        "ENABLED": True, "HOST": "127.0.0.1", "PORT": int(os.environ.get("BTG_DATABASE_PORT", "13316")), "POOL_SIZE": 8,
        "DATABASE": "btg_mempool" if network == "regtest" else f"btg_mempool_{network}",
        "USERNAME": "btg_mempool",
        "PASSWORD": (run / "database-password").read_text().strip(),
        "PID_DIR": str(run / f"backend-{network}"),
    },
    "SYSLOG": {"ENABLED": False},
    "STATISTICS": {"ENABLED": False},
    "FIAT_PRICE": {"ENABLED": False},
    "LIGHTNING": {"ENABLED": False},
    "EXTERNAL_DATA_SERVER": {"MEMPOOL_API": "", "MEMPOOL_ONION": "", "LIQUID_API": "", "LIQUID_ONION": ""},
    "REPLICATION": {"ENABLED": False, "AUDIT": False, "STATISTICS": False, "SERVERS": []},
    "MEMPOOL_SERVICES": {"API": "", "ACCELERATIONS": False},
    "WALLETS": {"ENABLED": False},
    "STRATUM": {"ENABLED": False, "API": ""},
}
target = run / f"backend-{network}" / "config.json"
temp = target.with_suffix(".tmp")
temp.write_text(json.dumps(config, indent=2) + "\n")
temp.replace(target)
PY

cd -- "$build/backend"
export MEMPOOL_CONFIG_FILE="$run/backend-$network/config.json"
exec "$build/node-v26.12.1-linux-x64/bin/node" --max-old-space-size=2048 dist/index.js
