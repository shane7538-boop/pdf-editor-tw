/* 守門：外部程序一律隱藏命令視窗（wang 影片回報一直跳黑窗）。
   Rust：Command::new 只能出現在 no_window_command helper 內；
   JS：child_process spawn/execFile 呼叫必須帶 windowsHide:true。 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; } else { fail++; console.error('FAIL', m); } };

function walk(dir, ext, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'target' && e.name !== 'node_modules') walk(p, ext, out); }
    else if (e.name.endsWith(ext)) out.push(p);
  }
  return out;
}

/* Rust */
for (const f of [...walk(path.join(root, 'src-tauri/src'), '.rs', []),
                 ...walk(path.join(root, 'src-tauri/core-lib/src'), '.rs', [])]) {
  const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
  lines.forEach((line, i) => {
    if (!line.includes('Command::new')) return;
    if (line.trim().startsWith('///') || line.trim().startsWith('//')) return;
    /* helper 本體：往前 3 行內有 fn no_window_command */
    const ctx = lines.slice(Math.max(0, i - 3), i + 1).join('\n');
    ok(/fn no_window_command/.test(ctx),
      `${path.relative(root, f)}:${i + 1} 直接 Command::new 未隱藏視窗：${line.trim()}`);
  });
  const text = lines.join('\n');
  if (/fn no_window_command/.test(text))
    ok(/creation_flags\(0x0800_0000\)/.test(text),
      `${path.relative(root, f)} no_window_command 缺 CREATE_NO_WINDOW`);
}

/* JS（src + scripts 全掃，排除 minified 第三方檔） */
const jsFiles = [...walk(path.join(root, 'src'), '.js', []),
                 ...walk(path.join(root, 'scripts'), '.js', [])]
  .filter(f => !f.endsWith('.min.js'));
for (const f of jsFiles) {
  const text = fs.readFileSync(f, 'utf8');
  if (!text.includes('child_process')) continue;
  const imported = (text.match(/\{([^}]*)\}\s*=\s*require\('child_process'\)/) || [])[1] || '';
  const names = imported.split(',').map(x => x.trim()).filter(Boolean);
  if (text.includes("require('child_process').spawn")) names.push('spawn');
  if (!names.length) continue;
  const re = new RegExp('\\b(' + names.join('|') + ')\\s*\\(', 'g');
  let m;
  while ((m = re.exec(text)) !== null) {
    if (text.slice(Math.max(0, m.index - 20), m.index).includes('require')) continue;
    const snippet = text.slice(m.index, m.index + 400);
    ok(/windowsHide:\s*true/.test(snippet),
      `${path.relative(root, f)} ${m[1]}( 未帶 windowsHide:true：${snippet.split('\n')[0]}`);
  }
}

/* 電腦資訊快取：Rust 與 JS 都只偵測一次存檔 */
const models = fs.readFileSync(path.join(root, 'src-tauri/core-lib/src/models.rs'), 'utf8');
ok(models.includes('.pdf-editor-tw-hardware.json') && models.includes('hw_mem_cache'),
  'Rust 電腦資訊未快取（每次開模型管理重跑 PowerShell）');
ok(!/system_specs_uncached[\s\S]{0,200}Command::new/.test(models),
  'system_specs 仍直接啟動 PowerShell');

console.log(`no-cmd-window: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
