import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [browser, base, testnetBase, screenshotPath, live] = process.argv.slice(2);
assert(browser && base && testnetBase, 'usage: notarynet-browser.mjs CHROMIUM NOTARY_ORIGIN TESTNET_ORIGIN [SCREENSHOT]');
const origin = new URL(base).origin;
const allowed = new Set([origin, new URL(testnetBase).origin]);
const profile = await mkdtemp(join(tmpdir(), 'btg-mempool-browser-'));
const child = spawn(browser, [
  '--headless=new', '--disable-background-networking', '--disable-component-update',
  '--disable-sync', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore' });
const childExit = new Promise(resolve => {
  child.once('error', resolve);
  child.once('exit', resolve);
});
const observed = [];
const foreign = new Set();
const requests = new Map();
const errors = [];
const sockets = new Set();
let lastPage;

async function until(check, description, timeout = 25000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(150);
  }
  throw new Error(`Timed out waiting for ${description}. Last page: ${JSON.stringify(lastPage)}`);
}

let ws;
let send;
try {
  const port = await until(async () => {
    const contents = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    return contents.split(/\r?\n/)[0];
  }, 'Chromium');
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  ws = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  const pending = new Map();
  let nextId = 0;
  ws.addEventListener('message', event => {
    const msg = JSON.parse(event.data);
    if (msg.id) {
      const { resolve, reject } = pending.get(msg.id) || {};
      pending.delete(msg.id);
      if (msg.error) reject?.(new Error(msg.error.message));
      else resolve?.(msg.result);
    } else if (msg.method === 'Network.requestWillBeSent') {
      const url = new URL(msg.params.request.url);
      if (['http:', 'https:'].includes(url.protocol) && !allowed.has(url.origin)) {
        foreign.add(url.origin);
      }
    } else if (msg.method === 'Network.responseReceived') {
      const { url, status } = msg.params.response;
      if (url.startsWith(origin + '/api/')) requests.set(new URL(url).pathname, status);
    } else if (msg.method === 'Network.webSocketHandshakeResponseReceived') {
      sockets.add(msg.params.response.status);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    }
  });
  function call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  send = call;
  await call('Page.enable');
  await call('Runtime.enable');
  await call('Network.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1100, deviceScaleFactor: 1, mobile: false });

  async function evaluate(expression) {
    const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    assert(!exceptionDetails, exceptionDetails?.exception?.description || exceptionDetails?.text);
    return result?.value;
  }
  async function body() {
    const text = await evaluate('document.body.innerText');
    lastPage = text?.slice(0, 700);
    return text || '';
  }
  async function waitText(text) {
    return until(async () => (await body()).includes(text), text);
  }
  async function lookup(kind, value) {
    await evaluate(`(() => {
      const select = document.querySelector('select[name="queryKind"]');
      select.value = ${JSON.stringify(kind)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
      const input = document.querySelector('input[name="query"]');
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.form.requestSubmit();
    })()`);
  }
  const view = await (await fetch(origin + '/api/v1/notarizations?height=972514')).json();
  assert.equal(view.status, 'ready');
  const weight = view.lookup.block.weight;
  const firstHash = view.lookup.block.hash;
  await call('Page.navigate', { url: origin + '/notarizations' });
  await until(async () => await evaluate('document.querySelectorAll("app-notarizations tbody tr").length') === 50, '50 notarization rows');
  observed.push({ page: 'notarizations', rows: 50, snapshot: view.snapshot });
  await lookup('height', '972514');
  await waitText('Notarized Weight ' + weight);
  observed.push({ page: 'older height', height: 972514, weight });
  if (screenshotPath) {
    const shot = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await writeFile(screenshotPath, Buffer.from(shot.data, 'base64'));
  }
  await lookup('hash', firstHash);
  await until(async () => (await evaluate('location.search')).includes('hash='), 'hash query navigation');
  await waitText('Notarized Weight ' + weight);
  await lookup('height', '972513');
  await waitText('BTG ancestry gap');
  await lookup('hash', 'bad-hash');
  await waitText('Invalid or mutually exclusive lookup parameters');
  assert(!(await body()).includes('Notarized Weight ' + weight), 'Stale Weight remained after query error');
  await evaluate('[...document.querySelectorAll("button")].find(b => b.textContent.trim() === "Clear lookup").click()');
  await until(async () => await evaluate('document.querySelectorAll("app-notarizations tbody tr").length') === 50, 'clear lookup');
  await evaluate(`document.querySelector('a[href="/block/${view.snapshot.hash}"]').click()`);
  await waitText(view.snapshot.hash);
  observed.push({ page: 'notary block', hash: view.snapshot.hash });
  await call('Page.navigate', { url: origin + '/tx/' + view.lookup.block.txid });
  await waitText(view.lookup.block.txid);
  const address = 'tnbtg1qw508d6qejxtdg4y5r3zarvary0c5xw7kz6zqzy';
  await call('Page.navigate', { url: origin + '/address/' + address });
  await waitText(address);
  await until(async () => requests.get('/api/address/' + address + '/txs') === 200 &&
    await evaluate('!!document.querySelector("app-address app-transactions-list a.tx-link")'), 'indexed address transactions');
  observed.push({ page: 'notary transaction and address', txid: view.lookup.block.txid, address });
  await evaluate(`document.querySelector('a.testnet[href="${testnetBase}/"]').click()`);
  await until(async () => (await evaluate('location.origin')) === new URL(testnetBase).origin, 'Testnet3 network selection');
  const genesis = '00000000e0781ebe24b91eedc293adfea2f557b53ec379e78959de3853e6f9f6';
  await call('Page.navigate', { url: testnetBase + '/block/' + genesis });
  await waitText(genesis);
  observed.push({ page: 'Testnet3 block', hash: genesis });
  await until(async () => await evaluate(`!!document.querySelector('a.notarynet[href="${base}/"]')`), 'notarynet selector ready');
  await evaluate(`document.querySelector('a.notarynet[href="${base}/"]').click()`);
  await until(async () => (await evaluate('location.origin')) === origin, 'notarynet network selection');
  await until(async () => await evaluate('!!document.querySelector("#btn-notarizations a")'), 'notary navigation ready');
  await evaluate('document.querySelector("#btn-notarizations a").click()');
  await until(async () => await evaluate('document.querySelectorAll("app-notarizations tbody tr").length') === 50, 'notary page through navigation');
  observed.push({ page: 'network round trip', result: 'passed' });
  if (live === '--live') {
    const mutate = async action => JSON.parse((await promisify(execFile)('wsl.exe', [
      '-d', 'Ubuntu-22.04', '--cd', '/', '--', 'python3',
      '/mnt/d/Code/review/btg-mempool/btg/qualification/notarynet.py', action,
    ])).stdout);
    const added = await mutate('browser-add');
    await until(async () => (await body()).includes(added.orphan), 'live snapshot auto-follow', 45000);
    await until(async () => (await body()).includes('Observed BTG branches (2)'), 'live second branch', 45000);
    await evaluate(`(() => { const b = [...document.querySelectorAll('.branch-list button')].find(b => b.textContent.includes(${JSON.stringify(added.anchor.slice(0, 12))})); b.click(); })()`);
    await waitText('Pinned to branch anchor ' + added.anchor);
    const reorg = await mutate('browser-reorg');
    await until(async () => (await body()).includes('The selected branch anchor is no longer available'), 'retracted anchor recovery', 45000);
    await until(async () => await evaluate('document.querySelectorAll("app-notarizations tbody tr").length') === 50, 'reorg restored latest notes', 45000);
    observed.push({ page: 'live auto-follow and pinned-anchor reorg', addedHeight: added.height, replacementHeight: reorg.replacementHeight, result: 'passed' });
  }
  assert.deepEqual([...foreign], [], 'Unexpected browser requests to other origins');
  assert.deepEqual(errors, [], 'Uncaught browser errors');

} finally {
  if (send && ws?.readyState === WebSocket.OPEN) {
    await Promise.race([send('Browser.close').catch(() => {}), delay(1500)]);
  }
  ws?.close();
  child.kill();
  await Promise.race([childExit, delay(4000)]);
  await rm(profile, { force: true, recursive: true, maxRetries: 4 }).catch(() => {});
  const result = JSON.stringify({ origin, observed, api: Object.fromEntries(requests),
    websocketStatuses: [...sockets], foreignOrigins: [...foreign], errors }, null, 2);
  if (process.env.BTG_BROWSER_REPORT) await writeFile(process.env.BTG_BROWSER_REPORT, result + '\n');
  await new Promise(resolve => process.stdout.write(result + '\n', resolve));
}
process.exit(0);
