const fs = require('node:fs');
const path = require('node:path');
const meta = require('../out/meta.json');
const dependencies = new Map();
for (const file of Object.keys(meta.inputs)) {
  if (!file.startsWith('node_modules/')) continue;
  let dir = path.dirname(file);
  while (dir !== '.') {
    const manifest = path.join(dir, 'package.json');
    if (fs.existsSync(manifest)) {
      const { name, version } = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      if (name) {
        const license = fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8');
        dependencies.set(name + ' ' + version, license.trim());
        break;
      }
    }
    dir = path.dirname(dir);
  }
}
const notices = [...dependencies].sort().map(([name, text]) => name + '\n\n' + text);
fs.writeFileSync('dist/THIRD_PARTY_NOTICES.txt', notices.join('\n\n---\n\n') + '\n');
