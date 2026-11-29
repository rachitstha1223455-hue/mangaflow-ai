const { test, expect } = require('@playwright/test');
const fs = require('node:fs');

test('application starts without uncaught JavaScript errors', async ({ page }) => {
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto('/');
  await expect(page.locator('#home')).toBeVisible();
  await expect(page.locator('.brand')).toBeVisible();
  expect(errors).toEqual([]);
});

test('project survives save, reload and reopen', async ({ page }) => {
  page.on('dialog',dialog=>dialog.accept());
  await page.goto('/');
  await page.locator('[data-page="story"]').click();
  await page.locator('#storyTitle').fill('Browser QA Story');
  await page.locator('#idea').fill('A test story persisted by the browser.');
  await page.locator('[data-page="projects"]').click();
  await page.locator('#projectName').fill('Browser QA Project');
  await page.getByRole('button',{name:'Save current project'}).click();
  await expect.poll(async()=>page.evaluate(()=>JSON.parse(localStorage.getItem('manhwaFlowAI_v1')).projects.length)).toBe(1);
  await page.reload();
  await page.locator('[data-page="projects"]').click();
  await expect(page.locator('#projectList')).toContainText('Browser QA Project');
  await page.getByRole('button',{name:'Open'}).click();
  await expect(page.locator('#storyTitle')).toHaveValue('Browser QA Story');
});

test('legacy JSON backup imports with compatible defaults', async ({ page }) => {
  page.on('dialog',dialog=>dialog.accept());
  await page.goto('/');
  const backup={projects:[{title:'Legacy Project',storyTitle:'Legacy Story',story:'Old story text'}],characters:[]};
  await page.locator('#importFile').setInputFiles({name:'legacy.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(backup))});
  await expect.poll(async()=>page.evaluate(()=>JSON.parse(localStorage.getItem('manhwaFlowAI_v1')).projects[0].videoTimeline.clips.length)).toBe(0);
  const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('manhwaFlowAI_v1')));
  expect(saved.projects[0].story).toBe('Old story text');
  expect(saved.projects[0].comicPages).toEqual([]);
  expect(saved.projects[0].audioQueue).toEqual([]);
});

test('invalid JSON backup import preserves the existing saved project', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(()=>{
    localStorage.setItem('manhwaFlowAI_v1',JSON.stringify({projects:[{title:'Keep Existing Project',story:'Do not overwrite'}],characters:[],locations:[],props:[]}));
  });
  await page.reload();
  const dialogPromise=page.waitForEvent('dialog');
  await page.locator('#importFile').setInputFiles({name:'broken.json',mimeType:'application/json',buffer:Buffer.from('{ invalid json')});
  const dialog=await dialogPromise;
  expect(dialog.message()).toContain('valid JSON');
  await dialog.accept();
  const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('manhwaFlowAI_v1')));
  expect(saved.projects).toHaveLength(1);
  expect(saved.projects[0].title).toBe('Keep Existing Project');
  expect(saved.projects[0].story).toBe('Do not overwrite');
});

test('portable ZIP backup restores media blobs and project references', async ({ page, browserName }) => {
  test.skip(browserName==='webkit','WebKit on the Linux CI runner has intermittent IndexedDB Blob transaction failures; media bundles are tested in Chromium, Chrome, Edge and Firefox.');
  page.on('dialog',dialog=>dialog.accept());
  await page.goto('/');
  await page.evaluate(async()=>{
    const blob=new Blob(['portable-test-image'],{type:'image/png'});
    await MangaFlowStorage.putAsset({id:'qa-image-asset',projectId:'Bundle QA',blob,type:'image/png',name:'qa.png'});
    localStorage.setItem('manhwaFlowAI_v1',JSON.stringify({projects:[{title:'Bundle QA',comicPages:[{title:'Page',panels:[{id:'P1',imageAssetId:'qa-image-asset'}]}]}],characters:[],locations:[],props:[]}));
  });
  await page.reload();
  const downloadPromise=page.waitForEvent('download');
  await page.locator('[data-page="projects"]').click();
  await page.getByRole('button',{name:/Export portable bundle/}).click();
  const download=await downloadPromise;
  await expect(page.locator('#storageStatus')).toContainText('1 media assets');
  const buffer=fs.readFileSync(await download.path());
  await page.evaluate(async()=>{
    await MangaFlowStorage.deleteAsset('qa-image-asset');
    localStorage.setItem('manhwaFlowAI_v1',JSON.stringify({projects:[],characters:[],locations:[],props:[]}));
  });
  await page.reload();
  await page.locator('#bundleFile').setInputFiles({name:'portable.zip',mimeType:'application/zip',buffer});
  await expect.poll(async()=>page.evaluate(async()=>{const asset=await MangaFlowStorage.getAsset('qa-image-asset');return !!asset&&await asset.blob.text()==='portable-test-image'})).toBe(true);
  const state=await page.evaluate(()=>JSON.parse(localStorage.getItem('manhwaFlowAI_v1')));
  expect(state.projects[0].title).toBe('Bundle QA');
});



test('portable ZIP import rolls back newly added media when project save fails and preserves identical existing media', async ({ page, browserName }) => {
  test.skip(browserName==='webkit','IndexedDB Blob rollback is covered on Chromium, Chrome and Edge CI.');
  page.on('dialog',dialog=>dialog.accept());
  await page.goto('/');
  const bytes=await page.evaluate(async()=>{
    const existing={id:'rollback-existing',projectId:'Imported Project',blob:new Blob(['original-media'],{type:'image/png'}),type:'image/png',name:'original.png',createdAt:'2026-11-29T10:00:00.000Z'};
    await MangaFlowStorage.putAsset(existing);
    localStorage.setItem('manhwaFlowAI_v1',JSON.stringify({projects:[{title:'Original Project'}],characters:[],locations:[],props:[]}));
    const zip=await MangaFlowBundle.createBundle({projects:[{title:'Imported Project'}],characters:[],locations:[],props:[]},[
      {...existing,blob:new Blob(['original-media'],{type:'image/png'})},
      {id:'rollback-new',projectId:'Imported Project',blob:new Blob(['new-media'],{type:'image/png'}),type:'image/png',name:'new.png'}
    ]);
    return Array.from(new Uint8Array(await zip.arrayBuffer()));
  });
  await page.evaluate(()=>{
    Storage.prototype.setItem=function(){throw new Error('Simulated storage quota failure');};
  });
  await page.locator('#bundleFile').setInputFiles({name:'rollback-test.zip',mimeType:'application/zip',buffer:Buffer.from(bytes)});
  await expect.poll(async()=>page.evaluate(async()=>{
    const existing=await MangaFlowStorage.getAsset('rollback-existing');
    const added=await MangaFlowStorage.getAsset('rollback-new');
    return {existing:existing&&await existing.blob.text(),added:!!added};
  })).toEqual({existing:'original-media',added:false});
  const state=await page.evaluate(()=>JSON.parse(Storage.prototype.getItem.call(localStorage,'manhwaFlowAI_v1')));
  expect(state.projects[0].title).toBe('Original Project');
});
test('JSON backup export and import round-trip current project metadata', async ({ page }) => {
  page.on('dialog',dialog=>dialog.accept());
  await page.goto('/');
  await page.evaluate(()=>localStorage.setItem('manhwaFlowAI_v1',JSON.stringify({projects:[{title:'JSON Round Trip',story:'Backup text'}],characters:[],locations:[],props:[]})));
  await page.reload();
  await page.locator('[data-page="projects"]').click();
  const downloadPromise=page.waitForEvent('download');
  await page.getByRole('button',{name:'Export backup JSON'}).click();
  const download=await downloadPromise;
  const buffer=fs.readFileSync(await download.path());
  await page.evaluate(()=>localStorage.removeItem('manhwaFlowAI_v1'));
  await page.reload();
  await page.locator('#importFile').setInputFiles({name:'backup.json',mimeType:'application/json',buffer});
  await expect.poll(async()=>page.evaluate(()=>JSON.parse(localStorage.getItem('manhwaFlowAI_v1')).projects[0].title)).toBe('JSON Round Trip');
  const restored=await page.evaluate(()=>JSON.parse(localStorage.getItem('manhwaFlowAI_v1')));
  expect(restored.projects[0].story).toBe('Backup text');
});

test('IndexedDB quota errors are surfaced and failed assets are not stored', async ({ page }) => {
  await page.goto('/');
  const result=await page.evaluate(async()=>{
    const originalPut=IDBObjectStore.prototype.put;
    let message='',name='';
    try{
      IDBObjectStore.prototype.put=function(){
        throw new DOMException('Simulated storage quota exceeded','QuotaExceededError');
      };
      await MangaFlowStorage.putAsset({id:'quota-failed-asset',projectId:'Quota QA',blob:new Blob(['quota-test'],{type:'image/png'}),type:'image/png',name:'quota.png'});
    }catch(error){
      message=error.message;
      name=error.name;
    }finally{
      IDBObjectStore.prototype.put=originalPut;
    }
    const stored=await MangaFlowStorage.getAsset('quota-failed-asset');
    return {message,name,stored:!!stored};
  });
  expect(result.name).toBe('QuotaExceededError');
  expect(result.message).toContain('Simulated storage quota exceeded');
  expect(result.stored).toBe(false);
});

test('large artwork and audio blobs survive a browser restart in IndexedDB', async ({ page, browserName }) => {
  test.skip(browserName==='webkit','Large IndexedDB Blob persistence is exercised on Chromium and Firefox CI; WebKit Linux has known transaction instability.');
  await page.goto('/');
  await page.evaluate(async()=>{
    const image=new Blob([new Uint8Array(8*1024*1024)],{type:'image/png'});
    const audio=new Blob([new Uint8Array(8*1024*1024)],{type:'audio/mpeg'});
    await MangaFlowStorage.putAsset({id:'large-qa-image',projectId:'Large QA',blob:image,type:'image/png',name:'large.png'});
    await MangaFlowStorage.putAsset({id:'large-qa-audio',projectId:'Large QA',blob:audio,type:'audio/mpeg',name:'large.mp3'});
  });
  await page.reload();
  const sizes=await page.evaluate(async()=>{
    const image=await MangaFlowStorage.getAsset('large-qa-image'),audio=await MangaFlowStorage.getAsset('large-qa-audio');
    return [image&&image.blob.size,audio&&audio.blob.size];
  });
  expect(sizes).toEqual([8*1024*1024,8*1024*1024]);
});

test('service worker restores the working app shell and saved projects offline', async ({ page, context, browserName }) => {
  test.skip(browserName==='webkit','WebKit on the Linux CI runner fails offline reload internally; offline reopening is tested in Chromium, Chrome, Edge and Firefox.');
  const pageErrors=[];
  page.on('pageerror',error=>pageErrors.push(error.message));
  await page.goto('/');
  await page.evaluate(async()=>{
    localStorage.setItem('manhwaFlowAI_v1',JSON.stringify({projects:[{title:'Offline Saved Project',story:'Saved before disconnect'}],characters:[],locations:[],props:[]}));
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller,{timeout:15000});
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#home')).toBeVisible();
  await page.locator('[data-page="projects"]').click();
  await expect(page.locator('#projectList')).toContainText('Offline Saved Project');
  await page.locator('[data-page="story"]').click();
  await expect(page.locator('#storyTitle')).toBeVisible();
  expect(pageErrors).toEqual([]);
  await context.setOffline(false);
});

test('mobile-sized viewport keeps the app usable without page-wide horizontal overflow', async ({ page }) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto('/');
  await page.getByRole('button',{name:/Video/}).click();
  const dimensions=await page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,nav:document.querySelector('.nav').scrollWidth}));
  expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.width+2);
  expect(dimensions.nav).toBeGreaterThan(0);
});


test('storyboard artwork, narration audio and subtitles form a persistent video timeline', async ({ page }) => {
  await page.goto('/');
  const result=await page.evaluate(async()=>{
    await MangaFlowStorage.putAsset({id:'pipeline-art',projectId:'Pipeline QA',blob:new Blob(['artwork-bytes'],{type:'image/png'}),type:'image/png',name:'panel.png'});
    await MangaFlowStorage.putAsset({id:'pipeline-voice',projectId:'Pipeline QA',blob:new Blob(['audio-bytes'],{type:'audio/mpeg'}),type:'audio/mpeg',name:'voice.mp3'});
    let timeline=MangaFlowVideo.createTimeline({fps:30});
    timeline=MangaFlowVideo.addClip(timeline,{sourceType:'panel',sourceId:'PANEL-1',title:'Opening panel',imageAssetId:'pipeline-art',duration:4});
    timeline=MangaFlowVideo.addClip(timeline,{sourceType:'scene',sourceId:'SCENE-2',title:'Second scene',duration:6});
    timeline=MangaFlowVideo.addAudioTrack(timeline,{audioAssetId:'pipeline-voice',kind:'narration',startTime:0,duration:7,assetDuration:7,volume:0.8});
    timeline=MangaFlowVideo.addCaption(timeline,{text:'नमस्ते दुनिया',language:'Hindi',startTime:0,endTime:4});
    videoTimeline=timeline;
    localStorage.setItem('manhwaFlowAI_v1',JSON.stringify({projects:[{title:'Pipeline QA',videoTimeline:timeline}],characters:[],locations:[],props:[]}));
    return {duration:MangaFlowVideo.duration(timeline),srt:MangaFlowVideo.toSRT(timeline),clips:timeline.clips.length,audio:timeline.audioTracks.length,caption:timeline.captions.length};
  });
  expect(result).toEqual({duration:10,srt:'1\n00:00:00,000 --> 00:00:04,000\nनमस्ते दुनिया',clips:2,audio:1,caption:1});
  await page.reload();
  const restored=await page.evaluate(async()=>{
    const state=JSON.parse(localStorage.getItem('manhwaFlowAI_v1'));
    const image=await MangaFlowStorage.getAsset('pipeline-art');
    const voice=await MangaFlowStorage.getAsset('pipeline-voice');
    return {title:state.projects[0].title,clips:state.projects[0].videoTimeline.clips.length,audio:state.projects[0].videoTimeline.audioTracks.length,image:await image.blob.text(),voice:await voice.blob.text()};
  });
  expect(restored).toEqual({title:'Pipeline QA',clips:2,audio:1,image:'artwork-bytes',voice:'audio-bytes'});
});

test('browser export refuses timelines longer than the one-hour render limit', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button',{name:/Video/}).click();
  await page.evaluate(()=>{
    videoTimeline=MangaFlowVideo.addClip(MangaFlowVideo.createTimeline(),{title:'Beyond limit',startTime:3600,duration:10});
    renderVideoStudio();
  });
  await page.getByRole('button',{name:'Export MP4 / WebM'}).click();
  await expect(page.locator('#videoStatus')).toHaveText('This browser renderer supports timelines up to 60 minutes. Split longer projects into separate parts.');
});

test('short browser video render produces a playable WebM when MP4 conversion is unavailable', async ({ page }, testInfo) => {
  test.setTimeout(120000);
  test.skip(testInfo.project.name!=='chromium','MediaRecorder canvas export is exercised in Chromium CI.');
  await page.addInitScript(()=>{window.FFmpegWASM={FFmpeg:class{on(){}async load(){}async writeFile(){}async exec(){}async readFile(){return new Uint8Array([1,2,3,4]);}},toBlobURL:async url=>url};});
  await page.goto('/');
  await page.getByRole('button',{name:/Video/}).click();
  await page.evaluate(()=>{
    const nativeIsTypeSupported=MediaRecorder.isTypeSupported.bind(MediaRecorder);
    MediaRecorder.isTypeSupported=type=>type.includes('video/mp4')?false:nativeIsTypeSupported(type);
  });
  await page.evaluate(()=>{
    videoTimeline=MangaFlowVideo.addClip(MangaFlowVideo.createTimeline(),{title:'QA clip',visual:'Short automated browser test',duration:1});
    renderVideoStudio();
  });
  const downloadPromise=page.waitForEvent('download',{timeout:20000});
  let download;
  try {
    await page.getByRole('button',{name:'Export MP4 / WebM'}).click();
    download=await downloadPromise;
  } catch(error) {
    const status=await page.locator('#videoStatus').textContent().catch(()=> 'status unavailable');
    throw new Error('Video export did not produce a download. UI status: '+status+'. Original error: '+error.message);
  }
  const file=fs.readFileSync(await download.path());
  expect(file.length).toBeGreaterThan(1000);
  expect(download.suggestedFilename()).toMatch(/\.webm$/);
  const playback=await page.evaluate(async base64=>{
    const binary=atob(base64),bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
    const video=document.createElement('video');
    video.muted=true;video.playsInline=true;
    const url=URL.createObjectURL(new Blob([bytes],{type:'video/webm'}));
    try{
      const metadata=new Promise((resolve,reject)=>{
        video.onloadedmetadata=()=>resolve({duration:video.duration,width:video.videoWidth,height:video.videoHeight});
        video.onerror=()=>reject(new Error('Browser could not decode exported WebM.'));
      });
      video.src=url;
      return await metadata;
    }finally{URL.revokeObjectURL(url);}
  },file.toString('base64'));
  expect(playback.duration).toBeGreaterThan(0);
  expect(playback.width).toBeGreaterThan(0);
  expect(playback.height).toBeGreaterThan(0);
});



test('video export can be cancelled and a later export still succeeds', async ({ page }, testInfo) => {
  test.setTimeout(120000);
  test.skip(testInfo.project.name!=='chromium','MediaRecorder cancellation is exercised in Chromium CI.');
  await page.goto('/');
  await page.getByRole('button',{name:/Video/}).click();
  await page.evaluate(()=>{
    const nativeIsTypeSupported=MediaRecorder.isTypeSupported.bind(MediaRecorder);
    MediaRecorder.isTypeSupported=type=>type.includes('video/mp4')?false:nativeIsTypeSupported(type);
    videoTimeline=MangaFlowVideo.addClip(MangaFlowVideo.createTimeline(),{title:'Cancelable clip',duration:10});
    renderVideoStudio();
  });
  await page.getByRole('button',{name:'Export MP4 / WebM'}).click();
  await expect(page.locator('#videoStatus')).toContainText('Rendering',{timeout:10000});
  await page.getByRole('button',{name:'Cancel export'}).click();
  await expect(page.locator('#videoStatus')).toHaveText('Video export cancelled.');
  await page.evaluate(()=>{
    videoTimeline=MangaFlowVideo.addClip(MangaFlowVideo.createTimeline(),{title:'Retry clip',duration:1});
    renderVideoStudio();
  });
  const downloadPromise=page.waitForEvent('download',{timeout:20000});
  await page.getByRole('button',{name:'Export MP4 / WebM'}).click();
  const download=await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.webm$/);
  expect(fs.readFileSync(await download.path()).length).toBeGreaterThan(1000);
});

test('browser video export accepts structurally valid MP4 converter output', async ({ page }, testInfo) => {
  test.setTimeout(120000);
  test.skip(testInfo.project.name!=='chromium','MediaRecorder canvas export is exercised in Chromium CI.');
  await page.addInitScript(()=>{
    const box=(type,payload)=>{const bytes=new Uint8Array(8+payload.length);new DataView(bytes.buffer).setUint32(0,bytes.length,false);for(let i=0;i<4;i++)bytes[4+i]=type.charCodeAt(i);bytes.set(payload,8);return bytes;};
    const parts=[box('ftyp',[0x69,0x73,0x6f,0x6d,0,0,0,0]),box('moov',[1,2,3,4]),box('mdat',[5,6,7,8])];
    const mp4=new Uint8Array(parts.reduce((sum,part)=>sum+part.length,0));
    let offset=0;for(const part of parts){mp4.set(part,offset);offset+=part.length;}
    window.FFmpegWASM={
      FFmpeg:class{on(){}async load(){}async writeFile(){}async exec(){}async readFile(){return mp4;}},
      toBlobURL:async url=>url
    };
  });
  await page.goto('/');
  await page.getByRole('button',{name:/Video/}).click();
  await page.evaluate(()=>{
    const nativeIsTypeSupported=MediaRecorder.isTypeSupported.bind(MediaRecorder);
    MediaRecorder.isTypeSupported=type=>type.includes('video/mp4')?false:nativeIsTypeSupported(type);
    videoTimeline=MangaFlowVideo.addClip(MangaFlowVideo.createTimeline(),{title:'MP4 QA clip',visual:'MP4 converter contract test',duration:1});
    renderVideoStudio();
  });
  const downloadPromise=page.waitForEvent('download',{timeout:20000});
  await page.getByRole('button',{name:'Export MP4 / WebM'}).click();
  const download=await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.mp4$/);
  await expect(page.locator('#videoStatus')).toContainText('Export complete: MP4');
  await expect(page.locator('#videoStatus')).toContainText('WebM was converted to MP4 locally');
  const file=fs.readFileSync(await download.path());
  expect(file.length).toBeGreaterThan(24);
});


test('real FFmpeg WebAssembly converts WebM to a playable MP4 (opt-in)', async ({ page }, testInfo) => {
  test.skip(process.env.MANGAFLOW_REAL_FFMPEG!=='1','Set MANGAFLOW_REAL_FFMPEG=1 to download and run the real FFmpeg WebAssembly converter.');
  test.skip(testInfo.project.name!=='chromium','Real FFmpeg conversion is exercised in Chromium only.');
  test.setTimeout(240000);
  await page.goto('/');
  await page.getByRole('button',{name:/Video/}).click();
  const canPlayH264=await page.evaluate(()=>{
    const video=document.createElement('video');
    return !!video.canPlayType('video/mp4; codecs="avc1.42E01E"');
  });
  test.skip(!canPlayH264,'This Chromium build does not advertise H.264 MP4 playback.');
  await page.evaluate(()=>{
    const nativeIsTypeSupported=MediaRecorder.isTypeSupported.bind(MediaRecorder);
    MediaRecorder.isTypeSupported=type=>type.includes('video/mp4')?false:nativeIsTypeSupported(type);
    videoTimeline=MangaFlowVideo.addClip(MangaFlowVideo.createTimeline(),{title:'Real FFmpeg integration',visual:'Actual WebM to H.264 MP4 conversion',duration:1});
    renderVideoStudio();
  });
  const downloadPromise=page.waitForEvent('download',{timeout:210000});
  await page.getByRole('button',{name:'Export MP4 / WebM'}).click();
  const download=await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.mp4$/);
  await expect(page.locator('#videoStatus')).toContainText('Export complete: MP4',{timeout:30000});
  const file=fs.readFileSync(await download.path());
  expect(file.length).toBeGreaterThan(1000);
  const playback=await page.evaluate(async base64=>{
    const binary=atob(base64),bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
    const video=document.createElement('video');
    video.muted=true;video.playsInline=true;
    const url=URL.createObjectURL(new Blob([bytes],{type:'video/mp4'}));
    try{
      const metadata=new Promise((resolve,reject)=>{
        video.onloadedmetadata=()=>resolve({duration:video.duration,width:video.videoWidth,height:video.videoHeight});
        video.onerror=()=>reject(new Error('Browser could not decode the real FFmpeg MP4 output.'));
      });
      video.src=url;
      return await metadata;
    }finally{URL.revokeObjectURL(url);}
  },file.toString('base64'));
  expect(playback.duration).toBeGreaterThan(0);
  expect(playback.width).toBeGreaterThan(0);
  expect(playback.height).toBeGreaterThan(0);
});


const testPng='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=';
async function configureImageProvider(page, endpoint='https://image.example/v1/images/generations') {
  await page.addInitScript(({endpoint})=>localStorage.setItem('manhwaFlowAI_settings_v1',JSON.stringify({
    mode:'online',onlineEndpoint:'',onlineModel:'',imageEndpoint:endpoint,imageModel:'mock-image-model',
    timeoutMs:5000
  })),{endpoint});
}
test('Image Prompt Studio generates a preview, downloads artwork and persists it in IndexedDB', async ({page}) => {
  let requestBody;
  await configureImageProvider(page);
  await page.route('https://image.example/**',async route=>{
    requestBody=route.request().postDataJSON();
    await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({data:[{b64_json:testPng}]})});
  });
  await page.goto('/');
  await page.locator('[data-page="prompts"]').click();
  await page.locator('#visualScene').fill('A lone hero overlooking a moonlit city.');
  await page.locator('#ratio').selectOption('3:2 landscape');
  await page.getByRole('button',{name:'Generate image prompt'}).click();
  await page.getByRole('button',{name:'Generate image',exact:true}).click();
  await expect(page.locator('#imagePreview')).toBeVisible();
  await expect(page.locator('#downloadPromptImageButton')).toBeEnabled();
  expect(requestBody.model).toBe('mock-image-model');
  expect(requestBody.prompt).toContain('moonlit city');
  expect(requestBody.size).toBe('1536x1024');
  const downloadPromise=page.waitForEvent('download');
  await page.locator('#downloadPromptImageButton').click();
  const download=await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^mangaflow-artwork-.*\.png$/);
  await page.locator('#projectName').count().catch(()=>{});
  await page.locator('#savePromptImageButton').click();
  await expect(page.locator('#imageStatus')).toContainText('Artwork saved to project');
  const saved=await page.evaluate(async()=>{
    const assets=await MangaFlowStorage.listAllAssets();
    const asset=assets.find(item=>item.metadata&&item.metadata.source==='Image Prompt Studio');
    return asset?{type:asset.type,size:asset.blob.size,projectId:asset.projectId}:null;
  });
  expect(saved).toMatchObject({type:'image/png',projectId:'default'});
  await page.reload();
  const restored=await page.evaluate(async()=>{
    const assets=await MangaFlowStorage.listAllAssets();
    return assets.some(item=>item.metadata&&item.metadata.source==='Image Prompt Studio');
  });
  expect(restored).toBe(true);
});
test('Image Prompt Studio keeps the previous preview when a later generation fails', async ({page}) => {
  await configureImageProvider(page);
  let count=0;
  await page.route('https://image.example/**',async route=>{
    count++;
    if(count===1) await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({data:[{b64_json:testPng}]})});
    else await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{message:'Mock provider unavailable'}})});
  });
  await page.goto('/');
  await page.locator('[data-page="prompts"]').click();
  await page.locator('#visualScene').fill('A hero in a forest.');
  await page.getByRole('button',{name:'Generate image prompt'}).click();
  await page.getByRole('button',{name:'Generate image',exact:true}).click();
  await expect(page.locator('#imagePreview')).toBeVisible();
  const previous=await page.locator('#imagePreview').getAttribute('src');
  await page.getByRole('button',{name:'Regenerate image'}).click();
  await expect(page.locator('#imageStatus')).toContainText('Mock provider unavailable');
  await expect(page.locator('#imagePreview')).toBeVisible();
  expect(await page.locator('#imagePreview').getAttribute('src')).toBe(previous);
});
test('Image Prompt Studio reports missing provider settings without crashing', async ({page}) => {
  await page.addInitScript(()=>localStorage.setItem('manhwaFlowAI_settings_v1',JSON.stringify({imageEndpoint:'',imageModel:''})));
  await page.goto('/');
  await page.locator('[data-page="prompts"]').click();
  await page.locator('#visualScene').fill('A quiet village at dawn.');
  await page.getByRole('button',{name:'Generate image prompt'}).click();
  await page.getByRole('button',{name:'Generate image',exact:true}).click();
  await expect(page.locator('#imageStatus')).toContainText('not configured');
  await expect(page.locator('#downloadPromptImageButton')).toBeDisabled();
});
test('Image Prompt Studio fits a 390px mobile viewport without horizontal overflow', async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto('/');
  await page.locator('[data-page="prompts"]').click();
  await expect(page.locator('#generatePromptImageButton')).toBeVisible();
  const dimensions=await page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,preview:document.querySelector('#imageGenerationCard').getBoundingClientRect().width}));
  expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.width+2);
  expect(dimensions.preview).toBeLessThanOrEqual(390);
});


test('portable ZIP import is idempotent and refuses conflicting asset IDs without overwriting', async ({ page, browserName }) => {
  test.skip(browserName==='webkit','IndexedDB Blob collision behavior is covered on Chromium, Chrome and Edge CI.');
  const dialogs=[];
  page.on('dialog',dialog=>{dialogs.push(dialog.message());dialog.accept();});
  await page.goto('/');
  const bundleBytes=await page.evaluate(async()=>{
    const state={projects:[{title:'Idempotent ZIP QA'}],characters:[],locations:[],props:[]};
    const zip=await MangaFlowBundle.createBundle(state,[
      {id:'idempotent-asset',projectId:'Idempotent ZIP QA',type:'image/png',name:'stable.png',createdAt:'2026-11-29T10:00:00.000Z',metadata:{prompt:'same artwork'},blob:new Blob(['same-image'],{type:'image/png'})}
    ]);
    return Array.from(new Uint8Array(await zip.arrayBuffer()));
  });
  const bundle=Buffer.from(bundleBytes);
  for(let attempt=0;attempt<2;attempt++){
    await page.locator('#bundleFile').setInputFiles({name:'idempotent.zip',mimeType:'application/zip',buffer:bundle});
    await expect.poll(async()=>page.evaluate(async()=>{
      const asset=await MangaFlowStorage.getAsset('idempotent-asset');
      return asset?await asset.blob.text():null;
    })).toBe('same-image');
  }
  const existing=await page.evaluate(async()=>{
    const asset=await MangaFlowStorage.getAsset('idempotent-asset');
    return {text:await asset.blob.text(),createdAt:asset.createdAt,metadata:asset.metadata};
  });
  expect(existing.text).toBe('same-image');
  expect(existing.metadata).toEqual({prompt:'same artwork'});

  const conflictBytes=await page.evaluate(async()=>{
    const zip=await MangaFlowBundle.createBundle({projects:[{title:'Should Not Import',comicPages:[{panels:[{id:'P1',imageAssetId:'idempotent-asset'}]}]}],characters:[],locations:[],props:[]},[
      {id:'idempotent-asset',projectId:'Idempotent ZIP QA',type:'image/png',name:'different.png',createdAt:'2026-11-29T10:00:00.000Z',metadata:{prompt:'different artwork'},blob:new Blob(['different-image'],{type:'image/png'})}
    ]);
    return Array.from(new Uint8Array(await zip.arrayBuffer()));
  });
  await page.locator('#bundleFile').setInputFiles({name:'conflicting.zip',mimeType:'application/zip',buffer:Buffer.from(conflictBytes)});
  await expect.poll(()=>dialogs.length).toBe(3);
  expect(dialogs[2]).toContain('already exists with different content');
  const after=await page.evaluate(async()=>{
    const asset=await MangaFlowStorage.getAsset('idempotent-asset');
    const state=JSON.parse(localStorage.getItem('manhwaFlowAI_v1'));
    return {text:await asset.blob.text(),title:state.projects[0].title};
  });
  expect(after.text).toBe('same-image');
  expect(after.title).toBe('Idempotent ZIP QA');
});
