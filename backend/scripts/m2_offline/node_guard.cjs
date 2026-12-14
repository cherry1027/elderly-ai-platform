// Loaded only by local M2 SQL checks. No hosted network is permitted.
globalThis.__MEMY_M2_SQL_NETWORK_BLOCKED = true;
const blocked = () => { throw new Error('Network is disabled for local M2 SQL checks.'); };
const net = require('node:net');
net.connect = net.createConnection = net.Socket.prototype.connect = blocked;
for (const name of ['node:http', 'node:https']) {
  const module = require(name);
  module.request = module.get = blocked;
}
const dns = require('node:dns');
dns.lookup = dns.resolve = blocked;
dns.promises.lookup = dns.promises.resolve = blocked;
globalThis.fetch = blocked;
if ('WebSocket' in globalThis) globalThis.WebSocket = blocked;
