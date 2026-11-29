const test = require('node:test');
const assert = require('node:assert/strict');
global.window = global;
require('./video-studio.js');
const V = global.MangaFlowVideo;

test('normalizes timeline settings and clips with safe defaults', () => {
  const t = V.normalizeTimeline({width:9999,fps:120,clips:[{title:'Opening',duration:-3,motion:'warp',transition:'wipe'}]});
  assert.equal(t.width,1280); assert.equal(t.fps,30);
  assert.equal(t.clips[0].duration,0.5); assert.equal(t.clips[0].motion,'none'); assert.equal(t.clips[0].transition,'cut');
});
test('adds, updates, moves and removes clips without mutating input', () => {
  const initial = V.createTimeline();
  const one = V.addClip(initial,{title:'One',duration:4});
  const two = V.addClip(one,{title:'Two',duration:6});
  assert.equal(two.clips[1].startTime,4);
  const changed = V.updateClip(two,0,{duration:8,motion:'zoom-in'});
  assert.equal(changed.clips[0].duration,8); assert.equal(changed.clips[0].motion,'zoom-in');
  const moved = V.moveClip(changed,0,1);
  assert.equal(moved.clips[0].title,'Two');
  assert.equal(V.removeClip(moved,0).clips.length,1);
  assert.equal(initial.clips.length,0);
});
test('normalizes subtitle intervals and exports SRT and VTT timestamps', () => {
  let t = V.addCaption(V.createTimeline(),{text:'नमस्ते',language:'Hindi',startTime:1.25,endTime:4.5});
  assert.match(V.toSRT(t),/00:00:01,267 --> 00:00:04,500/);
  assert.match(V.toSRT(t),/नमस्ते/);
  assert.match(V.toVTT(t),/^WEBVTT/);
});
test('tracks audio assets, volumes and timeline duration', () => {
  let t = V.addClip(V.createTimeline(),{duration:5});
  t = V.addAudioTrack(t,{audioAssetId:'asset-1',startTime:2,duration:8,volume:1.7});
  assert.equal(t.audioTracks[0].volume,1);
  assert.equal(V.duration(t),10);
  const withAssetLength = V.addAudioTrack(V.createTimeline(),{startTime:3,assetDuration:12});
  assert.equal(V.duration(withAssetLength),15);
});
test('enforces clip, caption and audio collection limits', () => {
  const many = Array.from({length:V.LIMITS.clips+5},(_,i)=>({title:'Clip '+i}));
  assert.equal(V.normalizeTimeline({clips:many}).clips.length,V.LIMITS.clips);
});

test('snaps clip and subtitle timing to the selected frame rate', () => {
  let t=V.createTimeline({fps:24});
  t=V.addClip(t,{startTime:1.01,duration:2.02});
  assert.equal(t.clips[0].startTime,V.snapTime(1.01,24));
  assert.equal(t.clips[0].duration,V.snapTime(2.02,24));
  t=V.addCaption(t,{text:'Frame exact',startTime:1.01,endTime:2.02});
  assert.equal(t.captions[0].startTime,V.snapTime(1.01,24));
});
test('supports audio source trimming, fades and master volume', () => {
  const t=V.normalizeTimeline({masterVolume:0.7,audioTracks:[{audioAssetId:'voice',assetDuration:20,trimStart:3,trimEnd:15,fadeIn:1.5,fadeOut:2,volume:0.8}]});
  assert.equal(t.masterVolume,0.7);
  assert.equal(V.audioTrackDuration(t.audioTracks[0]),12);
  assert.equal(t.audioTracks[0].fadeIn,1.5);
  assert.equal(V.duration(t),12);
});
test('supports hour-long timelines without the former ten-minute render cap', () => {
  assert.equal(V.LIMITS.renderSeconds,3600);
  const t=V.addClip(V.createTimeline(),{duration:120});
  assert.equal(V.duration(t),120);
});

test('reports timeline duration beyond the one-hour browser render limit', () => {
  const t = V.addClip(V.createTimeline(), {startTime: 3600, duration: 10});
  assert.equal(V.duration(t), 3610);
  assert.equal(V.duration(t) > V.LIMITS.renderSeconds, true);
});

test('validates MP4 container structure instead of trusting a filename or MIME type', () => {
  const box=(type,payload=[])=>{
    const bytes=new Uint8Array(8+payload.length),view=new DataView(bytes.buffer);
    view.setUint32(0,bytes.length,false);
    bytes.set(Buffer.from(type),4);
    bytes.set(payload,8);
    return bytes;
  };
  const join=parts=>{const result=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let offset=0;for(const part of parts){result.set(part,offset);offset+=part.length;}return result;};
  const valid=join([box('ftyp',[0x69,0x73,0x6f,0x6d,0,0,0,0]),box('moov',[1,2,3,4]),box('mdat',[5,6,7,8])]);
  assert.equal(V.isValidMp4(valid),true);
  assert.equal(V.isValidMp4(new TextEncoder().encode('not an mp4')),false);
  assert.equal(V.isValidMp4(join([box('ftyp',[1]),box('mdat',[2])])),false);
  const corrupt=valid.slice();new DataView(corrupt.buffer).setUint32(0,0xffffffff,false);
  assert.equal(V.isValidMp4(corrupt),false);
});
