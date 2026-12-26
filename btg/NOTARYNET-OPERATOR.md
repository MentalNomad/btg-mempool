# BTG Testnet3 and notarynet

The two profiles run independent Core nodes, ElectrumX indexes, MariaDB
databases, Mempool backends and frontends. Network selection follows explicitly
configured instance URLs. On notarynet, `/notarizations` shows observed BTG
chains and the latest 50 unique notarizations in first active inclusion order.
Height and hash queries search the complete ingested evidence, beyond that
window. Automatic selection follows the highest observed BTG tip, with
hash order breaking ties. Selecting a branch pins its anchor until you
remove it or a reorg retracts it. Height queries follow that anchor.
Hash queries search all ingested notes, including other branches.

Depth = current notarynet snapshot height − first active inclusion height + 1.
Weight = Depth² with WP = 2, returned as an exact decimal string. Recognition
rules are excluded. Duplicates retain the first active inclusion; a notarynet
reorg can retract that inclusion and change Weight.

## Pinned node and address index

Use the captured development Core for these two profiles, rather than the
21.3 maintenance binary used by the mainnet/regtest profiles. Its source base
is `a7331633a6cf2cea193807dbbea468be4f67ff66`, with uncommitted protocol changes.
The base commit alone does not reproduce it. The package includes its exact
source snapshot, patch, binaries and license. Checksums are in
`deploy/core/development-{binaries,source}.sha256`.

ElectrumX remains 2.0.0, source `280cb339aa158e099eb936033eecd15719770651`.
`deploy/electrumx-notarynet.py` adds a local coin subclass with the provisional
notarynet genesis and the existing test-chain address versions, inheriting
the upstream BTG extended-header and transaction parser. It changes no shared
installation. Native Mempool Electrum mode was exercised against this wrapper,
including real header, history, UTXO, transaction, reconnect and restart checks.
An Esplora or Blockbook substitution is not used.

Startup requires unpruned Core, wallet disabled and a synchronized `txindex`.
Testnet3 verifies chain `test` and genesis
`00000000e0781ebe24b91eedc293adfea2f557b53ec379e78959de3853e6f9f6`.
Notarynet verifies chain `notarynet`, genesis
`00000008819873e925422c1ff0f99f7cc9bbb232af63a077a480a3633bee1ef6`,
and the hash of the configured serialized signing challenge. Set
`BTG_NOTARYNET_CHALLENGE` to the node's `blocksigningchallenge` script; both
development defaults are `51`. Bech32 prefixes are `tbtg` and `tnbtg`.

## Clean start from an archive

Use Ubuntu 22.04 Linux x86-64 and the prerequisites in [DEPLOYMENT.md](DEPLOYMENT.md).
Verify the archive checksum and extract into a new private directory. Use a
different terminal/supervisor environment for each network. Start with:

```bash
export BTG_NETWORK=notarynet  # use testnet in the other instance
export BTG_BUILD_DIR="$PWD"
export BTG_CORE_DIR="$HOME/.local/state/btg-mempool/$BTG_NETWORK/core"
export BTG_RUN_DIR="$HOME/.local/state/btg-mempool/$BTG_NETWORK/run"
case "$BTG_NETWORK" in
  notarynet)
    export BTG_CORE_RPC_PORT=38432 BTG_API_PORT=28999
    export BTG_ELECTRUM_PORT=28501 BTG_ELECTRUM_ADMIN_PORT=28502
    export BTG_DATABASE_PORT=28316 BTG_FRONTEND_PORT=28880 ;;
  testnet)
    export BTG_CORE_RPC_PORT=18332 BTG_API_PORT=29000
    export BTG_ELECTRUM_PORT=28511 BTG_ELECTRUM_ADMIN_PORT=28512
    export BTG_DATABASE_PORT=28317 BTG_FRONTEND_PORT=28881 ;;
esac
(cd core && sha256sum -c ../deploy/core/development-source.sha256)
echo '6170b2d474e1c626f43cff3adc118df9fe3b573258a4fc3d850c8dbc6b079bbd  node-v26.12.1-linux-x64.tar.xz' | sha256sum -c -
tar -xf node-v26.12.1-linux-x64.tar.xz
bash deploy/core/start.sh "$PWD/core"
python3 deploy/core/rpc.py getindexinfo
bash deploy/database.sh
bash deploy/electrumx.sh install "$PWD/wheelhouse"
```

Check source inputs from their directory with
`(cd core && sha256sum -c ../deploy/core/development-source.sha256)`;
the matching executable check is performed by `core/start.sh`. Wait for
`txindex.synced=true` and MariaDB's Docker health status before starting
`deploy/electrumx.sh serve` and `deploy/backend.sh` in separate terminals with
the same variables. Once `/api/v1/address-index/health` is ready, start
`deploy/frontend.sh`, then `deploy/health.sh`. On the root-only qualification
WSL distribution ElectrumX additionally uses `BTG_LOCAL_WSL_ROOT=1`.

Every data path is network-specific. Core RPC, database, Electrum and HTTP
listeners bind loopback. Core creates a private cookie and random indexer
RPC account; MariaDB creates separate private credentials under the run
directory. Do not copy runtime credentials into source or browser config.
The notarynet template disables peer discovery and needs an explicitly chosen
private peer or matching development miner. Testnet3 peer synchronization is
an operator step. No public authority or seed configuration is supplied.

The supplied frontend profiles link `http://127.0.0.1:28880/` and
`http://127.0.0.1:28881/`. For other origins, build with
`BTG_NETWORK_LINKS_JSON='{"mainnet":"","testnet":"...","notarynet":"..."}'`.
Leave unavailable networks empty. Frontend API requests always use the local
instance's backend. BTC market data, recommended fees, projected blocks,
replacement/package views, accelerator, Lightning and mining services remain
disabled for these profiles.

## RPC and API contract

Only the backend calls authenticated version-1 `getnotarizationstatus` and
`getnotarizationfeed`. Public `GET /api/v1/notarizations` accepts `chain`
(a known BTG anchor), either `height` or `hash`, and `chainOffset` (50 chains
per page). It verifies source identity, snapshot alignment, canonical extended
header hash, embedded BTG height, actual parent hash and first inclusion
fields. Connected branches follow parent links, not height adjacency alone.

Refreshes ingest at most four pages of 100 records and at most 1,000 scanned
notary blocks per page. Until a snapshot is fully covered, HTTP 503 has
`status=syncing` and explicit cursor progress, with no partial weights.
Missing BTG ancestry is a separate `lookup.status=gap`; it is not indexing
progress. Reorgs reset evidence when the prior snapshot ceases to be an
ancestor. Restart rebuilds the bounded in-memory evidence cache from Core.
The 100,000 unique-record limit returns an explicit unavailable error instead
of silently trimming older history. Invalid queries return 400; unknown
anchors return 404. Source errors do not expose RPC credentials.

Back up Core data and private config, Electrum data and MariaDB using the
procedures in [DEPLOYMENT.md](DEPLOYMENT.md). Stop each network's own services
before a consistent filesystem snapshot. Preserve its challenge with backups.
For an address-index rebuild, stop only that network's Electrum process, move
its `electrumx-$BTG_NETWORK` directory aside and replay against unpruned Core.
For evidence-index recovery use the pinned Core's supported index rebuild
procedure and wait for `getnotarizationstatus.status=ready`; the Mempool
cache needs no separate backup and rebuilds automatically. Never apply
reset/reindex commands to sibling explorer or Core data directories.

## Qualification and limits

The historical run used separately retained qualification evidence.
The public source comparison excludes that evidence. The source driver
`btg/qualification/notarynet.py` requires a fresh `BTG_NOTARY_WORK`,
the Core capture directory in `BTG_DEVELOPMENT_CORE_INPUTS` and the
fixture JSON path in `BTG_NOTARY_FIXTURES`. Run the optional live browser
driver in the same Linux environment with these variables set. The driver
reserves fixed loopback ports and container names. Check that they are free
before using it. The fixture
uses separate RPC ports 28432 and 28433 for notarynet and Testnet3.

1. Set `BTG_BUILD_DIR="$BTG_NOTARY_WORK/build"`. Build the backend once and
   the frontend for each profile. Extract a verified development archive
   under `$BTG_NOTARY_WORK/package` so `install` finds
   `package/btg-mempool/wheelhouse`.
2. Run `prepare` once on fresh Core directories, then `install`. Start the
   foreground `electrumx` and `backend` actions with `--network notarynet`
   and `--network testnet` in separate terminals. For each frontend, use
   the corresponding API and web ports above and set
   `BTG_RUN_DIR="$BTG_NOTARY_WORK/$BTG_NETWORK/run"`.
3. Run `qualify` once. It mines and reorganizes disposable fixture blocks.
   `restart-core` restarts only the two fixture nodes. To repeat the full
   November restart check, also restart the two fixture databases, Electrum
   processes and backends. Run `verify-restart` before changing the tip
   again, then `verify-address`. The verification compares saved results
   and index health. It cannot establish which processes were restarted.

The fixture uses a separately qualified Core capture and authentic BTG
headers at 972514–972568. Package construction uses
`BTG_DEVELOPMENT_CORE_INPUTS` pointing to that captured source/binary directory.

The real run covered 55 header notes, inclusion order different from BTG
height order, latest 50, older-height/hash queries, ancestry gaps, 1,002 empty
notary blocks, first-inclusion duplicates, disconnected fragments, replacement
branches and persisted Core/MariaDB/Electrum/backend restarts. At notary height
1,060, BTG height 972514 had Depth 1,060 and exact Weight `1123600`.
The address check compared the count of 1,060 UTXOs and total of 53,000 BTG
with the fixture rewards. It checked the first outpoint directly against
Core and sampled ten confirmed history entries. Testnet3 genesis indexed
through the actual stack. Browser checks exercised navigation, both networks,
query recovery, live snapshot extension and automatic recovery after a pinned
anchor was retracted. Browser requests stayed on the two local origins.

Source checks, unit tests and builds accompany this run; independent Sol
review inspected chain parsing, fee/index logic and service boundaries.
The evidence source reports `intrinsic-pow`. It does not establish contextual
checkpoint validation or public BTG chain membership. Public Testnet3 history,
final notarynet authority/discovery, pre-536200 evidence headers and large
production-scale evidence ingestion remain unqualified. Ordinary historical
BTG block parsing retains the earlier fork-boundary qualification. NoteNet
support is outside this candidate. Sibling projects and existing services
were kept read-only and unchanged.
