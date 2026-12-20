# BTG Core backend

Select the matching Core build before using `start.sh`. Regtest and mainnet
use the maintenance build listed below. The private regtest run used
ElectrumX 2.0.0. Public mainnet runtime remains unqualified.

Testnet3 (`BTG_NETWORK=testnet`) and development notarynet require a separate
Core capture based on `a7331633a6cf2cea193807dbbea468be4f67ff66` with local
protocol changes. Check the [binary hashes](development-binaries.sha256)
and [source hashes](development-source.sha256) and follow the
[operator guide](../../NOTARYNET-OPERATOR.md). The base commit alone lacks
the captured changes.

## Maintenance build

- Source pin: `4ca55feaad7958d24593f0980aca20784eb54ebc`
- Daemon SHA256: `99860773d998c7cb3739ee0fc336e70b4e10a3c73bee618834212fd6ac773244`
- Retained daemon: `/path/to/reviewed/bgoldd`

The retained daemon and qualification artifacts are read-only. Use a separate
datadir and config for this fork. [`bitcoingold-regtest.conf.example`](bitcoingold-regtest.conf.example)
is loopback-only, disables wallet RPC, keeps the full block and transaction
indexes, and prevents regtest peer connections. Core's default cookie auth
remains available for local Mempool/CLI access. ElectrumX receives a separate
random `rpcauth` account because its daemon URL requires static credentials.
Keep its plaintext client credentials in a mode-0600 file inside a mode-0700
private datadir; never put them in this repository or a log.

## November 2026 regtest fixture

The first local run used these paths and ports under WSL Ubuntu 22.04.
They are historical settings and do not indicate a running service.

- Datadir: `/tmp/btg-mempool-core-regtest`
- Config: `/tmp/btg-mempool-core-regtest/bitcoingold.conf`
- RPC: `127.0.0.1:18389`
- P2P: `127.0.0.1:18390`
- Cookie: `/tmp/btg-mempool-core-regtest/regtest/.cookie`, user `__cookie__`
- ElectrumX credentials: `/tmp/btg-mempool-core-regtest/rpc-client.env`, keys
  `BTG_RPC_USER` and `BTG_RPC_PASSWORD`, user `btg_electrumx`

Both private files used mode 0600 and the datadir used mode 0700. The node
had no peers and used only synthetic regtest coins. To configure ElectrumX's
`DAEMON_URL`, read both values from the credentials file inside WSL and use
`http://<BTG_RPC_USER>:<BTG_RPC_PASSWORD>@127.0.0.1:18389/`. Do not print the
resolved URL. For Mempool/CLI on the same WSL host, use the cookie file or the
same local static account. Core rotates its cookie after restart; the
ElectrumX `rpcauth` account remains stable across restarts.

Regtest RPC/P2P ports are intentionally separate from the prior ElectrumX and
explorer qualifications. This network is disconnected: it proves BTG Core
identity, history/txindex behavior, and post-fork parsing, but does not contain
public mainnet history or imply a public service deployment.
