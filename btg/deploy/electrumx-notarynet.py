#!/usr/bin/env python3
"""Project-local ElectrumX 2.0.0 coin definition for the pinned BTG notarynet.

Uses the upstream BitcoinGold serializer and hash rules. The notary chain
activates the extended BTG header at height 1 and has a distinct genesis.
The authenticated Mempool evidence consumer additionally checks its challenge.
"""
import sys

from electrumx.lib import coins
from electrumx.cli.electrumx_server import main


class BitcoinGoldNotarynet(coins.BitcoinGoldTestnet):
    NET = "notarynet"
    GENESIS_HASH = "00000008819873e925422c1ff0f99f7cc9bbb232af63a077a480a3633bee1ef6"
    RPC_PORT = 38432
    PEERS = []


# Upstream discovers coin classes from its coins module, without a plugin API.
coins.BitcoinGoldNotarynet = BitcoinGoldNotarynet
if __name__ == "__main__":
    sys.exit(main())
