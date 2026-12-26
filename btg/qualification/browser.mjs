import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [browser, base, block, tx, address] = process.argv.slice(2);
assert(browser && base && block && tx && address, 'usage: browser.mjs CHROMIUM ORIGIN BLOCK TX ADDRESS');
const origin = new URL(base).origin;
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
      if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) {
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
  const pages = [
    ['/', 'Bitcoin Gold', '', 'Recent Blocks'],
    [`/block/${block}`, block, `block/${block}`, 'Block'],
    [`/tx/${tx}`, tx, `tx/${tx}`, 'Confirmed'],
    [`/address/${address}`, address, `address/${address}`, 'BTG'],
  ];
  for (const [path, needle, endpoint, content] of pages) {
    await call('Page.navigate', { url: origin + path });
    const page = await until(async () => {
      const { result } = await call('Runtime.evaluate', {
        expression: '({ path: location.pathname, title: document.title, text: document.body?.innerText })',
        returnByValue: true,
      });
      const value = result?.value;
      lastPage = value && { path: value.path, title: value.title, excerpt: value.text?.slice(0, 650) };
      const dataLoaded = !endpoint || [...requests].some(([url, status]) =>
        url.endsWith('/' + endpoint) && status === 200);
      return value?.path === path && (value.text?.includes(needle) || value.title?.includes(needle))
        && value.text?.includes(content) && dataLoaded && value;
    }, path);
    observed.push({ path, title: page.title, excerpt: page.text.slice(0, 900) });
  }
  for (const path of [`block/${block}`, `tx/${tx}`, `address/${address}`]) {
    assert([...requests].some(([url, status]) => url.endsWith('/' + path) && status === 200),
      `No successful real API response for ${path}`);
  }
  assert(sockets.has(101), 'No WebSocket upgrade observed');
  assert.deepEqual([...foreign], [], 'Unexpected browser requests to other origins');
  assert.deepEqual(errors, [], 'Uncaught browser errors');
  assert(![...requests].some(([url]) => /\/fees\/(?:recommended|mempool-blocks)|\/rbf$|\/cpfp\/|\/mining\/pools/.test(url)),
    'A disabled service was requested');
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
  await new Promise(resolve => process.stdout.write(result + '\n', resolve));
}
process.exit(0);
