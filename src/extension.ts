import * as vscode from 'vscode';
import { createHash } from 'node:crypto';
import { Connection, DevOps, Detail, collectionUrl, segment, branchName } from './devops';
import {
  registerTools,
  handoff,
  addToChat,
  createWorkItemChat,
  copyTask,
  write,
  confirm,
  Session,
} from './agent';
import { Hub, Row, showDetail, Action } from './view';
import { windowsRequired } from './windows';

const { window, commands } = vscode;
async function safely<T>(run: () => Promise<T>) {
  try {
    return await run();
  } catch (e) {
    if (!(e instanceof vscode.CancellationError)) {
      void window.showErrorMessage('DevOps Server · ' + (e instanceof Error ? e.message : String(e)));
    }
  }
}
function validation(check: (s: string) => unknown) {
  return (s: string) => {
    try {
      check(s);
      return undefined;
    } catch (e) {
      return String(e);
    }
  };
}

async function connectionForm(previous?: Connection): Promise<Connection | undefined> {
  const url = await window.showInputBox({
    title: '連接 DevOps Server · 1/3',
    prompt: 'Collection URL，請保留伺服器上的虛擬目錄，不含專案名稱',
    placeHolder: 'https://devops.example.com/tfs/DefaultCollection',
    value: previous?.collection,
    validateInput: validation(collectionUrl),
    ignoreFocusOut: true,
  });
  if (!url) return;
  const collection = collectionUrl(url);
  const project = await window.showInputBox({
    title: '連接 DevOps Server · 2/3',
    prompt: 'Team Project 名稱',
    value: previous?.project,
    validateInput: validation(segment),
    ignoreFocusOut: true,
  });
  if (!project) return;
  const windows = {
    label: 'Windows 整合驗證',
    description: process.platform === 'win32' ? '使用目前 Windows 登入身分' : '需要 Windows 擴充套件主機',
    auth: 'windows' as const,
  };
  const token = { label: '個人存取權杖 (PAT)', description: '使用個人權杖連線', auth: 'pat' as const };
  const preferWindows = process.platform === 'win32' && (!previous || previous.auth === 'windows');
  const choice = await window.showQuickPick(preferWindows ? [windows, token] : [token, windows], {
    title: '連接 DevOps Server · 3/3 · 選擇驗證方式',
    placeHolder: collection + ' / ' + project.trim(),
    ignoreFocusOut: true,
  });
  if (!choice) return;
  if (choice.auth === 'windows' && process.platform !== 'win32') throw Error(windowsRequired);
  const destination = { collection, project: project.trim() };
  let connection: Connection;
  if (choice.auth === 'windows') {
    const warning = collection.startsWith('http:') ? '\nHTTP 不會加密專案資料，建議使用 HTTPS。' : '';
    if (
      !(await confirm(
        '使用目前 Windows 身分連線？',
        collection + ' / ' + destination.project + '\n請確認這是信任的內部伺服器。' + warning,
        '使用 Windows 登入',
      ))
    )
      return;
    connection = { ...destination, auth: 'windows' };
  } else {
    if (
      collection.startsWith('http:') &&
      !(await confirm(
        '使用未加密的 HTTP？',
        collection + '\nPAT 與專案內容會以明文傳輸，請優先使用 HTTPS。',
        '仍要連接',
      ))
    )
      return;
    const pat = await window.showInputBox({
      title: '連接 DevOps Server · 輸入 PAT',
      prompt: '輸入 ' + collection + ' 的個人存取權杖 (PAT)',
      password: true,
      ignoreFocusOut: true,
    });
    if (!pat?.trim()) return;
    connection = { ...destination, auth: 'pat', pat: pat.trim() };
  }
  await window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: '正在驗證專案連線…' },
    () => new DevOps(connection).check(),
  );
  return connection;
}

interface Repository {
  rootUri: vscode.Uri;
  createBranch(name: string, checkout: boolean): Promise<void>;
}
async function createBranch(item: Detail) {
  const git = vscode.extensions.getExtension<{ getAPI(version: 1): { repositories: Repository[] } }>(
    'vscode.git',
  );
  if (!git) throw Error('請啟用 VS Code Git 擴充套件。');
  const repos = (await git.activate()).getAPI(1).repositories;
  if (!repos.length) throw Error('請先開啟 Git 儲存庫。');
  const repo =
    repos.length === 1
      ? repos[0]
      : (await window.showQuickPick(repos.map((repo) => ({ label: repo.rootUri.fsPath, repo }))))?.repo;
  if (!repo) return;
  const branch = await window.showInputBox({
    title: '從目前 HEAD 建立並切換本機分支',
    prompt: repo.rootUri.fsPath,
    value: 'work/' + item.id,
    validateInput: validation(branchName),
  });
  if (branch) await repo.createBranch(branchName(branch), true);
}

async function findItem(api: DevOps) {
  const input = await window.showInputBox({
    title: '搜尋工作項目',
    placeHolder: '輸入 #123、123、標題關鍵字，或直接 Enter 列出指派給我的項目',
  });
  if (input === undefined) return;
  const key = input.trim();
  if (/^#?\d+$/.test(key)) return api.item(Number(key.replace('#', '')));
  const matches = await api.search(key);
  if (!matches.length) {
    void window.showInformationMessage('沒有符合的工作項目。');
    return;
  }
  const result = await window.showQuickPick(
    matches.map((m) => ({ label: `#${m.id} · ${m.title}`, description: m.status, id: m.id })),
    { title: '選擇工作項目' },
  );
  if (result) return api.item(result.id);
}

async function createPR(session: Session) {
  const repository = await window.showInputBox({ title: '建立 PR · 儲存庫名稱' });
  if (!repository) return;
  const source = await window.showInputBox({ title: '來源分支', prompt: '請先將分支推送到 DevOps Server' });
  if (!source) return;
  const target = await window.showInputBox({ title: '目標分支', value: 'main' });
  if (!target) return;
  const title = await window.showInputBox({ title: 'PR 標題' });
  if (!title) return;
  const mode = await window.showQuickPick(['草稿 PR', '正式 PR'], { title: '選擇 PR 類型' });
  if (!mode) return;
  const created = await write(session, { repository, source, target, title, draft: mode === '草稿 PR' });
  void window.showInformationMessage('已建立 PR #' + created.id);
}

export async function activate(context: vscode.ExtensionContext) {
  const scope =
    context.storageUri?.toString() || vscode.workspace.workspaceFile?.toString() || 'empty-window';
  const key = 'devops.connection.' + createHash('sha256').update(scope).digest('hex');
  const saved = await context.secrets.get(key);
  let connection: Connection | undefined = saved ? JSON.parse(saved) : undefined;
  let api = connection ? new DevOps(connection) : undefined;
  let panel: vscode.WebviewPanel | undefined;
  const hub = new Hub(() => api);
  const view = window.createTreeView('devopsServer.hub', { treeDataProvider: hub, showCollapseAll: false });
  view.title = connection?.project || 'DevOps';
  context.subscriptions.push(hub, view, { dispose: () => panel?.dispose() });

  function session(signal?: AbortSignal): Session {
    const original = api;
    if (!connection || !original) throw Error('請先執行「DevOps Server: 設定連線」。');
    return {
      api: signal ? new DevOps(connection, signal) : original,
      current: () => api === original,
      refresh: () => hub.refresh(),
    };
  }

  const mcp = registerTools(context, session);
  async function change(next?: Connection) {
    if (next) await context.secrets.store(key, JSON.stringify(next));
    else await context.secrets.delete(key);
    mcp.stop();
    panel?.dispose();
    connection = next;
    api = next ? new DevOps(next) : undefined;
    view.title = next?.project || 'DevOps';
    hub.refresh();
  }
  async function configure() {
    const next = await connectionForm(connection);
    if (!next) return;
    await change(next);
    await commands.executeCommand('devopsServer.hub.focus');
    void window.showInformationMessage(
      '已連接 ' + next.project + ' · ' + (next.auth === 'windows' ? 'Windows 整合驗證' : 'PAT'),
    );
  }

  async function display(s: Session, item: Detail) {
    if (!s.current()) return;
    panel?.dispose();
    const currentPanel = showDetail(item, (action) => void safely(() => act(s, item, action)));
    panel = currentPanel;
    panel.onDidDispose(() => {
      if (panel === currentPanel) panel = undefined;
    });
  }
  async function act(s: Session, item: Detail, action: Action) {
    if (!s.current()) return;
    switch (action) {
      case 'chat':
        return addToChat(item);
      case 'agent':
        return handoff(item);
      case 'copy':
        return copyTask(item);
      case 'branch':
        return createBranch(item);
      case 'external':
        await vscode.env.openExternal(vscode.Uri.parse(item.url));
        return;
      case 'refresh':
        return display(s, await s.api[item.kind](item.id));
    }
    if (item.kind !== 'item' || !item.rev) return;
    const update = { id: item.id, rev: item.rev };
    if (action === 'comment') {
      const comment = await window.showInputBox({ title: `#${item.id} · 新增留言` });
      if (!comment) return;
      await display(s, await write(s, { ...update, comment }));
    } else {
      const states = await s.api.states(item.subtitle);
      const state = await window.showQuickPick(
        states.filter((state) => state !== item.status),
        { title: `#${item.id} · 目前為 ${item.status}` },
      );
      if (!state) return;
      await display(s, await write(s, { ...update, state }));
    }
  }

  function register(command: string, run: (row?: Row) => Promise<unknown>) {
    context.subscriptions.push(
      commands.registerCommand('devopsServer.' + command, (row?: Row) => safely(() => run(row))),
    );
  }
  register('connect', configure);
  register('disconnect', async () => {
    if (
      connection &&
      (await confirm('移除目前工作區的連線？', connection.collection + ' / ' + connection.project, '移除'))
    )
      await change();
  });
  register('mcp', mcp.manage);
  register('refresh', async () => hub.refresh());
  register('create', async () => {
    if (!api) await configure();
    if (!api) return;
    const editor = window.activeTextEditor;
    const material =
      editor && !editor.selection.isEmpty ? editor.document.getText(editor.selection) : undefined;
    await createWorkItemChat(material);
  });
  register('createPR', async () => createPR(session()));
  for (const action of ['open', 'search', 'chat', 'agent', 'comment', 'state', 'branch'] as const) {
    register(action, async (row) => {
      if (!api) await configure();
      if (!api) return;
      const s = session();
      const entry = row instanceof Row ? row.entry : undefined;
      const item = entry ? await api[entry.kind](entry.id) : await findItem(api);
      if (!item || !s.current()) return;
      if (action === 'open' || action === 'search') return display(s, item);
      await act(s, item, action);
    });
  }
}
