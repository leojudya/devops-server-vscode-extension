const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./server.cjs');
const { DevOps, collectionUrl, validatePR, validateWorkItem, plain, formatDetail } = require('../out/devops');
const { startMcp } = require('../out/mcp');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

async function setup(t) {
  const f = await fixture();
  t.after(f.stop);
  return { ...f, api: new DevOps(f.connection) };
}

test('validate collection, project, and HTML', () => {
  assert.equal(collectionUrl('https://dev:8443/tfs/Test A/'), 'https://dev:8443/tfs/Test%20A');
  for (const url of [
    'file:///tmp',
    'https://user:pwd@dev/tfs',
    'https://dev',
    'https://dev/a/_git/b',
    'https://dev/tfs?bad',
  ])
    assert.throws(() => collectionUrl(url));
  assert.throws(() => new DevOps({ collection: 'https://dev/tfs', project: '..', pat: 'a' }));
  assert.equal(plain('<style>body{}</style><p>文字 &lt;1&gt;<br> abc</p>'), '文字 <1>\n abc');
});

test('7.0 project path, WIQL search and details', async (t) => {
  const { api, seen } = await setup(t);
  await api.check();
  assert.match(seen[0].data.query, /@Me/);
  assert.equal((await api.search("O'Brien"))[0].title, '修正登入逾時');
  assert.match(seen[1].data.query, /CONTAINS 'O''Brien'/);
  assert.doesNotMatch(seen[1].data.query, /@Me/);
  assert.equal(seen[2].url.searchParams.get('ids'), '42');
  assert.deepEqual(await api.search('missing'), []);
  assert.equal(seen.length, 4);
  const item = await api.item(42);
  assert.equal(item.sections['描述'], 'Session & 登入');
  assert.equal(item.sections['驗收條件'], '成功重新登入');
  assert.match(item.sections['重現步驟'], /30 分鐘/);
  assert.match(item.url, /Product%20A\/_workitems\/edit\/42$/);
  assert.deepEqual(await api.states('Bug'), ['Active', 'Closed']);
});

test('formats details for chat as readable text rather than raw JSON', () => {
  const text = formatDetail({
    kind: 'item',
    id: 42,
    title: '修正登入逾時',
    status: 'Active',
    subtitle: 'Bug',
    rev: 5,
    url: 'https://dev/tfs/DefaultCollection/Product%20A/_workitems/edit/42',
    sections: {
      負責人: 'Lee',
      反覆項目: '',
      描述: 'Session & 登入',
      驗收條件: '成功重新登入',
      標籤: '',
    },
  });
  assert.match(text, /^Azure DevOps 工作項目 #42$/m);
  assert.match(text, /^標題：修正登入逾時$/m);
  assert.match(text, /^類型：Bug$/m);
  assert.match(text, /^狀態：Active$/m);
  assert.match(text, /^版本：rev 5$/m);
  assert.match(text, /^連結：https:\/\/dev\/.*\/edit\/42$/m);
  assert.match(text, /描述：\nSession & 登入/);
  assert.match(text, /驗收條件：\n成功重新登入/);
  assert.doesNotMatch(text, /反覆項目|標籤：/);
  assert.doesNotMatch(text, /"kind"|"sections"|\{/);
  const build = formatDetail({
    kind: 'build',
    id: 10,
    title: 'Web CI · 2026.15',
    status: 'failed',
    subtitle: 'main',
    url: 'https://dev/tfs/DefaultCollection/Product%20A/_build/results?buildId=10',
    sections: { 分支: 'refs/heads/main', 失敗步驟: 'unit tests\nTimeoutError' },
  });
  assert.match(build, /^Azure DevOps 建置 #10$/m);
  assert.match(build, /^分支：main$/m);
  assert.doesNotMatch(build, /refs\/heads\/main/);
  assert.match(build, /失敗步驟：\nunit tests\nTimeoutError/);
});

test('safe failures and cancellation', async (t) => {
  const { api, seen, connection } = await setup(t);
  await assert.rejects(api.item(-2), /正整數/);
  await assert.rejects(
    new DevOps({ ...connection, pat: 'invalid' }).check(),
    (err) => /401/.test(err.message) && !err.message.includes(connection.pat),
  );
  await assert.rejects(api.item(43), /302/);
  assert.equal(seen.length, 2);
  await assert.rejects(api.item(44), /JSON/);
  await assert.rejects(api.item(45), /不屬於/);
  await assert.rejects(new DevOps(connection, AbortSignal.abort()).item(42), { name: 'AbortError' });
});

test('optimistic update and escaped comment', async (t) => {
  const { api, seen } = await setup(t);
  await assert.rejects(api.update({ id: 42, rev: 5 }), /留言/);
  const result = await api.update({ id: 42, rev: 5, state: 'Closed', comment: '<i>ok</i>\ntested' });
  assert.equal(result.status, 'Closed');
  assert.equal(seen[0].headers['content-type'], 'application/json-patch+json');
  assert.deepEqual(seen[0].data, [
    { op: 'test', path: '/rev', value: 5 },
    { op: 'add', path: '/fields/System.State', value: 'Closed' },
    { op: 'add', path: '/fields/System.History', value: '&lt;i&gt;ok&lt;/i&gt;<br>tested' },
  ]);
  await assert.rejects(api.update({ id: 42, rev: 5, state: 'Active' }), /412/);
});

test('create pending work item from structured draft', async (t) => {
  const { api, seen } = await setup(t);
  assert.throws(() => validateWorkItem({ type: 'Bug', title: ' ' }), /有效字元/);
  assert.throws(() => validateWorkItem({ type: '../Bug', title: 'x' }), /單一名稱/);
  const created = await api.createWorkItem({
    type: 'Bug',
    title: '修正登入逾時',
    description: 'Session & 登入\n第二行',
    acceptanceCriteria: '成功重新登入',
    reproSteps: '1. 閒置 30 分鐘\n2. 重新整理',
    tags: 'login; regression',
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].route, 'POST wit/workitems/$Bug');
  assert.equal(seen[0].headers['content-type'], 'application/json-patch+json');
  assert.deepEqual(seen[0].data, [
    { op: 'add', path: '/fields/System.Title', value: '修正登入逾時' },
    { op: 'add', path: '/fields/System.Description', value: 'Session &amp; 登入<br>第二行' },
    { op: 'add', path: '/fields/Microsoft.VSTS.Common.AcceptanceCriteria', value: '成功重新登入' },
    { op: 'add', path: '/fields/Microsoft.VSTS.TCM.ReproSteps', value: '1. 閒置 30 分鐘<br>2. 重新整理' },
    { op: 'add', path: '/fields/System.Tags', value: 'login; regression' },
  ]);
  assert.equal(created.id, 50);
  assert.equal(created.kind, 'item');
  assert.equal(created.status, 'New');
  assert.equal(created.subtitle, 'Bug');
  assert.equal(created.sections['描述'], 'Session & 登入\n第二行');
  assert.equal(created.sections['驗收條件'], '成功重新登入');
  assert.equal(created.sections['重現步驟'], '1. 閒置 30 分鐘\n2. 重新整理');
  assert.equal(created.sections['標籤'], 'login; regression');
  assert.match(created.url, /Product%20A\/_workitems\/edit\/50$/);
});

test('PR discussion, draft creation, build diagnostics', async (t) => {
  const { api, seen } = await setup(t);
  const [pr] = await api.prs();
  const review = await api.pr(pr.id);
  assert.match(review.sections['最近討論'], /auth.ts · Lee · 測試重試機制/);
  assert.doesNotMatch(review.sections['最近討論'], /gone/);
  const input = { source: 'refs/heads/work/42', target: 'main', title: 'Fix', repository: 'Web App' };
  assert.throws(() => validatePR({ ...input, target: 'work/42' }));
  await api.createPR(validatePR(input));
  assert.equal(seen.at(-1).data.isDraft, true);
  assert.equal(seen.at(-1).data.sourceRefName, input.source);
  const [build] = await api.builds();
  assert.match((await api.build(build.id)).sections['失敗步驟'], /unit tests\nTimeoutError/);
});

test('non-VS Code MCP client, bearer auth, origin checks, shutdown', async (t) => {
  const { api } = await setup(t);
  const endpoint = await startMcp(
    '1.2.3',
    [{ name: 'item', inputSchema: { type: 'object' } }],
    async (name, args) => JSON.stringify(await api.item(args.id)),
  );
  t.after(() => endpoint.dispose());
  const headers = { Authorization: 'Bearer ' + endpoint.token };
  assert.equal((await fetch(endpoint.url)).status, 401);
  assert.equal(
    (await fetch(endpoint.url, { headers: { ...headers, Origin: 'https://example.com' } })).status,
    403,
  );
  const client = new Client({ name: 'external-agent', version: '1.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(endpoint.url), { requestInit: { headers } }),
  );
  assert.equal(client.getServerVersion().version, '1.2.3');
  assert.equal((await client.listTools()).tools[0].name, 'item');
  assert.match(
    (await client.callTool({ name: 'item', arguments: { id: 42 } })).content[0].text,
    /成功重新登入/,
  );
  assert.equal((await client.callTool({ name: 'unknown' })).isError, true);
  await client.close();
  endpoint.dispose();
  await assert.rejects(fetch(endpoint.url, { headers }));
});

test('legacy and explicit PAT profiles remain compatible', async (t) => {
  const { connection, seen } = await setup(t);
  await new DevOps(connection).check();
  await new DevOps({ ...connection, auth: 'pat' }).check();
  assert.equal(seen.length, 2);
  assert.equal(seen[0].headers.authorization, seen[1].headers.authorization);
  assert.throws(() => new DevOps({ ...connection, auth: 'pat', pat: '' }));
});

test(
  'Windows authentication never falls back to a PAT on a non-Windows host',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { connection, seen } = await setup(t);
    const api = new DevOps({ ...connection, auth: 'windows' });
    await assert.rejects(api.check(), /Windows.*擴充套件主機/);
    assert.equal(seen.length, 0);
  },
);

test(
  'Windows integrated authentication with the actual current account',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const { connection, stop } = await require('./windows-fixture.cjs').windowsFixture();
    t.after(stop);
    const api = new DevOps(connection);
    await api.check();
    assert.equal((await api.search())[0].title, 'Windows SSO');
    assert.equal((await api.item(42)).rev, 5);
    const comment = '測試登入 $(Get-Date) $env:USERNAME';
    assert.equal((await api.update({ id: 42, rev: 5, comment })).title, comment);
    await assert.rejects(api.item(43), /302/);
    await assert.rejects(api.item(44), (e) => /403.*Windows/.test(e.message) && !e.message.includes('PAT'));
    const controller = new AbortController();
    const pending = new DevOps(connection, controller.signal).item(42);
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
  },
);
