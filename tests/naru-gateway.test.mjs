import test from 'node:test';
import assert from 'node:assert/strict';
import { createGatewayDispatcher, gatewayConnector } from '../server/assistant/gateway-dispatcher.js';

const options = { hostname: 'gateway.example.ts.net', port: '443', protocol: 'https:' };
const resolve = async () => [{ address: '192.0.2.1' }, { address: '192.0.2.2' }, { address: '192.0.2.1' }];
test('local model development and non-Funnel providers keep the default transport', () => {
  for (const url of ['http://localhost/v1', 'https://model.example/v1', 'https://test.ts.net.example/v1']) {
    assert.equal(createGatewayDispatcher(url, new AbortController().signal), undefined);
  }
});
function setup(lookup = resolve) {
  const controller = new AbortController();
  const sockets = [];
  const calls = [];
  const connect = gatewayConnector(controller.signal, lookup, (target, complete) => {
    const socket = { target, complete, destroyed: false, destroy() { this.destroyed = true; } };
    sockets.push(socket);
    return socket;
  });
  const result = new Promise(resolve => connect(options, (error, socket) => {
    calls.push({ error, socket });
    resolve(calls[0]);
  }));
  return { controller, sockets, calls, result };
}

test('the HTTP sender receives one verified route even if two gateway handshakes succeed', async () => {
  const { sockets, calls, result } = setup();
  await Promise.resolve();
  assert.deepEqual(sockets.map(socket => socket.target.hostname), ['192.0.2.1', '192.0.2.2']);
  for (const socket of sockets) assert.equal(socket.target.servername, options.hostname);
  sockets[1].complete(null, sockets[1]);
  sockets[0].complete(null, sockets[0]);
  assert.equal((await result).socket, sockets[1]);
  assert.equal(calls.length, 1);
  assert.equal(sockets[0].destroyed, true);
  assert.equal(sockets[1].destroyed, false);
});

test('a stalled first gateway cannot hold up the other verified connection', async () => {
  const { sockets, result } = setup();
  await Promise.resolve();
  sockets[1].complete(null, sockets[1]);
  assert.equal((await result).socket, sockets[1]);
  assert.equal(sockets[0].destroyed, true);
});

test('failed gateway candidates release sockets without disclosing addresses', async () => {
  const { sockets, result } = setup();
  await Promise.resolve();
  for (const socket of sockets) socket.complete(new Error(socket.target.hostname), null);
  const outcome = await result;
  assert.equal(outcome.error.message, 'Gateway connection failed');
  assert.equal(outcome.socket, null);
  assert.ok(sockets.every(socket => socket.destroyed));
});

test('cancellation during lookup or TLS cannot dispatch a late message', async () => {
  const early = setup();
  early.controller.abort();
  assert.equal((await early.result).socket, null);
  assert.equal(early.sockets.length, 0);
  const late = setup();
  await Promise.resolve();
  late.controller.abort();
  late.sockets[0].complete(null, late.sockets[0]);
  assert.equal((await late.result).socket, null);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(late.sockets.every(socket => socket.destroyed));
  assert.equal(late.calls.length, 1);
});
