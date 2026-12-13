// Standalone OpenCode bridge for the GitHub Pages deployment.
//
// Why this exists: browsers block https://obbjde-rgb.github.io from calling
// http://127.0.0.1:4096 directly (Private Network Access / loopback rules),
// and `opencode serve` does not send PNA headers. This tiny zero-dependency
// proxy listens on 127.0.0.1:4098, adds the same CORS + PNA headers that
// med-loc's server.ts sends, and forwards everything verbatim to the real
// OpenCode serve on 127.0.0.1:4096 (including the SSE /event stream).
//
// It is intentionally NOT started/stopped by start-all/stop-all-3001-3004:
// stopping the app servers (3001-3004) must not take OpenCode down with them.
// Manage it with start-opencode-bridge.sh / stop-opencode-bridge.sh.
//
// Env:
//   OPENCODE_BRIDGE_PORT  listen port (default 4098)
//   OPENCODE_SERVER_URL   target serve URL (default http://127.0.0.1:4096)

import http from 'node:http';

const LISTEN_PORT = Number(process.env.OPENCODE_BRIDGE_PORT || 4098);
const TARGET = new URL(process.env.OPENCODE_SERVER_URL || 'http://127.0.0.1:4096');
const ALLOW_ANY_ORIGIN = process.env.OPENCODE_BRIDGE_ALLOW_ANY_ORIGIN !== '0';

function applyCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', ALLOW_ANY_ORIGIN ? origin : 'https://obbjde-rgb.github.io');
  }
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,PUT,PATCH,POST,DELETE');
  const requestedHeaders = req.headers['access-control-request-headers'];
  res.setHeader('Access-Control-Allow-Headers', requestedHeaders || 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
  // PNA: answer affirmatively on preflight AND on actual responses so both
  // simple and non-simple loopback requests from the https page are allowed.
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Vary', 'Origin, Access-Control-Request-Headers, Access-Control-Request-Private-Network');
}

const server = http.createServer((req, res) => {
  applyCorsHeaders(req, res);

  const url = new URL(req.url || '/', 'http://127.0.0.1');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (url.pathname === '/__bridge_health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, bridge: 'opencode-bridge', target: TARGET.origin, port: LISTEN_PORT }));
    return;
  }

  const targetUrl = new URL(url.pathname + url.search, TARGET);
  const forwardHeaders = { ...req.headers, host: targetUrl.host };
  delete forwardHeaders.origin;
  delete forwardHeaders['access-control-request-private-network'];
  let proxyReq;
  try {
    proxyReq = http.request(
      targetUrl,
      {
        method: req.method,
        headers: forwardHeaders,
      },
      (proxyRes) => {
        const headers = { ...proxyRes.headers };
        delete headers['content-length'];
        // Re-apply CORS/PNA on the way out (upstream serve has no PNA support).
        applyCorsHeaders(req, res);
        res.writeHead(proxyRes.statusCode || 502, headers);
        proxyRes.pipe(res);
      },
    );
  } catch (err) {
    applyCorsHeaders(req, res);
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: `bridge error: ${err.message}`, code: 'opencode_unreachable' }));
    return;
  }

  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      applyCorsHeaders(req, res);
      res.writeHead(502, { 'Content-Type': 'application/json' });
    }
    res.end(
      JSON.stringify({
        error: `تعذّر الاتصال بخادم OpenCode المحلي (${TARGET.origin}): ${err.message}`,
        code: 'opencode_unreachable',
      }),
    );
  });

  // Long-lived SSE (/event) and long model turns: never time out.
  req.socket.setTimeout(0);
  proxyReq.setTimeout(0);
  req.pipe(proxyReq);
});

server.requestTimeout = 0;
server.headersTimeout = 0;
server.timeout = 0;

server.listen(LISTEN_PORT, '127.0.0.1', () => {
  console.log(`[opencode-bridge] http://127.0.0.1:${LISTEN_PORT} -> ${TARGET.origin}`);
});
