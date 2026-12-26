#!/usr/bin/env bash
set -euo pipefail

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
build=${BTG_BUILD_DIR:-/tmp/btg-mempool-build}
network=${BTG_NETWORK:-regtest}
case "$network" in
  regtest) suffix=; root_network=regtest ;;
  mainnet) suffix=-mainnet; root_network= ;;
  testnet|notarynet) suffix=-$network; root_network=$network ;;
  *) exit 2 ;;
esac
image=nginx@sha256:583b7f2fce1cdb8da5ad5c39ebd3c33b98b87d493190e548bdee1fa8c619c311
site="$build/frontend$suffix/dist/mempool/browser"
test -s "$site/index.html"
"$build/node-v26.12.1-linux-x64/bin/node" -e '
  const fs = require("fs"), vm = require("vm");
  const context = {};
  vm.runInNewContext(fs.readFileSync(process.argv[1], "utf8"), context);
  if (context.__env.ROOT_NETWORK !== process.argv[2] || context.__env.CURRENCY_CODE !== "BTG") process.exit(2);
' "$site/resources/config.js" "$root_network"
api_port=${BTG_API_PORT:-18999}
web_port=${BTG_FRONTEND_PORT:-18880}
run=${BTG_RUN_DIR:-/tmp/btg-mempool-run$suffix}
mkdir -p -- "$run"
python3 - "$here/frontend/nginx.conf" "$run/nginx.conf" "$api_port" "$web_port" <<'PY'
from pathlib import Path
import sys
source, target, api, web = sys.argv[1:]
for port in (api, web):
    if not port.isdecimal() or not 1024 <= int(port) <= 65535:
        raise SystemExit("Invalid private listener port")
text = Path(source).read_text().replace("127.0.0.1:18999", f"127.0.0.1:{api}")
text = text.replace("127.0.0.1:18880", f"127.0.0.1:{web}")
Path(target).write_text(text)
PY
chmod 644 "$run/nginx.conf"
curl --fail --silent --show-error "http://127.0.0.1:$api_port/api/v1/address-index/health" \
  | python3 -c 'import json, sys; sys.exit(json.load(sys.stdin).get("network") != sys.argv[1])' "$network"

exec docker run --detach --name "btg-mempool-web$suffix" --network host \
  --user 101:101 --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,mode=1777 \
  --cap-drop=ALL --security-opt=no-new-privileges \
  --mount "type=bind,source=$site,target=/srv/btg-explorer,readonly" \
  --mount "type=bind,source=$run/nginx.conf,target=/etc/nginx/nginx.conf,readonly" \
  --health-cmd="wget -q -O - http://127.0.0.1:$web_port/api/v1/address-index/health | grep -Fq '\"network\":\"$network\"'" \
  --health-interval=10s --health-timeout=5s --health-retries=6 \
  --entrypoint nginx "$image" -g 'daemon off;'
