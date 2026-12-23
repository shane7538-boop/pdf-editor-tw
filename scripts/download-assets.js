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
    label: '字型'
  },
  {
    url: 'https://registry.color.org/rgb-registry/profiles/sRGB2014.icc',
    dest: path.join(__dirname, '..', 'assets', 'sRGB.icc'),
    label: 'sRGB ICC 設定檔',
    // ICC 官方 sRGB2014.icc 的 SHA-256，下載後驗證避免拿到錯誤/損壞檔案
    sha256: '384b832de3412066743b52a75ee906b6fb9fb8d9e09e936fc2c43223815c6e0a'
  }
];

function download(url, redirectsLeft) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) return reject(new Error('重新導向次數過多：' + url));
        return resolve(download(new URL(res.headers.location, url).href, redirectsLeft - 1));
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
    const buf = await download(asset.url, 5);
    if (asset.sha256) {
      const hash = crypto.createHash('sha256').update(buf).digest('hex');
      if (hash !== asset.sha256)
        throw new Error(asset.label + ' SHA-256 不符（預期 ' + asset.sha256 + '，實際 ' + hash + '），未寫入');
    }
    fs.writeFileSync(asset.dest, buf);
    console.log('已下載' + asset.label + '到', asset.dest);
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
