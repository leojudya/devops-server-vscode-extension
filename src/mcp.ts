import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, Tool } from '@modelcontextprotocol/sdk/types.js';

export interface McpEndpoint {
  url: string;
  token: string;
  dispose(): void;
}

export async function startMcp(
  version: string,
  tools: Tool[],
  invoke: (name: string, input: Record<string, unknown>, signal: AbortSignal) => Promise<string>,
): Promise<McpEndpoint> {
  const token = randomBytes(32).toString('base64url');
  const auth = Buffer.from('Bearer ' + token);
  let host: string;
  const server = createServer(async (req, res) => {
    if (req.headers.host !== host || req.headers.origin !== undefined) {
      res.writeHead(403).end();
      return;
    }
    if (req.url !== '/mcp') {
      res.writeHead(404).end();
      return;
    }
    const given = Buffer.from(req.headers.authorization || '');
    if (given.length !== auth.length || !timingSafeEqual(given, auth)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    const mcp = new Server({ name: 'devops-server', version }, { capabilities: { tools: {} } });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    const controller = new AbortController();
    res.on('close', () => {
      controller.abort();
      void mcp.close();
    });
    mcp.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
    mcp.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      try {
        const tool = tools.find((t) => t.name === params.name);
        if (!tool) throw Error('Unknown tool');
        const text = await invoke(tool.name, params.arguments || {}, controller.signal);
        return { content: [{ type: 'text', text }] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: String(error) }] };
      }
    });
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 65536) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      const message = JSON.parse(Buffer.concat(chunks).toString());
      await mcp.connect(transport);
      await transport.handleRequest(req, res, message);
    } catch {
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('無法取得 MCP 連線埠。');
  host = '127.0.0.1:' + address.port;
  return {
    url: 'http://' + host + '/mcp',
    token,
    dispose() {
      server.close();
      server.closeAllConnections();
    },
  };
}
