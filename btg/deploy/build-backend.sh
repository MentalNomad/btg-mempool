#!/usr/bin/env bash
set -euo pipefail

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
build=${BTG_BUILD_DIR:-/tmp/btg-mempool-build}
node_version=26.12.1
node_archive=node-v$node_version-linux-x64.tar.xz
node_sha=6170b2d474e1c626f43cff3adc118df9fe3b573258a4fc3d850c8dbc6b079bbd
rust_image=rust@sha256:738ae99a3d75623f41e6882566b4ef37e38a9840244a47efd4a0ca22e9628b88
napi_archive=napi-rs-cli-2.18.0.tgz
napi_integrity=lfSRT7cs3iC4L+kv9suGYQEezn5Nii7Kpu+THsYVI0tA1Vh59LH45p4QADaD7hvIkmOz79eEGtoKQ9nAkAPkzA==

umask 077
mkdir -p -- "$build"
cd -- "$build"
if [[ ! -f $node_archive ]]; then
  curl --fail --silent --show-error --location --retry 2 \
    "https://nodejs.org/dist/v$node_version/$node_archive" -o "$node_archive.part"
  mv -- "$node_archive.part" "$node_archive"
fi
echo "$node_sha  $node_archive" | sha256sum -c -
if [[ ! -x node-v$node_version-linux-x64/bin/node ]]; then
  tar -xf "$node_archive"
fi
if [[ ! -f $napi_archive ]]; then
  curl --fail --silent --show-error --location --retry 2 \
    https://registry.npmjs.org/@napi-rs/cli/-/cli-2.18.0.tgz -o "$napi_archive.part"
  mv -- "$napi_archive.part" "$napi_archive"
fi
test "$(openssl dgst -sha512 -binary "$napi_archive" | openssl base64 -A)" = "$napi_integrity"
export PATH="$PWD/node-v$node_version-linux-x64/bin:/usr/bin:/bin"
export npm_config_cache="$PWD/npm-cache"
export npm_config_audit=false npm_config_fund=false

mkdir -p rust/gbt backend
rsync -a --exclude target --exclude node_modules "$repo/rust/gbt/" rust/gbt/
rsync -a --exclude dist --exclude rust-gbt --exclude node_modules "$repo/backend/" backend/
docker run --rm --network host --user "$(id -u):$(id -g)" \
  --volume "$PWD:/build" --workdir /build/rust/gbt \
  --env "PATH=/build/node-v$node_version-linux-x64/bin:/usr/local/cargo/bin:/usr/bin:/bin" \
  --env CARGO_HOME=/build/cargo-cache --env RUSTUP_HOME=/usr/local/rustup --env RUSTUP_TOOLCHAIN=1.84.1 \
  --env npm_config_cache=/build/npm-cache --env npm_config_audit=false --env npm_config_fund=false \
  "$rust_image" bash -ec '
    cargo --version
    npm install --offline --ignore-scripts --no-save /build/napi-rs-cli-2.18.0.tgz
    if [[ ! -f index.d.ts || ! -f index.js ]]; then
      cargo clean --release -p gbt
    fi
    ./node_modules/.bin/napi build --platform --release --strip --cargo-flags=--locked
    npm run to-backend
  '

cd backend
npm ci --ignore-scripts
export MEMPOOL_COMMIT_HASH
MEMPOOL_COMMIT_HASH=$(git -C "$repo" rev-parse HEAD)
npm run build
