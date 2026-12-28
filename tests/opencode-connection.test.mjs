import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createBridge } from '../testrail-chat/runtime/codex-bridge.mjs';
import { configure, readProfile } from '../testrail-chat/runtime/opencode-profile.mjs';

test('Wormsoft status without Origin permits pairing and opening the setup console', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'opencode-connection-'));
  const previous = process.env.CODEX_BRIDGE_DIR;
  process.env.CODEX_BRIDGE_DIR = directory;
  t.after(async () => {
    if (previous === undefined) delete process.env.CODEX_BRIDGE_DIR;
    else process.env.CODEX_BRIDGE_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  });
  const bin = path.join(directory, 'opencode/node_modules/opencode-ai/bin');
  await mkdir(bin, { recursive: true });
  await writeFile(path.join(bin, 'opencode'), '');
  const token = 'opencode-connection-test-token-'.repeat(2);
  const origin = `chrome-extension://${'a'.repeat(32)}`;
  const opened = [];
  const confirmations = [];
  const server = createBridge({ token,
    confirmPair: async source => { confirmations.push(source); return true; },
    configureOpenCode: async provider => { opened.push(provider); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const route = '/opencode/wormsoft/';
  assert.equal((await fetch(base + route + 'status')).status, 401);
  const paired = await fetch(base + '/pair', { method: 'POST', headers: { Origin: origin } });
  assert.equal(paired.status, 200);
  assert.deepEqual(confirmations, [origin]);
  const headers = { Authorization: `Bearer ${(await paired.json()).token}` };
  const status = await fetch(base + route + 'status', { headers });
  assert.equal(status.status, 200);
  assert.deepEqual(await status.json(), { model: null });
  assert.equal((await fetch(base + route + 'connect', { method: 'POST', headers })).status, 403);
  assert.equal((await fetch(base + route + 'status', {
    headers: { ...headers, Origin: 'https://example.com' }
  })).status, 403);
  const connected = await fetch(base + route + 'connect', {
    method: 'POST', headers: { ...headers, Origin: origin }
  });
  assert.equal(connected.status, 202);
  assert.deepEqual(await connected.json(), { opened: true });
  assert.deepEqual(opened, ['wormsoft']);

  // Choosing the model saves the profile without another confirmation prompt.
  const model = 'deepseek-ai/deepseek-v4.1-flash-1017';
  const apiKey = 'test-provider-secret';
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://ai.wormsoft.ru/api/gpt/models') {
      assert.equal(options.headers.Authorization, `Bearer ${apiKey}`);
      return Response.json({ data: [{ id: model }] });
    }
    return originalFetch(url, options);
  });
  const messages = [];
  const answers = [apiKey, '1'];
  assert.equal(await configure('wormsoft', async () => {
    assert.ok(answers.length, 'no confirmation is requested after model selection');
    return answers.shift();
  }, message => messages.push(message)), true);
  const profileStatus = await (await fetch(base + route + 'status', { headers })).json();
  assert.ok(!JSON.stringify(profileStatus).includes(apiKey), 'status never exposes the API token');
  assert.equal(profileStatus.model, model);
  assert.ok(profileStatus.revision);
  assert.equal(readProfile('wormsoft').apiKey, apiKey);
  assert.ok(messages.some(message => message.includes('Подключение сохранено')));
});
