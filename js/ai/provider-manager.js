/* MangaFlow AI provider manager — browser-safe, no secret keys stored here. */
(function (global) {
  'use strict';
  const DEFAULTS = {
    mode: 'hybrid',
    onlineEndpoint: '',
    onlineModel: '',
    imageEndpoint: '',
    imageModel: '',
    ttsEndpoint: '',
    ttsModel: '',
    ttsVoice: 'alloy',
    localEndpoint: 'http://localhost:11434/v1/chat/completions',
    localModel: 'qwen2.5:3b',
    timeoutMs: 45000
  };
  function cleanConfig(input) {
    const value = Object.assign({}, DEFAULTS, input || {});
    value.mode = ['online', 'local', 'hybrid'].includes(value.mode) ? value.mode : 'hybrid';
    value.onlineEndpoint = String(value.onlineEndpoint || '').trim();
    value.onlineModel = String(value.onlineModel || '').trim();
    value.imageEndpoint = String(value.imageEndpoint || '').trim();
    value.imageModel = String(value.imageModel || '').trim();
    value.ttsEndpoint = String(value.ttsEndpoint || '').trim();
    value.ttsModel = String(value.ttsModel || '').trim();
    value.ttsVoice = String(value.ttsVoice || 'alloy').trim().slice(0, 120);
    value.localEndpoint = String(value.localEndpoint || DEFAULTS.localEndpoint).trim();
    value.localModel = String(value.localModel || DEFAULTS.localModel).trim();
    value.timeoutMs = Math.min(120000, Math.max(5000, Number(value.timeoutMs) || DEFAULTS.timeoutMs));
    return value;
  }
  function endpointUrl(value) {
    if (!value) throw new Error('Provider endpoint is not configured.');
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Endpoint must use HTTP or HTTPS.');
    if (url.username || url.password) throw new Error('Do not put credentials inside the endpoint URL.');
    return url.href;
  }
  async function request(endpoint, model, prompt, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(endpointUrl(endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: model,
          messages: [
            { role: 'system', content: 'You are MangaFlow AI, an assistant for developing original, copyright-respecting manhwa stories. Follow the requested language and format.' },
            { role: 'user', content: prompt }
          ],
          temperature: 0.8
        }),
        signal: controller.signal
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail = payload.error && (payload.error.message || payload.error) || payload.message || ('HTTP ' + response.status);
        throw new Error(String(detail));
      }
      const content = payload.choices && payload.choices[0] && payload.choices[0].message && payload.choices[0].message.content;
      if (typeof content !== 'string' || !content.trim()) throw new Error('Provider returned an empty or unsupported response.');
      return content.trim();
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('Provider request timed out. Check the endpoint and try again.');
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  async function generate(prompt, settings, onStatus) {
    const config = cleanConfig(settings);
    const attempts = config.mode === 'hybrid'
      ? [{ name: 'Online proxy', endpoint: config.onlineEndpoint, model: config.onlineModel }, { name: 'Local AI', endpoint: config.localEndpoint, model: config.localModel }]
      : config.mode === 'online'
        ? [{ name: 'Online proxy', endpoint: config.onlineEndpoint, model: config.onlineModel }]
        : [{ name: 'Local AI', endpoint: config.localEndpoint, model: config.localModel }];
    const errors = [];
    for (const item of attempts) {
      if (!item.endpoint || !item.model) {
        errors.push(item.name + ': endpoint or model is not configured.');
        continue;
      }
      try {
        if (typeof onStatus === 'function') onStatus('Connecting to ' + item.name + '…');
        const result = await request(item.endpoint, item.model, prompt, config.timeoutMs);
        return { text: result, engine: item.name };
      } catch (error) {
        errors.push(item.name + ': ' + error.message);
        if (typeof onStatus === 'function') onStatus(item.name + ' failed; trying the next configured engine…');
      }
    }
    throw new Error(errors.join('\n') || 'No AI provider is configured.');
  }
  async function test(settings, providerName) {
    const config = cleanConfig(settings);
    const selected = providerName === 'online'
      ? { name: 'Online proxy', endpoint: config.onlineEndpoint, model: config.onlineModel }
      : { name: 'Local AI', endpoint: config.localEndpoint, model: config.localModel };
    if (!selected.endpoint || !selected.model) throw new Error(selected.name + ' endpoint and model are required.');
    const result = await request(selected.endpoint, selected.model, 'Reply with exactly: MangaFlow connection successful.', 15000);
    return { engine: selected.name, reply: result };
  }

  function detectImageType(bytes) {
    if (bytes.length >= 8 && bytes[0]===137 && bytes[1]===80 && bytes[2]===78 && bytes[3]===71 && bytes[4]===13 && bytes[5]===10 && bytes[6]===26 && bytes[7]===10) return 'image/png';
    if (bytes.length >= 3 && bytes[0]===255 && bytes[1]===216 && bytes[2]===255) return 'image/jpeg';
    if (bytes.length >= 6 && String.fromCharCode(...bytes.slice(0,6)).match(/^GIF8[79]a$/)) return 'image/gif';
    if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0,4))==='RIFF' && String.fromCharCode(...bytes.slice(8,12))==='WEBP') return 'image/webp';
    if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(4,12)).includes('avif')) return 'image/avif';
    return '';
  }
  async function validateImageBlob(blob) {
    if (!blob || typeof blob.size!=='number' || blob.size<=0) throw new Error('Image provider returned an empty image.');
    if (blob.size > 50*1024*1024) throw new Error('Generated image exceeds the 50 MB storage limit.');
    const declared=String(blob.type||'').split(';')[0].trim().toLowerCase();
    if (declared && !declared.startsWith('image/')) throw new Error('Image provider returned an unsupported content type.');
    const bytes=new Uint8Array(await blob.slice(0,32).arrayBuffer());
    const detected=detectImageType(bytes);
    if (!detected) throw new Error('Image response was invalid or used an unsupported image format.');
    return new Blob([blob],{type:detected});
  }
  async function generateImage(prompt, settings, onStatus, options) {
    const config = cleanConfig(settings);
    const text=String(prompt||'').trim();
    if (!text) throw new Error('Create an image prompt before generating artwork.');
    if (!config.imageEndpoint || !config.imageModel) throw new Error('Configure an image-generation proxy endpoint and model in AI Settings first.');
    const sizes = {
      '16:9 landscape':'1536x1024',
      '9:16 portrait':'1024x1536',
      '1:1 square':'1024x1024',
      '3:4 portrait':'1024x1365'
    };
    const ratio=options&&sizes[options.ratio]?options.ratio:'9:16 portrait';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(config.timeoutMs, 90000));
    try {
      if (typeof onStatus === 'function') onStatus('Connecting to image provider…');
      const response = await fetch(endpointUrl(config.imageEndpoint), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: config.imageModel, prompt: text, n: 1, size: sizes[ratio], response_format: 'b64_json' }),
        signal: controller.signal
      });
      let payload;
      try { payload=await response.json(); }
      catch (_) { throw new Error('Image provider returned invalid JSON.'); }
      if (!response.ok) {
        const detail = payload && payload.error && (payload.error.message || payload.error) || payload && payload.message || ('HTTP ' + response.status);
        throw new Error(String(detail).slice(0,500));
      }
      const item=payload&&Array.isArray(payload.data)&&payload.data[0];
      if (!item || typeof item!=='object') throw new Error('Image provider response did not contain image data.');
      let blob;
      if (typeof item.b64_json==='string' && item.b64_json.trim()) {
        try {
          const encoded=item.b64_json.trim();
          if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) throw new Error('invalid base64');
          const binary=atob(encoded);
          if (!binary.length) throw new Error('empty image');
          const bytes=new Uint8Array(binary.length);
          for(let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i);
          const mime=detectImageType(bytes);
          if (!mime) throw new Error('unsupported image data');
          blob=new Blob([bytes],{type:mime});
        } catch (_) { throw new Error('Image provider returned malformed or unsupported base64 image data.'); }
      } else if (typeof item.url==='string' && item.url.trim()) {
        let imageUrl;
        try { imageUrl=new URL(item.url); } catch (_) { throw new Error('Image provider returned an invalid image URL.'); }
        if (!['http:','https:'].includes(imageUrl.protocol) || imageUrl.username || imageUrl.password) throw new Error('Image provider returned an unsafe image URL.');
        if (typeof onStatus === 'function') onStatus('Receiving generated image…');
        const imageResponse=await fetch(imageUrl.href,{signal:controller.signal});
        if (!imageResponse.ok) throw new Error('Generated image could not be downloaded (HTTP '+imageResponse.status+').');
        const contentType=imageResponse.headers&&imageResponse.headers.get?imageResponse.headers.get('content-type')||'':'';
        if (contentType && !contentType.toLowerCase().startsWith('image/')) throw new Error('Image URL returned an unsupported content type.');
        blob=await imageResponse.blob();
        if (!blob.type && contentType) blob=new Blob([blob],{type:contentType.split(';')[0]});
      } else {
        throw new Error('Image provider response must include data[0].b64_json or data[0].url.');
      }
      if (typeof onStatus === 'function') onStatus('Validating generated artwork…');
      blob=await validateImageBlob(blob);
      return {blob,engine:'Image provider',size:sizes[ratio],ratio};
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('Image generation timed out. Check your connection and try again.');
      throw error;
    } finally { clearTimeout(timer); }
  }

  async function synthesizeSpeech(text, settings, voice, onStatus) {
    const config = cleanConfig(settings);
    if (!config.ttsEndpoint || !config.ttsModel) throw new Error('Configure a text-to-speech endpoint and model in AI Settings first.');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(config.timeoutMs, 90000));
    try {
      if (typeof onStatus === 'function') onStatus('Generating speech audio…');
      const response = await fetch(endpointUrl(config.ttsEndpoint), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: config.ttsModel, input: String(text || ''),
          voice: String(voice || config.ttsVoice || 'alloy'), response_format: 'mp3' }),
        signal: controller.signal
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        const detail = payload.error && (payload.error.message || payload.error) || payload.message || ('HTTP ' + response.status);
        throw new Error(String(detail));
      }
      const type = response.headers.get('content-type') || 'audio/mpeg';
      if (type.includes('application/json')) {
        const payload = await response.json();
        if (!payload.audio && !payload.b64_json) throw new Error('TTS JSON response must include audio or b64_json base64 data.');
        const binary = atob(payload.audio || payload.b64_json);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return { blob: new Blob([bytes], { type: payload.mime_type || 'audio/mpeg' }), engine: 'TTS provider' };
      }
      const blob = await response.blob();
      if (!blob.size) throw new Error('TTS provider returned an empty audio file.');
      return { blob, engine: 'TTS provider' };
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('Speech generation timed out.');
      throw error;
    } finally { clearTimeout(timer); }
  }
  global.MangaFlowAI = { defaults: DEFAULTS, cleanConfig, validateEndpoint: endpointUrl, generate, test, generateImage, synthesizeSpeech };
})(window);
