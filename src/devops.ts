import * as http from 'node:http';
import * as https from 'node:https';
import { Parser } from 'htmlparser2';
import { windowsRequest } from './windows';

// Connections saved through v0.1.1 have a PAT and no auth discriminator.
type Authentication = { auth?: 'pat'; pat: string } | { auth: 'windows'; pat?: never };
export type Connection = { collection: string; project: string } & Authentication;
export type Kind = 'item' | 'pr' | 'build';
export interface Summary {
  kind: Kind;
  id: number;
  title: string;
  status: string;
  subtitle: string;
}
export interface Detail extends Summary {
  url: string;
  rev?: number;
  sections: Record<string, string>;
}
export interface Update {
  id: number;
  rev: number;
  comment?: string;
  state?: string;
}
export interface PullRequest {
  repository: string;
  source: string;
  target: string;
  title: string;
  description?: string;
  draft?: boolean;
}
export interface NewWorkItem {
  type: string;
  title: string;
  description?: string;
  acceptanceCriteria?: string;
  reproSteps?: string;
  tags?: string;
}

export function numeric(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    throw Error('請輸入正整數 ID 或版本號。');
  return value;
}

export function field(value: unknown, max = 255): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > max ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)
  ) {
    throw Error(`請輸入 1 到 ${max} 個有效字元。`);
  }
  return value.trim();
}

export function segment(value: string): string {
  const name = field(value);
  if (/^(\.|\.\.)$|[/\\\r\n]/.test(name)) throw Error('請輸入單一名稱，不含路徑。');
  return encodeURIComponent(name);
}

export function collectionUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw Error('請輸入完整 Collection URL。');
  }
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.replaceAll('/', '') ||
    /\/(?:_apis|_git|_workitems)(?:\/|$)/i.test(url.pathname)
  ) {
    throw Error('請填入 Collection 根網址，不含專案、帳密、查詢或頁面路徑。');
  }
  return url.href.replace(/\/+$/, '');
}

const breaks = new Set(['p', 'div', 'br', 'li', 'tr', 'h1', 'h2', 'h3', 'pre', 'blockquote']);
export function plain(html = '') {
  let hidden = 0;
  let output = '';
  const parser = new Parser({
    onopentag(name) {
      if (['script', 'style', 'template'].includes(name)) hidden++;
      if (breaks.has(name)) output += '\n';
      if (name === 'li') output += '• ';
    },
    onclosetag(name) {
      if (['script', 'style', 'template'].includes(name)) hidden--;
      if (name !== 'br' && name !== 'li' && breaks.has(name)) output += '\n';
    },
    ontext(text) {
      if (!hidden) output += text;
    },
  });
  parser.end(html);
  return output
    .replaceAll('\u00a0', ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const detailTitles: Record<Kind, string> = { item: '工作項目', pr: 'Pull Request', build: '建置' };
export function formatDetail(entry: Detail) {
  const meta =
    entry.kind === 'item'
      ? `類型：${entry.subtitle}`
      : entry.kind === 'pr'
        ? `儲存庫：${entry.subtitle}`
        : `分支：${entry.subtitle}`;
  const lines = [`Azure DevOps ${detailTitles[entry.kind]} #${entry.id}`, `標題：${entry.title}`];
  if (entry.subtitle) lines.push(meta);
  lines.push(`狀態：${entry.status}`);
  if (entry.rev) lines.push(`版本：rev ${entry.rev}`);
  if (entry.url) lines.push(`連結：${entry.url}`);
  for (const [name, value] of Object.entries(entry.sections)) {
    const content = value.trim();
    if (!content) continue;
    if (name === '分支' && content.replace(/^refs\/heads\//, '') === entry.subtitle) continue;
    lines.push('', `${name}：`, content);
  }
  return lines.join('\n');
}

function failure(code: number, windows: boolean) {
  if (code === 401 || code === 403)
    return windows
      ? '請檢查目前 Windows 帳號的專案權限、網域連線與伺服器的 Windows 驗證設定。'
      : '請檢查 PAT、有效期與專案權限。';
  if (code >= 300 && code < 400) return '拒絕重新導向，請確認 Collection URL 及登入方式。';
  if (code === 404) return '找不到資源，請檢查 Collection、專案與 ID。';
  if (code === 409 || code === 412) return '資料已變更或資源衝突，請重新整理。';
  if (code === 400) return '請檢查欄位、狀態、分支或工作項目版本。';
  return '請檢查伺服器與連線。';
}

const maxBytes = 16 * 1024 * 1024;
const timeout = 20000;

// Both transports return only the status for failed requests, never a login page.
async function send<T>(
  url: URL,
  auth: Authentication,
  method: string,
  data: unknown,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const body = JSON.stringify(data);
  const contentType =
    method === 'PATCH' || Array.isArray(data) ? 'application/json-patch+json' : 'application/json';
  const windows = auth.auth === 'windows';
  const result = windows
    ? await windowsRequest(url, method, body, contentType, maxBytes, timeout, signal)
    : await patRequest(url, auth.pat, method, body, contentType, signal);
  if (result.code < 200 || result.code >= 300)
    throw Error(`DevOps HTTP ${result.code} · ${failure(result.code, windows)}`);
  try {
    return JSON.parse(result.body.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw Error('伺服器未回傳 JSON，請檢查 Collection URL 和登入設定。');
  }
}

function patRequest(
  url: URL,
  pat: string,
  method: string,
  body: string | undefined,
  contentType: string,
  signal?: AbortSignal,
): Promise<{ code: number; body: Buffer }> {
  const headers: http.OutgoingHttpHeaders = {
    Authorization: 'Basic ' + Buffer.from(':' + pat).toString('base64'),
    Accept: 'application/json',
    'X-TFS-FedAuthRedirect': 'Suppress',
  };
  if (body) {
    headers['Content-Type'] = contentType;
    headers['Content-Length'] = Buffer.byteLength(body);
  }
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const req = transport.request(url, { method, headers, signal }, (res) => {
      const code = res.statusCode ?? 0;
      if (code < 200 || code >= 300) {
        res.destroy();
        resolve({ code, body: Buffer.alloc(0) });
        return;
      }
      let size = 0;
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) req.destroy(Error('回應超過 16 MB。'));
        else chunks.push(chunk);
      });
      res.on('error', () => reject(Error('伺服器傳輸中斷。')));
      res.on('end', () => resolve({ code, body: Buffer.concat(chunks) }));
    });
    const timer = setTimeout(() => req.destroy(Error('連線逾時，請確認 VPN 與主機。')), timeout);
    req.on('close', () => clearTimeout(timer));
    req.on('error', reject);
    req.end(body);
  });
}

interface WorkItem {
  id: number;
  rev: number;
  fields: {
    'System.AssignedTo'?: { displayName: string } | string;
    'System.TeamProject': string;
    'System.Title': string;
    'System.State': string;
    'System.WorkItemType': string;
    'System.IterationPath'?: string;
    'System.Description'?: string;
    'System.Tags'?: string;
    'Microsoft.VSTS.Common.AcceptanceCriteria'?: string;
    'Microsoft.VSTS.TCM.ReproSteps'?: string;
    'Microsoft.VSTS.TCM.SystemInfo'?: string;
  };
}
interface PR {
  pullRequestId: number;
  repository: { name: string; id: string };
  sourceRefName: string;
  targetRefName: string;
  status: string;
  title: string;
  description?: string;
  isDraft?: boolean;
  createdBy: { displayName: string };
}
interface Build {
  id: number;
  definition: { name: string };
  buildNumber: string;
  status: string;
  result?: string;
  sourceBranch: string;
  sourceVersion: string;
  startTime?: string;
}
interface Thread {
  isDeleted?: boolean;
  threadContext?: { filePath?: string };
  comments: { author: { displayName: string }; content?: string; isDeleted?: boolean; commentType: string }[];
}
interface Timeline {
  records: { name: string; result: string; issues?: { type: string; message: string }[] }[];
}

function workSummary(item: WorkItem): Summary {
  const f = item.fields;
  return {
    kind: 'item',
    id: item.id,
    title: f['System.Title'],
    status: f['System.State'],
    subtitle: f['System.WorkItemType'],
  };
}
function prSummary(pr: PR): Summary {
  return {
    kind: 'pr',
    id: pr.pullRequestId,
    title: pr.title,
    status: pr.isDraft ? 'draft' : pr.status,
    subtitle: pr.repository.name,
  };
}
function buildSummary(b: Build): Summary {
  return {
    kind: 'build',
    id: b.id,
    title: b.definition.name + ' · ' + b.buildNumber,
    status: b.result || b.status,
    subtitle: b.sourceBranch?.replace(/^refs\/heads\//, '') || '',
  };
}

export function validateUpdate(input: Update): Update {
  const id = numeric(input.id),
    rev = numeric(input.rev);
  const comment = input.comment === undefined ? undefined : field(input.comment, 4000);
  const state = input.state === undefined ? undefined : field(input.state, 128);
  if (!comment && !state) throw Error('請提供留言或狀態。');
  return { id, rev, comment, state };
}

function optionalField(value: unknown, max: number) {
  if (value === undefined || (typeof value === 'string' && value.trim() === '')) return undefined;
  return field(value, max);
}

export function validateWorkItem(input: NewWorkItem): NewWorkItem {
  const type = field(input.type, 128);
  segment(type);
  return {
    type,
    title: field(input.title),
    description: optionalField(input.description, 8000),
    acceptanceCriteria: optionalField(input.acceptanceCriteria, 8000),
    reproSteps: optionalField(input.reproSteps, 8000),
    tags: optionalField(input.tags, 1000),
  };
}

function htmlField(value: string) {
  return escapeHtml(value).replace(/\r?\n/g, '<br>');
}

export function validatePR(input: PullRequest): PullRequest {
  const repository = field(input.repository);
  segment(repository);
  const source = branchName(input.source),
    target = branchName(input.target);
  if (source === target) throw Error('來源與目標分支必須不同。');
  const description =
    input.description === undefined || input.description === '' ? '' : field(input.description, 4000);
  return {
    repository,
    source,
    target,
    title: field(input.title, 400),
    description,
    draft: input.draft !== false,
  };
}

export function branchName(s: string) {
  const ref = field(s).replace(/^refs\/heads\//, '');
  if (!ref || /[\s~^:?*\[\\]|\.\.|@\{|(^|\/)\.|\/\/|\.lock(\/|$)|[./]$|^-/.test(ref))
    throw Error('分支名稱無效。');
  if (ref === 'HEAD') throw Error('分支名稱無效。');
  return ref;
}

export class DevOps {
  readonly base: string;
  readonly #auth: Authentication;
  readonly #project: string;
  constructor(
    connection: Connection,
    private readonly signal?: AbortSignal,
  ) {
    this.base = collectionUrl(connection.collection) + '/' + segment(connection.project);
    this.#auth =
      connection.auth === 'windows' ? { auth: 'windows' } : { auth: 'pat', pat: field(connection.pat, 512) };
    this.#project = connection.project.trim().toLowerCase();
  }

  private call<T>(path: string, params: Record<string, string> = {}, method = 'GET', data?: unknown) {
    const url = new URL(this.base + '/_apis/' + path);
    url.search = new URLSearchParams({ ...params, 'api-version': '7.0' }).toString();
    return send<T>(url, this.#auth, method, data, this.signal);
  }

  private async query(keyword: string, mine: boolean, limit: number) {
    const where = ['[System.TeamProject] = @project'];
    if (mine)
      where.push(
        '[System.AssignedTo] = @Me',
        "[System.State] NOT IN ('Closed','Done','Removed','Resolved','Completed')",
      );
    if (keyword) where.push(`[System.Title] CONTAINS '${field(keyword, 150).replaceAll("'", "''")}'`);
    const query = `SELECT [System.Id] FROM WorkItems WHERE ${where.join(' AND ')} ORDER BY [System.ChangedDate] DESC`;
    const result = await this.call<{ workItems: { id: number }[] }>(
      'wit/wiql',
      { $top: String(limit) },
      'POST',
      { query },
    );
    return result.workItems.map((item) => numeric(item.id));
  }

  async check() {
    await this.query('', true, 1);
  }

  async search(keyword = '', mine = !keyword): Promise<Summary[]> {
    const ids = await this.query(keyword, mine, 50);
    if (!ids.length) return [];
    const { value } = await this.call<{ value: WorkItem[] }>('wit/workitems', {
      ids: ids.join(','),
      fields: 'System.Title,System.State,System.WorkItemType',
      errorPolicy: 'Omit',
    });
    const byId = new Map(value.map((item) => [item.id, workSummary(item)]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  private workDetail(item: WorkItem): Detail {
    const f = item.fields;
    if (f['System.TeamProject']?.toLowerCase() !== this.#project) throw Error('工作項目不屬於目前專案。');
    const owner = f['System.AssignedTo'];
    return {
      ...workSummary(item),
      rev: item.rev,
      url: `${this.base}/_workitems/edit/${item.id}`,
      sections: {
        負責人: typeof owner === 'string' ? owner : owner?.displayName || '未指派',
        反覆項目: f['System.IterationPath'] || '',
        描述: plain(f['System.Description']),
        驗收條件: plain(f['Microsoft.VSTS.Common.AcceptanceCriteria']),
        重現步驟: plain(f['Microsoft.VSTS.TCM.ReproSteps']),
        系統資訊: plain(f['Microsoft.VSTS.TCM.SystemInfo']),
        標籤: f['System.Tags'] || '',
      },
    };
  }

  async item(id: number) {
    return this.workDetail(await this.call<WorkItem>('wit/workitems/' + numeric(id)));
  }

  async states(type: string) {
    const response = await this.call<{ value: { name: string }[] }>(
      'wit/workitemtypes/' + segment(type) + '/states',
    );
    return response.value.map((s) => s.name);
  }

  async update(input: Update) {
    const { id, rev, state, comment } = validateUpdate(input);
    const patch: { op: string; path: string; value: number | string }[] = [
      { op: 'test', path: '/rev', value: rev },
    ];
    if (state) patch.push({ op: 'add', path: '/fields/System.State', value: state });
    if (comment)
      patch.push({
        op: 'add',
        path: '/fields/System.History',
        value: htmlField(comment),
      });
    return this.workDetail(await this.call<WorkItem>('wit/workitems/' + id, {}, 'PATCH', patch));
  }

  async createWorkItem(input: NewWorkItem) {
    const { type, title, description, acceptanceCriteria, reproSteps, tags } = validateWorkItem(input);
    const patch: { op: string; path: string; value: string }[] = [
      { op: 'add', path: '/fields/System.Title', value: title },
    ];
    if (description)
      patch.push({ op: 'add', path: '/fields/System.Description', value: htmlField(description) });
    if (acceptanceCriteria)
      patch.push({
        op: 'add',
        path: '/fields/Microsoft.VSTS.Common.AcceptanceCriteria',
        value: htmlField(acceptanceCriteria),
      });
    if (reproSteps)
      patch.push({
        op: 'add',
        path: '/fields/Microsoft.VSTS.TCM.ReproSteps',
        value: htmlField(reproSteps),
      });
    if (tags) patch.push({ op: 'add', path: '/fields/System.Tags', value: tags });
    return this.workDetail(await this.call<WorkItem>('wit/workitems/$' + segment(type), {}, 'POST', patch));
  }

  async prs() {
    const { value } = await this.call<{ value: PR[] }>('git/pullrequests', {
      'searchCriteria.status': 'active',
      $top: '20',
    });
    return value.map(prSummary);
  }

  async pr(id: number): Promise<Detail> {
    const pr = await this.call<PR>('git/pullrequests/' + numeric(id));
    const repo = segment(pr.repository.id);
    const threads = await this.call<{ value: Thread[] }>(
      `git/repositories/${repo}/pullRequests/${id}/threads`,
    );
    const comments = threads.value
      .filter((t) => !t.isDeleted)
      .flatMap((t) =>
        t.comments
          .filter((c) => c.content && !c.isDeleted && c.commentType !== 'system')
          .map((c) =>
            [t.threadContext?.filePath, c.author.displayName, c.content].filter(Boolean).join(' · '),
          ),
      );
    return {
      ...prSummary(pr),
      url: `${this.base}/_git/${segment(pr.repository.name)}/pullrequest/${id}`,
      sections: {
        作者: pr.createdBy.displayName,
        分支: pr.sourceRefName + ' → ' + pr.targetRefName,
        描述: pr.description || '',
        最近討論: comments.slice(-20).join('\n\n') || '尚無留言',
      },
    };
  }

  async createPR(input: PullRequest) {
    const { repository, source, target, title, description, draft } = validatePR(input);
    const pr = await this.call<PR>(`git/repositories/${segment(repository)}/pullrequests`, {}, 'POST', {
      sourceRefName: 'refs/heads/' + source,
      targetRefName: 'refs/heads/' + target,
      title,
      description,
      isDraft: draft,
    });
    return {
      ...prSummary(pr),
      url: `${this.base}/_git/${segment(pr.repository.name)}/pullrequest/${pr.pullRequestId}`,
    };
  }

  async builds() {
    const { value } = await this.call<{ value: Build[] }>('build/builds', {
      $top: '20',
      queryOrder: 'queueTimeDescending',
    });
    return value.map(buildSummary);
  }

  async build(id: number): Promise<Detail> {
    const path = 'build/builds/' + numeric(id);
    const b = await this.call<Build>(path);
    const sections: Record<string, string> = {
      分支: b.sourceBranch,
      提交: b.sourceVersion,
      開始時間: b.startTime || '',
    };
    if (b.result === 'failed' || b.result === 'partiallySucceeded' || b.status === 'inProgress') {
      const timeline = await this.call<Timeline>(path + '/timeline');
      sections['失敗步驟'] =
        timeline.records
          .filter((r) => r.result === 'failed' || r.issues?.some((i) => i.type === 'error'))
          .map((r) =>
            [r.name, ...(r.issues || []).filter((i) => i.type === 'error').map((i) => i.message)].join('\n'),
          )
          .join('\n\n') || '尚無錯誤訊息';
    }
    return { ...buildSummary(b), url: `${this.base}/_build/results?buildId=${id}`, sections };
  }
}
