import { lookup } from 'node:dns/promises';
import { Agent, buildConnector } from 'undici';

// Funnel can publish several ingress addresses. Only TLS handshakes compete.
// The HTTP client gets a single verified socket, keeping the token, message and
// photo out of every other connection. No replay on a failed HTTP response.
export function gatewayConnector(signal, resolve = lookup, dial = buildConnector({
  timeout: 5000, rejectUnauthorized: true, allowH2: false,
})) {
  return (options, done) => {
    const pending = new Set();
    let finished = false;
    function finish(error, winner = null) {
      if (finished) return;
      finished = true;
      signal.removeEventListener('abort', abort);
      for (const socket of pending) if (socket !== winner) socket.destroy();
      pending.clear();
      done(error, winner);
    }
    const abort = () => finish(new Error('Gateway connection cancelled'));
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });

    async function open() {
      const records = await resolve(options.hostname, { all: true });
      if (finished) return;
      const addresses = [...new Set(records.map(row => row.address))].slice(0, 4);
      const winner = await Promise.any(addresses.map(address => new Promise((accept, reject) => {
        const socket = dial({ ...options, hostname: address, servername: options.hostname },
          (error, connected) => error ? reject(error) : accept(connected));
        pending.add(socket);
      })));
      finish(null, winner);
    }
    open().catch(() => finish(new Error('Gateway connection failed')));
  };
}

// Only the provider request boundary sends HTTP, including redirects and streams.
export function createGatewayDispatcher(url, signal) {
  const target = new URL(url);
  if (target.protocol !== 'https:' || !target.hostname.endsWith('.ts.net')) return;
  return new Agent({ connect: gatewayConnector(signal) });
}
