// The sending half of the client (client.mjs): it runs in a worker thread, makes one HTTP
// or HTTPS call at a time, and hands the answer back. The program itself stays simple and
// in step (every function of the door and of the working folder is synchronous): it waits
// for this worker instead of becoming asynchronous from top to bottom.
//
// A message in:  { url, body, port, flag, timeoutMs, pin, maxBytes }
//   port   a MessagePort the answer is posted to
//   flag   an Int32Array over shared memory; set to 1 and notified when the answer is posted
//   pin    for HTTPS: the SHA-256 fingerprint of the server's certificate (hex, lower case).
//          The certificate is trusted because it is the pinned one, not because of who
//          signed it: a company's own server has a certificate of its own making.
// A message out: { ok: true, body } | { ok: false, code, message }
//
// A second kind of call (the link to the LLM: server/model-link.mjs): with
// json: true the body is a JSON text, sent as application/json to the path of the address
// as it is written, and the answer is handed back as it came. Such a call
// goes to this machine only (127.0.0.1 or localhost): any other host is refused here, in
// the one file that sends, before a connection is opened.

import http from 'node:http';
import https from 'node:https';
import { parentPort } from 'node:worker_threads';

const TYPE = 'application/x-orchard';

function call({ url, body, timeoutMs, pin, maxBytes, json }, done) {
  let target;
  try {
    target = new URL(url);
  } catch {
    return done({ ok: false, code: 'USAGE', message: `"${String(url).slice(0, 100)}" is not the address of a server` });
  }
  const secure = target.protocol === 'https:';
  if (!secure && target.protocol !== 'http:') return done({ ok: false, code: 'USAGE', message: 'the address of a server starts with http:// or https://' });
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(target.hostname);
  // An unencrypted connection only to this machine.
  if (!secure && !local) return done({ ok: false, code: 'NOT_ALLOWED', message: `the connection to ${target.hostname} would not be encrypted; a server on another machine is reached by https:// only` });
  if (json && target.hostname !== '127.0.0.1' && target.hostname !== 'localhost') return done({ ok: false, code: 'NOT_ALLOWED', message: `a model is called on this machine only in this stage (127.0.0.1 or localhost), not at ${target.hostname}; nothing was sent` });
  let finished = false;
  const finish = (out) => {
    if (finished) return;
    finished = true;
    done(out);
  };
  const options = {
    method: 'POST',
    hostname: target.hostname.replace(/^\[|\]$/g, ''),
    port: target.port || (secure ? 443 : 80),
    path: json ? target.pathname || '/' : target.pathname === '/' || !target.pathname ? '/orchard/1' : target.pathname,
    headers: { 'Content-Type': json ? 'application/json' : TYPE, 'Content-Length': body.length, Connection: 'close' },
    agent: false,
    timeout: timeoutMs,
  };
  if (secure) {
    // Judged by the pin below, on the connection itself, before a byte of the call leaves.
    options.rejectUnauthorized = false;
  }
  const req = (secure ? https : http).request(options, (res) => {
    if (res.statusCode !== 200) {
      res.resume();
      return finish({ ok: false, code: res.statusCode === 404 || res.statusCode === 415 ? 'USAGE' : 'OFFLINE', message: json ? `the model answered with status ${res.statusCode}` : `the server answered with status ${res.statusCode}; is this the address of an Orchard server?` });
    }
    const chunks = [];
    let size = 0;
    res.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        return finish({ ok: false, code: 'TOO_BIG', message: `the answer of the server is larger than ${maxBytes} bytes` });
      }
      chunks.push(chunk);
      return undefined;
    });
    res.on('error', (err) => finish({ ok: false, code: 'OFFLINE', message: `the answer of the server broke off (${err.code || err.message})` }));
    res.on('end', () => finish({ ok: true, body: new Uint8Array(Buffer.concat(chunks)) }));
    return undefined;
  });
  req.on('timeout', () => {
    req.destroy();
    finish({ ok: false, code: 'OFFLINE', message: `the server did not answer within ${Math.round(timeoutMs / 1000)} seconds` });
  });
  req.on('error', (err) => finish({ ok: false, code: 'OFFLINE', message: `the server was not reached (${err.code || err.message})` }));
  // With a pin, the bytes of the call leave only after the certificate was looked at and
  // accepted. Certificate validation and body sending are in one handler so the guarantee
  // is impossible to miss.
  if (secure) {
    req.on('socket', (socket) => {
      socket.on('secureConnect', () => {
        const cert = socket.getPeerCertificate();
        const seen = cert && cert.fingerprint256 ? cert.fingerprint256.replace(/:/g, '').toLowerCase() : '';
        if (!pin || seen !== String(pin).toLowerCase()) {
          req.destroy();
          finish({ ok: false, code: 'NOT_ALLOWED', message: pin ? 'the certificate of the server is not the one this machine was told to trust; nothing was sent. If the server got a new certificate, add the remote again with its new fingerprint' : 'this remote has no fingerprint of the server\'s certificate; add it with "orchard remote add NAME URL --pin FINGERPRINT"' });
          return;
        }
        if (!finished) req.end(body);
      });
    });
  } else req.end(body);
  return undefined;
}

parentPort.on('message', (msg) => {
  const { port, flag } = msg;
  const done = (out) => {
    port.postMessage(out);
    Atomics.store(flag, 0, 1);
    Atomics.notify(flag, 0);
  };
  try {
    call(msg, done);
  } catch (err) {
    done({ ok: false, code: 'OFFLINE', message: `the call could not be made (${err && err.message ? err.message : String(err)})` });
  }
});
