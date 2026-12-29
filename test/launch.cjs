const { downloadAndUnzipVSCode, resolveCliPathFromVSCodeExecutablePath } = require('@vscode/test-electron');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { once } = require('node:events');
async function launch() {
  const local = path.resolve('.vscode-test/VSCode-linux-x64/code');
  const exe =
    process.env.VSCODE_EXECUTABLE_PATH ||
    (fs.existsSync(local) ? local : await downloadAndUnzipVSCode('stable'));
  fs.mkdirSync('.vscode-test', { recursive: true });
  const dir = fs.mkdtempSync(path.resolve('.vscode-test/profile-'));
  const folder = path.join(dir, 'project');
  fs.mkdirSync(folder);
  const git = (...args) => require('node:child_process').execFileSync('git', args, { cwd: folder });
  git('init', '--quiet', '-b', 'main');
  git(
    '-c',
    'user.name=Extension Test',
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '--allow-empty',
    '-m',
    'test',
  );
  fs.mkdirSync(path.join(dir, 'User'));
  fs.writeFileSync(
    path.join(dir, 'User/settings.json'),
    JSON.stringify({
      'git.openRepositoryInParentFolders': 'never',
      'window.dialogStyle': 'custom',
      'workbench.startupEditor': 'none',
      'telemetry.telemetryLevel': 'off',
      'workbench.tips.enabled': false,
      'workbench.welcomePage.walkthroughs.openOnInstall': false,
      'update.mode': 'none',
    }),
  );
  const portProbe = net.createServer().listen(0, '127.0.0.1');
  await once(portProbe, 'listening');
  const port = portProbe.address().port;
  portProbe.close();
  const driver = path.join(dir, 'extensions', 'local.test-driver-1.0.0');
  fs.mkdirSync(driver, { recursive: true });
  fs.writeFileSync(
    path.join(driver, 'package.json'),
    JSON.stringify({
      name: 'test-driver',
      publisher: 'local',
      version: '1.0.0',
      engines: { vscode: '^1.105.0' },
      activationEvents: ['onStartupFinished'],
      main: './driver.js',
    }),
  );
  const result = path.join(dir, 'result.txt');
  fs.writeFileSync(
    path.join(driver, 'driver.js'),
    `
    const vscode=require('vscode');
    exports.activate=async()=>{
      try{
        await require(${JSON.stringify(path.resolve('test/host.cjs'))}).run(vscode);
        require('node:fs').writeFileSync(${JSON.stringify(result)},'pass');
      }catch(e){require('node:fs').writeFileSync(${JSON.stringify(result)},e.stack || String(e));}
      finally{await vscode.commands.executeCommand('workbench.action.quit');}
    }
  `,
  );
  const args = [
    folder,
    '--user-data-dir=' + dir,
    '--extensions-dir=' + path.join(dir, 'extensions'),
    '--disable-gpu',
    '--disable-workspace-trust',
    '--no-sandbox',
    '--skip-welcome',
    '--skip-release-notes',
    '--locale=en',
    '--password-store=basic',
    '--remote-debugging-port=' + port,
  ];
  if (process.argv.includes('--vsix')) {
    const pkg = require('../package.json');
    const vsix = pkg.name + '-' + pkg.version + '.vsix';
    require('node:child_process').execFileSync(
      resolveCliPathFromVSCodeExecutablePath(exe),
      [
        '--user-data-dir=' + dir,
        '--extensions-dir=' + path.join(dir, 'extensions'),
        '--install-extension',
        path.resolve(vsix),
      ],
      { stdio: 'inherit', shell: process.platform === 'win32' },
    );
    console.log('Testing packaged extension', vsix);
  } else args.push('--extensionDevelopmentPath=' + path.resolve('.'));
  const child = require('node:child_process').spawn(exe, args, {
    stdio: 'inherit',
    env: { ...process.env, TEST_PORT: String(port) },
    timeout: 60000,
  });
  try {
    await once(child, 'exit');
    if (!fs.existsSync(result)) throw Error('Host test failed');
    const message = fs.readFileSync(result, 'utf8');
    if (message !== 'pass') throw Error(message);
    console.log('VS Code Host PASS');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
launch().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
