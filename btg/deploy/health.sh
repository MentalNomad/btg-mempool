#!/usr/bin/env bash
set -euo pipefail

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
network=${BTG_NETWORK:-regtest}
db=btg-mempool-mariadb
if [[ $network != regtest ]]; then db+=-$network; fi
test "$(docker inspect --format '{{.State.Health.Status}}' "$db")" = healthy
core_tip=$(python3 "$here/core/rpc.py" getbestblockhash | python3 -c 'import json,sys; print(json.load(sys.stdin))')
web=http://127.0.0.1:${BTG_FRONTEND_PORT:-18880}
test "$(curl -fsS --max-time 10 "$web/api/v1/blocks/tip/hash")" = "$core_tip"
curl -fsS --max-time 10 "$web/api/v1/address-index/health" \
  | python3 -c 'import json, sys; r = json.load(sys.stdin); assert r == {"status":"ready", "protocol":"1.4", "network":sys.argv[1]}' "$network"
printf 'BTG %s tip %s\n' "$network" "$core_tip"
