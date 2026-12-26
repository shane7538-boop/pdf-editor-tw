/* v12.1 模型續傳回歸：舊單底線資料夾 .part 直接續傳（不需重新搜尋）、
   Range 正確、進度與 .part 一致、取消後可續、完成 byte 一致、清單 repoId。
   執行：node test/v12.1-model-resume-test.js */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const MM = require('../src/model-manager.js');

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name); }
}
const BYTES = Buffer.alloc(300 * 1024);
for (let i = 0; i < BYTES.length; i++) BYTES[i] = i % 251;

async function main() {
  const requests = [];
  let slow = false;
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, range: req.headers.range || null });
    const m = /bytes=(\d+)-/.exec(req.headers.range || '');
    const from = m ? parseInt(m[1], 10) : 0;
    const slice = BYTES.subarray(from);
    if (from > 0) {
      res.writeHead(206, {
        'content-length': slice.length,
        'content-range': 'bytes ' + from + '-' + (BYTES.length - 1) + '/' + BYTES.length
      });
    } else {
      res.writeHead(200, { 'content-length': slice.length });
    }
    if (!slow) return res.end(slice);
    let off = 0;
    const timer = setInterval(() => {
      if (res.destroyed) { clearInterval(timer); return; }
      const chunk = slice.subarray(off, off + 8192);
      off += chunk.length;
      if (!chunk.length) { clearInterval(timer); res.end(); return; }
      res.write(chunk);
    }, 25);
    res.on('close', () => clearInterval(timer));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'v121-resume-'));
  try {
    /* 情境重現：Tauri 舊版單底線資料夾 + .part，清單要能還原 repoId */
    const repoId = 'unsloth/gemma-4-E2B-it-GGUF';
    const fileName = 'gemma-4-E2B-it-UD-IQ2_M.gguf';
    const legacyDir = path.join(tmp, 'unsloth_gemma-4-E2B-it-GGUF');
    fs.mkdirSync(legacyDir, { recursive: true });
    const partSize = 164 * 1024;
    fs.writeFileSync(path.join(legacyDir, fileName + '.part'), BYTES.subarray(0, partSize));
    let listed = MM.listLocalModels(tmp);
    ok(listed.length === 1 && listed[0].partial && listed[0].partSize === partSize,
      '舊單底線 .part 列入未完成清單且大小一致');
    ok(listed[0].repoId === repoId, '清單還原 repoId=' + listed[0].repoId + '（續傳不需重新搜尋）');
    ok(MM.decodeRepoFolder('unsloth_gemma-4-E2B-it-GGUF') === repoId, 'decode 舊單底線');
    ok(MM.decodeRepoFolder('unsloth__gemma-4-E2B-it-GGUF') === repoId, 'decode 新雙底線');
    const dest = MM.localModelPath(tmp, repoId, fileName);
    ok(dest === path.join(legacyDir, fileName), 'localModelPath 沿用舊資料夾 .part');

    const progress = [];
    const r = await MM.downloadModel({
      repoId: listed[0].repoId, fileName: listed[0].name, dir: tmp, apiBase: base,
      onProgress: p => progress.push(p)
    });
    ok(requests.some(q => q.range === 'bytes=' + partSize + '-'),
      '續傳送 Range: bytes=' + partSize + '-');
    ok(r.resumedFrom === partSize, 'resumedFrom 與 .part 大小一致');
    ok(fs.readFileSync(r.path).equals(BYTES), '續傳完成 byte 內容一致');
    ok(!fs.existsSync(r.path + '.part'), '完成後 .part 轉正');
    ok(progress.length && progress[progress.length - 1].received === BYTES.length &&
       progress[progress.length - 1].percent === 100, '進度最終與檔案大小一致');
    listed = MM.listLocalModels(tmp);
    ok(listed.length === 1 && !listed[0].partial && listed[0].size === BYTES.length &&
       listed[0].repoId === repoId, '完成後移入已下載清單（可啟動）');

    /* 取消後可續 */
    slow = true;
    const dir2 = path.join(tmp, 'cancel');
    const p = MM.downloadModel({
      id: 'dl-v121-cancel', repoId: 'a/B-GGUF', fileName: 'm-q4.gguf',
      dir: dir2, apiBase: base
    });
    await new Promise(r2 => setTimeout(r2, 160));
    MM.cancelDownload('dl-v121-cancel');
    let err = null;
    try { await p; } catch (e) { err = e; }
    ok(err && err.code === 'cancelled', '取消下載');
    const part2 = MM.localModelPath(dir2, 'a/B-GGUF', 'm-q4.gguf') + '.part';
    const kept = fs.existsSync(part2) ? fs.statSync(part2).size : 0;
    ok(kept > 0 && kept < BYTES.length, '取消保留 .part（' + kept + ' bytes）');
    slow = false;
    const done = await MM.downloadModel({
      repoId: 'a/B-GGUF', fileName: 'm-q4.gguf', dir: dir2, apiBase: base
    });
    ok(done.resumedFrom === kept && fs.readFileSync(done.path).equals(BYTES),
      '取消後續傳完成且 byte 一致');
    ok(done.path.includes('a__B-GGUF'), '新下載使用雙底線資料夾');

    /* wang 要求：主模型在舊單底線資料夾，補下載 mmproj 必須同資料夾 */
    const mmName = 'mmproj-gemma-4-E2B-it-f16.gguf';
    ok(MM.localModelPath(tmp, repoId, mmName) === path.join(legacyDir, mmName),
      'mmproj 補下載路徑=主模型舊資料夾（非新雙底線）');
    const mm = await MM.downloadModel({
      repoId, fileName: mmName, dir: tmp, destDir: legacyDir, apiBase: base
    });
    ok(path.dirname(mm.path) === legacyDir, 'mmproj 實際下載與主模型同一資料夾');
    ok(MM.siblingMmproj(path.join(legacyDir, fileName)) === mm.path,
      '啟動配對 siblingMmproj 找得到同資料夾 mmproj');
    /* #168 視覺模型使用者自行挑選：未挑選不自動帶入，挑選後帶入 */
    ok(!MM.buildLlamaArgs(path.join(legacyDir, fileName), 8080)
      .join(' ').includes('--mmproj'), '未挑選 mmproj 不自動帶入');
    ok(MM.buildLlamaArgs(path.join(legacyDir, fileName), 8080, mm.path)
      .join(' ').includes('--mmproj ' + mm.path), '挑選後啟動參數帶同資料夾 --mmproj');
    let rejected = false;
    try { MM.destDirPath(path.join(tmp, 'other_repo'), repoId, mmName); }
    catch (e) { rejected = true; }
    ok(rejected, 'destDir 與主模型資料夾不一致時拒絕');
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log('v12.1-model-resume-test: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
