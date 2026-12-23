import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createRemote } from '../src/remote.mjs';

const INVALID = 'Invalid API key. It may have been rotated or revoked.';

/** A stand-in for pre.dev: `keys` maps a key to 'ok' or the message of its 401. */
async function fakePredev(t, keys) {
  const server = http.createServer(async (req, res) => {
    const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url === '/mcp/info') return json(200, { tools: [{ name: 'fast_spec', description: 'Write a spec.' }] });
    let body = '';
    for await (const chunk of req) body += chunk;
    const { id, method } = JSON.parse(body);
    const state = keys[(req.headers.authorization || '').replace('Bearer ', '')] ?? INVALID;
    if (state !== 'ok') return json(401, { error: 'Authentication failed', message: state });
    json(200, { jsonrpc: '2.0', id, result: method === 'tools/list'
      ? { tools: [{ name: 'fast_spec', description: 'Write a spec.' }] }
      : { content: [{ type: 'text', text: 'done' }] } });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const apiUrl = `http://127.0.0.1:${server.address().port}`;
  return { ctx: (apiKey, extra) => ({ apiKey, apiUrl, ...extra }), remote: createRemote({ version: 'test' }) };
}

test('a rejected key keeps the hosted tools listed and says how to sign in again', async t => {
  const { ctx, remote } = await fakePredev(t, {});
  const [tool] = await remote.listTools(ctx('old'));
  assert.equal(tool.name, 'fast_spec');
  assert.match(tool.description, /rejected the saved key.*@predotdev\/mcp login/);
  assert.equal(await remote.isRemote(ctx('old'), 'fast_spec'), true);
  const result = await remote.callTool(ctx('old'), 'fast_spec', {});
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /@predotdev\/mcp login/);
});

test('signing in again brings the tools back at once', async t => {
  const { ctx, remote } = await fakePredev(t, { fresh: 'ok' });
  await remote.listTools(ctx('old'));
  assert.equal((await remote.listTools(ctx('fresh')))[0].description, 'Write a spec.');
  assert.equal((await remote.callTool(ctx('fresh'), 'fast_spec', {})).content[0].text, 'done');
});

test('a key revoked mid-session is reported by the call and by the next list', async t => {
  const keys = { k: 'ok' };
  const { ctx, remote } = await fakePredev(t, keys);
  await remote.listTools(ctx('k'));
  keys.k = INVALID;
  assert.match((await remote.callTool(ctx('k'), 'fast_spec', {})).content[0].text, /rejected the saved key/);
  assert.match((await remote.listTools(ctx('k')))[0].description, /rejected the saved key/);
});

test('a rejected PREDEV_API_KEY is named, since signing in would not replace it', async t => {
  const { ctx, remote } = await fakePredev(t, {});
  assert.match((await remote.listTools(ctx('old', { keyFromEnv: true })))[0].description, /key in PREDEV_API_KEY/);
});

test('a failure of the key check itself does not blame the key', async t => {
  const keys = { k: 'ok' };
  const { ctx, remote } = await fakePredev(t, keys);
  await remote.listTools(ctx('k'));
  keys.k = 'Authentication failed due to server error. Retry in a moment.';
  await assert.rejects(remote.callTool(ctx('k'), 'fast_spec', {}), /Retry in a moment/);
  assert.equal((await remote.listTools(ctx('k')))[0].description, 'Write a spec.');
});

test('an account without a plan still gets the subscribe link', async t => {
  const { ctx, remote } = await fakePredev(t, { free: 'An active subscription is required for this endpoint. Subscribe: https://pre.dev/x' });
  assert.match((await remote.listTools(ctx('free')))[0].description, /Needs a pre\.dev plan/);
  assert.match((await remote.callTool(ctx('free'), 'fast_spec', {})).content[0].text, /pre\.dev\/x/);
});
