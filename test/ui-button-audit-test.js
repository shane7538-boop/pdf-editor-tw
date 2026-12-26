const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'); const path = require('path');
const ROOT = require('path').join(__dirname,'..');
app.commandLine.appendSwitch('no-sandbox'); app.disableHardwareAcceleration();
let store = {};
ipcMain.handle('read-file-path', async (_e,p)=>fs.existsSync(p)?{name:path.basename(p),path:p,bytes:new Uint8Array(fs.readFileSync(p))}:null);
ipcMain.handle('store-get', async()=>store);
ipcMain.handle('store-set', async(_e,d)=>{store=Object.assign({},store,d);return store;});
ipcMain.handle('read-font', async()=>new Uint8Array(fs.readFileSync(path.join(ROOT,'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('read-icc', async()=>new Uint8Array(fs.readFileSync(path.join(ROOT,'assets/sRGB.icc'))));
ipcMain.handle('clipboard-write-text', async()=>true);
ipcMain.handle('clipboard-write-image', async()=>true);
ipcMain.handle('clipboard-read', async()=>({hasImage:false,imageDataUrl:null,text:''}));
ipcMain.handle('pending-open', async()=>null);
ipcMain.handle('app-version', async()=>'audit');
ipcMain.handle('save-file', async(_e,b,n)=>'/tmp/'+n);
ipcMain.handle('save-pdf', async(_e,b,n)=>'/tmp/'+n);
ipcMain.handle('email-document', async()=>'/tmp/x.pdf');
ipcMain.handle('rust-engine', async()=>null);
ipcMain.handle('llm-chat', async()=>({text:'mock',backend:'mock'}));
ipcMain.handle('llm-test', async()=>({ok:true}));
for (const ch of ['open-pdf','open-files','open-external','encrypt-pdf','sign-pdf','office-to-pdf','scanner-list','scanner-scan','verify-signatures','tsa-request','open-app-folder','watch-folder-start','watch-folder-stop','check-update','print-pdf','open-image','choose-folder','save-to-folder','save-overwrite','ocr-start','ocr-cancel','ocr-recognize','url-to-pdf','html-to-pdf'])
  ipcMain.handle(ch, async()=> (ch==='open-pdf'||ch==='open-files') ? [] : null);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

async function makeFixture(){ if(fs.existsSync('/tmp/v101-fixture.pdf')) return; const L=require('@cantoo/pdf-lib'); const doc=await L.PDFDocument.create(); for(let i=0;i<3;i++){const pg=doc.addPage([792,612]); pg.drawText('Page '+(i+1),{x:380,y:300,size:20});} fs.writeFileSync('/tmp/v101-fixture.pdf', await doc.save()); }
app.whenReady().then(async()=>{ await makeFixture();
  const win=new BrowserWindow({width:1600,height:950,show:true,webPreferences:{preload:path.join(ROOT,'src/preload.js'),contextIsolation:true,nodeIntegration:false}});
  const errs=[]; win.webContents.on('console-message',(_e,lv,m)=>{if(lv>=3)errs.push(m);});
  await win.loadFile(path.join(ROOT,'src/renderer/index.html'));
  const wc=win.webContents; const js=s=>wc.executeJavaScript(s);
  await sleep(1500);
  await js(`(async()=>{const f=await window.api.readFilePath('/tmp/v101-fixture.pdf');await window.AppBridge.openDocument(f.name,f.bytes,f.path,false);})()`);
  await sleep(1200);
  const tabs=await js(`[...document.querySelectorAll('.tab[data-tab]')].filter(t=>!t.hidden&&t.dataset.tab!=='file').map(t=>t.dataset.tab)`);
  const report=[];
  /* #139：有進度框的動作（最佳化另存）要等進度結束、對話框出現後
     才判定並關閉，否則對話框晚開會卡住 modal 佇列、污染後續按鈕 */
  const waitAfter=async(before)=>{ let after=await js(STATE_JS);
    for(let w=0;w<30;w++){
      const changed=JSON.stringify(before)!==JSON.stringify(after);
      /* 至少等約400ms：有些動作先改狀態列、對話框稍晚才開，
         太早判定會漏關對話框並卡住後續 modal 佇列 */
      if(changed&&!after.progress&&w>=2) break;
      if(!changed&&w>=5) break; /* 無反應最多等約1秒 */
      await sleep(200); after=await js(STATE_JS); }
    return after; };
  const closeModal=async()=>{ await js(`(()=>{const c=[...document.querySelectorAll('#modal-btns button')].find(x=>/取消|關閉/.test(x.textContent))||document.querySelector('#modal-btns button');if(c)c.click();})()`);
    for(let w=0;w<15;w++){ const open=await js(`!document.querySelector('#modal-back').hidden`);
      if(!open) break; await sleep(150); } };
  const STATE_JS=`({status:document.querySelector('#status-msg').textContent,scale:window.AppBridge.scale,modal:!document.querySelector('#modal-back').hidden,progress:!document.querySelector('#progress-back').hidden,modalTitle:document.querySelector('#modal-title').textContent,anns:(window.AppBridge.pages[window.AppBridge.current]||{anns:[]}).anns.length,pages:window.AppBridge.pages.length,bodyCls:document.body.className,menus:[...document.querySelectorAll('.split-menu')].filter(m=>!m.hidden).length,sideCls:document.querySelector('#sidebar').className,paneTitle:(document.querySelector('#pane-title')||{}).textContent||'',focusId:(document.activeElement||{}).id||'',activeTool:(document.querySelector('.tool.active')||{dataset:{}}).dataset.tool||'',html:document.body.innerHTML.length,scrollView:!!document.querySelector('#scroll-view')})`;
  for(const tab of tabs){
    await js(`document.querySelector('.tab[data-tab="${tab}"]').click()`);
    await sleep(250);
    const btns=await js(`[...document.querySelectorAll('.panel.active button')].filter(b=>b.offsetParent!==null).map((b,i)=>({i,act:b.dataset.act||'',tool:b.dataset.tool||'',label:(b.textContent||'').trim().slice(0,24),title:b.title||''}))`);
    for(const b of btns){ if(b.act==='closeDoc') continue;
      const before=await js(STATE_JS);
      const errBefore=errs.length;
      await js(`(()=>{const bs=[...document.querySelectorAll('.panel.active button')].filter(x=>x.offsetParent!==null);const el=bs[${b.i}];if(el)el.click();})()`);
      const after=await waitAfter(before);
      const changed=JSON.stringify(before)!==JSON.stringify(after);
      report.push({tab,...b,changed,modal:after.modal,status:after.status.slice(0,60),newErrs:errs.slice(errBefore)});
      if(after.modal) await closeModal();
      // restore doc if pages changed drastically
      if(after.pages!==before.pages){ await js(`(async()=>{const f=await window.api.readFilePath('/tmp/v101-fixture.pdf');await window.AppBridge.openDocument(f.name,f.bytes,f.path,false);document.querySelector('.tab[data-tab="${tab}"]').click();})()`); await sleep(600); }
    }
  }

  /* #139：舊 audit 只掃 ribbon panel，漏了快速工具列（.qa-btn）與
     檔案選單（backstage .bs-item），最佳化另存兩入口無反應因此沒抓到。
     一併掃這兩區（closeDoc 跳過，避免關掉測試文件）。 */
  for(const [group,sel] of [['qa','.qa-btn[data-act]'],['backstage','#backstage .bs-item[data-act]']]){
    const acts=await js(`[...document.querySelectorAll('${sel}')].map(b=>b.dataset.act)`);
    for(const act of acts){ if(act==='closeDoc') continue;
      if(group==='backstage'){ await js(`document.querySelector('.tab-file').click()`); await sleep(300); }
      const before=await js(STATE_JS);
      const errBefore=errs.length;
      await js(`(()=>{const el=document.querySelector('${sel.replace('[data-act]','')}[data-act="${act}"]');if(el)el.click();})()`);
      const after=await waitAfter(before);
      const changed=JSON.stringify(before)!==JSON.stringify(after);
      report.push({tab:group,act,tool:'',label:act,title:'',changed,modal:after.modal,status:after.status.slice(0,60),newErrs:errs.slice(errBefore)});
      if(after.modal) await closeModal();
      await js(`(()=>{const b=document.querySelector('#backstage');if(b)b.hidden=true;const p=document.querySelector('#progress-back');if(p)p.hidden=true;})()`);
      if(after.pages!==before.pages){ await js(`(async()=>{const f=await window.api.readFilePath('/tmp/v101-fixture.pdf');await window.AppBridge.openDocument(f.name,f.bytes,f.path,false);})()`); await sleep(600); }
    }
  }
  const dead=report.filter(r=>!r.changed);
  console.log('TOTAL',report.length,'NO-CHANGE',dead.length);
  for(const d of dead) console.log('NOCHANGE',d.tab,d.act||d.tool,d.label,'|',d.title.slice(0,40));
  const withErr=report.filter(r=>r.newErrs.length);
  console.log('WITH-ERRORS',withErr.length);
  for(const d of withErr) console.log('ERR',d.tab,d.act||d.tool,d.label,d.newErrs[0].slice(0,160));
  const ALLOW = new Set(['merge','image','annotImport','v3XfdfImport','formImport','batchFill','v3FdfImport','v8ImageField','replacePage','v3Overlay','createImages','imagesToPdf', /* 開檔案選擇器，mock 回 null 無畫面變化 */'batch','compare','deleteBookmark','v6BmPrefixSuffix','v6BmCase','v6BmPageNums','v6BmSort','v6BmExpand','v6BmZoomAction','v6BmExport','v6BmValidate','v6BmCleanup','fitP','fitW','zoomIn','zoomOut','ulSel','stSel','noteSel','copySel','v10AiPanel','v10TranslateDoc','v10AiTest','openTab','cadToPdf','select','縮圖', /* qa/backstage：檔案選擇器 mock、無歷史/頁邊界時本來就無變化 */'open','combine','undo','redo','prev','next']);
  const unexpected = dead.filter(d => !ALLOW.has(d.act || d.tool) && !ALLOW.has(d.label));
  console.log('UNEXPECTED-DEAD', unexpected.length);
  for (const d of unexpected) console.log('DEAD', d.tab, d.act || d.tool, d.label);
  const ok = withErr.length === 0 && unexpected.length === 0 && report.length >= 230;
  console.log('button-audit: ' + (ok ? 'PASS' : 'FAIL') + ' total=' + report.length);
  app.exit(ok ? 0 : 1);
});
