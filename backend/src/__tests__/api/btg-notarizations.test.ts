import { Request, Response } from 'express';
import config from '../../config';
import bitcoinClient from '../../api/bitcoin/bitcoin-client';
import {
  getBtgNotarizations,
  resetBtgNotarizationsForTests,
} from '../../api/bitcoin/btg-notarizations';

const NOTARYNET_GENESIS =
  '00000008819873e925422c1ff0f99f7cc9bbb232af63a077a480a3633bee1ef6';
const CHALLENGE_HASH =
  'c859b857f45f24c6d4bf1d79993edd4a15877ee272d6dc0f93b479b4bd6fd254';
const h = (c: string) => c.repeat(64);

function header(parent: string, height: number) {
  const bytes = Buffer.alloc(241);
  bytes.writeUInt32LE(1, 0);
  Buffer.from(parent, 'hex').reverse().copy(bytes, 4);
  bytes.writeUInt32LE(height, 68);
  bytes.writeUInt32LE(1700000000, 100);
  bytes.writeUInt32LE(0x1d00ffff, 104);
  bytes[140] = 100;
  const first = require('crypto').createHash('sha256').update(bytes).digest();
  const hash = Buffer.from(
    require('crypto').createHash('sha256').update(first).digest()
  )
    .reverse()
    .toString('hex');
  return { hex: bytes.toString('hex'), hash };
}

function responseHarness(query: Record<string, string> = {}) {
  const output: { code?: number; body?: any } = {};
  const res = {
    status(code: number) {
      output.code = code;
      return this;
    },
    json(body: any) {
      output.body = body;
      return this;
    },
  } as unknown as Response;
  return { output, req: { query } as unknown as Request, res };
}

describe('GET /api/v1/notarizations', () => {
  const originalNetwork = config.MEMPOOL.NETWORK;
  const originalBtg = config.MEMPOOL.BTG;
  const originalRpcCall = bitcoinClient.rpc.call;

  beforeEach(() => {
    resetBtgNotarizationsForTests();
    config.MEMPOOL.NETWORK = 'notarynet';
    config.MEMPOOL.BTG = true;
  });

  afterEach(() => {
    resetBtgNotarizationsForTests();
    config.MEMPOOL.NETWORK = originalNetwork;
    config.MEMPOOL.BTG = originalBtg;
    bitcoinClient.rpc.call = originalRpcCall;
  });

  it('validates the source identity and returns exact Weight plus an older-height lookup', async () => {
    const parent = h('a');
    const noteHeader = header(parent, 536200);
    const tip = h('b');
    const status = {
      api_version: 1,
      network: {
        chain: 'notarynet',
        genesis_hash: NOTARYNET_GENESIS,
        challenge_hash: CHALLENGE_HASH,
      },
      status: 'ready',
      validation: 'intrinsic-pow',
      history: 'complete-active-chain-when-ready',
      snapshot: {
        active_tip: tip,
        active_height: 2,
        indexed_tip: tip,
        indexed_height: 2,
        synced: true,
      },
    };
    const event = {
      btg_block_hash: noteHeader.hash,
      btg_previous_hash: parent,
      btg_height: 536200,
      notary_block_hash: h('c'),
      notary_height: 1,
      txid: h('d'),
      vout: 0,
      confirmations: 2,
      status: 'notarized',
      header: noteHeader.hex,
    };
    (bitcoinClient.rpc as any).call = jest.fn(async (method: string) => {
      if (method === 'getnotarizationstatus') return status;
      if (method === 'getnotarizationfeed')
        return {
          ...status,
          events: [event],
          next_height: 3,
          next_offset: 0,
          scanned_blocks: 3,
          done: true,
        };
      throw new Error(`Unexpected RPC method ${method}`);
    });

    const { req, res, output } = responseHarness({ height: '536200' });
    await getBtgNotarizations(req, res);

    expect(output.code).toBe(200);
    expect(output.body.apiVersion).toBe(1);
    expect(output.body.snapshot).toEqual({ hash: tip, height: 2 });
    expect(output.body.lookup.status).toBe('found');
    expect(output.body.lookup.block.hash).toBe(noteHeader.hash);
    expect(output.body.lookup.block.depth).toBe(2);
    expect(output.body.lookup.block.weight).toBe('4');
    expect(output.body.notes).toHaveLength(1);
  });

  function mockEmptyFeed(getHeight: () => number) {
    const tip = h('b');
    const makeStatus = (height: number) => ({
      api_version: 1,
      network: {
        chain: 'notarynet',
        genesis_hash: NOTARYNET_GENESIS,
        challenge_hash: CHALLENGE_HASH,
      },
      status: 'ready',
      validation: 'intrinsic-pow',
      history: 'complete-active-chain-when-ready',
      snapshot: {
        active_tip: tip,
        active_height: height,
        indexed_tip: tip,
        indexed_height: height,
        synced: true,
      },
    });
    const rpcCall = jest.fn(async (method: string) => {
      const height = getHeight();
      if (method === 'getnotarizationstatus') return makeStatus(height);
      if (method === 'getnotarizationfeed')
        return {
          ...makeStatus(height),
          events: [],
          next_height: height + 1,
          next_offset: 0,
          scanned_blocks: height + 1,
          done: true,
        };
      throw new Error(`Unexpected RPC method ${method}`);
    });
    (bitcoinClient.rpc as any).call = rpcCall;
    return rpcCall;
  }

  it('returns not_found for a height lookup in a complete empty snapshot', async () => {
    mockEmptyFeed(() => 0);
    const withHeight = responseHarness({ height: '0' });
    await getBtgNotarizations(withHeight.req, withHeight.res);
    expect(withHeight.output.code).toBe(200);
    expect(withHeight.output.body.lookup).toEqual({ status: 'not_found' });

    const withoutQuery = responseHarness();
    await getBtgNotarizations(withoutQuery.req, withoutQuery.res);
    expect(withoutQuery.output.code).toBe(200);
    expect(withoutQuery.output.body.lookup).toBeNull();
  });

  it('rejects an RPC identity with the wrong challenge before reading feed data', async () => {
    (bitcoinClient.rpc as any).call = jest.fn(async () => ({
      api_version: 1,
      network: {
        chain: 'notarynet',
        genesis_hash: NOTARYNET_GENESIS,
        challenge_hash: h('f'),
      },
      status: 'ready',
      validation: 'intrinsic-pow',
      history: 'complete-active-chain-when-ready',
      snapshot: {
        active_tip: h('a'),
        active_height: 0,
        indexed_tip: h('a'),
        indexed_height: 0,
        synced: true,
      },
    }));
    const { req, res, output } = responseHarness();
    await getBtgNotarizations(req, res);
    expect(output.code).toBe(503);
    expect(output.body.error).toContain('temporarily unavailable');
    expect((bitcoinClient.rpc as any).call).toHaveBeenCalledTimes(1);
  });

  it('rejects height and hash in the same lookup request', async () => {
    (bitcoinClient.rpc as any).call = jest.fn();
    const { req, res, output } = responseHarness({ height: '1', hash: h('a') });
    await getBtgNotarizations(req, res);
    expect(output.code).toBe(400);
    expect((bitcoinClient.rpc as any).call).not.toHaveBeenCalled();
  });

  it('bounds refresh work and reports incomplete feed coverage as syncing', async () => {
    const tip = h('b');
    const status = {
      api_version: 1,
      network: {
        chain: 'notarynet',
        genesis_hash: NOTARYNET_GENESIS,
        challenge_hash: CHALLENGE_HASH,
      },
      status: 'ready',
      validation: 'intrinsic-pow',
      history: 'complete-active-chain-when-ready',
      snapshot: {
        active_tip: tip,
        active_height: 5000,
        indexed_tip: tip,
        indexed_height: 5000,
        synced: true,
      },
    };
    let cursor = 0;
    (bitcoinClient.rpc as any).call = jest.fn(async (method: string) => {
      if (method === 'getnotarizationstatus') return status;
      if (method === 'getnotarizationfeed') {
        cursor += 1000;
        return {
          ...status,
          events: [],
          next_height: cursor,
          next_offset: 0,
          scanned_blocks: 1000,
          done: false,
        };
      }
      throw new Error(`Unexpected RPC method ${method}`);
    });

    const { req, res, output } = responseHarness();
    await getBtgNotarizations(req, res);

    expect(output.code).toBe(503);
    expect(output.body.status).toBe('syncing');
    expect(output.body.progress).toEqual({ nextHeight: 4000, nextOffset: 0 });
    expect(output.body.notes).toEqual([]);
    expect((bitcoinClient.rpc as any).call).toHaveBeenCalledTimes(5);
  });

  it('rejects a snapshot hash whose reported height changes', async () => {
    let currentHeight = 1;
    const rpcCall = mockEmptyFeed(() => currentHeight);

    const initial = responseHarness();
    await getBtgNotarizations(initial.req, initial.res);
    expect(initial.output.code).toBe(200);

    currentHeight = 2;
    const changed = responseHarness();
    await getBtgNotarizations(changed.req, changed.res);
    expect(changed.output.code).toBe(503);
    expect(rpcCall).toHaveBeenCalledTimes(3);
  });
});
