/* 繁中 PDF 編輯器 - AI 上網搜尋（#63，Electron 主程序）
   免金鑰：DuckDuckGo Lite HTML 解析；或使用者自填搜尋 API
   （URL 模板含 {q}，回 JSON：results/items/data 陣列或 Bing 格式）。 */
'use strict';
function decodeEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'")
    .replace(/<[^>]+>/g, '').trim();
}
function parseDdgLite(html, limit) {
  const out = [];
  const linkRe = /<a[^>]*href="([^"]+)"[^>]*class='result-link'[^>]*>([\s\S]*?)<\/a>|<a[^>]*class='result-link'[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  const snipRe = /<td class='result-snippet'>([\s\S]*?)<\/td>/g;
  const snippets = [];
  let m;
  while ((m = snipRe.exec(html))) snippets.push(decodeEntities(m[1]));
  let i = 0;
  while ((m = linkRe.exec(html)) && out.length < (limit || 6)) {
    let url = decodeEntities(m[1] || m[3]);
    const uddg = url.match(/[?&]uddg=([^&]+)/);
    if (uddg) { try { url = decodeURIComponent(uddg[1]); } catch (e) { /* keep */ } }
    if (!/^https?:\/\//.test(url)) continue;
    out.push({ title: decodeEntities(m[2] || m[4]), url, snippet: snippets[i] || '' });
    i++;
  }
  return out;
}
function parseCustomJson(json, limit) {
  const arr = (json && (json.results || json.items || json.data ||
    (json.webPages && json.webPages.value))) || [];
  return arr.slice(0, limit || 6).map(r => ({
    title: String(r.title || r.name || ''),
    url: String(r.url || r.link || ''),
    snippet: String(r.snippet || r.description || r.content || '')
  })).filter(r => /^https?:\/\//.test(r.url));
}
async function searchWeb(query, opts) {
  opts = opts || {};
  const q = String(query || '').trim().slice(0, 300);
  if (!q) throw new Error('搜尋關鍵字是空的');
  const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) PWD-Editor' };
  if (opts.apiUrl) {
    const url = opts.apiUrl.includes('{q}')
      ? opts.apiUrl.replace('{q}', encodeURIComponent(q))
      : opts.apiUrl + (opts.apiUrl.includes('?') ? '&' : '?') + 'q=' + encodeURIComponent(q);
    if (opts.apiKey) headers.Authorization = 'Bearer ' + opts.apiKey;
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error('搜尋 API 回應 ' + res.status);
    const results = parseCustomJson(await res.json(), opts.limit);
    if (!results.length) throw new Error('搜尋 API 沒有回傳結果');
    return { query: q, source: 'custom-api', results };
  }
  const res = await fetch('https://lite.duckduckgo.com/lite/?q=' + encodeURIComponent(q),
    { headers, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error('搜尋服務回應 ' + res.status);
  const results = parseDdgLite(await res.text(), opts.limit);
  if (!results.length) throw new Error('搜尋沒有結果（可能離線或服務暫時不可用）');
  return { query: q, source: 'duckduckgo-lite', results };
}
module.exports = { searchWeb, parseDdgLite, parseCustomJson };
