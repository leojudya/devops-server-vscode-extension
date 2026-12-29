const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

async function windowsFixture() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const script = fs.readFileSync(path.join(__dirname, 'windows-server.ps1'), 'utf8');
  const server = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, DEVOPS_TEST_PORT: String(port) },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Windows fixture startup timeout')), 15000);
      const finish = (error) => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      server.once('error', finish);
      server.once('exit', (code) => finish(Error('Windows fixture exited with code ' + code)));
      server.stdout.once('data', () => finish());
    });
  } catch (error) {
    server.kill();
    throw error;
  }
  return {
    connection: {
      collection: 'http://localhost:' + port + '/tfs/DefaultCollection',
      project: 'Product A',
      auth: 'windows',
    },
    stop: () => server.kill(),
  };
}
module.exports = { windowsFixture };
