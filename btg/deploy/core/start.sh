#!/usr/bin/env bash
set -euo pipefail

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
artifacts=$(realpath -- "${1:?provide the directory containing pinned bgoldd and bgold-cli}")
network=${BTG_NETWORK:-regtest}
case "$network" in
  mainnet|regtest) checksums=binaries.sha256 ;;
  testnet|notarynet) checksums=development-binaries.sha256 ;;
  *) exit 2 ;;
esac
run=${BTG_CORE_DIR:-/tmp/btg-mempool-core-$network}

(cd -- "$artifacts" && sha256sum -c "$here/$checksums")
umask 077
mkdir -p -- "$run"
[[ $(stat -c %a "$run") == 700 ]] || { echo 'Core datadir must have mode 0700.' >&2; exit 2; }
config="$run/bitcoingold.conf"
if [[ ! -e $config ]]; then
  python3 - "$run" "$here" "$network" <<'PY'
import hashlib
import hmac
from pathlib import Path
import secrets
import sys

run, here = map(Path, sys.argv[1:3])
network = sys.argv[3]
credentials = run / "rpc-client.env"
if not credentials.exists():
    with credentials.open("x") as output:
        output.write("BTG_RPC_USER=btg_electrumx\n")
        output.write(f"BTG_RPC_PASSWORD={secrets.token_hex(32)}\n")
settings = dict(line.split("=", 1) for line in credentials.read_text().splitlines())
salt = secrets.token_hex(16)
digest = hmac.new(salt.encode(), settings["BTG_RPC_PASSWORD"].encode(), hashlib.sha256).hexdigest()
template = (here / f"bitcoingold-{network}.conf.example").read_text()
with (run / "bitcoingold.conf").open("x") as output:
    output.write(f"rpcauth={settings['BTG_RPC_USER']}:{salt}${digest}\n")
    output.write(template)
PY
fi

exec "$artifacts/bgoldd" "-datadir=$run" "-conf=$config" -daemon
