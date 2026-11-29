const test=require('node:test');
const assert=require('node:assert/strict');
global.window=global;
require('./project-bundle.js');
const B=global.MangaFlowBundle;
function crc32(bytes){
 let crc=0xffffffff;
 for(const byte of bytes){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc&1)?(crc>>>1)^0xedb88320:crc>>>1;}
 return (crc^0xffffffff)>>>0;
}
function makeStoredZip(entries){
 const local=[],central=[];let offset=0;
 for(const entry of entries){
  const name=new TextEncoder().encode(entry.name),data=entry.bytes,crc=crc32(data);
  const header=new Uint8Array(30+name.length),hv=new DataView(header.buffer);
  hv.setUint32(0,0x04034b50,true);hv.setUint16(4,20,true);hv.setUint16(6,0,true);hv.setUint16(8,0,true);
  hv.setUint32(14,crc,true);hv.setUint32(18,data.length,true);hv.setUint32(22,data.length,true);
  hv.setUint16(26,name.length,true);hv.setUint16(28,0,true);header.set(name,30);local.push(header,data);
  const record=new Uint8Array(46+name.length),cv=new DataView(record.buffer);
  cv.setUint32(0,0x02014b50,true);cv.setUint16(4,20,true);cv.setUint16(6,20,true);
  cv.setUint16(8,0,true);cv.setUint16(10,0,true);cv.setUint32(16,crc,true);
  cv.setUint32(20,data.length,true);cv.setUint32(24,data.length,true);
  cv.setUint16(28,name.length,true);cv.setUint16(30,0,true);cv.setUint16(32,0,true);
  cv.setUint16(34,0,true);cv.setUint16(36,0,true);cv.setUint32(38,0,true);
  cv.setUint32(42,offset,true);record.set(name,46);central.push(record);offset+=header.length+data.length;
 }
 const centralSize=central.reduce((sum,item)=>sum+item.length,0),end=new Uint8Array(22),ev=new DataView(end.buffer);
 ev.setUint32(0,0x06054b50,true);ev.setUint16(8,entries.length,true);ev.setUint16(10,entries.length,true);
 ev.setUint32(12,centralSize,true);ev.setUint32(16,offset,true);ev.setUint16(20,0,true);
 return new Blob([...local,...central,end],{type:'application/zip'});
}
test('round-trips project metadata and binary media in a portable ZIP',async()=>{
 const state={projects:[{title:'Demo',comicPages:[{panels:[{imageAssetId:'image-1'}]}]}]};
 const assets=[{id:'image-1',projectId:'Demo',type:'image/png',name:'art.png',createdAt:'2026-11-29T10:00:00.000Z',metadata:{source:'Image Prompt Studio',prompt:'A moonlit city',aspectRatio:'2:3 portrait'},blob:new Blob(['binary-art'])},{id:'audio-1',type:'audio/mpeg',name:'voice.mp3',blob:new Blob(['binary-audio'])}];
 const zip=await B.createBundle(state,assets);
 assert.equal(zip.type,'application/zip');
 const result=await B.readBundle(zip);
 assert.equal(result.state.projects[0].title,'Demo');
 assert.equal(result.assets.length,2);
 assert.equal(await result.assets[0].blob.text(),'binary-art');
 assert.equal(result.assets[0].createdAt,'2026-11-29T10:00:00.000Z');
 assert.deepEqual(result.assets[0].metadata,{source:'Image Prompt Studio',prompt:'A moonlit city',aspectRatio:'2:3 portrait'});
 assert.equal(await result.assets[1].blob.text(),'binary-audio');
});
test('rejects invalid or corrupted portable bundles',async()=>{
 await assert.rejects(()=>B.readBundle(new Blob(['not zip'])),/not a MangaFlow/);
 const zip=await B.createBundle({projects:[]},[]);
 const bytes=new Uint8Array(await zip.arrayBuffer());bytes[60]^=1;
 await assert.rejects(()=>B.readBundle(new Blob([bytes])),/not a MangaFlow|integrity/);
});

test('rejects duplicate media IDs in the asset manifest',async()=>{
 const duplicate=await B.createBundle({projects:[]},[
  {id:'same-id',name:'one.bin',blob:new Blob(['one'])},
  {id:'same-id',name:'two.bin',blob:new Blob(['two'])}
 ]);
 await assert.rejects(()=>B.readBundle(duplicate),/duplicate media IDs/);
});

test('rejects duplicate ZIP entry names before reading the manifest assets',async()=>{
 const zip=await B.createBundle({projects:[]},[
  {id:'first',name:'first.bin',blob:new Blob(['one'])},
  {id:'second',name:'second.bin',blob:new Blob(['two'])}
 ]);
 const bytes=new Uint8Array(await zip.arrayBuffer()),view=new DataView(bytes.buffer);
 const entryEnd=offset=>offset+30+view.getUint16(offset+26,true)+view.getUint16(offset+28,true)+view.getUint32(offset+18,true);
 const firstAssetOffset=entryEnd(0);
 const secondAssetOffset=entryEnd(firstAssetOffset);
 const firstNameLength=view.getUint16(firstAssetOffset+26,true);
 const secondNameLength=view.getUint16(secondAssetOffset+26,true);
 assert.equal(firstNameLength,secondNameLength);
 const firstName=bytes.slice(firstAssetOffset+30,firstAssetOffset+30+firstNameLength);
 bytes.set(firstName,secondAssetOffset+30);
 await assert.rejects(()=>B.readBundle(new Blob([bytes])),/duplicate ZIP entry/);
});

test('recognizes identical existing media so repeated ZIP imports are safe',async()=>{
 const original={id:'same-id',projectId:'demo',type:'image/png',name:'art.png',metadata:{prompt:'moon'},blob:new Blob(['same-bytes'],{type:'image/png'})};
 const imported={...original,blob:new Blob(['same-bytes'],{type:'image/png'})};
 assert.equal(await B.assetsEqual(original,imported),true);
});
test('detects conflicting media content or metadata for an existing ID',async()=>{
 const original={id:'same-id',projectId:'demo',type:'image/png',name:'art.png',metadata:{prompt:'moon'},blob:new Blob(['original'],{type:'image/png'})};
 assert.equal(await B.assetsEqual(original,{...original,blob:new Blob(['different'],{type:'image/png'})}),false);
 assert.equal(await B.assetsEqual(original,{...original,metadata:{prompt:'sun'}}),false);
});

test('compares creation timestamps while treating metadata key order as equivalent',async()=>{
 const original={id:'same-id',projectId:'demo',type:'image/png',name:'art.png',createdAt:'2026-11-29T10:00:00.000Z',metadata:{prompt:'moon',details:{style:'manhwa',ratio:'2:3'}},blob:new Blob(['same-bytes'],{type:'image/png'})};
 const reordered={...original,metadata:{details:{ratio:'2:3',style:'manhwa'},prompt:'moon'},blob:new Blob(['same-bytes'],{type:'image/png'})};
 assert.equal(await B.assetsEqual(original,reordered),true);
 assert.equal(await B.assetsEqual(original,{...reordered,createdAt:'2026-11-29T11:00:00.000Z'}),false);
});

test('exports only assets belonging to included projects and shared default assets',async()=>{
 const state={projects:[{title:'Demo',comicPages:[]}]};
 const assets=[
  {id:'demo-art',projectId:'Demo',blob:new Blob(['demo'])},
  {id:'shared',projectId:'default',blob:new Blob(['shared'])},
  {id:'other-art',projectId:'Other',blob:new Blob(['other'])}
 ];
 const bundle=await B.createBundle(state,assets);
 const result=await B.readBundle(bundle);
 assert.deepEqual(result.assets.map(asset=>asset.id),['demo-art','shared']);
});
test('rejects project backups with missing comic, audio, or video media references',async()=>{
 const state={projects:[{title:'Demo',comicPages:[{panels:[{imageAssetId:'missing-image'}]}],audioQueue:[{audioAssetId:'missing-audio'}],videoTimeline:{clips:[{imageAssetId:'missing-clip'}],audioTracks:[{audioAssetId:'missing-track'}]}}]};
 await assert.rejects(()=>B.createBundle(state,[]),/references missing media assets/);
});
test('readBundle rejects a valid ZIP whose manifest references omitted media',async()=>{
 const valid=await B.createBundle({projects:[]},[]);
 const bytes=new Uint8Array(await valid.arrayBuffer()),entries=[];
 let offset=0;
 while(offset+4<=bytes.length){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(view.getUint32(offset,true)!==0x04034b50)break;
  const nameLength=view.getUint16(offset+26,true),extraLength=view.getUint16(offset+28,true);
  const size=view.getUint32(offset+18,true),nameStart=offset+30;
  const name=new TextDecoder().decode(bytes.slice(nameStart,nameStart+nameLength));
  const dataStart=nameStart+nameLength+extraLength;
  entries.push({name,bytes:bytes.slice(dataStart,dataStart+size)});
  offset=dataStart+size;
 }
 const manifestEntry=entries.find(entry=>entry.name==='mangaflow-bundle.json');
 assert.ok(manifestEntry,'fixture contains a bundle manifest');
 const manifest=JSON.parse(new TextDecoder().decode(manifestEntry.bytes));
 manifest.state={projects:[{title:'Demo',comicPages:[{panels:[{imageAssetId:'missing'}]}]}]};
 manifestEntry.bytes=new TextEncoder().encode(JSON.stringify(manifest));
 const malformed=makeStoredZip(entries);
 await assert.rejects(()=>B.readBundle(malformed),/references missing media assets: missing/);
});
test('keeps explicitly referenced media even when its legacy projectId differs',async()=>{
 const state={projects:[{title:'Bundle QA',comicPages:[{panels:[{imageAssetId:'legacy-art'}]}]}]};
 const assets=[
  {id:'legacy-art',projectId:'QA',blob:new Blob(['referenced'])},
  {id:'unrelated-art',projectId:'Other',blob:new Blob(['unrelated'])}
 ];
 const bundle=await B.createBundle(state,assets);
 const result=await B.readBundle(bundle);
 assert.deepEqual(result.assets.map(asset=>asset.id),['legacy-art']);
});
