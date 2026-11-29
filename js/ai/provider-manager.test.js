const test = require('node:test');
const assert = require('node:assert/strict');
global.window = global;
require('./provider-manager.js');
const AI = global.MangaFlowAI;

test('cleans provider settings and clamps request timeouts', () => {
  const config=AI.cleanConfig({mode:'invalid',timeoutMs:999999,ttsVoice:'  voice  '});
  assert.equal(config.mode,'hybrid');
  assert.equal(config.timeoutMs,120000);
  assert.equal(config.ttsVoice,'voice');
});
test('accepts HTTP(S) endpoints but rejects unsafe protocols and embedded credentials', () => {
  assert.match(AI.validateEndpoint('https://example.com/v1/chat/completions'),/^https:/);
  assert.match(AI.validateEndpoint('http://localhost:11434/v1/chat/completions'),/^http:/);
  assert.throws(()=>AI.validateEndpoint('javascript:alert(1)'),/HTTP or HTTPS/);
  assert.throws(()=>AI.validateEndpoint('https://user:secret@example.com/v1'),/credentials/);
  assert.throws(()=>AI.validateEndpoint(''),/not configured/);
});
test('hybrid mode falls back from unavailable online provider to local AI', async () => {
  const originalFetch=global.fetch;
  global.fetch=async url=>{
    if(String(url).includes('online.example')) return {ok:false,status:503,json:async()=>({error:{message:'offline'}})};
    return {ok:true,status:200,json:async()=>({choices:[{message:{content:'नमस्ते'}}]})};
  };
  try {
    const result=await AI.generate('test',{mode:'hybrid',onlineEndpoint:'https://online.example/chat',onlineModel:'online',localEndpoint:'http://localhost:11434/chat',localModel:'local',timeoutMs:5000});
    assert.equal(result.engine,'Local AI');
    assert.equal(result.text,'नमस्ते');
  } finally { global.fetch=originalFetch; }
});
test('online mode does not silently switch to local mode', async () => {
  const originalFetch=global.fetch;
  global.fetch=async()=>({ok:false,status:500,json:async()=>({message:'offline'})});
  try {
    await assert.rejects(()=>AI.generate('test',{mode:'online',onlineEndpoint:'https://online.example/chat',onlineModel:'online',localEndpoint:'http://localhost:11434/chat',localModel:'local'}),/Online proxy: offline/);
  } finally { global.fetch=originalFetch; }
});


const pngBase64='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=';
function imageResponse(data, status=200) {
  return {ok:status>=200&&status<300,status,json:async()=>data};
}
test('image generation rejects missing endpoint and model', async () => {
  await assert.rejects(()=>AI.generateImage('prompt',{imageModel:'image-model'}),/endpoint/);
  await assert.rejects(()=>AI.generateImage('prompt',{imageEndpoint:'https://image.example/generate'}),/model/);
});
test('image generation sends configured model, prompt and aspect-ratio dimensions', async () => {
  const originalFetch=global.fetch;let sent;
  global.fetch=async(_url,options)=>{sent=JSON.parse(options.body);return imageResponse({data:[{b64_json:pngBase64}]});};
  try {
    const result=await AI.generateImage('cinematic mountain scene',{imageEndpoint:'https://image.example/generate',imageModel:'manga-image-v2',timeoutMs:5000},null,{ratio:'16:9 landscape'});
    assert.equal(sent.model,'manga-image-v2');
    assert.equal(sent.prompt,'cinematic mountain scene');
    assert.equal(sent.size,'1536x1024');
    assert.equal(result.size,'1536x1024');
    assert.equal(result.blob.type,'image/png');
  } finally {global.fetch=originalFetch;}
});
test('image generation maps all supported aspect ratios', async () => {
  const originalFetch=global.fetch;const sizes=[];
  global.fetch=async(_url,options)=>{sizes.push(JSON.parse(options.body).size);return imageResponse({data:[{b64_json:pngBase64}]});};
  try {
    for(const [ratio,size] of [['16:9 landscape','1536x1024'],['9:16 portrait','1024x1536'],['1:1 square','1024x1024'],['3:4 portrait','1024x1365']]) {
      const result=await AI.generateImage('prompt',{imageEndpoint:'https://image.example/generate',imageModel:'image-model'},null,{ratio});
      assert.equal(result.size,size);
    }
    assert.deepEqual(sizes,['1536x1024','1024x1536','1024x1024','1024x1365']);
  } finally {global.fetch=originalFetch;}
});
test('image generation rejects empty prompts before making a request', async () => {
  await assert.rejects(()=>AI.generateImage('  ',{imageEndpoint:'https://image.example/generate',imageModel:'image-model'}),/prompt/);
});
test('image generation decodes valid base64 image data and rejects malformed data', async () => {
  const originalFetch=global.fetch;
  try {
    global.fetch=async()=>imageResponse({data:[{b64_json:pngBase64}]});
    const result=await AI.generateImage('prompt',{imageEndpoint:'https://image.example/generate',imageModel:'image-model'});
    assert.ok(result.blob.size>0);
    assert.equal(result.blob.type,'image/png');
    global.fetch=async()=>imageResponse({data:[{b64_json:'%%%not-base64%%%'}]});
    await assert.rejects(()=>AI.generateImage('prompt',{imageEndpoint:'https://image.example/generate',imageModel:'image-model'}),/malformed/);
  } finally {global.fetch=originalFetch;}
});
test('image generation accepts a valid URL image response and validates its content type', async () => {
  const originalFetch=global.fetch;let calls=0;
  global.fetch=async()=>{calls++;return calls===1?imageResponse({data:[{url:'https://cdn.example/art.png'}]}):{ok:true,status:200,headers:{get:()=> 'image/png'},blob:async()=>new Blob([Uint8Array.from([137,80,78,71,13,10,26,10])],{type:'image/png'})};};
  try {
    const result=await AI.generateImage('prompt',{imageEndpoint:'https://image.example/generate',imageModel:'image-model'});
    assert.equal(calls,2);assert.equal(result.blob.type,'image/png');
  } finally {global.fetch=originalFetch;}
});
test('image generation rejects non-image URL downloads and failed image URLs', async () => {
  const originalFetch=global.fetch;
  try {
    let nonImageCalls=0;
    global.fetch=async()=>{nonImageCalls++;return nonImageCalls===1?imageResponse({data:[{url:'https://cdn.example/not-image'}]}):{ok:true,status:200,headers:{get:()=> 'text/html'},blob:async()=>new Blob(['not an image'],{type:'text/html'})};};
    await assert.rejects(()=>AI.generateImage('prompt',{imageEndpoint:'https://image.example/generate',imageModel:'image-model'}),/unsupported content type/);
    let calls=0;
    global.fetch=async()=>{calls++;return calls===1?imageResponse({data:[{url:'https://cdn.example/art.png'}]}):{ok:false,status:502,headers:{get:()=> 'image/png'}};};
    await assert.rejects(()=>AI.generateImage('prompt',{imageEndpoint:'https://image.example/generate',imageModel:'image-model'}),/could not be downloaded/);
  } finally {global.fetch=originalFetch;}
});
test('image generation reports HTTP, malformed JSON and missing-image failures', async () => {
  const originalFetch=global.fetch;
  try {
    global.fetch=async()=>imageResponse({error:{message:'provider unavailable'}},503);
    await assert.rejects(()=>AI.generateImage('prompt',{imageEndpoint:'https://image.example/generate',imageModel:'image-model'}),/provider unavailable/);
    global.fetch=async()=>({ok:true,status:200,json:async()=>{throw new Error('bad json');}});
    await assert.rejects(()=>AI.generateImage('prompt',{imageEndpoint:'https://image.example/generate',imageModel:'image-model'}),/invalid JSON/);
    global.fetch=async()=>imageResponse({data:[]});
    await assert.rejects(()=>AI.generateImage('prompt',{imageEndpoint:'https://image.example/generate',imageModel:'image-model'}),/did not contain image data/);
  } finally {global.fetch=originalFetch;}
});
test('image generation validates unsafe endpoints and image URLs', async () => {
  const originalFetch=global.fetch;
  try {
    await assert.rejects(()=>AI.generateImage('prompt',{imageEndpoint:'javascript:alert(1)',imageModel:'image-model'}),/HTTP or HTTPS/);
    global.fetch=async()=>imageResponse({data:[{url:'javascript:alert(1)'}]});
    await assert.rejects(()=>AI.generateImage('prompt',{imageEndpoint:'https://image.example/generate',imageModel:'image-model'}),/invalid image URL|unsafe image URL/);
  } finally {global.fetch=originalFetch;}
});
