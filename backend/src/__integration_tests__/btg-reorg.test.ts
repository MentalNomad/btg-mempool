import config from '../config';
import DB from '../database';
import api, { bitcoinCoreApi } from '../api/bitcoin/bitcoin-api-factory';
import client from '../api/bitcoin/bitcoin-client';
import routes from '../api/bitcoin/bitcoin.routes';
import blocks from '../api/blocks';
import chainTips from '../api/chain-tips';
import websocket from '../api/websocket-handler';
import indexer from '../indexer';
import repo from '../repositories/BlocksRepository';
import { BlockExtended } from '../mempool.interfaces';
import { cleanupTestData, insertTestBlock, insertTestPool, setupTestDatabase, waitForDatabase } from './test-helpers';

const hash = (n: number) => n.toString(16).padStart(64, '0');
const old = hash(12);
const winner = hash(112);
const original = { ...config.MEMPOOL };
let tip: number;
let poolId: number;
let active: string;
let sample: BlockExtended;
const at = async (height: number) => {
  if (height < 0 || height > tip) throw new Error('height out of range');
  return height === 12 ? active : hash(height);
};

async function seed(height: number, id = hash(height)) {
  await insertTestBlock({ height, hash: id, poolId });
  await DB.query('UPDATE blocks SET previous_block_hash = ? WHERE hash = ?', [hash(height - 1), id]);
}

async function readBlock(id: string) {
  const json = jest.fn();
  const setHeader = jest.fn();
  await (routes as any).getBlock({ params: { hash: id } }, { json, setHeader });
  expect(setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  return json.mock.calls[0][0];
}

describe('BTG reorgs with a persistent block index', () => {
  beforeAll(async () => {
    await waitForDatabase();
    await setupTestDatabase();
  }, 120000);

  beforeEach(async () => {
    await cleanupTestData();
    Object.assign(config.MEMPOOL, {
      BTG: true, NETWORK: 'regtest', INITIAL_BLOCKS_AMOUNT: 1, INDEXING_BLOCKS_AMOUNT: 2,
      CPFP_INDEXING: false, AUDIT: false, BLOCKS_SUMMARIES_INDEXING: false,
    });
    blocks.setBlocks([]);
    blocks.setBlockSummaries([]);
    tip = 12;
    active = winner;
    poolId = await insertTestPool({ id: 1, name: 'Unknown', slug: 'unknown' });
    await seed(11);
    await seed(12);
    sample = (await repo.$getBlockByHash(old))!;
    jest.spyOn(api, '$getBlockHash').mockImplementation(at);
    jest.spyOn(bitcoinCoreApi, '$getBlockHash').mockImplementation(at);
    jest.spyOn(bitcoinCoreApi, '$getBlockHeightTip').mockImplementation(async () => tip);
    jest.spyOn(bitcoinCoreApi, '$getBlockHashTip').mockImplementation(() => at(tip));
    jest.spyOn(client, 'getBlockchainInfo').mockImplementation(async () => ({ blocks: tip, bestblockhash: await at(tip) }));
    jest.spyOn(api, '$getBlockHashTip').mockImplementation(() => at(tip));
    jest.spyOn(api, '$getBlock').mockImplementation(async id => ({ ...sample, id, height: tip }));
    jest.spyOn(chainTips, 'updateOrphanedBlocks').mockResolvedValue();
    jest.spyOn(websocket, 'handleReorg').mockImplementation(() => {});
    jest.spyOn(indexer, 'reindex').mockImplementation(() => {});
    jest.spyOn(indexer, 'scheduleSingleTask').mockImplementation(() => {});
    // Only the Core and transaction-enrichment inputs are synthetic. Exercise
    // the update loop, repository reads and writes, and block API response.
    jest.spyOn(client, 'getBlock').mockImplementation(async (id) => ({
      ...sample, hash: id, height: tip, confirmations: 1, nonce: 0, time: sample.timestamp,
      bits: '1d00ffff', previousblockhash: hash(tip - 1), tx: [],
    }));
    jest.spyOn(bitcoinCoreApi, '$getTxsForBlock').mockResolvedValue([]);
    jest.spyOn(blocks as any, '$getBlockExtended').mockImplementation(async (block: any) =>
      ({ ...sample, id: block.id, height: block.height, previousblockhash: block.previousblockhash }));
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    blocks.setBlocks([]);
    blocks.setBlockSummaries([]);
    Object.assign(config.MEMPOOL, original);
    await cleanupTestData();
  });

  test.each(['empty', 'behind', 'current'])('replaces an equal-height sibling with a %s cache', async cache => {
    const parent = (await repo.$getBlockByHeight(11))!;
    if (cache !== 'empty') blocks.setBlocks(cache === 'behind' ? [parent] : [parent, sample]);
    await blocks.$updateBlocks();
    expect(blocks.getBlocks().at(-1)?.id).toBe(winner);
    expect(await repo.$getBtgActiveTip()).toEqual([{ height: 12, hash: winner }]);
    expect(await repo.$validateChain()).toBe(true);
    blocks.setBlocks([]);
    expect((await blocks.$getBlocks(12, 1))[0].id).toBe(winner);
    expect(await readBlock(old)).toMatchObject({ id: old, stale: true, canonical: winner });
    expect(await readBlock(winner)).toMatchObject({ id: winner, stale: false });
  });

  test('retreat with no cache leaves the old tip readable without inventing a replacement', async () => {
    tip = 11;
    await seed(10);
    await blocks.$updateBlocks();
    expect(await repo.$getBlockByHeight(12)).toBeNull();
    const orphan = await readBlock(old);
    expect(orphan.stale).toBe(true);
    expect(orphan.canonical).toBeUndefined();
    expect(await repo.$validateChain()).toBe(true);
  });

  test('insert, reconnect and replay never leave two active blocks at a height', async () => {
    await repo.$saveBlockInDatabase({ ...sample, id: winner });
    expect(await repo.$getBtgActiveTip()).toEqual([{ height: 12, hash: winner }]);
    active = old;
    await repo.$saveBlockInDatabase(sample);
    await repo.$saveBlockInDatabase(sample);
    expect(await repo.$getBtgActiveTip()).toEqual([{ height: 12, hash: old }]);
    expect((await repo.$getBlockByHash(winner))?.stale).toBe(true);
    await expect(repo.$saveBlockInDatabase({ ...sample, id: winner })).rejects.toThrow('chain changed');
    expect((await repo.$getBlockByHeight(12))?.id).toBe(old);
  });

  test('validation repairs duplicates, the lower boundary and rows above the tip, then retries', async () => {
    await seed(12, winner);
    await seed(11, hash(111));
    await seed(13);
    expect(await repo.$validateChain()).toBe(false);
    expect(await repo.$getBtgActiveTip()).toEqual([{ height: 12, hash: winner }]);
    expect((await repo.$getBlockByHash(hash(111)))?.stale).toBe(true);
    expect(await repo.$getBlockByHeight(13)).toBeNull();
    expect(await repo.$validateChain()).toBe(true);
  });

  test('a missing winner cannot validate an active orphan or be reported as indexed', async () => {
    expect(await repo.$validateChain()).toBe(false);
    expect(await repo.$getBlockByHeight(12)).toBeNull();
    expect(await repo.$validateChain()).toBe(false);
    await repo.$saveBlockInDatabase({ ...sample, id: winner });
    expect(await repo.$validateChain()).toBe(true);
  });

  test('a failed replacement rolls back the old active row even when timeouts are off', async () => {
    const timeout = config.DATABASE.TIMEOUT;
    try {
      config.DATABASE.TIMEOUT = 0;
      await expect(DB.$atomicQuery([
        { query: 'UPDATE blocks SET stale = 1 WHERE hash = ?', params: [old] },
        { query: 'INSERT INTO blocks SELECT * FROM blocks WHERE hash = ?', params: [old] },
      ], 'silent')).rejects.toMatchObject({ errno: 1062 });
      expect((await repo.$getBlockByHeight(12))?.id).toBe(old);
    } finally {
      config.DATABASE.TIMEOUT = timeout;
    }
  });

  test('a moving tip aborts validation without retiring a new block', async () => {
    await seed(13);
    jest.mocked(api.$getBlockHashTip).mockResolvedValueOnce(winner).mockResolvedValueOnce(hash(13));
    expect(await repo.$validateChain()).toBe(false);
    expect((await repo.$getBlockByHeight(13))?.id).toBe(hash(13));
  });

  test('a second equal-height change aborts reconciliation before mutating either tip', async () => {
    blocks.setBlocks([sample]);
    jest.mocked(bitcoinCoreApi.$getBlockHashTip).mockResolvedValueOnce(old);
    await expect(blocks.$updateBlocks()).rejects.toThrow('tip moved');
    expect(await repo.$getBtgActiveTip()).toEqual([{ height: 12, hash: old }]);
    expect(blocks.getBlocks()[0].id).toBe(old);
    expect(websocket.handleReorg).not.toHaveBeenCalled();
  });

  test('a restored cache already at the winner still repairs a conflicting SQL tip', async () => {
    await seed(12, winner);
    blocks.setBlocks([{ ...sample, id: winner }]);
    expect(await blocks.$updateBlocks()).toBe(0);
    expect(await repo.$getBtgActiveTip()).toEqual([{ height: 12, hash: winner }]);
    expect((await repo.$getBlockByHash(old))?.stale).toBe(true);
    expect(websocket.handleReorg).not.toHaveBeenCalled();
  });

  test('a cold height read follows Core even before the next validation pass', async () => {
    await seed(12, winner);
    await repo.$setCanonicalBlockAtHeight(old, 12);
    expect(await blocks.$indexBlockByHeight(12)).toMatchObject({ id: winner, stale: false });
    expect(await readBlock(winner)).toMatchObject({ id: winner, stale: false });
    blocks.setBlocks([sample]);
    expect(await readBlock(old)).toMatchObject({ id: old, stale: true, canonical: winner });
    expect(sample.stale).toBe(false);
  });
});
