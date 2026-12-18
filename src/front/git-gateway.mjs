// The Git gateway: answers "git clone", "git fetch" and "git push" on this computer.
//
// Who can reach it, and what stops whom:
//   - It listens on 127.0.0.1 and on no other address: other computers cannot reach it.
//     (The server is what other computers talk to; it will know each asker by
//     the asker's own key.)
//   - Every program and every user id of this computer can open a connection to the port.
//     What stops them is the secret of the run: 16 random bytes, made when the gateway
//     starts, that stand first in its address (http://127.0.0.1:<port>/<secret>/). A
//     request whose path does not start with the secret is answered 404, with no words,
//     and nothing is opened. Only who was given the address (the person who started the
//     gateway sees it printed) can clone or push. Keep the address to yourself.
//   - A web page in a browser of this computer can send a request to the port without
//     asking first (a "simple" cross-site request). A browser always marks such a request:
//     it carries an Origin header or Sec-Fetch-* headers, and Git sends neither. Such a
//     request is refused (403, no words). A request that names another host than this
//     address (a page that renamed itself to 127.0.0.1) is refused the same way. A POST is
//     answered only when its Content-Type is exactly the one Git sends for that service;
//     only GET and POST are answered at all (405 otherwise), and no CORS header is ever
//     sent, so a page cannot read an answer either.
//
// The gateway is run by a person (or a machine) with a registered key that holds the right
// for the Git door ("door-git"). That key is the asker of everything the gateway sends,
// and it signs every change a push brings in. For each request of the Git client the
// gateway opens one session of the outbound check; the Git door (doors/git/serve.mjs)
// writes its answer into that session, and what the session let through is what the
// client gets. Nothing else is written to the client: when a request is refused before a
// session exists, the client gets a status line and no words.
//
//   const gw = await startGitGateway(store, { signer });
//   git clone <gw.url> folder          (gw.url: http://127.0.0.1:<port>/<secret>)
//   await gw.close();

import { randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import zlib from 'node:zlib';
import { OrchardError, fail } from '../base/errors.mjs';
import { openOutbound } from '../boundary/outbound.mjs';
import { makeRequest } from '../door/request.mjs';
import { receivePack } from '../doors/git/receive.mjs';
import { FLUSH, pkt } from '../doors/git/pktline.mjs';
import { SERVICES, advertise, report, uploadPack } from '../doors/git/serve.mjs';
import { gitTagsOf } from '../doors/git/tags.mjs';

export const GATEWAY_HOST = '127.0.0.1';
const MAX_BODY = 1024 * 1024 * 1024; // the largest request (a push) the gateway reads
const TOKEN_BYTES = 16;

// The part of a request that comes after the secret, or null when the path does not start
// with "/<secret>/". (Compared in constant time; a part of another length is not the secret.)
function afterToken(pathname, token) {
  const end = pathname.indexOf('/', 1);
  if (!pathname.startsWith('/') || end < 0) return null;
  const given = Buffer.from(pathname.slice(1, end), 'utf8');
  if (given.length !== token.length || !timingSafeEqual(given, token)) return null;
  return pathname.slice(end);
}

// What a request asks for, read before any of its body: { what, service } or { status }.
function route(method, rest, url, headers) {
  if (method !== 'GET' && method !== 'POST') return { status: 405 };
  const service = url.searchParams.get('service');
  if (method === 'GET') return rest === '/info/refs' && SERVICES.includes(service) ? { what: `refs:${service}`, service } : { status: 404 };
  const what = rest.slice(1);
  if (!SERVICES.includes(what)) return { status: 404 };
  // Exactly what Git sends. (A web page can send text/plain without asking first; not this.)
  if (headers['content-type'] !== `application/x-${what}-request`) return { status: 415 };
  return { what, service: null };
}

// Starts the gateway. opts: { signer, port (default: one the system picks), clock (for
// tests: () => milliseconds), maxBody, token (for tests: the secret as hex text; default:
// 16 random bytes) }. Returns a promise of { port, host, url, opened, close() }; opened is
// how many sessions of the outbound check the gateway opened so far.
export function startGitGateway(store, opts = {}) {
  const { signer } = opts;
  if (!signer || typeof signer.sign !== 'function') fail('USAGE', 'the Git gateway is run with the key of the person who starts it');
  if (opts.token !== undefined && (typeof opts.token !== 'string' || !/^(?:[0-9a-f]{2}){16,64}$/.test(opts.token))) fail('USAGE', 'the secret of the Git gateway is given as lower-case hex text of 16 to 64 bytes');
  const token = Buffer.from(opts.token === undefined ? randomBytes(TOKEN_BYTES).toString('hex') : opts.token, 'utf8');
  const clock = opts.clock || Date.now;
  const maxBody = opts.maxBody || MAX_BODY;
  let opened = 0;

  // One request of the Git client: returns { status, type, parts }.
  const answer = ({ what, service }, body) => {
    const now = clock();
    const parts = [];
    let session;
    try {
      opened += 1;
      session = openOutbound(store, makeRequest(signer, 'send', store.id, { door: 'git', at: now }), { now, transport: (bytes) => parts.push(Buffer.from(bytes)) });
    } catch (err) {
      if (!(err instanceof OrchardError)) throw err;
      return { status: err.code === 'READ_ONLY' ? 503 : 403, parts: [] }; // written down by the outbound check; no words for the client
    }
    try {
      if (what.startsWith('refs:')) {
        // The named versions of the store leave as Git tags, through the
        // same session of the outbound check as every line.
        // (An imported annotated tag goes out as its tag object: doors/git/tags.mjs.)
        advertise(session, service, { tags: gitTagsOf(store) });
        return { status: 200, type: `application/x-${service}-advertisement`, parts };
      }
      // The same tags as advertised: a clone wants the tag object of an annotated tag.
      if (what === 'git-upload-pack') uploadPack(session, body, { tags: gitTagsOf(store) });
      else report(session, receivePack(store, body, { signer, now }));
      return { status: 200, type: `application/x-${what}-result`, parts };
    } catch (err) {
      if (!(err instanceof OrchardError)) throw err;
      // The session was refused by the outbound check: its one message, as Git shows an
      // error of the other side. Any other refusal (a request this door does not answer):
      // a status line, and no words.
      if (!session.refused) return { status: err.code === 'USAGE' || err.code === 'NOT_ALLOWED' || err.code === 'UNKNOWN' ? 400 : 500, parts: [] };
      parts.length = 0;
      const head = what.startsWith('refs:') ? [pkt(`# service=${service}\n`), FLUSH] : [];
      session.no((text) => Buffer.concat([...head, pkt(`ERR ${text}\n`)]));
      return { status: 200, type: what.startsWith('refs:') ? `application/x-${service}-advertisement` : `application/x-${what}-result`, parts };
    }
  };

  const server = http.createServer((req, res) => {
    const end = (status, type, parts = []) => {
      const body = Buffer.concat(parts);
      res.writeHead(status, { ...(type ? { 'Content-Type': type } : {}), 'Content-Length': body.length, 'Cache-Control': 'no-cache', Connection: 'close' });
      res.end(body);
    };
    // A request that is refused before its body is read: the body is not read, nothing is opened.
    const refuse = (status) => {
      req.resume();
      end(status);
    };
    // Only a program on this computer, speaking to this address by its number or as "localhost".
    const host = String(req.headers.host || '').replace(/:\d+$/, '');
    if (req.socket.remoteAddress !== GATEWAY_HOST || (host !== GATEWAY_HOST && host !== 'localhost')) {
      refuse(403);
      return;
    }
    // A browser marks what a web page sends; Git sends neither header.
    if (req.headers.origin !== undefined || Object.keys(req.headers).some((h) => h.startsWith('sec-fetch-'))) {
      refuse(403);
      return;
    }
    let url;
    try {
      url = new URL(req.url, `http://${GATEWAY_HOST}`);
    } catch {
      refuse(404);
      return;
    }
    const rest = afterToken(url.pathname, token);
    if (rest === null) {
      refuse(404);
      return;
    }
    const asked = route(req.method, rest, url, req.headers);
    if (asked.status) {
      refuse(asked.status);
      return;
    }
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBody) tooBig = true;
      else chunks.push(chunk);
    });
    req.on('error', () => end(400));
    req.on('end', () => {
      if (tooBig) {
        end(413);
        return;
      }
      try {
        let body = Buffer.concat(chunks);
        if (req.headers['content-encoding'] === 'gzip') body = zlib.gunzipSync(body, { maxOutputLength: maxBody });
        const out = answer(asked, body);
        end(out.status, out.type, out.parts);
      } catch {
        end(500); // a fault of the program: no words leave
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port || 0, GATEWAY_HOST, () => {
      const { port } = server.address();
      resolve({
        port,
        host: server.address().address,
        url: `http://${GATEWAY_HOST}:${port}/${token.toString('utf8')}`,
        get opened() {
          return opened;
        },
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}
