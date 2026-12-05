// A tiny Chrome DevTools Protocol client. Node 22+ ships a WebSocket, so driving a
// real browser needs no dependencies at all.
//
// Each candidate browser is probed with an actual CDP round-trip rather than trusted
// because the binary exists: some Chromium builds (Vivaldi) accept the debugging
// socket and then silently ignore every command.
import { spawn } from 'node:child_process';
import { mkdtemp, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CANDIDATES = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Arc.app/Contents/MacOS/Arc',
  '/Applications/Dia.app/Contents/MacOS/Dia',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].filter(Boolean);

const exists = (p) => access(p).then(() => true).catch(() => false);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Some Chromium builds (Arc) append their real profile dir alongside --user-data-dir
// and so enforce a single instance: one orphan from an earlier run blocks every later
// launch. Only processes carrying our own temp-profile prefix are touched, never the
// user's actual browser.
async function killOurOrphans() {
  const { execFile } = await import('node:child_process');
  await new Promise((done) => {
    execFile('pkill', ['-9', '-f', 'texeria-cdp-'], () => done());  // Arc ignores SIGTERM
  });
  await sleep(600);
}

async function tryLaunch(bin, port) {
  const profile = await mkdtemp(join(tmpdir(), 'texeria-cdp-'));
  const proc = spawn(bin, ['--headless=new', '--disable-gpu', '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--window-size=1400,900'],
    { stdio: 'ignore' });

  const cleanup = async () => {
    proc.kill();
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  };

  // Open our own tab: some builds start on an internal page that will not navigate out.
  let target = null;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && !target) {
    const up = await fetch(`http://127.0.0.1:${port}/json/version`).then(r => r.ok).catch(() => false);
    if (up) {
      target = await fetch(`http://127.0.0.1:${port}/json/new?url=about:blank`, { method: 'PUT' })
        .then(r => (r.ok ? r.json() : null)).catch(() => null);
    }
    if (!target?.webSocketDebuggerUrl) { target = null; await sleep(250); }
  }
  if (!target) { await cleanup(); return null; }

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const opened = await new Promise((ok) => {
    ws.onopen = () => ok(true);
    ws.onerror = () => ok(false);
    setTimeout(() => ok(false), 5000);
  });
  if (!opened) { await cleanup(); return null; }

  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    const pending = waiting.get(msg.id);
    if (!pending) return;
    waiting.delete(msg.id);
    msg.error ? pending.no(new Error(msg.error.message)) : pending.ok(msg.result);
  };
  const send = (method, params = {}, timeout = 20_000) => new Promise((ok, no) => {
    const n = ++id;
    waiting.set(n, { ok, no });
    ws.send(JSON.stringify({ id: n, method, params }));
    setTimeout(() => {
      if (waiting.delete(n)) no(new Error(`${method} timed out`));
    }, timeout);
  });

  // The probe: a browser that ignores this is no use to us.
  try { await send('Page.enable', {}, 4000); }
  catch { try { ws.close(); } catch {} await cleanup(); return null; }

  return { ws, proc, send, cleanup };
}

// A leftover browser from an aborted run holds its debugging port, and the next
// launch then silently talks to the wrong instance. Take a free one each time.
async function freePort() {
  const { createServer } = await import('node:net');
  return new Promise((ok) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); });
  });
}

export async function launch({ port } = {}) {
  await killOurOrphans();
  for (const bin of CANDIDATES) {
    if (!(await exists(bin))) continue;
    const session = await tryLaunch(bin, port ?? await freePort());
    if (!session) continue;
    const { ws, send, cleanup } = session;

    return {
      browser: bin.split('/').pop(),
      async goto(url) {
        await send('Runtime.enable');
        // Installed before any page script runs, so a throw during startup is caught.
        await send('Page.addScriptToEvaluateOnNewDocument', {
          source: `window.__errors = [];
                   addEventListener('error', e => window.__errors.push(String(e.message)));
                   addEventListener('unhandledrejection', e => window.__errors.push('rejection: ' + e.reason));`,
        });
        await send('Page.navigate', { url });
      },
      errors() { return this.eval(() => window.__errors || []); },
      // Runs `fn` in the page and returns its value. Async functions are awaited.
      async eval(fn, ...args) {
        const src = `(${fn.toString()})(${args.map(a => JSON.stringify(a)).join(',')})`;
        const r = await send('Runtime.evaluate', {
          expression: src, awaitPromise: true, returnByValue: true,
        });
        if (r.exceptionDetails) {
          throw new Error(r.exceptionDetails.exception?.description || 'page threw');
        }
        return r.result.value;
      },
      // Polls in-page until `fn` returns truthy.
      async until(fn, { timeout = 25_000, label = 'condition' } = {}) {
        const deadline = Date.now() + timeout;
        let last;
        while (Date.now() < deadline) {
          last = await this.eval(fn).catch(() => undefined);
          if (last) return last;
          await sleep(150);
        }
        throw new Error(`timed out waiting for ${label}`);
      },
      // Pin the viewport so layout assertions never depend on the browser window.
      async setViewport(width, height, deviceScaleFactor = 1) {
        await send('Emulation.setDeviceMetricsOverride',
          { width, height, deviceScaleFactor, mobile: false });
      },
      async screenshot(path, { fullPage = false } = {}) {
        const r = await send('Page.captureScreenshot',
          { format: 'png', captureBeyondViewport: fullPage });
        const { writeFile, mkdir } = await import('node:fs/promises');
        const { dirname } = await import('node:path');
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, Buffer.from(r.data, 'base64'));
        return path;
      },
      async close() {
        try { ws.close(); } catch {}
        await cleanup();
      },
    };
  }
  return null;
}
