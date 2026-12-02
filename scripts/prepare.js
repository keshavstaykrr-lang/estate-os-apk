// Builds www/ = web/ (the app) + sql.js (SQLite in WebAssembly). Runs in GitHub Actions.
const fs = require('fs'), path = require('path');
fs.rmSync('www', { recursive: true, force: true }); fs.cpSync('web', 'www', { recursive: true });
for (const f of ['sql-wasm.js', 'sql-wasm.wasm']) {
  const src = path.join('node_modules', 'sql.js', 'dist', f); if (!fs.existsSync(src)) throw new Error('missing ' + src);
  fs.copyFileSync(src, path.join('www', f));
}
console.log('www ready:', fs.readdirSync('www').join(', '));
