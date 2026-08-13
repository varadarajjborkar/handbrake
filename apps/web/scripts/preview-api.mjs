/**
 * Development-only stand-in for the API.
 *
 * `pnpm demo --dump <file>` writes a real run -- its steps, its screenshots and
 * its complete event log -- to disk. This serves those dumps over the same
 * routes the Fastify API exposes, so the web app can be developed, reviewed and
 * recorded against real agent output without Postgres, Redis and MinIO running.
 *
 * It is not a mock: every byte it returns was produced by an actual run against
 * the fixture. What it does not do is execute anything, which is why a dump
 * named `*.paused.json` is truncated at an approval request -- that is how the
 * approval card gets a live gate to sit in front of. `*.paused-<ruleId>.json`
 * picks which gate.
 *
 *   node apps/web/scripts/preview-api.mjs [--dumps .handbrake/dumps] [--port 4000]
 */
import { createServer } from 'node:http';
import { readdir, readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { extname, join, resolve } from 'node:path';

const { values } = parseArgs({
  options: {
    dumps: { type: 'string', default: '.handbrake/dumps' },
    blobs: { type: 'string', default: '.handbrake' },
    port: { type: 'string', default: '4000' },
    policy: { type: 'string', default: 'policies/default.yaml' },
  },
});

const dumpDir = resolve(values.dumps);
const blobRoot = resolve(values.blobs);
const port = Number(values.port);

/** @type {Map<string, {run: object, steps: object[], events: object[], paused: boolean}>} */
const runs = new Map();

async function loadDumps() {
  runs.clear();
  const files = (await readdir(dumpDir).catch(() => [])).filter((f) => extname(f) === '.json');
  for (const file of files.sort()) {
    const parsed = JSON.parse(await readFile(join(dumpDir, file), 'utf8'));
    if (!parsed.run?.id) continue;
    const pause = /\.paused(?:-([a-z-]+))?\./.exec(file);
    runs.set(parsed.run.id, {
      ...parsed,
      paused: pause !== null,
      pauseRule: pause?.[1] ?? null,
    });
  }
  console.log(`preview-api: loaded ${runs.size} run(s) from ${dumpDir}`);
}

/** The approval request a paused dump stops at. */
function pauseIndex(entry) {
  if (!entry.paused) return -1;
  return entry.events.findIndex(
    (event) =>
      event.type === 'approval.requested' &&
      (!entry.pauseRule || event.payload.matches.some((match) => match.ruleId === entry.pauseRule)),
  );
}

/** Events the client may see: a paused run stops at its approval request. */
function visibleEvents(entry) {
  const cut = pauseIndex(entry);
  return cut === -1 ? entry.events : entry.events.slice(0, cut + 1);
}

function runStatus(entry) {
  return pauseIndex(entry) === -1 ? entry.run.status : 'awaiting_approval';
}

function pendingApproval(entry) {
  const cut = pauseIndex(entry);
  if (cut === -1) return null;
  const requested = entry.events[cut];
  return {
    id: requested.payload.approvalId,
    stepId: requested.payload.approvalId,
    runId: entry.run.id,
    ruleIds: requested.payload.matches.map((match) => match.ruleId),
    requestedAt: requested.createdAt,
    resolvedAt: null,
    decision: null,
    amendment: null,
    resolvedBy: null,
  };
}

/** Open SSE responses, by run id. */
const streams = new Map();

const writeEvent = (res, event) =>
  res.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${port}`);
  const path = url.pathname;

  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', 'content-type,last-event-id');
  res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  if (path === '/health') return json(res, 200, { status: 'ok' });

  if (path === '/api/runs' && req.method === 'GET') {
    const status = url.searchParams.get('status');
    const list = [...runs.values()]
      .map((entry) => ({
        ...entry.run,
        status: runStatus(entry),
        stepCount: entry.steps.length,
        durationMs:
          entry.run.startedAt && entry.run.endedAt
            ? new Date(entry.run.endedAt).getTime() - new Date(entry.run.startedAt).getTime()
            : null,
      }))
      .filter((run) => !status || status === 'all' || run.status === status)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return json(res, 200, { runs: list });
  }

  const runMatch = /^\/api\/runs\/([^/]+)(\/[a-z]+)?$/.exec(path);
  if (runMatch) {
    const entry = runs.get(runMatch[1]);
    if (!entry) return json(res, 404, { error: 'run_not_found' });
    const tail = runMatch[2];

    if (!tail) {
      return json(res, 200, {
        run: { ...entry.run, status: runStatus(entry) },
        steps: entry.steps,
      });
    }
    if (tail === '/history') return json(res, 200, { events: visibleEvents(entry) });
    if (tail === '/approval') {
      const approval = pendingApproval(entry);
      return approval
        ? json(res, 200, { approval })
        : json(res, 404, { error: 'no_pending_approval' });
    }
    if (tail === '/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      for (const event of visibleEvents(entry)) writeEvent(res, event);
      // Held open so resolving an approval can stream the rest of the run,
      // which is what the worker does over Redis in the real system.
      const listeners = streams.get(entry.run.id) ?? new Set();
      listeners.add(res);
      streams.set(entry.run.id, listeners);
      const beat = setInterval(() => res.write(': keep-alive\n\n'), 15_000);
      req.on('close', () => {
        clearInterval(beat);
        listeners.delete(res);
      });
      return;
    }
  }

  const approvalMatch = /^\/api\/approvals\/([^/]+)$/.exec(path);
  if (approvalMatch && req.method === 'POST') {
    // Resolving a preview approval un-pauses the dump: the rest of the real
    // run's events become visible, exactly as the worker would have emitted
    // them once the gate opened.
    for (const entry of runs.values()) {
      const approval = pendingApproval(entry);
      if (approval?.id === approvalMatch[1]) {
        const remaining = entry.events.slice(pauseIndex(entry) + 1);
        entry.paused = false;
        for (const listener of streams.get(entry.run.id) ?? []) {
          for (const event of remaining) writeEvent(listener, event);
        }
        return json(res, 200, { approval: { ...approval, resolvedAt: new Date().toISOString() } });
      }
    }
    return json(res, 404, { error: 'approval_not_found' });
  }

  if (path.startsWith('/api/screenshots/')) {
    const key = decodeURIComponent(path.slice('/api/screenshots/'.length));
    const file = resolve(join(blobRoot, key));
    if (!file.startsWith(blobRoot)) return json(res, 400, { error: 'bad_key' });
    readFile(file)
      .then((body) => {
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
        res.end(body);
      })
      .catch(() => json(res, 404, { error: 'screenshot_not_found' }));
    return;
  }

  if (path === '/api/policy') {
    readFile(resolve(values.policy), 'utf8')
      .then((text) => {
        // Deliberately crude: enough of the YAML to render the rule list, with
        // no parser dependency in a dev script.
        const rules = [];
        let current = null;
        for (const line of text.split('\n')) {
          const id = /^\s{2}- id:\s*(\S+)/.exec(line);
          if (id) {
            current = { id: id[1], description: '', severity: 'medium', enabled: true };
            rules.push(current);
            continue;
          }
          if (!current) continue;
          const description = /^\s+description:\s*(.+)$/.exec(line);
          if (description) current.description = description[1].replace(/^["']|["']$/g, '');
          const severity = /^\s+severity:\s*(\S+)/.exec(line);
          if (severity) current.severity = severity[1];
          const enabled = /^\s+enabled:\s*(\S+)/.exec(line);
          if (enabled) current.enabled = enabled[1] === 'true';
        }
        json(res, 200, { version: 'preview', rules });
      })
      .catch(() => json(res, 200, { version: 'preview', rules: [] }));
    return;
  }

  json(res, 404, { error: 'not_found' });
});

await loadDumps();
server.listen(port, () => {
  console.log(`preview-api: listening on http://localhost:${port}`);
  console.log('preview-api: this is a development preview of real dumps, not the API.');
});
