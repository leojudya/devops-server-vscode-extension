const { chromium } = require('playwright-core');
const { fixture } = require('./server.cjs');
const assert = require('node:assert/strict');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

exports.run = async (vscode) => {
  const fixtureServer = await fixture();
  const { collection, project, pat } = fixtureServer.connection;
  const browser = await chromium.connectOverCDP('http://127.0.0.1:' + process.env.TEST_PORT);
  const page = browser
    .contexts()[0]
    .pages()
    .find((p) => p.url().includes('workbench'));
  page.setDefaultTimeout(9000);
  const command = (name) => vscode.commands.executeCommand('devopsServer.' + name);
  const type = async (title, value) => {
    const widget = page.locator('.quick-input-widget:visible');
    await widget.getByText(title, { exact: false }).first().waitFor();
    await widget.locator('input:visible').first().fill(value);
    await page.keyboard.press('Enter');
  };
  const click = (label) => page.getByRole('button', { name: label, exact: true }).first().click();
  try {
    console.log('Host', vscode.version);
    const setting = command('connect');
    await type('1/3', collection);
    await type('2/3', project);
    await page.getByText('個人存取權杖 (PAT)', { exact: true }).first().click();
    await click('仍要連接');
    await type('輸入 PAT', pat);
    await setting;
    await page
      .getByText(/#42.*修正登入逾時/)
      .first()
      .click();
    console.log('Connected and opened item');
    const detail = page.frameLocator('iframe.webview').frameLocator('iframe#active-frame');
    await detail.getByText('成功重新登入').waitFor();
    await page.screenshot({ path: require('node:path').resolve(__dirname, '../.vscode-test/detail.png') });
    await detail.getByText('建立分支').click();
    await type('建立並切換', 'work/42');
    const cwd = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const branch = () =>
      require('node:child_process')
        .execFileSync('git', ['branch', '--show-current'], { cwd, encoding: 'utf8' })
        .trim();
    for (let i = 0; i < 50 && branch() !== 'work/42'; i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(branch(), 'work/42');
    await detail.getByText('複製任務').click();
    const task = await vscode.env.clipboard.readText();
    assert.match(task, /成功重新登入/);
    assert.match(task, /Azure DevOps 工作項目 #42/);
    assert.doesNotMatch(task, /"kind":|"sections":/);
    assert.ok(!task.includes(pat));
    await detail.getByText('交給 Agent').click();
    await page.getByText('Claude Code', { exact: false }).first().waitFor();
    await page.getByText('VS Code Chat', { exact: false }).first().click();
    await page
      .locator('.interactive-input-editor .view-lines')
      .filter({ hasText: '檢查目前專案' })
      .first()
      .waitFor();
    await detail.getByText('加到 Chat', { exact: true }).click();
    await page.locator('.interactive-input-editor .view-lines').first().click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+C' : 'Control+C');
    const chatDraft = await vscode.env.clipboard.readText();
    assert.match(chatDraft, /Azure DevOps 工作項目 #42/);
    assert.match(chatDraft, /成功重新登入/);
    assert.doesNotMatch(chatDraft, /"kind":|"sections":/);
    await command('create');
    await page
      .locator('.interactive-input-editor .view-lines')
      .filter({ hasText: '請根據我提供的材料' })
      .first()
      .waitFor();
    // Search disposes the old detail webview. Wait for its iframe to detach
    // before checking the new one, even when both show the same work item.
    const previousView = await page.locator('iframe.webview').elementHandle();
    const lookup = command('search');
    await type('搜尋工作項目', '#42');
    await lookup;
    await page.waitForFunction((frame) => !frame.isConnected, previousView);
    await previousView.dispose();
    await detail.getByText('成功重新登入').waitFor();
    const names = vscode.lm.tools.map((t) => t.name).filter((n) => n.startsWith('devopsServer_'));
    assert.equal(names.length, 9);
    const call = async (name, input = {}) =>
      (await vscode.lm.invokeTool('devopsServer_' + name, { input, toolInvocationToken: undefined }))
        .content[0].value;
    assert.match(await call('Item', { id: 42 }), /成功重新登入/);
    assert.match(await call('PR', { id: 8 }), /auth.ts/);
    assert.match(await call('Build', { id: 10 }), /TimeoutError/);
    console.log('VS Code tools and task handoff OK');
    const start = command('mcp');
    await click('啟用');
    await page
      .getByText(/複製 MCP 設定/)
      .first()
      .click();
    await start;
    const cfg = JSON.parse(await vscode.env.clipboard.readText()).mcpServers.devops;
    assert.ok(!JSON.stringify(cfg).includes(pat));
    await page.getByText('DevOps MCP', { exact: false }).first().waitFor();
    const client = new Client({ name: 'agent-test', version: '1.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers } }),
    );
    assert.equal(client.getServerVersion().version, require('../package.json').version);
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), names.sort());
    const mcp = (name, args = {}) => client.callTool({ name: 'devopsServer_' + name, arguments: args });
    assert.match((await mcp('Search')).content[0].text, /修正登入逾時/);
    assert.match((await mcp('PRs')).content[0].text, /登入處理/);
    assert.match((await mcp('Builds')).content[0].text, /Web CI/);
    const update = { id: 42, rev: 5, comment: 'verified' };
    const cancelled = mcp('Update', update);
    await page.getByText('確認送出', { exact: true }).first().waitFor();
    await page.keyboard.press('Escape');
    assert.equal((await cancelled).isError, true);
    assert.equal(fixtureServer.seen.filter((r) => r.route.startsWith('PATCH')).length, 0);
    const approved = mcp('Update', update);
    await click('確認送出');
    assert.match((await approved).content[0].text, /"rev":6/);
    const stale = await mcp('Update', update);
    assert.equal(stale.isError, true);
    assert.equal(fixtureServer.seen.filter((r) => r.route.startsWith('PATCH')).length, 1);
    const created = mcp('Create', {
      type: 'Bug',
      title: '從材料建立工作項目',
      description: '登入失敗',
      acceptanceCriteria: '可重新登入',
      tags: 'login',
    });
    await click('確認送出');
    const createdText = (await created).content[0].text;
    assert.match(createdText, /"id":50/);
    assert.match(createdText, /"status":"New"/);
    assert.match(createdText, /登入失敗/);
    assert.equal(fixtureServer.seen.filter((r) => r.route === 'POST wit/workitems/$Bug').length, 1);
    const draft = mcp('CreatePR', { repository: 'Web App', source: 'work/42', target: 'main', title: 'Fix' });
    await click('確認送出');
    assert.match((await draft).content[0].text, /draft/);
    await client.close();
    if (process.platform === 'win32') {
      const windows = await require('./windows-fixture.cjs').windowsFixture();
      try {
        const connect = command('connect');
        await type('1/3', windows.connection.collection);
        await type('2/3', windows.connection.project);
        await page.getByText('Windows 整合驗證', { exact: true }).first().click();
        await click('使用 Windows 登入');
        await connect;
        await page
          .getByText(/#42.*Windows SSO/)
          .first()
          .waitFor();
        assert.match(await call('Item', { id: 42 }), /Windows SSO/);
        await assert.rejects(fetch(cfg.url, { headers: cfg.headers }));
      } finally {
        windows.stop();
      }
    }
    const remove = command('disconnect');
    await click('移除');
    await remove;
    await assert.rejects(fetch(cfg.url, { headers: cfg.headers }));
    console.log('9 tools, MCP, confirmation, cancellation, disconnect OK');
  } catch (e) {
    console.error((await page.locator('body').innerText()).slice(-1400));
    console.error(page.frames().map((f) => f.url().slice(0, 90)));
    await page.screenshot({ path: require('node:path').resolve(__dirname, '../.vscode-test/error.png') });
    throw e;
  } finally {
    fixtureServer.stop();
    await browser.close();
  }
};
