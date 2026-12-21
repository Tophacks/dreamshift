// Fault injection for dreamshiftdev/dreamshift#3455 (scratch, not part of the repo).
// Real macagent.ts <-> macchannel.ts over unix sockets, with a proxy in the middle standing in for the network node's
// serve. A session on the "Mac" echoes stdin lines (like a CLI answering a control_response). Each scenario writes a
// line while a fault is active and records whether the server side gets the echo, sees the process end, or neither
// within CAP_MS (= "hung").
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const R = '/home/user/dreamshift/server';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-3455-'));
const data = path.join(dir, 'data');
fs.mkdirSync(path.join(data, 'events'), { recursive: true });
process.env.TASKDESK_DATA = data;
process.env.HOME = dir;
process.env.TASKDESK_MODE = 'server';
process.env.TASKDESK_MOBILE = '0';
process.env.TASKDESK_PEOPLE_HOME = path.join(dir, 'homes');
process.env.SHELL = '/bin/sh';
fs.writeFileSync(path.join(data, 'people.json'), JSON.stringify({ people: [{ id: 'ann', name: 'Ann', linuxUser: 'td-ann', admin: true, git: { name: 'ann', email: 'ann@example.com' }, gateway: { port: 7400 }, accountOrder: [], allowAgentWake: 'no' }] }));
fs.mkdirSync(path.join(dir, '.local', 'bin'), { recursive: true });
fs.writeFileSync(path.join(dir, '.local', 'bin', 'claude'), '#!/bin/sh\nwhile IFS= read -r l; do echo "got:$l"; done\nexit 0\n', { mode: 0o755 });

const serveSock = path.join(dir, 'serve.sock');
const proxySock = path.join(dir, 'proxy.sock');
process.env.TASKDESK_MAC_CHANNEL_URL = `ws+unix://${proxySock}:`;

// ---- the proxy: pass, or drop bytes in one or both directions without closing anything (a dead network path) ----
type Mode = 'pass' | 'blackhole' | 'drop-down' | 'drop-up' | 'stall';
const held: (() => void)[] = [];
function setMode(m: Mode) { mode = m; if (m === 'pass') for (const f of held.splice(0)) f(); }
let mode: Mode = 'pass';
const pairs = new Set<[net.Socket, net.Socket]>();
const proxy = net.createServer((mac) => {
  const srv = net.connect(serveSock);
  const pair: [net.Socket, net.Socket] = [mac, srv];
  pairs.add(pair);
  const born = mode; // a pair made during a fault still follows the global mode
  void born;
  mac.on('data', (d) => { if (mode === 'stall') held.push(() => srv.write(d)); else if (mode === 'pass' || mode === 'drop-down') srv.write(d); });
  srv.on('data', (d) => { if (mode === 'stall') held.push(() => mac.write(d)); else if (mode === 'pass' || mode === 'drop-up') mac.write(d); });
  // Close propagation like a TCP proxy, but not while the path is "dead" (a dead path carries no FIN either).
  mac.on('close', () => { if (mode === 'pass') srv.destroy(); pairs.delete(pair); });
  srv.on('close', () => { if (mode === 'pass') mac.destroy(); pairs.delete(pair); });
  mac.on('error', () => {}); srv.on('error', () => {});
});
await new Promise<void>((r) => proxy.listen(proxySock, r));

const mc = await import(`${R}/macchannel.ts`);
const agent = await import(`${R}/macagent.ts`);
mc.setWhois(async () => ({ node: { id: 'nMac', name: 'anns-mac' }, os: 'macOS', login: 'ann@taskdesk.invalid' }));
const { markSocketConn } = await import(`${R}/routes/router.ts`);
const server = http.createServer((_q, r) => r.end());
server.on('connection', markSocketConn);
server.on('upgrade', (req, socket, head) => {
  req.headers['x-forwarded-for'] = '100.64.0.201';
  void mc.handleMacUpgrade(req, socket, head, { person: 'ann', actor: { kind: 'person', person: 'ann' } });
});
await new Promise<void>((r) => server.listen(serveSock, r));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, fn: () => boolean, ms = 30_000) {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw new Error(`timed out: ${what}`); await sleep(50); }
}
after(() => { agent.stopMacAgent(); server.close(); proxy.close(); for (const [a, b] of pairs) { a.destroy(); b.destroy(); } });

const CAP_MS = Number(process.env.CAP_MS ?? 200_000);
type Outcome = { scenario: string; outcome: 'answered' | 'ended' | 'hung'; ms: number; detail: string };
const results: Outcome[] = [];

/** One session; a first round trip proves it works; then `fault()`, a second line, and what happens to it. */
async function scenario(name: string, fault: () => Promise<void> | void, heal?: () => void) {
  mode = 'pass';
  await until('connected', () => mc.macCanSpawn('ann'), 90_000);
  const p = mc.spawnOnMac('ann', { argv: [], script: 'while IFS= read -r l; do echo "got:$l"; done', cwd: '~', taskId: `t-${name}`, label: 'Claude Code session' });
  let out = '';
  let ended: string | null = null;
  p.stdout.on('data', (d: Buffer) => (out += d.toString()));
  p.stderr.on('data', (d: Buffer) => (ended = (ended ?? '') + d.toString()));
  p.on('error', () => {});
  p.once('exit', (c: number | null, s: string | null) => (ended = `${ended ?? ''}exit code=${c} signal=${s}`.trim()));
  p.stdin.write('one\n');
  await until('first round trip', () => out.includes('got:one'));
  await fault();
  const t0 = Date.now();
  p.stdin.write('two\n');
  if (heal) setTimeout(heal, 5_000);
  const end = t0 + CAP_MS;
  while (Date.now() < end && !out.includes('got:two') && ended === null) await sleep(100);
  const ms = Date.now() - t0;
  const r: Outcome = out.includes('got:two') ? { scenario: name, outcome: 'answered', ms, detail: '' }
    : ended !== null ? { scenario: name, outcome: 'ended', ms, detail: String(ended).trim().slice(0, 160) }
    : { scenario: name, outcome: 'hung', ms, detail: `mac procs=${agent._procs.size}` };
  results.push(r);
  console.log(`[3455] ${JSON.stringify(r)}`);
  mode = 'pass';
  if (ended === null) p.kill('SIGKILL');
  await until('mac procs gone', () => agent._procs.size === 0, 90_000).catch(() => console.log('[3455] mac proc left over'));
  return r;
}

test('pair the Mac', async () => {
  agent.startMacAgent();
  await until('pending', () => agent.macAgentStatus().state === 'waiting-for-ok');
  mc.answerPairing('ann', true);
  await until('connected with spawn', () => mc.macCanSpawn('ann'));
});

test('S0 healthy channel: answered', async () => {
  const r = await scenario('S0-healthy', () => {});
  assert.equal(r.outcome, 'answered');
});

test('S1 drop without close frame (network change), quick reconnect', async () => {
  const r = await scenario('S1-drop-reconnect', () => agent._dropChannel());
  assert.notEqual(r.outcome, 'hung');
});

test('S2 dead path both ways (sleep / Wi-Fi gone), path comes back later', async () => {
  const r = await scenario('S2-blackhole', () => { mode = 'blackhole'; });
  assert.notEqual(r.outcome, 'hung');
});

test('S3 server->Mac bytes lost, Mac->server still flows', async () => {
  const r = await scenario('S3-drop-down', () => { mode = 'drop-down'; });
  assert.notEqual(r.outcome, 'hung');
});

test('S4 Mac->server bytes lost, server->Mac still flows', async () => {
  const r = await scenario('S4-drop-up', () => { mode = 'drop-up'; });
  assert.notEqual(r.outcome, 'hung');
});

test('S5 brief dead path (5 s), then it heals: no reconnect needed', async () => {
  const r = await scenario('S5-brief-blackhole', () => { mode = 'blackhole'; }, () => { mode = 'pass'; });
  assert.notEqual(r.outcome, 'hung');
});

test('S6 brief stall (5 s) with bytes buffered like real TCP, then it heals', async () => {
  const r = await scenario('S6-brief-stall', () => { setMode('stall'); }, () => setMode('pass'));
  assert.equal(r.outcome, 'answered');
});

test('summary', () => {
  console.log('[3455] SUMMARY\n' + results.map((r) => `${r.scenario.padEnd(22)} ${r.outcome.padEnd(9)} ${String(Math.round(r.ms / 100) / 10).padStart(6)} s  ${r.detail}`).join('\n'));
});
