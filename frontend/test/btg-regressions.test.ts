// Bundle with the frontend's pinned esbuild and run with node --test (see README).
import '@angular/compiler';
import '@angular/localize/init';
import { browser } from './btg-window';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { UntypedFormBuilder } from '@angular/forms';
import { BehaviorSubject, Subject, of } from 'rxjs';
import { WebsocketService } from '@app/services/websocket.service';
import { StateService } from '@app/services/state.service';
import { ElectrsApiService } from '@app/services/electrs-api.service';
import { SearchFormComponent } from '@components/search-form/search-form.component';
import { SearchResultsComponent } from '@components/search-form/search-results/search-results.component';
import { NotarizationsComponent } from '@components/notarizations/notarizations.component';
import { RelativeUrlPipe } from '@app/shared/pipes/relative-url/relative-url.pipe';
import { scriptPubKeyToAddress } from '@app/shared/transaction.utils';

const env = (network: string) => JSON.parse(readFileSync('../btg/deploy/frontend/' + network + '.json', 'utf8'));

function stream() {
  const requests = [];
  const confirmations = [];
  const state = Object.assign(Object.create(StateService.prototype), {
    env: { ...env('notarynet'), KEEP_BLOCKS_AMOUNT: 8 }, blocks: [], latestBlockHeight: -1,
    chainTip$: new Subject(), blocksSubject$: new Subject(), txConfirmed$: new Subject(),
  });
  state.txConfirmed$.subscribe(([txid, block]) => { if (txid) confirmations.push([txid, block.id]); });
  const ws = Object.assign(Object.create(WebsocketService.prototype), {
    stateService: state, websocketSubject: { next: req => requests.push(req) },
  });
  return { state, ws, requests, confirmations };
}

const block = (height: number, id: string, previousblockhash: string) => ({ height, id, previousblockhash });
const parent = block(12, 'parent', 'earlier');
const old = block(13, 'old', 'parent');
const winner = block(13, 'winner', 'parent');

test('shorter snapshot admits the replacement and emits one tracked confirmation', () => {
  const { state, ws, confirmations, requests } = stream();
  ws.handleResponse({ blocks: [parent, old] });
  ws.startTrackTransaction('tx');
  ws.handleResponse({ blocks: [parent] });
  assert.equal(state.latestBlockHeight, 12);
  assert.equal(ws.isTrackingTx, true);
  ws.handleResponse({ block: winner, txConfirmed: 'tx' });
  ws.handleResponse({ block: winner, txConfirmed: 'tx' });
  ws.handleResponse({ block: block(14, 'next', 'winner') });
  assert.deepEqual(state.blocks.map(b => b.id), ['next', 'winner', 'parent']);
  assert.deepEqual(confirmations, [['tx', 'winner']]);
  assert.equal(ws.isTrackingTx, false);
  assert.equal(requests.length, 1);
});

test('retreat, reconnect and an empty snapshot reset the previous high water mark', () => {
  const { state, ws } = stream();
  ws.handleResponse({ blocks: [parent, old] });
  ws.handleResponse({ blocks: [parent] });
  ws.handleResponse({ blocks: [parent] });
  assert.equal(state.latestBlockHeight, 12);
  ws.handleResponse({ block: winner });
  assert.equal(state.blocks[0].id, 'winner');
  ws.handleResponse({ blocks: [] });
  assert.equal(state.latestBlockHeight, -1);
  assert.deepEqual(state.blocks, []);
  ws.handleResponse({ block: block(5, 'new', 'fork') });
  assert.equal(state.latestBlockHeight, 5);
  assert.deepEqual(state.blocks.map(b => b.id), ['new']);
});

test('a refresh arriving before confirmation does not suppress or duplicate the event', () => {
  const { state, ws, confirmations } = stream();
  ws.startTrackTransaction('tx');
  const snapshot = [parent, winner];
  ws.handleResponse({ blocks: snapshot });
  ws.handleResponse({ blocks: snapshot });
  ws.handleResponse({ block: winner, txConfirmed: 'tx' });
  ws.handleResponse({ block: winner, txConfirmed: 'tx' });
  assert.equal(state.latestBlockHeight, 13);
  assert.deepEqual(state.blocks.map(b => b.id), ['winner', 'parent']);
  assert.deepEqual(confirmations, [['tx', 'winner']]);
});

test('unexpected parent requests a fresh list and defers confirmation until verified', () => {
  const { state, ws, requests, confirmations } = stream();
  ws.handleResponse({ blocks: [old] });
  ws.startTrackTransaction('tx');
  const next = block(14, 'next', 'winner');
  ws.handleResponse({ block: next, txConfirmed: 'tx' });
  assert.deepEqual(requests.at(-1), { 'refresh-blocks': true });
  assert.equal(state.blocks[0].id, old.id);
  assert.equal(ws.isTrackingTx, true);
  assert.deepEqual(confirmations, []);
  ws.handleResponse({ blocks: [winner, next] });
  ws.handleResponse({ blocks: [winner, next] });
  assert.deepEqual(confirmations, [['tx', 'next']]);
  assert.equal(ws.isTrackingTx, false);
});

function searchFixture(network: string) {
  browser.location.href = '';
  const calls: string[] = [];
  const state = Object.assign(Object.create(StateService.prototype), {
    env: env(network), isBrowser: true, network, latestBlockHeight: 1000000,
    networkChanged$: new BehaviorSubject(network), searchFocus$: new Subject(), searchText$: new Subject(),
  });
  const router = { events: new Subject(), navigate: parts => calls.push(parts.join('/').replace('//', '/')) };
  const headers = [];
  const http = { get: url => {
    if (!url.endsWith('/header')) return of([]);
    const reply = new Subject();
    headers.push({ url, reply });
    return reply;
  } };
  const api = new ElectrsApiService(http as any, state);
  const form = new SearchFormComponent(new UntypedFormBuilder(), router as any, {} as any, state,
    api, {} as any, new RelativeUrlPipe(state), {} as any, { markForCheck() {} } as any);
  form.ngOnInit();
  const list = new SearchResultsComponent(state);
  const results = form.typeAhead$.subscribe(data => { list.results = data; list.ngOnChanges(); });
  list.selectedResult.subscribe(result => form.selectedResult(result));
  return { calls, headers, list, form, close() { results.unsubscribe(); form.ngOnDestroy(); } };
}

for (const [from, to] of [['notarynet', 'testnet'], ['testnet', 'notarynet']]) {
  test('address selection uses the configured origin from ' + from + ' to ' + to + ', local selection stays local', () => {
    const { form, calls, list, close } = searchFixture(from);
    const address = scriptPubKeyToAddress('0014' + '1a'.repeat(20), to).address;
    form.searchForm.setValue({ searchText: address });
    const target = list.resultsFlattened.findIndex(result => result.network === to);
    assert(target >= 0);
    list.clickItem(target);
    assert.equal(browser.location.href, env(from).NETWORK_LINKS[to] + 'address/' + address);
    assert.deepEqual(calls, []);
    const local = scriptPubKeyToAddress('0014' + '1a'.repeat(20), from).address;
    form.search(local);
    assert.deepEqual(calls, ['/address/' + local]);
    close();
  });
}

test('same-prefix hashes and a high-prefix block are classified by the header API', () => {
  const { form, calls, headers, list, close } = searchFixture('notarynet');
  for (const [first, type] of [['0', 'tx'], ['0', 'block'], ['f', 'block'], ['a', 'tx']]) {
    const id = first + (type === 'tx' ? 'a' : 'b').repeat(63);
    form.searchForm.setValue({ searchText: id });
    assert.equal(list.results.ambiguousHash, true);
    assert.equal(list.resultsFlattened[0], id);
    list.clickItem(0);
    const { url, reply } = headers.at(-1);
    assert.equal(url, '/api/block/' + id + '/header');
    if (type === 'tx') reply.error({ status: 404 });
    else reply.next('ab'.repeat(241));
    assert.equal(calls.at(-1), '/' + type + '/' + id);
  }
  assert.equal(calls.length, 4);
  close();
});

test('a superseded lookup or transport error must not open a transaction', () => {
  const { form, calls, headers, close } = searchFixture('notarynet');
  form.search('0'.repeat(64));
  form.search('1'.repeat(64));
  headers[0].reply.error({ status: 404 });
  headers[1].reply.error({ status: 503 });
  assert.deepEqual(calls, []);
  assert.equal(form.isSearching, false);
  assert.equal(form.hashLookupFailed, true);
  close();
});

test('pending branch changes and unpinning clear previous notes and lookup together', () => {
  const responses = [];
  const http = { get: (url, options) => {
    const reply = new Subject();
    responses.push({ reply, chain: options.params.get('chain') });
    return reply;
  } };
  const component = new NotarizationsComponent(http as any, { snapshot: { queryParamMap: new Map() } } as any, {} as any);
  const evidence = tipHash => ({ chains: [{ tipHash }], selectedChain: { tipHash }, lookup: { height: 1 }, notes: [{ hash: tipHash }] });
  component.load();
  responses[0].reply.next(evidence('first'));
  component.selectChain('second');
  assert.equal(responses[1].chain, 'second');
  assert.equal(component.data, null);
  responses[0].reply.next(evidence('first'));
  assert.equal(component.data, null);
  responses[1].reply.next(evidence('second'));
  assert.equal(component.data.notes[0].hash, 'second');
  component.useLatestBranch();
  assert.equal(component.data, null);
  assert.equal(responses[2].chain, null);
  component.ngOnDestroy();
});
