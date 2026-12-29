import { execFile } from 'node:child_process';
import { win32 } from 'node:path';

export const windowsRequired =
  'Windows 整合驗證需要在 Windows 上執行的 VS Code 擴充套件主機。請改用 PAT 或在 Windows 本機開啟專案。';

// Windows PowerShell 5.1 supplies .NET Framework's SSPI-backed HTTP handler.
// All variable data goes through stdin as UTF-8 JSON, never through the command line.
const requestScript = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  Add-Type -AssemblyName System.Net.Http
  $reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
  $payload = ConvertFrom-Json -InputObject $reader.ReadToEnd()
  $url = [Uri]::new($payload.url, [UriKind]::Absolute)
  if ($url.Scheme -notin 'http','https' -or $url.UserInfo) { exit 1 }
  $handler = [Net.Http.HttpClientHandler]::new()
  $handler.AllowAutoRedirect = $false
  $handler.UseProxy = $false
  $handler.UseCookies = $false
  $handler.UseDefaultCredentials = $true
  $client = [Net.Http.HttpClient]::new($handler)
  $client.MaxResponseContentBufferSize = $payload.maxBytes
  $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::new($payload.method), $url)
  $request.Headers.Add('Accept', 'application/json')
  $request.Headers.Add('X-TFS-FedAuthRedirect', 'Suppress')
  if ($null -ne $payload.body) {
    $request.Content = [Net.Http.StringContent]::new($payload.body, [Text.Encoding]::UTF8, $payload.contentType)
  }
  $response = $client.SendAsync($request).GetAwaiter().GetResult()
  $outputStream = [Console]::OpenStandardOutput()
  $status = [Text.Encoding]::ASCII.GetBytes(([int]$response.StatusCode).ToString() + [char]10)
  $outputStream.Write($status, 0, $status.Length)
  if ($response.IsSuccessStatusCode) {
    $bytes = $response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
    $outputStream.Write($bytes, 0, $bytes.Length)
  }
  $outputStream.Flush()
} catch {
  exit 1
} finally {
  if ($client) { $client.Dispose() }
}
`;

export function windowsRequest(
  url: URL,
  method: string,
  body: string | undefined,
  contentType: string,
  maxBytes: number,
  timeout: number,
  signal?: AbortSignal,
): Promise<{ code: number; body: Buffer }> {
  const root = process.env.SystemRoot;
  if (process.platform !== 'win32' || !root || !win32.isAbsolute(root)) {
    return Promise.reject(Error(windowsRequired));
  }
  const executable = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => {
    const child = execFile(
      executable,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', requestScript],
      { cwd: root, windowsHide: true, encoding: 'buffer', timeout, maxBuffer: maxBytes + 4, signal },
      (error, stdout) => {
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        if (error?.killed) {
          reject(Error('Windows 整合驗證連線逾時，請檢查 VPN 與主機。'));
          return;
        }
        // Never relay the PowerShell command, stderr or authentication exchange to a tool.
        if (error || !/^\d{3}\n$/.test(stdout.subarray(0, 4).toString('ascii'))) {
          reject(
            Error(
              'Windows 整合驗證連線失敗。請確認 Windows PowerShell 可用、主機可直接連線、憑證受信任且回應不超過 16 MB。',
            ),
          );
          return;
        }
        resolve({ code: Number(stdout.subarray(0, 3).toString('ascii')), body: stdout.subarray(4) });
      },
    );
    child.stdin?.on('error', () => reject(Error('無法傳送 Windows 驗證請求。')));
    child.stdin?.end(JSON.stringify({ url: url.href, method, body, contentType, maxBytes }));
  });
}
