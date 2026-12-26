/* llama 啟動真因/自動修復實測（mock spawn -> health -> stop 全路徑）。
   Windows exe 本機（Linux）跑不了，以 mock 子程序驗證：
   - GPU/Vulkan 啟動失敗（自動模式）自動退回 CPU
   - mmproj 載入失敗自動退回純文字
   - 啟動前檔案齊全性檢查缺檔明確報哪個檔
   - spawn ENOENT / exit 0xC0000135 真因完整顯示、永遠不 undefined
   - 中文/空格模型路徑參數、cwd=exe 目錄
   執行：node test/llama-start-fallback-test.js */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const MM = require('../src/model-manager.js');

let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log('  ok', n); } else { fail++; console.log('  FAIL', n); } };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'llama-fallback-'));
const serverDir = path.join(tmp, 'llama.cpp');
const modelDir = path.join(tmp, 'models');
fs.mkdirSync(serverDir, { recursive: true });
fs.mkdirSync(modelDir, { recursive: true });
const serverPath = path.join(serverDir, 'llama-server.exe');
fs.writeFileSync(serverPath, 'MZ-fake');
for (const f of MM.LLAMA_CORE_FILES.concat(['ggml-cpu-x64.dll', 'ggml-vulkan.dll']))
  fs.writeFileSync(path.join(serverDir, f), 'dll-dummy');
const modelPath = path.join(modelDir, '模型 測試.gguf');
fs.writeFileSync(modelPath, 'GGUF-dummy');

function fakeChild() {
  const c = new EventEmitter();
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.pid = 4242;
  c.kill = () => { setImmediate(() => c.emit('exit', 0, null)); return true; };
  return c;
}
/* script: [{stderr, exit} | {healthy:true} | {throw:err}] 依序 */
function makeManager(script) {
  const calls = [];
  let healthy = false;
  const spawnImpl = (exe, args, opts) => {
    const step = script[Math.min(calls.length, script.length - 1)];
    calls.push({ exe, args, opts });
    if (step.throw) throw step.throw;
    const child = fakeChild();
    setImmediate(() => {
      if (step.stderr) child.stderr.emit('data', Buffer.from(step.stderr));
      if (step.healthy) healthy = true;
      if (step.exit !== undefined) child.emit('exit', step.exit, step.signal || null);
    });
    return child;
  };
  const fetchImpl = async () => ({ ok: healthy });
  return { mgr: MM.createInferenceManager({ spawnImpl, fetchImpl }), calls };
}
const baseOpts = {
  kind: 'llama', modelPath, serverPath, dir: tmp, port: 0,
  healthTimeoutMs: 5000, pollMs: 20, gpus: []
};

(async () => {
  /* 檔案齊全性：vendor 內建包齊全、缺 vulkan 明確報 */
  const vendor = path.join(__dirname, '..', 'vendor', 'llama.cpp');
  const vc = MM.checkLlamaServerFiles(path.join(vendor, 'llama-server.exe'));
  ok(vc.ok && vc.cpuBackends.length >= 14,
    'vendor/llama.cpp 檔案齊全，ggml-cpu-* 共 ' + vc.cpuBackends.length + ' 個');
  const vv = MM.checkLlamaServerFiles(path.join(vendor, 'llama-server.exe'),
    { requireVulkan: true });
  ok(vv.ok && !vv.missing.includes('ggml-vulkan.dll'),
    '#98 內建包含 ggml-vulkan.dll，GPU 不用另外下載');
  const cpuOnlyDir = path.join(tmp, 'cpu-only');
  fs.mkdirSync(cpuOnlyDir, { recursive: true });
  fs.writeFileSync(path.join(cpuOnlyDir, 'llama-server.exe'), 'MZ');
  for (const f of MM.LLAMA_CORE_FILES.concat(['ggml-cpu-x64.dll']))
    fs.writeFileSync(path.join(cpuOnlyDir, f), 'dll');
  const cv = MM.checkLlamaServerFiles(
    path.join(cpuOnlyDir, 'llama-server.exe'), { requireVulkan: true });
  ok(!cv.ok && cv.missing.includes('ggml-vulkan.dll'),
    '舊 CPU-only 目錄缺 ggml-vulkan.dll 明確報出');

  /* 1) GPU 自動模式失敗 -> CPU 退回成功 */
  {
    const { mgr, calls } = makeManager([
      { stderr: 'ggml_vulkan: vkCreateInstance failed', exit: 1 },
      { healthy: true }
    ]);
    const r = await mgr.start(Object.assign({}, baseOpts, {
      deviceMode: 'auto', gpuIndex: 0, gpuLayers: 999,
      gpus: [{ name: 'NVIDIA GeForce RTX 4060', vramBytes: 8589934592 }]
    }));
    ok(calls.length === 2, 'GPU 失敗後自動重試（spawn 2 次）');
    ok(calls[0].args.includes('--device') && calls[0].args.includes('Vulkan0') &&
       calls[0].args.includes('--n-gpu-layers'),
      '第一次參數含 --device Vulkan0/--n-gpu-layers：' + calls[0].args.join(' '));
    ok(!calls[1].args.includes('--device') &&
       calls[1].args[calls[1].args.indexOf('--n-gpu-layers') + 1] === '0',
      '退回 CPU 參數 --n-gpu-layers 0');
    ok(r.device === 'cpu' && /自動改用 CPU/.test(r.deviceNote),
      '結果誠實標示 CPU 退回：' + r.deviceNote);
    ok(calls[0].args[1] === modelPath && calls[0].opts.cwd === serverDir,
      '中文/空格模型路徑原樣傳參、cwd=exe 目錄');
    ok(r.llmPrefs && r.llmPrefs.llmEngine === 'llama', 'llmPrefs 切到 llama 端點');
    await mgr.stop();
    ok(!mgr.status().running, '停止後狀態未執行');
  }

  /* 2) mmproj 載入失敗 -> 純文字退回 */
  {
    fs.writeFileSync(path.join(modelDir, 'mmproj-f16.gguf'), 'mmproj-dummy');
    const { mgr, calls } = makeManager([
      { stderr: 'error loading mmproj model: incompatible', exit: 1 },
      { healthy: true }
    ]);
    const r = await mgr.start(Object.assign({}, baseOpts, { deviceMode: 'cpu',
      mmprojPath: path.join(modelDir, 'mmproj-f16.gguf') }));
    ok(calls[0].args.includes('--mmproj') && !calls[1].args.includes('--mmproj'),
      'mmproj 失敗後拿掉 --mmproj 重試');
    ok(/純文字模式/.test(r.deviceNote), '結果標示純文字退回：' + r.deviceNote);
    await mgr.stop();
    fs.unlinkSync(path.join(modelDir, 'mmproj-f16.gguf'));
  }

  /* 2a) LoRA 載入失敗 -> 不用 LoRA 退回（未選不套用、選了才帶入） */
  {
    const loraPath = path.join(modelDir, '模型-LoRA.gguf');
    fs.writeFileSync(loraPath, 'lora-dummy');
    const { mgr, calls } = makeManager([
      { stderr: 'error loading lora adapter: incompatible', exit: 1 },
      { healthy: true }
    ]);
    const r = await mgr.start(Object.assign({}, baseOpts, { deviceMode: 'cpu',
      loraPath }));
    ok(calls[0].args.includes('--lora') && !calls[1].args.includes('--lora'),
      'LoRA 失敗後拿掉 --lora 重試');
    ok(/不用 LoRA/.test(r.deviceNote) && !r.lora,
      '結果標示不用 LoRA 退回：' + r.deviceNote);
    await mgr.stop();
    fs.unlinkSync(loraPath);
  }

  /* 2b) dflash 載入失敗 -> 不用加速退回（主模型正常啟動）。
     wang 情境：主模型 UD-IQ2_XXS、使用者挑同家族 Q4_K_M 加速檔，
     載入失敗（錯誤訊息未必含 dflash 字樣）自動停用加速重啟。 */
  {
    const wangModel = path.join(modelDir, 'Muse-Glimmer-1.5-30B-UD-IQ2_XXS.gguf');
    const wangDraft = path.join(modelDir, 'dflash-Muse-Glimmer-1.5-30B-Q4_K_M.gguf');
    fs.writeFileSync(wangModel, 'GGUF-dummy');
    const fd = fs.openSync(wangDraft, 'w');
    fs.ftruncateSync(fd, 60 * 1024 * 1024); fs.closeSync(fd);
    const { mgr, calls } = makeManager([
      { stderr: 'failed to load model: unknown architecture', exit: 1 },
      { healthy: true }
    ]);
    const r = await mgr.start(Object.assign({}, baseOpts,
      { deviceMode: 'cpu', modelPath: wangModel, draftPath: wangDraft }));
    ok(calls[0].args.includes('--model-draft') &&
       calls[0].args.includes('draft-dflash') &&
       !calls[1].args.includes('--model-draft'),
      'dflash 失敗後拿掉加速參數重試');
    ok(/不用加速/.test(r.deviceNote), '結果標示不用加速退回：' + r.deviceNote);
    await mgr.stop();
    fs.unlinkSync(wangDraft); fs.unlinkSync(wangModel);
  }

  /* 2c) #138 加速檔無輸出結束 -> 不用加速退回（不靠關鍵字）。
     stderr 完全為空，舊 Rust 版靠英文關鍵字會漏退回；JS 同規格驗證。 */
  {
    const wangModel = path.join(modelDir, 'Muse-Glimmer-1.5-30B-UD-IQ2_XXS.gguf');
    const wangDraft = path.join(modelDir, 'dflash-Muse-Glimmer-1.5-30B-Q4_K_M.gguf');
    fs.writeFileSync(wangModel, 'GGUF-dummy');
    const fd = fs.openSync(wangDraft, 'w');
    fs.ftruncateSync(fd, 60 * 1024 * 1024); fs.closeSync(fd);
    const { mgr, calls } = makeManager([
      { exit: 1 },
      { healthy: true }
    ]);
    const r = await mgr.start(Object.assign({}, baseOpts,
      { deviceMode: 'cpu', modelPath: wangModel, draftPath: wangDraft }));
    ok(calls.length === 2 && calls[0].args.includes('--model-draft') &&
       !calls[1].args.includes('--model-draft') &&
       /不用加速/.test(r.deviceNote),
      '#138 加速檔無輸出結束退回不用加速：' + r.deviceNote);
    await mgr.stop();
    fs.unlinkSync(wangDraft); fs.unlinkSync(wangModel);
  }

  /* 2d) #138 視覺檔無輸出逾時 -> 純文字退回（不靠關鍵字） */
  {
    fs.writeFileSync(path.join(modelDir, 'mmproj-f16.gguf'), 'mmproj-dummy');
    const { mgr, calls } = makeManager([
      { hang: true },
      { healthy: true }
    ]);
    const r = await mgr.start(Object.assign({}, baseOpts, { deviceMode: 'cpu',
      healthTimeoutMs: 600,
      mmprojPath: path.join(modelDir, 'mmproj-f16.gguf') }));
    ok(calls.length === 2 && calls[0].args.includes('--mmproj') &&
       !calls[1].args.includes('--mmproj') &&
       /純文字模式/.test(r.deviceNote),
      '#138 視覺檔無輸出逾時退回純文字：' + r.deviceNote);
    await mgr.stop();
    fs.unlinkSync(path.join(modelDir, 'mmproj-f16.gguf'));
  }

  /* 2e) spawn 失敗（非結束/逾時）不退回輔助檔：拿掉也沒用，不浪費重試 */
  {
    const wangModel = path.join(modelDir, 'Muse-Glimmer-1.5-30B-UD-IQ2_XXS.gguf');
    const wangDraft = path.join(modelDir, 'dflash-Muse-Glimmer-1.5-30B-Q4_K_M.gguf');
    fs.writeFileSync(wangModel, 'GGUF-dummy');
    const fd = fs.openSync(wangDraft, 'w');
    fs.ftruncateSync(fd, 60 * 1024 * 1024); fs.closeSync(fd);
    const { mgr, calls } = makeManager([{
      throw: Object.assign(new Error('spawn llama-server.exe ENOENT'),
        { code: 'ENOENT' })
    }]);
    let err = null;
    try {
      await mgr.start(Object.assign({}, baseOpts,
        { deviceMode: 'cpu', modelPath: wangModel, draftPath: wangDraft }));
    } catch (e) { err = e; }
    ok(err && calls.length === 1,
      'spawn ENOENT 帶加速檔也不退回重試（spawn 1 次）');
    fs.unlinkSync(wangDraft); fs.unlinkSync(wangModel);
  }

  /* 3) 缺檔預檢：明確報哪個檔、不 spawn */
  {
    const bareDir = path.join(tmp, 'bare');
    fs.mkdirSync(bareDir);
    const bareExe = path.join(bareDir, 'llama-server.exe');
    fs.writeFileSync(bareExe, 'MZ-fake');
    fs.writeFileSync(path.join(bareDir, 'ggml.dll'), 'x');
    const { mgr, calls } = makeManager([{ healthy: true }]);
    let err = null;
    try {
      await mgr.start(Object.assign({}, baseOpts,
        { serverPath: bareExe, deviceMode: 'cpu', strictFiles: true }));
    } catch (e) { err = e; }
    ok(err && err.code === 'llama-files-missing' &&
       err.message.includes('llama-server-impl.dll') &&
       err.message.includes('ggml-cpu-*.dll') && calls.length === 0,
      '缺檔預檢報出缺檔清單且不 spawn：' + (err && err.message.slice(0, 80)));
  }

  /* 4) spawn ENOENT 真因 */
  {
    const { mgr } = makeManager([{
      throw: Object.assign(new Error('spawn llama-server.exe ENOENT'),
        { code: 'ENOENT' })
    }]);
    let err = null;
    try {
      await mgr.start(Object.assign({}, baseOpts, { deviceMode: 'cpu' }));
    } catch (e) { err = e; }
    ok(err && err.message.includes('ENOENT') &&
       err.message.includes('啟動參數') && !err.message.includes('undefined'),
      'spawn ENOENT 顯示錯誤碼+參數 context、無 undefined');
  }

  /* 5) exit 0xC0000135 無 stderr 真因 */
  {
    const { mgr } = makeManager([{ exit: -1073741515 }]);
    let err = null;
    try {
      await mgr.start(Object.assign({}, baseOpts, { deviceMode: 'cpu' }));
    } catch (e) { err = e; }
    ok(err && err.message.includes('-1073741515') &&
       err.message.includes('0xC0000135') &&
       err.message.includes('找不到 DLL') &&
       err.message.includes('vc_redist.x64.exe') &&
       err.message.includes('複製錯誤詳情') &&
       !err.message.includes('undefined'),
      'exit 0xC0000135 完整真因+解讀+連結+複製提示');
  }

  /* 6) 明確選 GPU 失敗不擅自退回 */
  {
    const { mgr, calls } = makeManager([
      { stderr: 'ggml_vulkan: no device', exit: 1 }
    ]);
    let err = null;
    try {
      await mgr.start(Object.assign({}, baseOpts, {
        deviceMode: 'gpu', gpuIndex: 0, gpuLayers: 999,
        gpus: [{ name: 'NVIDIA GeForce RTX 4060', vramBytes: 8589934592 }]
      }));
    } catch (e) { err = e; }
    ok(err && calls.length === 1 && err.message.includes('ggml_vulkan'),
      '明確選 GPU 失敗誠實報錯、不退回 CPU（spawn 1 次）');
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nllama-start-fallback-test: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
