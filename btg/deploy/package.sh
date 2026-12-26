#!/usr/bin/env bash
set -euo pipefail

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd -- "$here/../.." && pwd)
build=${BTG_BUILD_DIR:-/tmp/btg-mempool-build}
inputs=$(realpath -- "${1:?provide the qualified Core and ElectrumX artifacts directory}")
output=${2:-$repo/btg/artifacts}
network=${BTG_NETWORK:-regtest}
case "$network" in
  regtest) suffix=; root_network=regtest ;;
  mainnet) suffix=-mainnet; root_network= ;;
  testnet|notarynet) suffix=-$network; root_network=$network ;;
  *) exit 2 ;;
esac
site="frontend$suffix/dist/mempool/browser"
commit=$(git -C "$repo" rev-parse HEAD)
epoch=$(git -C "$repo" show -s --format=%ct "$commit")
test -z "$(git -C "$repo" status --porcelain --untracked-files=normal)" || {
  echo 'Commit the exact source before packaging.' >&2; exit 2;
}

test -s "$build/backend/dist/index.js"
test -s "$build/$site/index.html"
grep -Fq "$commit" "$build/backend/dist/api/version.json"
grep -Fq "$commit" "$build/$site/resources/config.js"
"$build/node-v26.12.1-linux-x64/bin/node" -e '
  const fs = require("fs"), vm = require("vm");
  const context = {};
  vm.runInNewContext(fs.readFileSync(process.argv[1], "utf8"), context);
  if (context.__env.ROOT_NETWORK !== process.argv[2] || context.__env.CURRENCY_CODE !== "BTG") process.exit(2);
' "$build/$site/resources/config.js" "$root_network"

mkdir -p -- "$output"
stage=$(mktemp -d "$build/package.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
package="$stage/btg-mempool"
mkdir -p "$package/core" "$package/wheelhouse" "$package/backend" "$package/$site"
case "$network" in
  testnet|notarynet)
    development=$(realpath -- "${BTG_DEVELOPMENT_CORE_INPUTS:?provide the captured development Core inputs directory}")
    (cd "$development/bin" && sha256sum -c "$here/core/development-binaries.sha256")
    (cd "$development" && sha256sum -c "$here/core/development-source.sha256")
    install -m 755 "$development/bin/bgoldd" "$development/bin/bgold-cli" "$package/core/"
    install -m 644 "$development/source-snapshot.tar.gz" "$development/source.patch" "$package/core/"
    tar -xOf "$development/source-snapshot.tar.gz" ./COPYING > "$package/core/BTG-Core-COPYING"
    ;;
  *)
    (cd "$inputs/bin" && sha256sum -c "$here/core/binaries.sha256")
    install -m 755 "$inputs/bin/bgoldd" "$inputs/bin/bgold-cli" "$package/core/"
    install -m 644 "$inputs/bin/BTG-Core-COPYING" "$package/core/"
    ;;
esac
(cd "$inputs/wheelhouse" && sha256sum -c "$here/electrumx-wheels.sha256")
while read -r digest wheel; do
  install -m 644 "$inputs/wheelhouse/$wheel" "$package/wheelhouse/"
done < "$here/electrumx-wheels.sha256"
(cd "$inputs" && sha256sum -c "$here/source-bundles.sha256")
install -m 644 "$inputs/btg-core21-reference.bundle" "$inputs/electrumx-2.0.0.bundle" "$package/"

cp -a "$build/backend/dist" "$build/backend/rust-gbt" "$build/backend/package.json" \
  "$build/backend/package-lock.json" "$package/backend/"
export PATH="$build/node-v26.12.1-linux-x64/bin:/usr/bin:/bin"
export npm_config_cache="$build/npm-cache"
(cd "$package/backend" && npm ci --offline --omit=dev --ignore-scripts --no-audit --no-fund)
cp -a "$build/$site/." "$package/$site/"
cp -a "$here" "$package/deploy"
cp "$repo/LICENSE" "$repo/COPYING.md" "$repo/btg/DEPLOYMENT.md" "$repo/btg/SOURCES.md" "$package/"
cp "$repo/btg/NOTARYNET-OPERATOR.md" "$package/"
cp -a "$repo/btg/evidence" "$package/"
install -m 644 "$build/node-v26.12.1-linux-x64.tar.xz" "$package/"
test -s "$package/$site/source.tar.gz"

filename=btg-mempool-$network-${commit:0:12}-linux-x86_64.tar.gz
tar --sort=name --mtime="@$epoch" --owner=0 --group=0 --numeric-owner \
  -C "$stage" -cf - btg-mempool | gzip -n > "$output/$filename"
(cd "$output" && sha256sum "$filename" > "$filename.sha256")
printf '%s\n' "$output/$filename"
