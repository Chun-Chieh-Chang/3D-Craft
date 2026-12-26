/** Both ends of the live link (ADR 0238) over a real WebSocket: the server's LiveBridge and the app's AiBridge with a real DocHistory. */
import { afterEach, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createEmptyAssembly, createEmptyPart, DocHistory } from '@3db/model';
import { listenForApp, LiveBridge } from '../src/bridge';
import { AiBridge, type AiBridgeStatus } from '../../web/src/state/aiBridge';
import { discoverMcp } from '../../web/src/state/mcpDiscovery';
import { WebSocket as NodeSocket } from 'ws';
import { LIVE_BLOCKED_PORTS, LIVE_PROTOCOL, LIVE_SETUP_PORT, liveCode, parseLiveCode, toBase64 } from '@3db/io';

const wait = (ok: () => boolean) => new Promise<void>((resolve, reject) => {
  const t0 = Date.now();
  const tick = () => (ok() ? resolve() : Date.now() - t0 > 5000 ? reject(new Error('timed out waiting')) : setTimeout(tick, 10));
  tick();
});
let server: LiveBridge | null = null;
afterEach(async () => { await server?.stop(); server = null; });

async function linked(code?: (s: LiveBridge) => string) {
  server = new LiveBridge({});
  await server.start();
  const history = new DocHistory(createEmptyPart());
  const statuses: AiBridgeStatus[] = [];
  const app = new AiBridge({ history, blobs: () => new Map(), assembly: () => null, isPart: () => true, onStatus: (s) => statuses.push(s) });
  app.connect(code ? code(server) : server.code);
  return { history, app, statuses, server };
}
const addVar = (id: string, name: string) => ({ type: 'addVariable', variable: { id, name, expr: '1' } }) as never;

it('rejects a foreign Origin before accepting its hello', async () => {
  server = new LiveBridge({});
  await server.start();
  const ws = new NodeSocket(`ws://127.0.0.1:${server.listeningPort}`, { origin: 'https://example.com' });
  const closed = new Promise<number>((resolve) => ws.on('close', resolve));
  expect(await closed).toBe(4403);
  expect(server.connected).toBe(false);
});

it('lists the ports this WebSocket and fetch refuse, and gives no code for them', async () => {
  // asked of the platform itself: a blocked port fails before anything is sent
  const refused = async (port: number) => fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(3000) }).then(() => false, (e) => /bad port/.test(String(e?.cause?.message)));
  expect(LIVE_BLOCKED_PORTS.length).toBeGreaterThan(0);
  for (const port of LIVE_BLOCKED_PORTS) {
    expect(await refused(port), `port ${port}`).toBe(true);
    expect(parseLiveCode(liveCode(port, 'a'.repeat(16)))).toEqual({ error: 'port' });
  }
  expect(LIVE_BLOCKED_PORTS).not.toContain(LIVE_SETUP_PORT);
  expect(parseLiveCode(liveCode(LIVE_SETUP_PORT, 'a'.repeat(16)))).toEqual({ port: LIVE_SETUP_PORT, token: 'a'.repeat(16) });
});

it('passes over the blocked ports the system gives, holding each until it has a good one', async () => {
  const given = [5060, 5061, 6000, 10080, 40000, 40001];
  const open = new Set<number>();
  const asked: number[] = [];
  const heldAtEachTry: number[] = [];
  const server = await listenForApp(0, async (port) => {
    asked.push(port);
    heldAtEachTry.push(open.size);
    const mine = given[asked.length - 1]!;
    open.add(mine);
    return { address: () => ({ port: mine, address: '127.0.0.1', family: 'IPv4' }), close: () => { open.delete(mine); } };
  });
  expect(server.address()).toMatchObject({ port: 40000 });
  expect(asked).toEqual([0, 0, 0, 0, 0]);
  expect(heldAtEachTry).toEqual([0, 1, 2, 3, 4]);
  expect([...open]).toEqual([40000]);
});

it('refuses to listen on a blocked port it is told to use, and frees the held ones when listening fails', async () => {
  await expect(new LiveBridge({ port: 6000 }).start()).rejects.toThrow('browsers block port 6000');
  let closed = 0;
  let tries = 0;
  await expect(listenForApp(0, async () => {
    if (++tries === 3) throw new Error('no free port');
    return { address: () => ({ port: 6000, address: '127.0.0.1', family: 'IPv4' }), close: () => { closed++; } };
  })).rejects.toThrow('no free port');
  expect(closed).toBe(2);
});

it('detects an opted-in loopback bridge without claiming a session or exposing pairing data', async () => {
  const pages = 'https://chun-chieh-chang.github.io';
  const socketFor = (origin: string) => class extends NodeSocket {
    constructor(url: string) { super(url, { origin }); }
  } as unknown as typeof WebSocket;
  server = new LiveBridge({ origins: [pages] });
  const port = await server.start();
  const { signal } = new AbortController();
  expect(await discoverMcp(signal, port, socketFor(pages))).toBe('ready');
  expect(await discoverMcp(signal, port, socketFor('https://example.com'))).toBe('origin');
  expect(server.connected).toBe(false);
  expect(server.takePending()).toBeNull();
  for (const badPort of [NaN, Infinity, 0, -1, 1000.5, 65536]) {
    expect(await discoverMcp(signal, badPort, socketFor(pages))).toBe('unreachable');
  }
});

it('keeps the first app when another tries to connect', async () => {
  const first = await linked();
  await wait(() => first.statuses.some((s) => s.state === 'on'));
  const states: AiBridgeStatus[] = [];
  const second = new AiBridge({ history: new DocHistory(createEmptyPart()), blobs: () => new Map(), assembly: () => null, isPart: () => true, onStatus: (s) => states.push(s) });
  second.connect(first.server.code);
  await wait(() => states.some((s) => s.state === 'error'));
  expect(states.at(-1)).toMatchObject({ state: 'error', reason: 'refused' });
  expect((await first.server.request({ kind: 'apply', target: 'part', commands: [addVar('one', 'One')], label: 'AI' })).ok).toBe(true);
  expect(first.history.doc.variables[0]?.name).toBe('One');
});

it('closes a connection that never answers a batch', async () => {
  server = new LiveBridge({ answerMs: 30 });
  await server.start();
  const ws = new NodeSocket(`ws://127.0.0.1:${server.listeningPort}`);
  const closed = new Promise<number>((resolve) => ws.on('close', resolve));
  await new Promise<void>((resolve) => ws.on('open', resolve));
  ws.send(JSON.stringify({ type: 'hello', protocol: LIVE_PROTOCOL, token: server.token, version: 0, doc: createEmptyPart(), open: { kind: 'part' }, blobs: {} }));
  await wait(() => server!.connected);
  await expect(server.request({ kind: 'apply', target: 'part', commands: [addVar('one', 'One')], label: 'AI' })).rejects.toThrow('did not answer');
  expect(await closed).toBe(4408);
});

it('refuses mutation outside a part and resets the batch count on reconnect', async () => {
  server = new LiveBridge({});
  await server.start();
  let part = true;
  const history = new DocHistory(createEmptyPart());
  const states: AiBridgeStatus[] = [];
  const app = new AiBridge({ history, blobs: () => new Map(), assembly: () => null, isPart: () => part, onStatus: (s) => states.push(s) });
  app.connect(server.code);
  await wait(() => states.at(-1)?.state === 'on');
  expect((await server.request({ kind: 'apply', target: 'part', commands: [addVar('one', 'One')], label: 'AI' })).ok).toBe(true);
  expect(states.at(-1)).toEqual({ state: 'on', batches: 1 });
  part = false;
  expect(await server.request({ kind: 'undo', target: 'part' })).toMatchObject({ ok: false, reason: 'notPart' });
  expect(history.doc.variables).toHaveLength(1);
  app.disconnect();
  await wait(() => !server!.connected);
  app.connect(server.code);
  await wait(() => states.at(-1)?.state === 'on');
  expect(states.at(-1)).toEqual({ state: 'on', batches: 0 });
  expect(await server.request({ kind: 'apply', target: 'part', commands: [addVar('two', 'Two')], label: 'AI' })).toMatchObject({ ok: false, reason: 'notPart' });
});

it('connects, applies a batch as one undo step, and takes it back', async () => {
  const { history, statuses, server: s } = await linked();
  await wait(() => statuses.some((x) => x.state === 'on'));
  expect(s.takePending()?.doc.variables).toEqual([]);
  const r = await s.request({ kind: 'apply', target: 'part', commands: [addVar('v1', 'A'), addVar('v2', 'B')], label: 'AI: 2 commands' });
  expect(r.ok).toBe(true);
  expect(history.doc.variables.map((v) => v.name)).toEqual(['A', 'B']);
  expect((await s.request({ kind: 'undo', target: 'part' })).ok).toBe(true);
  expect(history.doc.variables).toEqual([]);
});

it('refuses a batch when the user changed the part, and sends the part first', async () => {
  const { history, statuses, server: s } = await linked();
  await wait(() => statuses.some((x) => x.state === 'on'));
  s.takePending();
  history.execute(addVar('u1', 'U'));
  const r = await s.request({ kind: 'apply', target: 'part', commands: [addVar('v1', 'A')], label: 'AI' });
  expect(r).toMatchObject({ ok: false, reason: 'conflict' });
  expect(history.doc.variables.map((v) => v.name)).toEqual(['U']);
  await wait(() => { const p = s.takePending(); return !!p && p.doc.variables.length === 1; });
});

it('refuses while the user is editing, and a wrong code', async () => {
  const { history, statuses, server: s } = await linked();
  await wait(() => statuses.some((x) => x.state === 'on'));
  history.begin('sketch');
  expect(await s.request({ kind: 'apply', target: 'part', commands: [addVar('v1', 'A')], label: 'AI' })).toMatchObject({ ok: false, reason: 'busy' });
  await s.stop();
  const bad = await linked((b) => `${b.listeningPort}-${'x'.repeat(16)}`);
  await wait(() => bad.statuses.some((x) => x.state === 'error'));
  expect(bad.statuses.at(-1)).toMatchObject({ state: 'error', reason: 'refused' });
  expect(bad.server.connected).toBe(false);
});

it('follows a history the store put in place: the next batch goes to the part now open', async () => {
  server = new LiveBridge({});
  await server.start();
  let history = new DocHistory(createEmptyPart());
  const statuses: AiBridgeStatus[] = [];
  const app = new AiBridge({ get history() { return history; }, blobs: () => new Map(), assembly: () => null, isPart: () => true, onStatus: (s) => statuses.push(s) });
  app.connect(server.code);
  await wait(() => statuses.some((x) => x.state === 'on'));
  server.takePending();
  const old = history;
  history = new DocHistory(createEmptyPart());
  app.historyReplaced();
  await wait(() => server!.takePending() !== null);
  expect((await server.request({ kind: 'apply', target: 'part', commands: [addVar('v1', 'A')], label: 'AI' })).ok).toBe(true);
  expect(history.doc.variables.map((v) => v.name)).toEqual(['A']);
  expect(old.doc.variables).toEqual([]);
});

/** A raw app end that says hello with `open` and then answers as `answer` says (ADR 0253). */
async function rawApp(answerMs: number, open: unknown, answer: (msg: { type: string; id: number; path?: string }, ws: NodeSocket) => void) {
  server = new LiveBridge({ answerMs });
  await server.start();
  const ws = new NodeSocket(`ws://127.0.0.1:${server.listeningPort}`);
  const closed = new Promise<number>((resolve) => ws.on('close', resolve));
  await new Promise<void>((resolve) => ws.on('open', resolve));
  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw));
    if (msg.type !== 'welcome') answer(msg, ws);
  });
  ws.send(JSON.stringify({ type: 'hello', protocol: LIVE_PROTOCOL, token: server.token, version: 0, doc: createEmptyPart(), open, blobs: {} }));
  return { ws, closed };
}

it('takes a part file the app reads only when its hash matches, and keeps the link when a read gets no answer', async () => {
  const bytes = new TextEncoder().encode('part bytes');
  const sha = createHash('sha256').update(bytes).digest('hex');
  let forge = false;
  let silent = false;
  const { closed } = await rawApp(50, { kind: 'assembly', doc: createEmptyAssembly(), sources: {} }, (msg, ws) => {
    if (msg.type !== 'read' || silent) return;
    ws.send(JSON.stringify({ type: 'file', id: msg.id, ok: true, sha: forge ? 'f'.repeat(64) : sha, data: toBase64(bytes) }));
  });
  await wait(() => server!.connected);
  expect(server!.open).toMatchObject({ kind: 'assembly' });
  const read = await server!.readFile('../parts/a.3dbx');
  expect(read.sha).toBe(sha);
  expect([...read.data]).toEqual([...bytes]);
  expect(server!.received.get(sha)).toBeDefined();
  forge = true;
  await expect(server!.readFile('../parts/a.3dbx')).rejects.toThrow('does not match');
  silent = true;
  await expect(server!.readFile('../parts/a.3dbx')).rejects.toThrow('did not answer');
  // reading changes nothing in the app: the link stays, and the next read is answered
  silent = false;
  forge = false;
  expect((await server!.readFile('../parts/a.3dbx')).sha).toBe(sha);
  expect(server!.connected).toBe(true);
  server!.stop();
  await closed;
});

it('closes a hello without the open document, and refuses an assembly batch while the app shows a part', async () => {
  const bad = await rawApp(1000, undefined, () => undefined);
  expect(await bad.closed).toBe(4400);
  await server!.stop();
  const { statuses, server: s } = await linked();
  await wait(() => statuses.some((x) => x.state === 'on'));
  expect(await s.request({ kind: 'apply', target: 'assembly', commands: [], label: 'AI' })).toMatchObject({ ok: false, reason: 'wrongDocument' });
  expect(await s.request({ kind: 'undo', target: 'assembly' })).toMatchObject({ ok: false, reason: 'wrongDocument' });
  expect(s.connected).toBe(true);
});
