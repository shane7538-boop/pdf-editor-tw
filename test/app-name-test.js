/* PWD-Editor 改名守門：顯示名稱/打包檔名更新，識別碼與資料路徑不變。 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n'); /* Windows checkout CRLF 正規化 */
let pass = 0, fail = 0;
function ok(cond, name) { if (cond) { pass++; } else { fail++; console.error('FAIL', name); } }
const pkg = JSON.parse(read('package.json'));
const tauri = JSON.parse(read('src-tauri/tauri.conf.json'));
ok(pkg.name === 'pwd-editor', 'package name pwd-editor');
ok(pkg.build.productName === 'PWD-Editor', 'electron productName');
ok(tauri.productName === 'PWD-Editor', 'tauri productName');
ok(tauri.mainBinaryName === 'PWD-Editor', 'tauri mainBinaryName (exe name, --no-bundle 打包靠它)');
ok(tauri.identifier === 'tw.pdfeditor.app', 'identifier unchanged (settings/models preserved)');
ok(pkg.build.appId === 'tw.pdfeditor.app', 'electron appId unchanged');
ok(tauri.app.windows[0].title === 'PWD-Editor v' + pkg.version, 'window title');
ok(read('src/renderer/index.html').includes('<title>PWD-Editor v' + pkg.version + '</title>'), 'index title');
ok(read('src/main.js').includes("title: 'PWD-Editor v" + pkg.version + "'"), 'electron title');
ok(read('src/renderer/app.js').includes('關於 PWD-Editor v' + pkg.version), 'about dialog');
ok(read('README.md').startsWith('<div align="center">\n\n# PWD-Editor'), 'README title');
const wf = read('.github/workflows/windows-ci.yml');
ok(wf.includes('PWD-Editor.exe') && wf.includes('PWD-Editor-Windows-v$ver-Tauri.zip'), 'CI zip/exe names');
ok(!wf.includes('PDF-Editor-TW'), 'CI no old exe/zip name');
ok((wf.match(/--title "PWD-Editor \$tag"/g) || []).length === 3, 'CI release title PWD-Editor (create x2 + edit existing)');
ok(!wf.includes('pdf-editor-tw'), 'CI workflow no old name anywhere');
ok(fs.existsSync(path.join(root, 'RELEASE-v' + pkg.version + '.md')), 'release notes exist');
ok(read('src/main.js').includes('pdf-editor-tw-store.json'), 'store path unchanged');
console.log(`app-name-test: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
