import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { Detail, DevOps, escapeHtml, Summary } from './devops';

type Group = 'search' | 'prs' | 'builds';
export class Row extends vscode.TreeItem {
  constructor(readonly entry: Summary) {
    super(`#${entry.id}  ${entry.title}`);
    this.contextValue = entry.kind;
    this.description = entry.status;
    this.tooltip = [entry.subtitle, entry.title, entry.status].join('\n');
    const icon =
      entry.kind === 'item'
        ? entry.subtitle === 'Bug'
          ? 'bug'
          : 'tasklist'
        : entry.kind === 'pr'
          ? 'git-pull-request'
          : entry.status === 'failed'
            ? 'error'
            : entry.status === 'succeeded'
              ? 'pass'
              : 'tools';
    const color =
      entry.status === 'failed'
        ? 'testing.iconFailed'
        : entry.status === 'succeeded'
          ? 'testing.iconPassed'
          : undefined;
    this.iconPath = new vscode.ThemeIcon(icon, color ? new vscode.ThemeColor(color) : undefined);
    this.command = { title: '檢視詳細資料', command: 'devopsServer.open', arguments: [this] };
  }
}

export class Hub implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  constructor(private readonly getClient: () => DevOps | undefined) {}
  refresh() {
    this.changed.fire();
  }
  dispose() {
    this.changed.dispose();
  }
  getTreeItem(item: vscode.TreeItem) {
    return item;
  }

  async getChildren(parent?: vscode.TreeItem) {
    const api = this.getClient();
    if (!api) return [];
    if (!parent) {
      return (['search', 'prs', 'builds'] as const).map((group, i) => {
        const item = new vscode.TreeItem(
          ['我的工作項目', '進行中的 PR', '最近建置'][i],
          i === 0 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed,
        );
        item.id = group;
        item.contextValue = group;
        item.iconPath = new vscode.ThemeIcon(['checklist', 'git-pull-request', 'tools'][i]);
        return item;
      });
    }
    try {
      const entries = await api[parent.id as Group]();
      if (api !== this.getClient()) return [];
      return entries.length
        ? entries.map((entry) => new Row(entry))
        : [new vscode.TreeItem('沒有符合的項目')];
    } catch (e) {
      const item = new vscode.TreeItem('讀取失敗，按一下重試');
      item.tooltip = String(e);
      item.description = String(e);
      item.iconPath = new vscode.ThemeIcon('warning');
      item.command = { command: 'devopsServer.refresh', title: '重試' };
      return [item];
    }
  }
}

export type Action = 'chat' | 'agent' | 'external' | 'branch' | 'comment' | 'state' | 'refresh' | 'copy';
export function showDetail(entry: Detail, onAction: (action: Action) => void) {
  const panel = vscode.window.createWebviewPanel(
    'devopsServer.details',
    `#${entry.id} · ${entry.title}`,
    vscode.ViewColumn.Active,
    { enableScripts: true, localResourceRoots: [] },
  );
  const nonce = randomBytes(16).toString('hex');
  const actions: [Action, string][] = [
    ['chat', '加到 Chat'],
    ['agent', '交給 Agent'],
    ['copy', '複製任務'],
  ];
  if (entry.kind === 'item') actions.push(['branch', '建立分支'], ['comment', '留言'], ['state', '變更狀態']);
  actions.push(['refresh', '重新整理'], ['external', '在瀏覽器開啟']);
  const buttons = actions.map(([key, label]) => `<button data-action="${key}">${label}</button>`).join('');
  const sections = Object.entries(entry.sections)
    .filter(([, v]) => v)
    .map(([name, value]) => `<section><h2>${escapeHtml(name)}</h2><div>${escapeHtml(value)}</div></section>`)
    .join('');
  panel.webview.html = `<!doctype html>
<html lang="zh-Hant"><head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
body{max-width:880px;margin:36px auto;padding:0 6%;line-height:1.6;overflow-wrap:anywhere}
header{color:var(--vscode-descriptionForeground);display:flex;align-items:center;gap:10px;flex-wrap:wrap}
span{background:var(--vscode-badge-background);color:var(--vscode-badge-foreground);padding:1px 9px;border-radius:12px}
h1{font-size:1.75em;font-weight:600;line-height:1.35;margin:12px 0 20px}
nav{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:24px}
button{border:1px solid var(--vscode-button-border,transparent);border-radius:4px;background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground);font:inherit;padding:4px 12px;cursor:pointer}
button:hover{background:var(--vscode-button-secondaryHoverBackground)}
button:first-child{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
button:first-child:hover{background:var(--vscode-button-hoverBackground)}
button:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:2px}
section{display:grid;grid-template-columns:110px minmax(0,1fr);padding:16px 0;border-top:1px solid var(--vscode-panel-border)}
h2{color:var(--vscode-descriptionForeground);font-size:1em;font-weight:500;margin:0}
div{white-space:pre-wrap;unicode-bidi:plaintext}
@media(max-width:520px){section{display:block}h2{margin-bottom:6px}}
</style></head><body>
<header>${escapeHtml(entry.subtitle)} · #${entry.id} <span>${escapeHtml(entry.status)}</span> ${entry.rev ? 'rev ' + entry.rev : ''}</header>
<h1>${escapeHtml(entry.title)}</h1><nav>${buttons}</nav>${sections}
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
for (const button of document.querySelectorAll('button')) {
  button.addEventListener('click',()=>vscode.postMessage(button.dataset.action));
}
</script></body></html>`;
  panel.webview.onDidReceiveMessage((action) => {
    if (actions.some(([key]) => key === action)) onAction(action);
  });
  return panel;
}
