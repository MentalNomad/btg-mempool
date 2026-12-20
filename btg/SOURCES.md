# Source and dependency pins

The initial BTG changes are dated 6 November 2026; Testnet3/notarynet additions
are dated 13 November 2026. The fork retains the upstream
`LICENSE`, `COPYING.md`, notices, and contributor credits. The frontend
offers the exact committed source at `/source.tar.gz` from its About page.

| Component | Pin |
| --- | --- |
| Mempool | [v3.3.2](https://github.com/mempool/mempool/releases/tag/v3.3.2), signed annotated tag `a6704491144f1bd912481910d5ea578dbd1f9557`, source `9b75f724f8002fdb78d6e6e5ba004cc75b06bf51` |
| JavaScript dependencies | Upstream `backend/package-lock.json` and `frontend/package-lock.json`, installed with `npm ci`; Electrum client 1.1.9 |
| Node and npm | Node 26.12.1 Linux x64, npm 11.20.0, Node archive SHA-256 `6170b2d474e1c626f43cff3adc118df9fe3b573258a4fc3d850c8dbc6b079bbd` |
| Rust native dependency | Rust 1.84.1 builder `rust@sha256:738ae99a3d75623f41e6882566b4ef37e38a9840244a47efd4a0ca22e9628b88`, N-API CLI 2.18.0, upstream `rust/gbt/Cargo.lock` enforced with `--locked` |
| BTG Core | 21.3 maintenance source `4ca55feaad7958d24593f0980aca20784eb54ebc`; binaries and license from the local qualification archive, checked against `deploy/core/binaries.sha256` |
| Development Core for Testnet3/notarynet | Base `a7331633a6cf2cea193807dbbea468be4f67ff66` plus captured protocol changes; exact source archive SHA-256 `31c86a5d23a05858ea7404a479633589797bcf683d863b33de0ca1a38b4aa0e7`, patch `9806767f23af4a0718e7cafdd4c71371f9a5c0d0be85bc992e80f86e633d9c40`, daemon `a18f0ee2aaae513bc74c375575da4d5103f53d42134e4e2554fa98210556305b`. Full manifests in `deploy/core/development-*.sha256`; source, patch and license carried in these packages. |
| ElectrumX | [2.0.0](https://github.com/spesmilo/electrumx/tree/2.0.0), annotated tag `dbc236c8eee2358743610a241cab86679cc47f91`, source `280cb339aa158e099eb936033eecd15719770651`, LevelDB. Python package hashes in `deploy/electrumx-requirements.lock`. Selected the previously BTG-qualified release for the first candidate. |
| MariaDB | 11.4.13 `mariadb@sha256:d1891ede5a559f1086f55053bb8cc1569b0298338c4d72d71725a7f74f6ba620` |
| nginx | 1.30.6 `nginx@sha256:583b7f2fce1cdb8da5ad5c39ebd3c33b98b87d493190e548bdee1fa8c619c311` |
| Qualified host | Ubuntu 22.04 x86-64 in WSL2, Python 3.10.12, glibc `2.35-0ubuntu3.15`, LevelDB `1.23-3build1`, Docker 29.1.3 |

The Core and ElectrumX Git bundles in the package preserve their corresponding
source and notices. The local ElectrumX wheelhouse is a checked offline input.
Historical mainnet block and header fixtures are read from the Blockbook
and ElectrumX qualification projects using the paths documented in the runbook.

Notarynet implementation follows the read-only reference contract documented
in `../btg-explorers/NOTARYNET-OPERATOR.md` and its evidence. References were
Bitcore `f1d82ace12e75d465c5c6453157d6ed5756cbf68` and Blockbook
`0ca72af17a1233525c6304b07de34b220b9dc053`. The backend implementation is
independent and records the MIT Bitcore reference in its attribution comment.
The ElectrumX notarynet subclass is project-local; all locked dependency
versions remain unchanged. See [operator guide](NOTARYNET-OPERATOR.md) for
qualified behavior and remaining limits.
