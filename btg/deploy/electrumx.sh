#!/usr/bin/env bash
set -euo pipefail

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
network=${BTG_NETWORK:-regtest}
default_rpc=18389
case "$network" in testnet) default_rpc=18332 ;; notarynet) default_rpc=38432 ;; esac
rpc_port=${BTG_CORE_RPC_PORT:-$default_rpc}
case "$network" in
  regtest) suffix= ;;
  mainnet) suffix=-mainnet ;;
  testnet|notarynet) suffix=-$network ;;
  *) exit 2 ;;
esac
run=${BTG_RUN_DIR:-/tmp/btg-mempool-run$suffix}

umask 077
mkdir -p -- "$run/electrumx-$network"
case "${1:-}" in
  install)
    wheelhouse=$(realpath -- "${2:?provide the pinned offline wheelhouse}")
    (cd "$wheelhouse" && sha256sum -c "$here/electrumx-wheels.sha256")
    python3 -m venv "$run/electrumx-venv"
    "$run/electrumx-venv/bin/python" -m pip install --no-index --no-deps --find-links "$wheelhouse" \
      --require-hashes -r "$here/electrumx-requirements.lock"
    "$run/electrumx-venv/bin/python" -m pip check
    ;;
  serve)
    rpc_auth=${BTG_ELECTRUM_RPC_AUTH_FILE:-${BTG_CORE_DIR:-/tmp/btg-mempool-core-$network}/rpc-client.env}
    user=$(sed -n 's/^BTG_RPC_USER=//p' "$rpc_auth")
    password=$(sed -n 's/^BTG_RPC_PASSWORD=//p' "$rpc_auth")
    auth="$user:$password"
    if [[ ! $auth =~ ^[a-zA-Z0-9_]+:[a-zA-Z0-9_-]{32,128}$ ]]; then
      echo 'Expected URL-safe Core RPC credentials.' >&2
      exit 2
    fi
    # The WSL local fixture runs under root. Normal deployments use a dedicated account.
    if [[ $EUID == 0 && ${BTG_LOCAL_WSL_ROOT:-0} != 1 ]]; then
      echo 'Run ElectrumX under a dedicated unprivileged account.' >&2
      exit 2
    fi
    printf '%s\n' "$$" > "$run/electrumx-$network.pid"
    command=("$run/electrumx-venv/bin/electrumx_server")
    if [[ $network == notarynet ]]; then
      command=("$run/electrumx-venv/bin/python" "$here/electrumx-notarynet.py")
    fi
    exec env -i PATH=/usr/bin:/bin PYTHONUNBUFFERED=1 \
      COIN=BitcoinGold NET="$network" DB_ENGINE=leveldb \
      DB_DIRECTORY="$run/electrumx-$network" DAEMON_URL="http://$auth@127.0.0.1:$rpc_port/" \
      SERVICES="tcp://127.0.0.1:${BTG_ELECTRUM_PORT:-15001},rpc://127.0.0.1:${BTG_ELECTRUM_ADMIN_PORT:-15002}" REPORT_SERVICES= \
      PEER_DISCOVERY=self PEER_ANNOUNCE= CACHE_MB=128 ALLOW_ROOT="${BTG_LOCAL_WSL_ROOT:-}" \
      "${command[@]}"
    ;;
  *) echo 'Usage: electrumx.sh install WHEELHOUSE | serve' >&2; exit 2 ;;
esac
