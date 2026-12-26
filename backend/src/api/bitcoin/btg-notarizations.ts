/*
 * BTG notarynet evidence API, independently implemented for mempool's Core
 * RPC client against the qualified Bitcore reference contract. The reference
 * was BitPay Bitcore commit f1d82ace12e75d465c5c6453157d6ed5756cbf68
 * (MIT-licensed), at components/bitcore/packages/bitcore-node/src/routes/api/
 * notarizations.ts and modules/bitcoin-gold/notarynet-cache.ts in the sibling
 * btg-explorers checkout. See its NOTARYNET-OPERATOR.md for the public contract.
 */
import { createHash } from 'crypto';
import { Request, Response } from 'express';
import config from '../../config';
import bitcoinClient from './bitcoin-client';

const GENESIS =
  '00000008819873e925422c1ff0f99f7cc9bbb232af63a077a480a3633bee1ef6';
const MAX_RECORDS = 100000;
const PAGES_PER_REFRESH = 4;
const PAGE_SIZE = 100;
const HASH = /^[0-9a-f]{64}$/i;
type RecordItem = {
  hash: string;
  previousHash: string;
  height: number;
  notaryHash: string;
  notaryHeight: number;
  txid: string;
  vout: number;
  eventOrder: number;
};
type Cache = {
  genesis: string;
  challenge: string;
  snapshotHash: string;
  snapshotHeight: number;
  cursorHeight: number;
  cursorOffset: number;
  complete: boolean;
  records: Map<string, RecordItem>;
  childHeights: Map<string, number>;
  nextEventOrder: number;
  refresh?: Promise<void>;
};
const caches = new Map<string, Cache>();

function newCache(challenge: string): Cache {
  return {
    genesis: GENESIS,
    challenge,
    snapshotHash: '',
    snapshotHeight: 0,
    cursorHeight: 0,
    cursorOffset: 0,
    complete: false,
    records: new Map(),
    childHeights: new Map(),
    nextEventOrder: 0,
  };
}
function reset(cache: Cache) {
  cache.records.clear();
  cache.childHeights.clear();
  cache.cursorHeight = 0;
  cache.cursorOffset = 0;
  cache.complete = false;
  cache.nextEventOrder = 0;
}
function validateSnapshot(
  cache: Cache,
  snapshotHash: string,
  snapshotHeight: number
) {
  if (
    cache.snapshotHash === snapshotHash &&
    cache.snapshotHeight !== snapshotHeight
  ) {
    throw new Error('Notarynet snapshot hash changed height');
  }
}
function safeInt(value: unknown, label: string, min = 0): number {
  if (!Number.isSafeInteger(value) || (value as number) < min)
    throw new Error(`Invalid evidence ${label}`);
  return value as number;
}
function uint32(value: unknown, label: string, min = 0): number {
  const n = safeInt(value, label, min);
  if (n > 0xffffffff) throw new Error(`Invalid evidence ${label}`);
  return n;
}
function hash(value: unknown, label: string): string {
  if (typeof value !== 'string' || !HASH.test(value))
    throw new Error(`Invalid evidence ${label}`);
  return value.toLowerCase();
}
function sha256d(b: Buffer): Buffer {
  return createHash('sha256')
    .update(createHash('sha256').update(b).digest())
    .digest();
}
function challengeHash(scriptHex: string): string {
  if (!/^(?:[0-9a-f]{2})+$/i.test(scriptHex) || scriptHex.length > 20000)
    throw new Error('Invalid notarynet challenge script');
  const script = Buffer.from(scriptHex, 'hex');
  const prefix =
    script.length < 0xfd
      ? Buffer.from([script.length])
      : Buffer.from([0xfd, script.length & 255, script.length >>> 8]);
  return Buffer.from(sha256d(Buffer.concat([prefix, script])))
    .reverse()
    .toString('hex');
}
function validateIdentity(s: any, expectedChallenge: string) {
  const h = s?.snapshot?.indexed_height;
  if (
    s?.api_version !== 1 ||
    s?.network?.chain !== 'notarynet' ||
    s?.network?.genesis_hash !== GENESIS ||
    s?.network?.challenge_hash !== expectedChallenge ||
    !s.snapshot ||
    !HASH.test(s.snapshot.indexed_tip || '') ||
    !HASH.test(s.snapshot.active_tip || '') ||
    !(
      Number.isSafeInteger(h) &&
      ((h >= 0 && h <= 0xffffffff) ||
        (s.status === 'index_not_ready' && h === -1))
    ) ||
    !Number.isSafeInteger(s.snapshot.active_height) ||
    s.snapshot.active_height < 0 ||
    s.snapshot.active_height > 0xffffffff ||
    s.validation !== 'intrinsic-pow' ||
    s.history !== 'complete-active-chain-when-ready' ||
    !['ready', 'index_not_ready'].includes(s.status) ||
    typeof s.snapshot.synced !== 'boolean'
  ) {
    throw new Error('Notarynet RPC identity mismatch');
  }
}
function parseHeader(
  raw: unknown,
  expectedHeight: number,
  expectedHash: string,
  expectedParent: string
) {
  if (typeof raw !== 'string' || !/^(?:[0-9a-f]{2})+$/i.test(raw))
    throw new Error('Invalid BTG header encoding');
  const b = Buffer.from(raw, 'hex');
  // The qualified notarynet v1 feed uses a 100-byte Equihash solution.
  if (
    b.length !== 241 ||
    b[140] !== 100 ||
    b.readUInt32LE(68) !== expectedHeight
  )
    throw new Error('Invalid BTG extended header framing or height');
  const parent = Buffer.from(expectedParent, 'hex').reverse();
  if (!b.subarray(4, 36).equals(parent))
    throw new Error('BTG evidence header parent mismatch');
  const computed = Buffer.from(sha256d(b)).reverse().toString('hex');
  if (computed !== expectedHash)
    throw new Error('BTG evidence header hash mismatch');
}
function validateEvent(e: any, snapshotHeight: number): RecordItem {
  const item = {
    hash: hash(e?.btg_block_hash, 'BTG hash'),
    previousHash: hash(e?.btg_previous_hash, 'BTG parent'),
    height: uint32(e?.btg_height, 'BTG height', 536200),
    notaryHash: hash(e?.notary_block_hash, 'notary hash'),
    notaryHeight: uint32(e?.notary_height, 'notary height'),
    txid: hash(e?.txid, 'transaction id'),
    vout: uint32(e?.vout, 'vout'),
    eventOrder: 0,
  };
  const confirmations = uint32(e?.confirmations, 'confirmations', 1);
  if (
    e?.status !== 'notarized' ||
    item.notaryHeight > snapshotHeight ||
    confirmations !== snapshotHeight - item.notaryHeight + 1
  )
    throw new Error('Inconsistent notarization inclusion depth');
  parseHeader(e?.header, item.height, item.hash, item.previousHash);
  return item;
}
function ready(s: any) {
  return (
    s?.status === 'ready' &&
    s.snapshot?.synced === true &&
    s.snapshot.active_tip === s.snapshot.indexed_tip &&
    s.snapshot.active_height === s.snapshot.indexed_height
  );
}
function insert(cache: Cache, r: RecordItem) {
  const old = cache.records.get(r.hash);
  if (old) {
    if (old.notaryHash !== r.notaryHash || old.notaryHeight !== r.notaryHeight)
      throw new Error('Conflicting duplicate first inclusion');
    return;
  }
  const parent = cache.records.get(r.previousHash);
  if (parent && parent.height + 1 !== r.height)
    throw new Error('Inconsistent BTG evidence parent height');
  const child = cache.childHeights.get(r.hash);
  if (child !== undefined && r.height + 1 !== child)
    throw new Error('Inconsistent BTG evidence child height');
  if (cache.records.size >= MAX_RECORDS)
    throw new Error(
      'Notarization evidence cache limit reached; full history is unavailable'
    );
  cache.records.set(r.hash, r);
  cache.childHeights.set(r.previousHash, r.height);
}
function validateFeedBounds(start: number, f: any, snapshotHeight: number) {
  const nextHeight = safeInt(f.next_height, 'cursor height');
  const nextOffset = safeInt(f.next_offset, 'cursor offset');
  const scanned = safeInt(f.scanned_blocks, 'scanned blocks');
  const count = f.events.length;
  if (
    count > PAGE_SIZE ||
    scanned > 1000 ||
    nextOffset > 1000000 ||
    nextHeight > snapshotHeight + 1 ||
    scanned !== nextHeight - start + (nextOffset > 0 ? 1 : 0) ||
    f.done !== (nextHeight > snapshotHeight && nextOffset === 0)
  )
    throw new Error('Notarynet feed bounds or cursor are inconsistent');
  return { nextHeight, nextOffset, scanned };
}
async function rpc(method: string, params: any[] = []): Promise<any> {
  return bitcoinClient.rpc.call(method, params);
}
async function refresh(cache: Cache) {
  const status = await rpc('getnotarizationstatus');
  validateIdentity(status, cache.challenge);
  const tipHash = hash(status.snapshot.indexed_tip, 'snapshot hash');
  const tipHeight =
    status.status === 'index_not_ready' && status.snapshot.indexed_height === -1
      ? 0
      : uint32(status.snapshot.indexed_height, 'snapshot height');
  validateSnapshot(cache, tipHash, tipHeight);
  if (!ready(status)) {
    reset(cache);
    cache.snapshotHash = tipHash;
    cache.snapshotHeight = tipHeight;
    return;
  }
  let ancestor = true;
  if (cache.snapshotHash && cache.snapshotHash !== tipHash) {
    ancestor = false;
    try {
      ancestor =
        (await rpc('getblockhash', [cache.snapshotHeight])) ===
        cache.snapshotHash;
    } catch {
      ancestor = false;
    }
  }
  if (cache.snapshotHash && cache.snapshotHash !== tipHash && !ancestor)
    reset(cache);
  else if (cache.snapshotHash !== tipHash) cache.complete = false;
  cache.snapshotHash = tipHash;
  cache.snapshotHeight = tipHeight;
  if (cache.complete) return;
  for (let page = 0; page < PAGES_PER_REFRESH && !cache.complete; page++) {
    const args: [number, number, number, string] = [
      cache.cursorHeight,
      cache.cursorOffset,
      PAGE_SIZE,
      tipHash,
    ];
    let feed: any;
    try {
      feed = await rpc('getnotarizationfeed', args);
    } catch (e: any) {
      if (!/snapshot mismatch/i.test(String(e?.message || ''))) throw e;
      const latest = await rpc('getnotarizationstatus');
      validateIdentity(latest, cache.challenge);
      const latestHash = hash(latest.snapshot.indexed_tip, 'snapshot hash');
      const latestHeight =
        latest.status === 'index_not_ready' &&
        latest.snapshot.indexed_height === -1
          ? 0
          : uint32(latest.snapshot.indexed_height, 'snapshot height');
      validateSnapshot(cache, latestHash, latestHeight);
      let oldAncestor = false;
      if (cache.snapshotHash) {
        try {
          oldAncestor =
            (await rpc('getblockhash', [cache.snapshotHeight])) ===
            cache.snapshotHash;
        } catch {
          oldAncestor = false;
        }
      }
      if (!oldAncestor) reset(cache);
      cache.snapshotHash = latestHash;
      cache.snapshotHeight = latestHeight;
      return;
    }
    validateIdentity(feed, cache.challenge);
    if (
      !ready(feed) ||
      feed.snapshot?.indexed_tip !== tipHash ||
      safeInt(feed.snapshot?.indexed_height, 'feed height') !== tipHeight ||
      !Array.isArray(feed.events) ||
      feed.events.length > PAGE_SIZE ||
      typeof feed.done !== 'boolean'
    )
      throw new Error('Notarynet feed snapshot changed during refresh');
    const { nextHeight, nextOffset } = validateFeedBounds(
      args[0],
      feed,
      tipHeight
    );
    let previous = args[0];
    const lastScanned = nextHeight - (nextOffset === 0 ? 1 : 0);
    for (const event of feed.events) {
      const r = validateEvent(event, tipHeight);
      if (r.notaryHeight < previous || r.notaryHeight > lastScanned)
        throw new Error('Feed event outside scanned range or inclusion order');
      previous = r.notaryHeight;
      r.eventOrder = cache.nextEventOrder++;
      insert(cache, r);
    }
    if (
      nextHeight < cache.cursorHeight ||
      (nextHeight === cache.cursorHeight && nextOffset < cache.cursorOffset) ||
      (!feed.done &&
        nextHeight === cache.cursorHeight &&
        nextOffset === cache.cursorOffset) ||
      (feed.done && (nextHeight !== tipHeight + 1 || nextOffset !== 0))
    )
      throw new Error('Notarynet feed cursor regressed or stalled');
    cache.cursorHeight = nextHeight;
    cache.cursorOffset = nextOffset;
    cache.complete = feed.done;
  }
}

function branchTips(records: Map<string, RecordItem>) {
  const parents = new Set(
    Array.from(records.values()).map((r) => r.previousHash)
  );
  return Array.from(records.values())
    .filter((r) => !parents.has(r.hash))
    .sort((a, b) => b.height - a.height || a.hash.localeCompare(b.hash));
}
function branchHeight(
  records: Map<string, RecordItem>,
  tipHash: string,
  height: number
): { status: string; record?: RecordItem } {
  let cursor = records.get(tipHash);
  if (!cursor || height > cursor.height) return { status: 'not_found' };
  while (cursor && cursor.height >= height) {
    if (cursor.height === height) return { status: 'found', record: cursor };
    if (cursor.height === 0) break;
    const parent = records.get(cursor.previousHash);
    if (!parent || parent.height !== cursor.height - 1) break;
    cursor = parent;
  }
  return { status: 'gap' };
}
function weight(snapshotHeight: number, inclusionHeight: number): string {
  const depth = BigInt(snapshotHeight - inclusionHeight + 1);
  return (depth * depth).toString();
}
function apiRecord(r: RecordItem, snapshotHeight: number) {
  return {
    hash: r.hash,
    previousHash: r.previousHash,
    height: r.height,
    notaryHash: r.notaryHash,
    notaryHeight: r.notaryHeight,
    txid: r.txid,
    vout: r.vout,
    depth: snapshotHeight - r.notaryHeight + 1,
    weight: weight(snapshotHeight, r.notaryHeight),
  };
}
function metadata(
  start: RecordItem,
  records: Map<string, RecordItem>,
  memo: Map<string, { noteCount: number; historyComplete: boolean }>
) {
  const path: RecordItem[] = [];
  let cursor: RecordItem | undefined = start;
  while (cursor && !memo.has(cursor.hash)) {
    path.push(cursor);
    if (
      cursor.height === 0 ||
      (cursor.height === 1 && cursor.previousHash === GENESIS)
    ) {
      memo.set(cursor.hash, { noteCount: 1, historyComplete: true });
      path.pop();
      break;
    }
    const parent = records.get(cursor.previousHash);
    if (!parent || parent.height + 1 !== cursor.height) {
      memo.set(cursor.hash, { noteCount: 1, historyComplete: false });
      path.pop();
      break;
    }
    cursor = parent;
  }
  while (path.length) {
    const item = path.pop()!;
    const parent = memo.get(item.previousHash);
    memo.set(item.hash, {
      noteCount: (parent?.noteCount || 0) + 1,
      historyComplete: parent?.historyComplete || false,
    });
  }
  return memo.get(start.hash)!;
}
function parseQuery(q: Request['query']) {
  const get = (name: string): string | undefined => {
    const value = q[name];
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !value.length) throw new Error();
    return value;
  };
  const chain = get('chain');
  const heightRaw = get('height');
  const hashRaw = get('hash');
  const offsetRaw = get('chainOffset');
  if (
    (heightRaw !== undefined && hashRaw !== undefined) ||
    (chain && !HASH.test(chain)) ||
    (hashRaw && !HASH.test(hashRaw))
  )
    throw new Error();
  const height = heightRaw === undefined ? undefined : Number(heightRaw);
  const chainOffset = offsetRaw === undefined ? 0 : Number(offsetRaw);
  if (
    heightRaw !== undefined &&
    (!/^\d+$/.test(heightRaw) ||
      !Number.isSafeInteger(height) ||
      height! > 0xffffffff)
  )
    throw new Error();
  if (
    offsetRaw !== undefined &&
    (!/^\d+$/.test(offsetRaw) ||
      !Number.isSafeInteger(chainOffset) ||
      chainOffset < 0)
  )
    throw new Error();
  return {
    chain: chain?.toLowerCase(),
    height,
    hash: hashRaw?.toLowerCase(),
    chainOffset,
  };
}
function response(cache: Cache, q: ReturnType<typeof parseQuery>) {
  if (!cache.complete)
    return {
      code: 503,
      body: {
        apiVersion: 1,
        status: 'syncing',
        network: {
          chain: 'notarynet',
          genesisHash: cache.genesis,
          challengeHash: cache.challenge,
        },
        snapshot: { hash: cache.snapshotHash, height: cache.snapshotHeight },
        validation: 'intrinsic-pow',
        weightingPower: 2,
        recognitionRules: 'excluded',
        progress: {
          nextHeight: cache.cursorHeight,
          nextOffset: cache.cursorOffset,
        },
        chains: [],
        totalChains: 0,
        chainOffset: q.chainOffset,
        selectedChain: null,
        notes: [],
        lookup: null,
      },
    };
  const records = cache.records;
  if (q.chain !== undefined && !records.has(q.chain))
    return { code: 404, body: { error: 'Unknown notarynet chain anchor' } };
  const meta = new Map<
    string,
    { noteCount: number; historyComplete: boolean }
  >();
  const branches = branchTips(records).map((tip) => ({
    tip,
    ...metadata(tip, records, meta),
  }));
  const selected =
    q.chain !== undefined
      ? (() => {
          const tip = records.get(q.chain!);
          return tip ? { tip, ...metadata(tip, records, meta) } : undefined;
        })()
      : branches[0];
  let lookup: any = null;
  if (q.hash !== undefined) {
    const record = records.get(q.hash);
    lookup = record
      ? {
          status: 'found',
          height: record.height,
          block: apiRecord(record, cache.snapshotHeight),
        }
      : { status: 'not_found' };
  } else if (q.height !== undefined) {
    if (!selected || q.height > selected.tip.height)
      lookup = { status: 'not_found' };
    else {
      const found = branchHeight(records, selected.tip.hash, q.height);
      lookup =
        found.status === 'found'
          ? {
              status: 'found',
              height: q.height,
              block: apiRecord(found.record!, cache.snapshotHeight),
            }
          : { status: found.status, height: q.height };
    }
  }
  const notes: RecordItem[] = [];
  let cursor: RecordItem | undefined = selected?.tip;
  while (cursor && notes.length < Math.max(50, selected?.noteCount || 0)) {
    notes.push(cursor);
    if (
      cursor.height === 0 ||
      (cursor.height === 1 && cursor.previousHash === GENESIS)
    )
      break;
    const parent = records.get(cursor.previousHash);
    if (!parent || parent.height + 1 !== cursor.height) break;
    cursor = parent;
  }
  const chainOffset = q.chainOffset;
  return {
    code: 200,
    body: {
      apiVersion: 1,
      status: 'ready',
      network: {
        chain: 'notarynet',
        genesisHash: cache.genesis,
        challengeHash: cache.challenge,
      },
      snapshot: { hash: cache.snapshotHash, height: cache.snapshotHeight },
      validation: 'intrinsic-pow',
      weightingPower: 2,
      recognitionRules: 'excluded',
      chains: branches.slice(chainOffset, chainOffset + 50).map((b) => ({
        tipHash: b.tip.hash,
        tipHeight: b.tip.height,
        noteCount: b.noteCount,
        historyComplete: b.historyComplete,
      })),
      totalChains: branches.length,
      chainOffset,
      selectedChain: selected
        ? {
            tipHash: selected.tip.hash,
            tipHeight: selected.tip.height,
            noteCount: selected.noteCount,
            historyComplete: selected.historyComplete,
          }
        : null,
      notes: selected
        ? notes
            .sort(
              (a, b) =>
                b.notaryHeight - a.notaryHeight || b.eventOrder - a.eventOrder
            )
            .slice(0, 50)
            .map((r) => apiRecord(r, cache.snapshotHeight))
        : [],
      lookup,
    },
  };
}

export async function getBtgNotarizations(
  req: Request,
  res: Response
): Promise<void> {
  if (!config.MEMPOOL.BTG || config.MEMPOOL.NETWORK !== 'notarynet') {
    res.status(404).json({
      error: 'Notarynet evidence is only available on the notarynet network',
    });
    return;
  }
  let q: ReturnType<typeof parseQuery>;
  try {
    q = parseQuery(req.query);
  } catch {
    res
      .status(400)
      .json({ error: 'Invalid or mutually exclusive lookup parameters' });
    return;
  }
  const script = config.BTG_NOTARYNET?.CHALLENGE || '51';
  let expected: string;
  try {
    expected = challengeHash(script);
  } catch {
    res.status(503).json({
      error: 'Notarynet evidence is temporarily unavailable; retry shortly',
    });
    return;
  }
  let cache = caches.get('notarynet');
  if (!cache || cache.challenge !== expected) {
    cache = newCache(expected);
    caches.set('notarynet', cache);
  }
  const activeCache = cache;
  try {
    if (!activeCache.refresh) {
      activeCache.refresh = refresh(activeCache).finally(() => {
        activeCache.refresh = undefined;
      });
    }
    await activeCache.refresh;
  } catch (e: any) {
    reset(activeCache);
    activeCache.snapshotHash = '';
    activeCache.snapshotHeight = 0;
    if (String(e?.message || '').includes('cache limit')) {
      res.status(503).json({ error: e.message });
      return;
    }
    res.status(503).json({
      error: 'Notarynet evidence is temporarily unavailable; retry shortly',
    });
    return;
  }
  const result = response(activeCache, q);
  res.status(result.code).json(result.body);
}

/** Fail startup early when configured Core lacks the authenticated evidence RPC or identity. */
export async function verifyNotarynetIdentity(): Promise<void> {
  if (!config.MEMPOOL.BTG || config.MEMPOOL.NETWORK !== 'notarynet') {
    throw new Error(
      'Notarynet evidence RPC verification requires the BTG notarynet profile'
    );
  }
  const expected = challengeHash(config.BTG_NOTARYNET?.CHALLENGE || '51');
  validateIdentity(await rpc('getnotarizationstatus'), expected);
}

export function resetBtgNotarizationsForTests() {
  caches.clear();
}
