# Local qualification

The five services ran together on 6 November 2026 in Ubuntu 22.04 on WSL2.
The browser used the local nginx proxy, Mempool used MariaDB and ElectrumX,
and both Mempool and ElectrumX queried the isolated wallet-disabled BTG Core.
The Core transaction index completed. The fresh Mempool database indexed
the synthetic chain through height 2002 in about 17 seconds after the
eight recent blocks had loaded.

## Chain, transactions, and fees

- `history.py` verified mainnet blocks 491406, 491407, 536199, and 536200
  with the pinned ElectrumX parser and fixtures independently retained by
  Blockbook. It matched the block hashes, transaction counts, coinbase
  txids, header SHA-256s, and transaction Merkle roots. Header sizes were
  141, 1487, 1487, and 241 bytes respectively. It observed witness-bearing
  transactions on the retained fixtures.
- `live.py` compared the actual Core and Mempool raw block and header
  bytes at regtest heights 1999, 2000, and 2002. It verified P2WPKH, P2PKH,
  and P2SH address lookups, rejected the Bitcoin regtest address prefix,
  checked the history cursor at the first transaction, and reconstructed
  the confirmed coinbase Merkle root from the Electrum proof.
- Core reported a minimum relay fee of 0.00001 BTG per kvB and no smart
  fee estimate on the synthetic chain. A real ForkID-signed witness
  transaction used a fee of 10,000 smallest units, a serialized size of
  191 bytes, and a Core virtual size of 110 vB. Mempool reported 10,000
  units and 90.909 units/vB in the mined block summary after restart.
  Projected blocks, fee recommendations, replacement/package views,
  and Bitcoin's difficulty adjustment endpoint remained disabled.

## Index, reorg, and browser

- At height 2003, Core, Mempool, Blockbook, and Bitcore agreed on the
  confirmed spend and the receiver's 4,999,990,000-unit output. The
  comparison explorers used separate disposable runtimes.
- A second Core produced a stronger branch through height 2004.
  ElectrumX rolled back to 2002 and indexed the replacement chain.
  Mempool followed the canonical tip, retained the old block as a fork,
  and exposed the displaced transaction and receiving UTXO as unconfirmed.
  The temporary poll-only Blockbook comparator needed a restart to reach
  the replacement tip. Bitcore's confirmed history omitted the displaced
  spend once it reached the replacement tip.
- A manual retreat without a replacement left ElectrumX on the old tip.
  The alignment gate returned 503 during index unavailability. During
  the ElectrumX stop/restart test, block lookups continued and Mempool
  reconnected on protocol 1.4 without restarting its process.
- The headless Edge test navigated the real home, block, transaction,
  and address pages. It observed HTTP 200 for those page APIs, WebSocket
  status 101, no uncaught browser errors, and no external origins.
- Upstream backend unit tests passed 16 of 16. The suite needed its
  Docker config fixtures and the upstream Jest force-exit option to close.

## Resource sample

The local process sample at regtest height 2004 was about 82 MiB RSS for
Core, 44 MiB for ElectrumX, and 103 MiB for Mempool. The preceding Docker
sample reported 117 MiB for MariaDB and 5 MiB for nginx. Core used 19 MiB
on disk, including preallocation. Compiled backend and frontend files
occupied 1.7 MiB and 20 MiB before bundling dependencies and source.
These are small-chain measurements. Mainnet synchronization and mainnet
capacity were outside the runtime measurements.

## Deployment archive rehearsal

- Archive commit `5af2e1330e5704071c47ffa2e50b620790e68e97`. Two packaging
  runs produced SHA-256
  `c2454aaa58d684b9f017516375d3fa4d68d3b6d435ffda9db1cbdb0975d51241`.
  The browser's source download matched the extracted source archive.
- The extracted package started a new wallet-disabled Core, a new
  ElectrumX index from the offline wheels, and a separate MariaDB volume.
  Mempool and nginx started from the extracted runtime files. Both Docker
  health checks passed and the packaged stack agreed at height 2002.
  The project listeners bound to IPv4 loopback.
- The live API and browser probes passed again on the extracted package.
  The retained JSON files are `btg/artifacts/live-regtest.json` and
  `btg/artifacts/browser-regtest-final.json`. Fresh Core storage was 18 MiB,
  the ElectrumX index used 4.5 MiB, and MariaDB used 178 MiB on disk.
- Packaging from this Windows checkout in WSL used
  `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.autocrlf GIT_CONFIG_VALUE_0=true`
  for Git's clean-source check. This matches the Windows checkout policy.
