# Bitcoin Gold Mempool explorer

## BTG contributor and upstream credit

[MentalNomad](https://github.com/MentalNomad) contributed the Bitcoin Gold adaptation and source snapshot. GPT Astra performed substantial coding work on the BTG changes. The bulk of the code was forked from [Mempool](https://github.com/mempool/mempool), whose authors retain credit for their work. Upstream copyright and licensing notices are retained. See [LICENSE](LICENSE) and [COPYING.md](COPYING.md). The snapshot was prepared on 2026-12-19 for review.

This fork builds on [Mempool v3.3.2](https://github.com/mempool/mempool/releases/tag/v3.3.2)
at `9b75f724f8002fdb78d6e6e5ba004cc75b06bf51`. Use the BTG profiles below.
The original Mempool installation instructions follow for upstream reference.
They describe Bitcoin services and do not configure a Bitcoin Gold node.

**Review only.** This draft adds reorg reconciliation, orphan status, BTG
search and branch-switch fixes to the public comparison. Deployment still
requires a full stack run with real nodes, index catch-up and browser checks.

### Regression checks

Use the [pinned dependencies](btg/SOURCES.md). In `frontend`, run
`npm ci --ignore-scripts`, then `npm run test:btg`. These tests exercise the
WebSocket receiver, Angular forms, network links, hash routing and delayed
notarynet responses with controlled inputs.

From a built `backend` with its native module and locked dependencies,
run `npm test -- --runInBand --forceExit`. For the SQL checks, use an
isolated checkout and a disposable test database with
`npm run test:integration`. The integration suite clears test tables.
The [BTG reorg cases](backend/src/__integration_tests__/btg-reorg.test.ts)
use real SQL with simulated Core responses.

| Local profile | Historical coverage |
| --- | --- |
| [Regtest](btg/qualification/RESULTS.md) | Private chain, transactions, fees, reorg, reconnect and browser checks |
| [Testnet3](btg/NOTARYNET-OPERATOR.md) | Isolated genesis indexing and browser navigation |
| [Development notarynet](btg/NOTARYNET-OPERATOR.md#qualification-and-limits) | 55 BTG headers, older lookups, branch changes, reorgs and restarts |

These records describe November 2026 tests of local Linux x86-64 archives.
Public mainnet runtime and capacity, public Testnet3 history, final notarynet
authority and discovery, and contextual proof of BTG chain membership remain
open. The Electrum profile exposes net balances and history. Core outspend
responses lack spender identities. See the [network limits](btg/DEPLOYMENT.md#health-backup-and-reindex)
before using wallet-facing APIs.

## Build and check the BTG fork

Use a clean checkout on Ubuntu 22.04 x86-64 or WSL2, with Bash, Git, rsync,
curl, OpenSSL, Python 3.10, xz and Docker. The scripts pin Node 26.12.1,
npm 11.20.0 and Rust 1.84.1. The first build needs the pinned toolchain,
package registries and container image. See [source and dependency pins](btg/SOURCES.md).

```bash
export BTG_NETWORK=notarynet  # or testnet, regtest, mainnet
export BTG_BUILD_DIR="$(mktemp -d /tmp/btg-mempool-build.XXXXXXXX)"
bash btg/deploy/build-backend.sh
bash btg/deploy/build-frontend.sh
export PATH="$BTG_BUILD_DIR/node-v26.12.1-linux-x64/bin:$PATH"
(cd "$BTG_BUILD_DIR/backend" && npm test -- --runInBand --coverage=false --runTestsByPath src/__tests__/api/btg-notarizations.test.ts)
```

For the full backend suite, copy `docker/backend` to
`$BTG_BUILD_DIR/docker/backend` for its configuration tests. Run
`npm test -- --runInBand --forceExit` in the staged backend. These tests
are separate from the live five-service qualification.

## Use a local archive

Verify its companion SHA-256 file and extract it into a dedicated directory.
Follow the [regtest instructions](btg/DEPLOYMENT.md) or the
[Testnet3 and notarynet instructions](btg/NOTARYNET-OPERATOR.md#clean-start-from-an-archive).
Each profile needs its own wallet-disabled, unpruned Core with a synchronized
transaction index, ElectrumX 2.0.0, MariaDB 11.4.13, backend and web server.
The two development profiles require the exact captured Core build.

After startup, run `bash deploy/health.sh` from the extracted directory with
that profile's environment. The paired profiles use Testnet3 on loopback
port 28881 and notarynet on 28880. Open `/notarizations` on notarynet to
inspect the latest 50 entries. For an older BTG height, use
`/notarizations?height=972514` or `GET /api/v1/notarizations?height=972514`.
The sample height requires the corresponding evidence. Weight is the exact
decimal square of the depth from the first active inclusion.

The fork retains the upstream [AGPL license](LICENSE) and [notices](COPYING.md).
Packaged frontends serve their corresponding source at `/source.tar.gz`.

---

# The Mempool Open Source Project® [![mempool](https://img.shields.io/endpoint?url=https://dashboard.cypress.io/badge/simple/ry4br7/master&style=flat-square)](https://dashboard.cypress.io/projects/ry4br7/runs)

https://user-images.githubusercontent.com/93150691/226236121-375ea64f-b4a1-4cc0-8fad-a6fb33226840.mp4

<br>

Mempool is the fully-featured mempool visualizer, explorer, and API service running at [mempool.space](https://mempool.space/). 

It is an open-source project developed and operated for the benefit of the Bitcoin community, with a focus on the emerging transaction fee market that is evolving Bitcoin into a multi-layer ecosystem.

# Installation Methods

Mempool can be self-hosted on a wide variety of your own hardware, ranging from a simple one-click installation on a Raspberry Pi full-node distro all the way to a robust production instance on a powerful FreeBSD server. 

Most people should use a <a href="#one-click-installation">one-click install method</a>.

Other install methods are meant for developers and others with experience managing servers. If you want support for your own production instance of Mempool, or if you'd like to have your own instance of Mempool run by the mempool.space team on their own global ISP infrastructure—check out <a href="https://mempool.space/enterprise" target="_blank">Mempool Enterprise®</a>.

<a id="one-click-installation"></a>
## One-Click Installation

Mempool can be conveniently installed on the following full-node distros: 
- [Umbrel](https://github.com/getumbrel/umbrel)
- [RaspiBlitz](https://github.com/rootzoll/raspiblitz)
- [RoninDojo](https://code.samourai.io/ronindojo/RoninDojo)
- [myNode](https://github.com/mynodebtc/mynode)
- [StartOS](https://github.com/Start9Labs/start-os)
- [nix-bitcoin](https://github.com/fort-nix/nix-bitcoin/blob/a1eacce6768ca4894f365af8f79be5bbd594e1c3/examples/configuration.nix#L129)

**We highly recommend you deploy your own Mempool instance this way.** No matter which option you pick, you'll be able to get your own fully-sovereign instance of Mempool up quickly without needing to fiddle with any settings.

## Advanced Installation Methods

Mempool can be installed in other ways too, but we only recommend doing so if you're a developer, have experience managing servers, or otherwise know what you're doing.

- See the [`docker/`](./docker/) directory for instructions on deploying Mempool with Docker.
- See the [`backend/`](./backend/) and [`frontend/`](./frontend/) directories for manual install instructions oriented for developers.
- See the [`production/`](./production/) directory for guidance on setting up a more serious Mempool instance designed for high performance at scale.

## Comparison scope

This source comparison derives from the [public BTG snapshot](https://github.com/MentalNomad/btg-mempool/commit/4ba15d0043e0a1955c76361d30cb3be4a9eab95e).
The review branches omit repository automation and editor settings. The port
excludes the signing fixture and uses explicit paths for external test inputs.
The Core captures, ElectrumX wheels and qualification evidence required to
build a complete deployment package are outside this source comparison.
