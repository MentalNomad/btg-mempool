#!/usr/bin/env bash
set -euo pipefail

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd -- "$here/../.." && pwd)
build=${BTG_BUILD_DIR:-/tmp/btg-mempool-build}
network=${BTG_NETWORK:-regtest}
case "$network" in
  regtest) suffix= ;;
  mainnet) suffix=-mainnet ;;
  testnet|notarynet) suffix=-$network ;;
  *) exit 2 ;;
esac

umask 022
mkdir -p "$build/frontend$suffix"
rsync -a --exclude dist --exclude node_modules "$repo/frontend/" "$build/frontend$suffix/"
cd "$build/frontend$suffix"
export PATH="$build/node-v26.12.1-linux-x64/bin:/usr/bin:/bin"
export npm_config_cache="$build/npm-cache"
export DOCKER_COMMIT_HASH
DOCKER_COMMIT_HASH=$(git -C "$repo" rev-parse HEAD)
export NG_BUILD_MAX_WORKERS=4

cp "$here/frontend/$network.json" mempool-frontend-config.json
if [[ -n ${BTG_NETWORK_LINKS_JSON:-} ]]; then
  node -e 'const fs = require("fs"); const p = "mempool-frontend-config.json"; const c = JSON.parse(fs.readFileSync(p)); c.NETWORK_LINKS = JSON.parse(process.env.BTG_NETWORK_LINKS_JSON); fs.writeFileSync(p, JSON.stringify(c, null, 2));'
fi
npm ci --ignore-scripts --no-fund --no-audit
npm run generate-themes
npm run generate-config
npm run ng -- build --configuration production --localize=false
npm run copy-themes
rsync -a src/resources/ dist/mempool/browser/resources/
git -C "$repo" archive --format=tar --prefix=btg-mempool-source/ "$DOCKER_COMMIT_HASH" \
  | gzip -n > dist/mempool/browser/source.tar.gz
