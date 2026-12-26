# Run Bitcoin Gold Explorer locally

The qualification target is Linux x86-64 on Ubuntu 22.04 in WSL2. The original
mainnet/regtest profiles share default ports; override ports to run profiles
together. See [Testnet3 and notarynet](NOTARYNET-OPERATOR.md) for the separate
instances and their combined qualification.
The profiles use separate Core data, ElectrumX indexes, MariaDB volumes, and
frontend build outputs. The first candidate uses Mempool's native Electrum
mode with the protocol 1.4 address index.

## From the local release archive

Check the accompanying SHA-256 file, extract the archive, and enter the
`btg-mempool` directory. You need Docker, curl, OpenSSL, `xz-utils`,
and Python 3.10 with `venv`. Ubuntu 22.04 runtime packages for the pinned
Core and indexer are `libboost-filesystem1.74.0`, `libboost-thread1.74.0`,
`libevent-2.1-7`, `libevent-pthreads-2.1-7`, `libzmq5`, `libb2-1`,
`libstdc++6`, and `libleveldb1d`. Check both Core executables with `ldd`
on the deployment host. Docker resolves the two service images by digest.
Preload those images from a trusted registry if the target has no internet
access. Use a dedicated account with exclusive access to the Core data and
the application state. Persist those directories on a Linux filesystem.

```bash
export BTG_NETWORK=regtest
export BTG_BUILD_DIR="$PWD"
export BTG_CORE_DIR=/tmp/btg-mempool-core-regtest
export BTG_RUN_DIR=/tmp/btg-mempool-run
echo '6170b2d474e1c626f43cff3adc118df9fe3b573258a4fc3d850c8dbc6b079bbd  node-v26.12.1-linux-x64.tar.xz' | sha256sum -c -
tar -xf node-v26.12.1-linux-x64.tar.xz
bash deploy/core/start.sh "$PWD/core"
timeout 120 bash -c 'until python3 deploy/core/rpc.py getindexinfo 2>/dev/null |
  python3 -c "import json,sys; assert json.load(sys.stdin).get(\"txindex\", {}).get(\"synced\")" 2>/dev/null;
  do sleep 2; done'
bash deploy/database.sh
timeout 120 bash -c 'until test "$(docker inspect --format "{{.State.Health.Status}}" btg-mempool-mariadb)" = healthy;
  do sleep 2; done'
bash deploy/electrumx.sh install "$PWD/wheelhouse"
```

For a disposable regtest, create the witness fixture once on a fresh chain.
The Core wallet is disabled and the test address has no monetary value.

```bash
python3 deploy/core/rpc.py generatetoaddress 2002 '"btgrt1qesds0quw8p774ngw2gewr695naxzneyylgr3nz"'
```

Start each foreground service in its own terminal or service supervisor with
the same exported variables. Core automatically creates its private RPC
cookie. ElectrumX uses the random account provisioned in the Core directory.
MariaDB generates a separate root and application password in the run
directory. The filesystem permissions on those directories restrict access.

```bash
# On the root-only WSL qualification distribution, first export BTG_LOCAL_WSL_ROOT=1.
bash deploy/electrumx.sh serve
# In a second terminal
bash deploy/backend.sh
# Once the address-index health endpoint reports ready
bash deploy/frontend.sh
bash deploy/health.sh
```

The frontend is at `http://127.0.0.1:18880`. Mempool API 18999, Core RPC
18389, Electrum TCP 15001 and admin 15002, and MariaDB 13316 all bind loopback.
Regtest P2P 18390 is available for explicitly connected private peers. On the
qualification WSL distribution the default user is root, so ElectrumX required
`BTG_LOCAL_WSL_ROOT=1` for that fixture. Use an unprivileged account for a
persistent deployment. Copy the archive checksum and corresponding source
with any local release copy.

## Build from this checkout

Packaging also needs separately supplied Core and ElectrumX artifacts
in `BTG_PACKAGE_INPUTS` and the qualification evidence directory.
The public source comparison omits those inputs.

```bash
export BTG_NETWORK=regtest
export BTG_BUILD_DIR="$(mktemp -d /tmp/btg-mempool-build.XXXXXXXX)"
bash btg/deploy/build-backend.sh
bash btg/deploy/build-frontend.sh
bash btg/deploy/package.sh "${BTG_PACKAGE_INPUTS:?set the qualified input directory}"
```

Run from the committed checkout and a fresh build directory for release
builds. The package carries the compiled backend, production npm modules,
frontend files, pinned Node archive, offline ElectrumX wheels, and Core
binaries and source. Build steps use pinned inputs. The package script
normalizes archive ordering, owner, group, and timestamps.

For a mainnet build, set `BTG_NETWORK=mainnet`, set distinct persistent
directories for `BTG_CORE_DIR` and `BTG_RUN_DIR`, and use the mainnet frontend
build. For the database wait command, use `btg-mempool-mariadb-mainnet`.
The mainnet backend checks Core's BTG fork hash at height 491407, an
unpruned chain, and a synchronized transaction index. Allow Core and the
ElectrumX index to catch up before opening the frontend. The included regtest
measurements apply to the synthetic chain.

## Health, backup, and reindex

- Run `deploy/health.sh` after startup and maintenance. It checks MariaDB,
  the Core tip exposed by the proxy, and the ElectrumX header against Core.
  Indexed address requests return HTTP 503 while the two tips disagree.
  Core-backed block and transaction data use Core directly.
- Back up private configuration and credentials with restricted access.
  Stop the backend before a consistent database backup. Take a MariaDB
  logical dump using `mariadb-dump --single-transaction` from the database
  container and restore to a fresh instance using `mariadb`. Keep dumps in
  a private directory. Use the root password file mounted in the container
  and pass it through a client defaults file or a scoped environment.
- Stop ElectrumX before copying its LevelDB directory. Restore only to the
  same pinned server and chain. To rebuild, move the old index aside and
  restart ElectrumX with an empty directory. Core remains the source of truth.
- To rebuild the Mempool database, start the pinned container with a fresh
  volume and let the backend run its migrations and block indexing. Keep the
  old volume for rollback. The application cache is disposable while the
  backend is stopped.
- For Core history recovery, preserve the config and data, then rebuild an
  isolated datadir using the pinned binaries and `-reindex` or a verified
  full resync. Keep `txindex=1` and `prune=0`. Check `getindexinfo` and the
  chain anchor before reconnecting.

The deployment exposes on-chain amounts and observed fee statistics in BTG
and its smallest unit. Projections, fee recommendations, replacement/package
views, Fiat, Lightning and Bitcoin mining-pool services are disabled. Native
Electrum mode gives net balances, history, UTXOs and proofs. Its Core outspend
lookup provides spent state without spender identity. Address chart history
that requires an Esplora transaction summary is outside this profile.
