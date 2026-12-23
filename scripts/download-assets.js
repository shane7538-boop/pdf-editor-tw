// 下載未隨 repo 附帶的二進位資產：
//   1. Noto Sans TC 字型（OFL 授權）
//   2. sRGB ICC 設定檔 sRGB2014.icc（International Color Consortium，
//      可自由複製/散布/嵌入；PDF/A、PDF/X 輸出意圖與 ICC 功能需要，
//      src/main.js read-icc、scripts/prepare-tauri-frontend.js 會讀取）
// 用法：node scripts/download-assets.js
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const ASSETS = [
  {
    url: 'https://fonts.gstatic.com/s/notosanstc/v40/-nFuOG829Oofr2wohFbTp9ifNAn722rq0MXz76Cy_Co.ttf',
    dest: path.join(__dirname, '..', 'assets', 'NotoSansTC-Regular.otf'),
    label: '字型',
    // Google Fonts 官方 Noto Sans TC v40 TTF 的 SHA-256，下載後驗證
    sha256: '619662a0583f38311e92666927e5edbfd30f2a1fbe8593685660bd11bdd46a10',
    allowedHosts: ['fonts.gstatic.com']
  },
  {
    url: 'https://registry.color.org/rgb-registry/profiles/sRGB2014.icc',
    dest: path.join(__dirname, '..', 'assets', 'sRGB.icc'),
    label: 'sRGB ICC 設定檔',
    // ICC 官方 sRGB2014.icc 的 SHA-256，下載後驗證避免拿到錯誤/損壞檔案
    sha256: '384b832de3412066743b52a75ee906b6fb9fb8d9e09e936fc2c43223815c6e0a',
    allowedHosts: ['registry.color.org']
  }
];

// 只允許 https 且 host 在該資產白名單內（含 redirect 目標），
// 避免被導向到任意主機下載未驗證內容；最終再以 SHA-256 把關。
function assertAllowedUrl(url, allowedHosts) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !allowedHosts.includes(u.hostname))
    throw new Error('下載來源不在白名單：' + u.protocol + '//' + u.hostname);
  return u.href;
}

function download(url, redirectsLeft, allowedHosts) {
  return new Promise((resolve, reject) => {
    let safeUrl;
    try { safeUrl = assertAllowedUrl(url, allowedHosts); } catch (e) { return reject(e); }
    https.get(safeUrl, (res) => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) return reject(new Error('重新導向次數過多：' + safeUrl));
        let next;
        try { next = assertAllowedUrl(new URL(res.headers.location, safeUrl).href, allowedHosts); }
        catch (e) { return reject(e); }
        return resolve(download(next, redirectsLeft - 1, allowedHosts));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('下載失敗 HTTP ' + res.statusCode + '：' + url));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

(async () => {
  for (const asset of ASSETS) {
    fs.mkdirSync(path.dirname(asset.dest), { recursive: true });
    const buf = await download(asset.url, 5, asset.allowedHosts);
    if (asset.sha256) {
      const hash = crypto.createHash('sha256').update(buf).digest('hex');
      if (hash !== asset.sha256)
        throw new Error(asset.label + ' SHA-256 不符（預期 ' + asset.sha256 + '，實際 ' + hash + '），未寫入');
    }
    fs.writeFileSync(asset.dest, buf);
    console.log('已下載' + asset.label + '到', asset.dest);
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
