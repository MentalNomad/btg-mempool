import config from '../../config';
import bitcoinClient from './bitcoin-client';
import { verifyNotarynetIdentity } from './btg-notarizations';

const MAINNET_FORK_HASH = '00069578d7a76f82b2c7117c1334c7efa0ee308c7b848cf37e1e6d948dbf5140';
const REGTEST_ADDRESS = 'btgrt1qesds0quw8p774ngw2gewr695naxzneyylgr3nz';
const GENESIS = {
  testnet: '00000000e0781ebe24b91eedc293adfea2f557b53ec379e78959de3853e6f9f6',
  notarynet: '00000008819873e925422c1ff0f99f7cc9bbb232af63a077a480a3633bee1ef6',
};

/** Fail before opening the API if a different chain or a pruned node was configured. */
export async function verifyBtgCore(): Promise<void> {
  const network = config.MEMPOOL.NETWORK;
  if (config.MEMPOOL.BACKEND !== 'electrum' || !['mainnet', 'regtest', 'testnet', 'notarynet'].includes(network)) {
    throw new Error('Unsupported BTG network or address index mode');
  }
  const [info, node, indexes] = await Promise.all([
    bitcoinClient.getBlockchainInfo(),
    bitcoinClient.getNetworkInfo(),
    bitcoinClient.getIndexInfo(),
  ]);
  if (!/^\/Bitcoin Gold:/.test(node.subversion) ||
      info.chain !== ({ mainnet: 'main', testnet: 'test' }[network] || network) || info.pruned ||
      !indexes.txindex?.synced) {
    throw new Error('Expected an unpruned Bitcoin Gold Core node with a synchronized transaction index');
  }
  if (network === 'mainnet') {
    if (info.blocks < 491407 || await bitcoinClient.getBlockHash(491407) !== MAINNET_FORK_HASH) {
      throw new Error('Bitcoin Gold mainnet fork anchor is missing');
    }
  } else if (network === 'testnet' || network === 'notarynet') {
    if (await bitcoinClient.getBlockHash(0) !== GENESIS[network]) {
      throw new Error('BTG network genesis mismatch');
    }
    if (network === 'notarynet') {
      await verifyNotarynetIdentity();
    }
  } else if (!(await bitcoinClient.validateAddress(REGTEST_ADDRESS)).isvalid) {
    throw new Error('Bitcoin Gold regtest address check failed');
  }
}
