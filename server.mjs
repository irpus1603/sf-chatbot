// HTTPS server for running the built app on this machine's network address.
// Start with `pnpm start:lan` (builds first). Plain `pnpm start` stays on http://localhost.
// HOST (default 0.0.0.0), PORT (default 3000), LAN_CERT and LAN_KEY (default .data/certs/lan.*).
import { createServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import next from 'next';

const host = process.env.HOST || '0.0.0.0';
const port = parseInt(process.env.PORT || '3000', 10);
const certPath = process.env.LAN_CERT || '.data/certs/lan.crt';
const keyPath = process.env.LAN_KEY || '.data/certs/lan.key';

let tls;
try {
  tls = { cert: readFileSync(certPath), key: readFileSync(keyPath) };
} catch {
  console.error(`No TLS certificate at ${certPath}. Run: pnpm cert:lan`);
  process.exit(2);
}

const app = next({ dev: false, hostname: host, port });
const handle = app.getRequestHandler();

await app.prepare();
createServer(tls, (req, res) => handle(req, res)).listen(port, host, () => {
  const addrs = Object.values(networkInterfaces()).flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address);
  console.log(`> CPQ Insight on https://localhost:${port}`);
  for (const a of addrs) console.log(`> and https://${a}:${port}`);
  if (process.env.SF_CALLBACK_URL) console.log(`> Sign-in runs on ${new URL(process.env.SF_CALLBACK_URL).origin}`);
});
