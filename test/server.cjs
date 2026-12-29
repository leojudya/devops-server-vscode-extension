const { createServer } = require('node:http');
const { once } = require('node:events');

async function fixture() {
  const pat = 'fake-test-only-secret';
  const project = 'Product A';
  const seen = [];
  let nextId = 50;
  const item = {
    id: 42,
    rev: 5,
    fields: {
      'System.Title': '修正登入逾時',
      'System.TeamProject': project,
      'System.WorkItemType': 'Bug',
      'System.State': 'Active',
      'System.AssignedTo': { displayName: 'Lee' },
      'System.Description': '<div>Session &amp; 登入</div><script>hidden()</script>',
      'Microsoft.VSTS.Common.AcceptanceCriteria': '<p>成功重新登入</p>',
      'Microsoft.VSTS.TCM.ReproSteps': '<ol><li>閒置 30 分鐘</li><li>重新整理</li></ol>',
    },
  };
  const pr = {
    pullRequestId: 8,
    title: '登入處理',
    repository: { name: 'Web App', id: 'abc' },
    createdBy: { displayName: 'Anna' },
    sourceRefName: 'refs/heads/work/42',
    targetRefName: 'refs/heads/main',
    status: 'active',
  };
  const build = {
    id: 10,
    definition: { name: 'Web CI' },
    buildNumber: '2026.15',
    result: 'failed',
    sourceBranch: 'refs/heads/main',
    sourceVersion: '123abc',
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const path = decodeURIComponent(url.pathname);
    const body = [];
    for await (const chunk of req) body.push(chunk);
    const data = body.length ? JSON.parse(Buffer.concat(body).toString()) : undefined;
    const route = req.method + ' ' + path.split('/_apis/')[1];
    seen.push({ route, path, url, data, headers: req.headers });
    const json = (v, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(v));
    };
    if (req.headers.authorization !== 'Basic ' + Buffer.from(':' + pat).toString('base64'))
      return json({ message: pat }, 401);
    if (
      !path.startsWith('/tfs/DefaultCollection/' + project + '/_apis/') ||
      url.searchParams.get('api-version') !== '7.0'
    )
      return json({}, 400);
    if (route.startsWith('POST wit/workitems/$')) {
      const type = route.slice('POST wit/workitems/$'.length);
      const fields = Object.fromEntries(
        data
          .filter((op) => op.path.startsWith('/fields/'))
          .map((op) => [op.path.slice('/fields/'.length), op.value]),
      );
      return json({
        id: nextId++,
        rev: 1,
        fields: {
          'System.TeamProject': project,
          'System.WorkItemType': type,
          'System.State': 'New',
          ...fields,
        },
      });
    }
    switch (route) {
      case 'POST wit/wiql':
        return json({ workItems: data.query.includes('missing') ? [] : [{ id: 42 }] });
      case 'GET wit/workitems':
        return json({ value: [item] });
      case 'GET wit/workitems/42':
        return json(item);
      case 'GET wit/workitems/45':
        return json({ ...item, fields: { ...item.fields, 'System.TeamProject': 'Other project' } });
      case 'GET wit/workitems/43':
        return res.writeHead(302, { Location: '/login' }).end();
      case 'GET wit/workitems/44':
        return res.end('<html>Sign in</html>');
      case 'GET wit/workitemtypes/Bug/states':
        return json({ value: [{ name: 'Active' }, { name: 'Closed' }] });
      case 'PATCH wit/workitems/42':
        if (data[0].value !== item.rev) return json({}, 412);
        for (const op of data.slice(1)) item.fields[op.path.split('/').pop()] = op.value;
        item.rev++;
        return json(item);
      case 'GET git/pullrequests':
        return json({ value: [pr] });
      case 'GET git/pullrequests/8':
        return json(pr);
      case 'GET git/repositories/abc/pullRequests/8/threads':
        return json({
          value: [
            {
              threadContext: { filePath: 'auth.ts' },
              comments: [
                { author: { displayName: 'Lee' }, content: '測試重試機制' },
                { isDeleted: true, content: 'gone' },
              ],
            },
          ],
        });
      case 'POST git/repositories/Web App/pullrequests':
        return json({ ...pr, ...data }, 201);
      case 'GET build/builds':
        return json({ value: [build] });
      case 'GET build/builds/10':
        return json(build);
      case 'GET build/builds/10/timeline':
        return json({
          records: [
            { name: 'unit tests', result: 'failed', issues: [{ type: 'error', message: 'TimeoutError' }] },
          ],
        });
      default:
        return json({}, 404);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const collection = 'http://127.0.0.1:' + server.address().port + '/tfs/DefaultCollection';
  return {
    connection: { pat, collection, project },
    seen,
    stop: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
module.exports = { fixture };
