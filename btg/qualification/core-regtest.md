# BTG Core regtest qualification

## Pin and isolation

- BTG Core `v0.21.3.0-unk`, source `4ca55feaad7958d24593f0980aca20784eb54ebc`.
- `bgoldd` SHA256: `99860773d998c7cb3739ee0fc336e70b4e10a3c73bee618834212fd6ac773244`.
- Fresh WSL datadir: `/tmp/btg-mempool-core-regtest` (directory mode 0700).
- Loopback only: RPC `127.0.0.1:18389`, P2P `127.0.0.1:18390`.
- No network peers (`connections=0`); regtest `connect=0`.
- Wallet RPC disabled (`disablewallet=1`; `getwalletinfo` returns HTTP 404).
- Full history enabled (`prune=0`, `txindex=1`). `getindexinfo` reports
  `txindex.synced=true` at height 2002.
- Cookie RPC auth remains at `regtest/.cookie` (username `__cookie__`). A
  generated `rpcauth` account for ElectrumX is stored outside the repository.

## BTG identity and funded witness address

Core reports `/Bitcoin Gold:0.21.3/`, `chain=regtest`, and the expected
regtest genesis hash `0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206`.
Mined 2,002 synthetic blocks with Core's wallet-free `generatetoaddress` RPC
to this known BTG regtest P2WPKH address:

`btgrt1qesds0quw8p774ngw2gewr695naxzneyylgr3nz`

The block header changes from 141 bytes at height 1999 to 177 bytes at 2000
and 209 bytes at 2002, crossing BTG's established regtest fork boundary.
This distinguishes the BTG extended header from a generic Bitcoin regtest.

Coinbase transaction at height 1:

- Txid: `0f6ac6dfaeb2b30e0373e7b7a18b20e327cff0641974117244c6e7cb4a387995`
- Output 0: 50 BTG to the witness address above.
- `getrawtransaction` returned the 168-byte raw transaction after lookup by
  txid (confirming txindex retrieval); `gettxout` returned the 50 BTG UTXO
  with 2,002 confirmations.

## Reproduction notes

Use `bitcoingold-regtest.conf.example` with a fresh private datadir and the
retained pinned daemon. Add a locally generated `rpcauth` line only when
ElectrumX needs static RPC credentials. Keep its corresponding plaintext
client password outside tracked files. Mine to a synthetic address generated
for the BTG regtest network, then confirm wallet RPC is unavailable, txindex
is synced, and a height-2000+ header has BTG extended framing before attaching
indexers.

## Mempool and replacement-branch qualification

The prepared spend was submitted through the fork's Mempool endpoint
`POST /api/v1/tx`, confirmed in height 2003, then displaced from the active
chain by a two-node BTG reorg. The spend uses native BTG `SIGHASH_ALL|FORKID`
(`0x41`); Core's `testmempoolaccept` accepted it at 110 vbytes with a 10,000
satoshi fee.

- Old height-2003 block: `11d51f974f55df841990925fe7cd1ce70d9ea8364a8bd474d493130f1d917ae1`.
- Replacement height-2003 block: `138f74d9ca83c0f061a3f4ab1425dfc6b10b418675ce7fd3e2df00cfacdd8102`.
- Replacement height-2004 tip: `436aaabe7871735100b9e20ae6f01ce9b9e5fef930383e666a662f34d0a7b95b`.
- Both replacement blocks contain only their coinbase transaction. They pay a
  second synthetic witness address, `btgrt1qj2spud8qnkvexw0wnuhyny0pcft3ul54uduj55`.
- The comparison Core peer used separate RPC/P2P ports 18391/18392 and a
  fresh private datadir. Its local mempool was disabled on restart before
  mining so it did not include the test spend in the alternate branch.

Core's primary node adopted the stronger branch and returned the original
spend to its mempool. ElectrumX logged a reorg from height 2003, backed history
up to 2002, processed the two new blocks, and caught up to 2004. The Mempool
health endpoint returned HTTP 200, `ready`, protocol 1.4; its tip matched Core.
The candidate transaction status changed to `confirmed:false`, and its
4,999,990,000-satoshi output appeared as an unconfirmed address UTXO. The old
block appears as `valid-fork`; canonical height 2003 resolves to the new block.

At the aligned replacement tip, the confirmed receive to the replacement
mining address agrees across the APIs: the two coinbase transactions are
`f1602bdfc8ad087f337798e0003cadca753d183bf65f1bc5a22cea41226a8342` at height
2003 and `acf1584d3fdc9c057e2b8c9dc67b0f38e987af50369fa3fa18836d9540648626`
at height 2004. Each pays 610,351 satoshis; total received is 1,220,702
satoshis. Mempool and Blockbook report both canonical confirmations and
UTXOs. Bitcore's address endpoint reports both outputs and their confirmation
counts.

The original spend is available as unconfirmed through Mempool and Blockbook.
Blockbook reports `blockHeight=-1`, zero confirmations, `unconfirmedBalance`
4,999,990,000, and one unconfirmed transaction. Bitcore's confirmed-only
transaction/address endpoints return not-found/empty for this pending spend;
its tip and the replacement-chain coinbase/address results are aligned at
height 2004.

Blockbook was launched with `message_queue_binding` empty because this Core
instance was not configured with ZMQ. It initially remained at height 2003
after the branch changed. Restarting only that isolated comparator let it
detect the fork and replay to 2004. The project deployment should configure
Core's ZMQ block/transaction publishers when Blockbook must follow live
changes without a restart. The temporary Blockbook config and index, Bitcore
config, Mongo database, and second Core peer remain under
`/tmp/btg-mempool-explorer-compare` and `/tmp/btg-mempool-core-reorg-peer`.
