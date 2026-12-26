'use strict';

const fs = require('fs');
const vm = require('vm');
const path = require('path');
const assert = require('assert');

const PKG_DIR = path.resolve(__dirname, '..', 'pkg');
const MANIFEST_PATH = path.join(PKG_DIR, 'manifest.json');
const MAIN_PATH = path.join(PKG_DIR, 'main.js');
const ICON_PATH = path.join(PKG_DIR, 'icon.png');

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
const scriptSrc = fs.readFileSync(MAIN_PATH, 'utf8');

let passed = 0;
function ok(name) {
  passed++;
  console.log(`  PASS: ${name}`);
}

function pngDims(buf) {
  assert.strictEqual(buf.slice(0, 8).toString('hex'), '89504e470d0a1a0a', 'Invalid PNG signature');
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), size: buf.length };
}

function createSandbox(opts = {}) {
  const storage = opts.storage || new Map();
  const hooks = {};
  const listeners = {};
  const logs = [];
  const stats = { requests: 0, httpAllCalls: 0, races: 0, lastRaceArgs: null };

  const httpHandler = opts.httpHandler || (async () => ({ status: 404, headers: {}, body: '' }));
  const httpSync = opts.httpSync || (() => ({ status: 404, headers: {}, body: '' }));

  const myspoti = {
    features: opts.features || ['sources.race'],
    log: (m) => logs.push(String(m)),
    query: (p) => Object.keys(p).filter(k => p[k] !== null && p[k] !== undefined).map(k => `${encodeURIComponent(k)}=${encodeURIComponent(String(p[k]))}`).join('&'),
    storage: {
      get: (k) => storage.get(k),
      set: (k, v) => storage.set(k, v),
      remove: (k) => storage.delete(k)
    },
    http: {
      request: (req) => {
        stats.requests++;
        return httpSync(req, stats);
      },
      all: (reqs) => {
        stats.httpAllCalls++;
        if (opts.httpAllThrows) throw new Error('Simulated http.all transport error');
        return reqs.map(r => {
          stats.requests++;
          try {
            return httpSync(r, stats);
          } catch (e) {
            return { status: 0, headers: {}, body: '', error: String(e.message || e) };
          }
        });
      }
    },
    sources: {
      race: (hookName, query, lanes) => {
        stats.races++;
        stats.lastRaceArgs = { hookName, query: Object.assign({}, query), lanes: lanes.slice() };
        // Ensure NO undocumented custom fields like _budgetMs are passed
        assert.strictEqual('_budgetMs' in query, false, 'Undocumented _budgetMs must not be passed to sources.race');
        for (const lane of lanes) {
          const laneQuery = Object.assign({}, query, { source: lane });
          const res = hooks[hookName](laneQuery);
          if (res && (!Array.isArray(res) || res.length)) return res;
        }
        return null;
      }
    },
    provide: (name, fn) => { hooks[name] = fn; },
    on: (name, fn) => { listeners[name] = fn; }
  };

  const sandbox = {
    myspoti,
    Date, Math, JSON, Object, Array, String, Number, RegExp, Error,
    encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN, isFinite,
    console
  };
  vm.createContext(sandbox);
  vm.runInContext(scriptSrc, sandbox, { filename: 'main.js' });
  return { hooks, listeners, logs, stats, storage, httpHandler };
}

function ytSearchBody(items) {
  return JSON.stringify({
    contents: {
      twoColumnSearchResultsRenderer: {
        primaryContents: {
          sectionListRenderer: {
            contents: items.map(it => ({
              itemSectionRenderer: {
                contents: [{
                  videoRenderer: {
                    videoId: it.id,
                    title: { runs: [{ text: it.title }] },
                    ownerText: { runs: [{ text: it.owner }] },
                    lengthText: { simpleText: it.dur },
                    ownerBadges: it.verified ? [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_VERIFIED_ARTIST' } }] : []
                  }
                }]
              }
            }))
          }
        }
      }
    }
  });
}

function ytPlayerBody(videoId, lenSec, status = 'OK', fmt = 'mp4') {
  if (status !== 'OK') {
    return JSON.stringify({ playabilityStatus: { status }, videoDetails: { videoId, lengthSeconds: String(lenSec) } });
  }
  const url = `https://rr1---sn-test.googlevideo.com/videoplayback?id=${videoId}&expire=${Math.floor(Date.now() / 1000) + 21600}`;
  return JSON.stringify({
    playabilityStatus: { status: 'OK' },
    videoDetails: { videoId, lengthSeconds: String(lenSec), isLiveContent: false },
    streamingData: {
      adaptiveFormats: [{
        url,
        mimeType: fmt === 'mp4' ? 'audio/mp4; codecs="mp4a.40.2"' : 'audio/webm; codecs="opus"',
        bitrate: fmt === 'mp4' ? 131072 : 138000,
        contentLength: String(lenSec * 16000)
      }]
    }
  });
}

function fakeAudioResp(fmt = 'mp4', totalBytes = 4200000) {
  if (fmt === 'mp4') {
    return {
      status: 206,
      headers: { 'content-type': 'audio/mp4', 'content-range': `bytes 0-63/${totalBytes}` },
      body: '\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00M4A isom'
    };
  }
  return {
    status: 206,
    headers: { 'content-type': 'audio/webm', 'content-range': `bytes 0-63/${totalBytes}` },
    body: '\x1aE\xdf\xa3'
  };
}

async function main() {
  console.log('=== UltraStream Instant v4.1.0 Verification Suite ===\n');

  // 1. Manifest & static checks
  console.log('1. Manifest, icon, and static syntax checks');
  assert.strictEqual(manifest.id, 'io.ultrastream.instant');
  assert.strictEqual(manifest.version, '4.1.1');
  assert.strictEqual(manifest.versionCode, 411);
  assert.strictEqual(manifest.apiVersion, 1);
  assert.strictEqual(manifest.category, 'tools');
  assert.strictEqual(manifest.settings, undefined, 'v4.0.0 must have NO settings');
  assert.ok(Array.isArray(manifest.tags) && manifest.tags.length <= 8);
  const actionNames = manifest.actions.map(a => a.name);
  assert.ok(!actionNames.includes('settings.page'), 'v4.0.0 must have NO settings.page action');
  for (const req of ['audio.source', 'download.source', 'playback.events', 'storage', 'network']) {
    assert.ok(actionNames.includes(req), `Missing action: ${req}`);
  }
  for (const a of manifest.actions) {
    assert.ok(a.why && a.why.length >= 1 && a.why.length <= 80, `Bad why length for ${a.name}`);
  }
  const netAction = manifest.actions.find(a => a.name === 'network');
  assert.deepStrictEqual(netAction.hosts, [
    'www.youtube.com',
    'youtubei.googleapis.com',
    '*.googlevideo.com',
    'www.jiosaavn.com',
    '*.saavncdn.com'
  ]);
  for (const h of netAction.hosts) {
    assert.ok(!h.includes('://') && !h.includes('/') && !h.includes(':') && h !== 'localhost', `Invalid host: ${h}`);
  }
  const icon = pngDims(fs.readFileSync(ICON_PATH));
  assert.ok(icon.w === icon.h && icon.w <= 256 && icon.size <= 256 * 1024, 'Bad icon dims/size');
  // Disallow browser/Node globals & dead mirror strings in code
  for (const forbidden of [/\bfetch\s*\(/, /\brequire\s*\(/, /Promise\.any/, /AbortController/, /_budgetMs/, /monochrome\.st/, /gdstudio\.xyz/, /kouzu\.in/]) {
    assert.ok(!forbidden.test(scriptSrc), `Forbidden pattern found in main.js: ${forbidden}`);
  }
  // Check ES5-clean parse inside vm
  new vm.Script(scriptSrc, { filename: 'main.js' });
  ok('Manifest (5 exact hosts, zero settings, no settings.page), icon PNG, and clean script syntax');

  // 2. Pipe-title & label-channel matching (Kesariya) + strict edition rejections
  console.log('\n2. Pipe-title / label-channel matching & edition rejection');
  {
    const playedIds = [];
    const sb = createSandbox({
      httpSync: (req) => {
        if (req.url.includes('visitor_id')) return { status: 200, headers: {}, body: JSON.stringify({ responseContext: { visitorData: 'Cgt0ZXN0dmlzaXRvcmRhdGExMjM0NTY=' } }) };
        if (req.url.includes('www.youtube.com/youtubei/v1/search')) {
          return {
            status: 200, headers: {},
            body: ytSearchBody([
              { id: 'badSlowed11', title: 'Kesariya (Slowed + Reverb) | Brahmāstra | Pritam | Arijit Singh', owner: 'LoFi Vibes', dur: '4:30', verified: false },
              { id: 'badCover111', title: 'Kesariya Cover | Arijit Singh | Pritam', owner: 'Singer', dur: '4:28', verified: false },
              { id: 'badLive1111', title: 'Kesariya Live at Festival | Pritam | Arijit Singh', owner: 'Stage', dur: '4:29', verified: false },
              { id: 'g6fnFALEseI', title: 'Kesariya - Official Lyric|Brahmāstra|Ranbir, Alia |Pritam|Arijit Singh', owner: 'SonyMusicIndiaVEVO', dur: '4:28', verified: false },
              { id: 'badResur111', title: 'Kesariya Resurrection | Pritam | Arijit Singh', owner: 'Fan', dur: '4:28', verified: false }
            ])
          };
        }
        if (req.url.includes('youtubei.googleapis.com/youtubei/v1/player')) {
          const b = JSON.parse(req.body);
          playedIds.push(b.videoId);
          return { status: 200, headers: {}, body: ytPlayerBody(b.videoId, 268, 'OK', 'mp4') };
        }
        if (req.url.includes('googlevideo.com')) return fakeAudioResp('mp4', 4300000);
        return { status: 404, headers: {}, body: '' };
      }
    });
    const res = sb.hooks['audio-source']({
      id: 'k1', uri: 'spotify:track:k1', title: 'Kesariya', artist: 'Pritam', artists: ['Pritam', 'Arijit Singh'], durationMs: 268000, source: 'youtube'
    });
    assert.ok(res && res.url.includes('g6fnFALEseI'), `Expected g6fnFALEseI, got ${JSON.stringify(res)}`);
    assert.deepStrictEqual(Array.from(new Set(playedIds)), ['g6fnFALEseI'], 'Should reject slowed/cover/live/resurrection and pick only g6fnFALEseI');
    ok('Matched "Kesariya - Official Lyric|Brahmāstra|Ranbir, Alia |Pritam|Arijit Singh" on SonyMusicIndiaVEVO and rejected bad editions');
  }

  // 2b. Artist-first pipe title ("Arijit Singh | Kesariya - Full Audio | ...")
  {
    const sb = createSandbox({
      httpSync: (req) => {
        if (req.url.includes('visitor_id')) return { status: 200, headers: {}, body: JSON.stringify({ responseContext: { visitorData: 'Cgt0ZXN0dmlzaXRvcmRhdGExMjM0NTY=' } }) };
        if (req.url.includes('www.youtube.com/youtubei/v1/search')) {
          return {
            status: 200, headers: {},
            body: ytSearchBody([
              { id: '6RdS6wLu7RY', title: 'Arijit Singh | Kesariya - Full Audio | Brahmāstra | Pritam', owner: 'Sony Music India', dur: '4:31', verified: false }
            ])
          };
        }
        if (req.url.includes('youtubei.googleapis.com/youtubei/v1/player')) {
          return { status: 200, headers: {}, body: ytPlayerBody('6RdS6wLu7RY', 271, 'OK', 'mp4') };
        }
        if (req.url.includes('googlevideo.com')) return fakeAudioResp('mp4', 4350000);
        return { status: 404, headers: {}, body: '' };
      }
    });
    const res = sb.hooks['audio-source']({
      id: 'k2', uri: 'spotify:track:k2', title: 'Kesariya', artist: 'Pritam', artists: ['Pritam', 'Arijit Singh'], durationMs: 268000, source: 'youtube'
    });
    assert.ok(res && res.url.includes('6RdS6wLu7RY'), `Expected 6RdS6wLu7RY, got ${JSON.stringify(res)}`);
    ok('Matched "Arijit Singh | Kesariya - Full Audio | ..." via altTitles');
  }

  // 3. Top-3 YouTube candidate failover (UNPLAYABLE MV -> playable sibling)
  console.log('\n3. Top-3 candidate failover, race cleanliness, and starvation checks');
  {
    const sb = createSandbox({
      httpSync: (req) => {
        if (req.url.includes('visitor_id')) return { status: 200, headers: {}, body: JSON.stringify({ responseContext: { visitorData: 'Cgt0ZXN0dmlzaXRvcmRhdGExMjM0NTY=' } }) };
        if (req.url.includes('www.youtube.com/youtubei/v1/search')) {
          return {
            status: 200, headers: {},
            body: ytSearchBody([
              { id: 'mvLocked111', title: 'Walking On A Dream (Official Music Video)', owner: 'Empire Of The Sun', dur: '3:18', verified: true },
              { id: 'p6BwCnWlR0A', title: 'Empire Of The Sun - Walking On A Dream (Official Audio)', owner: 'Empire Of The Sun - Topic', dur: '3:18', verified: true }
            ])
          };
        }
        if (req.url.includes('youtubei.googleapis.com/youtubei/v1/player')) {
          const b = JSON.parse(req.body);
          if (b.videoId === 'mvLocked111') return { status: 200, headers: {}, body: ytPlayerBody(b.videoId, 198, 'UNPLAYABLE') };
          return { status: 200, headers: {}, body: ytPlayerBody(b.videoId, 198, 'OK', 'mp4') };
        }
        if (req.url.includes('googlevideo.com')) return fakeAudioResp('mp4', 3200000);
        return { status: 404, headers: {}, body: '' };
      }
    });
    const res = sb.hooks['audio-source']({
      id: 'w1', uri: 'spotify:track:w1', title: 'Walking On A Dream', artist: 'Empire Of The Sun', durationMs: 198000, source: 'youtube'
    });
    assert.ok(res && res.url.includes('p6BwCnWlR0A'));
    ok('UNPLAYABLE official MV fell over cleanly to playable sibling');
  }

  // 4. 20 consecutive track skips (zero starvation) + no _budgetMs + manual retry after miss
  {
    const sb = createSandbox({
      httpSync: (req) => {
        if (req.url.includes('visitor_id')) return { status: 200, headers: {}, body: JSON.stringify({ responseContext: { visitorData: 'Cgt0ZXN0dmlzaXRvcmRhdGExMjM0NTY=' } }) };
        if (req.url.includes('www.youtube.com/youtubei/v1/search')) {
          const b = JSON.parse(req.body);
          const m = /track (\d+)/i.exec(b.query);
          const n = m ? m[1] : '0';
          const vid = ('vid' + n.padStart(8, '0')).slice(0, 11);
          return { status: 200, headers: {}, body: ytSearchBody([{ id: vid, title: `Track ${n}`, owner: 'Artist', dur: '3:00', verified: true }]) };
        }
        if (req.url.includes('youtubei.googleapis.com/youtubei/v1/player')) {
          const b = JSON.parse(req.body);
          return { status: 200, headers: {}, body: ytPlayerBody(b.videoId, 180, 'OK', 'mp4') };
        }
        if (req.url.includes('googlevideo.com')) return fakeAudioResp('mp4', 2900000);
        return { status: 404, headers: {}, body: '' };
      }
    });
    for (let i = 1; i <= 20; i++) {
      const res = sb.hooks['audio-source']({ id: `t${i}`, uri: `spotify:track:t${i}`, title: `Track ${i}`, artist: 'Artist', durationMs: 180000 });
      assert.ok(res && res.url, `Starved on track ${i}`);
      assert.deepStrictEqual(Array.from(sb.stats.lastRaceArgs.lanes), ['youtube', 'jiosaavn']);
    }
    // Manual retry after miss must NOT be blocked by miss cache
    const miss = sb.hooks['audio-source']({ id: 'missing1', uri: 'spotify:track:missing1', title: 'Missing Song', artist: 'Nobody', durationMs: 180000 });
    assert.strictEqual(miss, null);
    const reqsBefore = sb.stats.requests;
    const retry = sb.hooks['audio-source']({ id: 'missing1', uri: 'spotify:track:missing1', title: 'Missing Song', artist: 'Nobody', durationMs: 180000 });
    assert.strictEqual(retry, null);
    assert.ok(sb.stats.requests > reqsBefore, 'Manual retry after miss must make fresh HTTP requests');
    ok('20 consecutive skips resolved with 2-lane race, zero starvation, and unpoisoned manual retry');
  }

  // 5. healthyLanes() clears circuits in BOTH audio-source and download-source
  console.log('\n4. AUDIT-v3.3 fixes: healthyLanes, httpBatch non-duplication, memPrefetchMiss cap');
  {
    const storage = new Map();
    const future = Date.now() + 60000;
    storage.set('us40_cb_youtube', future);
    storage.set('us40_cb_jiosaavn', future);
    const sb = createSandbox({
      storage,
      httpSync: (req) => {
        if (req.url.includes('visitor_id')) return { status: 200, headers: {}, body: JSON.stringify({ responseContext: { visitorData: 'Cgt0ZXN0dmlzaXRvcmRhdGExMjM0NTY=' } }) };
        if (req.url.includes('www.youtube.com/youtubei/v1/search')) {
          return { status: 200, headers: {}, body: ytSearchBody([{ id: 'resetOk1111', title: 'Reset Song', owner: 'Artist', dur: '3:00', verified: true }]) };
        }
        if (req.url.includes('youtubei.googleapis.com/youtubei/v1/player')) {
          return { status: 200, headers: {}, body: ytPlayerBody('resetOk1111', 180, 'OK', 'mp4') };
        }
        if (req.url.includes('googlevideo.com')) return fakeAudioResp('mp4', 2900000);
        return { status: 404, headers: {}, body: '' };
      }
    });
    const res = sb.hooks['audio-source']({ id: 'rs1', uri: 'spotify:track:rs1', title: 'Reset Song', artist: 'Artist', durationMs: 180000 });
    assert.ok(res && res.url.includes('resetOk1111'), 'audio-source must clear circuits when all lanes cooled down');

    // Now test download-source safety net clearing circuits too!
    storage.set('us40_cb_youtube', Date.now() + 60000);
    storage.set('us40_cb_jiosaavn', Date.now() + 60000);
    const dl = sb.hooks['download-source']({ id: 'rs2', uri: 'spotify:track:rs2', title: 'Reset Song', artist: 'Artist', durationMs: 180000, quality: 'hi-res' });
    assert.ok(Array.isArray(dl) && dl.length === 1 && dl[0].format === 'm4a', 'download-source must clear circuits and return m4a');
    assert.strictEqual(storage.get('us40_cb_youtube'), undefined);
    assert.strictEqual(storage.get('us40_cb_jiosaavn'), undefined);
    ok('Both audio-source and download-source reset both circuits via healthyLanes()');
  }

  // 6. httpBatch returns [] without duplicating sequential requests when http.all throws
  {
    let playerCalls = 0;
    const sb = createSandbox({
      httpAllThrows: true,
      httpSync: (req) => {
        if (req.url.includes('visitor_id')) return { status: 200, headers: {}, body: JSON.stringify({ responseContext: { visitorData: 'Cgt0ZXN0dmlzaXRvcmRhdGExMjM0NTY=' } }) };
        if (req.url.includes('www.youtube.com/youtubei/v1/search')) {
          return {
            status: 200, headers: {},
            body: ytSearchBody([
              { id: 'cand1111111', title: 'Batch Test', owner: 'Artist', dur: '3:00', verified: true },
              { id: 'cand2222222', title: 'Batch Test', owner: 'Artist - Topic', dur: '3:00', verified: true }
            ])
          };
        }
        if (req.url.includes('youtubei.googleapis.com/youtubei/v1/player')) {
          playerCalls++;
          return { status: 200, headers: {}, body: ytPlayerBody('cand1111111', 180, 'OK', 'mp4') };
        }
        return { status: 404, headers: {}, body: '' };
      }
    });
    const res = sb.hooks['audio-source']({ id: 'b1', uri: 'spotify:track:b1', title: 'Batch Test', artist: 'Artist', durationMs: 180000, source: 'youtube' });
    assert.strictEqual(res, null);
    assert.strictEqual(sb.stats.httpAllCalls, 1);
    assert.strictEqual(playerCalls, 0, 'Must NOT duplicate player requests sequentially after http.all throws');
    ok('httpBatch returned [] without duplicating sequential requests when http.all threw');
  }

  // 7. memPrefetchMiss cap (48 entries) + status visitorData pre-warm + persistent positive cache
  {
    let vdCalls = 0;
    const storage = new Map();
    const sb = createSandbox({
      storage,
      httpSync: (req) => {
        if (req.url.includes('visitor_id')) {
          vdCalls++;
          return { status: 200, headers: {}, body: JSON.stringify({ responseContext: { visitorData: 'Cgt0ZXN0dmlzaXRvcmRhdGExMjM0NTY=' } }) };
        }
        return { status: 200, headers: {}, body: ytSearchBody([]) };
      }
    });
    const st = sb.hooks['status']();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(st)), { live: true });
    assert.strictEqual(vdCalls, 1, 'status should pre-warm visitorData once');
    // Calling status again must NOT re-fetch visitorData
    sb.hooks['status']();
    assert.strictEqual(vdCalls, 1, 'cached visitorData should not re-fetch');
    // Trigger 60 prefetch misses — ensure it handles cleanly without throwing (cap checked in 7b)
    for (let i = 0; i < 60; i++) {
      sb.listeners['queue']({ next: [{ id: `pm${i}`, uri: `spotify:track:pm${i}`, title: `Miss ${i}`, artist: 'Nobody', durationMs: 180000 }] });
    }
    // Also verify persistent positive cache across fresh sandbox
    const cacheStorage = new Map();
    const sb1 = createSandbox({
      storage: cacheStorage,
      httpSync: (req) => {
        if (req.url.includes('visitor_id')) return { status: 200, headers: {}, body: JSON.stringify({ responseContext: { visitorData: 'Cgt0ZXN0dmlzaXRvcmRhdGExMjM0NTY=' } }) };
        if (req.url.includes('www.youtube.com/youtubei/v1/search')) return { status: 200, headers: {}, body: ytSearchBody([{ id: 'cache111111', title: 'Cache Song', owner: 'Artist', dur: '3:00', verified: true }]) };
        if (req.url.includes('youtubei.googleapis.com/youtubei/v1/player')) return { status: 200, headers: {}, body: ytPlayerBody('cache111111', 180, 'OK', 'mp4') };
        if (req.url.includes('googlevideo.com')) return fakeAudioResp('mp4', 2900000);
        return { status: 404, headers: {}, body: '' };
      }
    });
    const first = sb1.hooks['audio-source']({ id: 'c1', uri: 'spotify:track:c1', title: 'Cache Song', artist: 'Artist', durationMs: 180000 });
    assert.ok(first && first.url.includes('cache111111'));
    const sb2 = createSandbox({ storage: cacheStorage });
    const second = sb2.hooks['audio-source']({ id: 'c1', uri: 'spotify:track:c1', title: 'Cache Song', artist: 'Artist', durationMs: 180000 });
    assert.ok(second && second.url.includes('cache111111'));
    assert.strictEqual(sb2.stats.requests, 0, 'Fresh scope must hit persistent positive cache with 0 HTTP calls');
    ok('status pre-warms visitorData once, returns { live: true }, and persistent positive cache hits with 0 HTTP calls');
  }

  // 7b. Directly verify memPrefetchMiss stays <= 48 entries
  {
    const instrumentedSrc = scriptSrc.replace('})();', '  myspoti.__debugMissCount = function(){ return Object.keys(memPrefetchMiss).length; };\n})();');
    const storage = new Map();
    const hooks = {}, listeners = {};
    const myspotiObj = {
      features: ['sources.race'], log() {}, storage: { get: k => storage.get(k), set: (k, v) => storage.set(k, v), remove: k => storage.delete(k) },
      http: { request: () => ({ status: 200, headers: {}, body: ytSearchBody([]) }), all: reqs => reqs.map(() => ({ status: 200, headers: {}, body: '' })) },
      sources: { race: () => null },
      provide: (n, f) => { hooks[n] = f; }, on: (n, f) => { listeners[n] = f; }
    };
    const sandbox = {
      myspoti: myspotiObj,
      Date, Math, JSON, Object, Array, String, Number, RegExp, Error, encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN, isFinite
    };
    vm.createContext(sandbox);
    vm.runInContext(instrumentedSrc, sandbox);
    for (let i = 0; i < 65; i++) {
      listeners.queue({ next: [{ id: `cap${i}`, uri: `spotify:track:cap${i}`, title: `Cap ${i}`, artist: 'Artist', durationMs: 180000 }] });
    }
    const n = myspotiObj.__debugMissCount();
    assert.ok(n <= 48, `Expected memPrefetchMiss <= 48, got ${n}`);
    ok(`memPrefetchMiss capped at ${n} (<= 48) after 65 misses`);
  }

  // 8. download-source small uses race; hi-res runs sequentially without rewriting quality
  {
    const sb = createSandbox({
      httpSync: (req) => {
        if (req.url.includes('visitor_id')) return { status: 200, headers: {}, body: JSON.stringify({ responseContext: { visitorData: 'Cgt0ZXN0dmlzaXRvcmRhdGExMjM0NTY=' } }) };
        if (req.url.includes('www.youtube.com/youtubei/v1/search')) return { status: 200, headers: {}, body: ytSearchBody([{ id: 'dl111111111', title: 'DL Song', owner: 'Artist', dur: '3:00', verified: true }]) };
        if (req.url.includes('youtubei.googleapis.com/youtubei/v1/player')) return { status: 200, headers: {}, body: ytPlayerBody('dl111111111', 180, 'OK', 'mp4') };
        if (req.url.includes('googlevideo.com')) return fakeAudioResp('mp4', 2900000);
        return { status: 404, headers: {}, body: '' };
      }
    });
    const smallRes = sb.hooks['download-source']({ id: 'd1', uri: 'spotify:track:d1', title: 'DL Song', artist: 'Artist', durationMs: 180000, quality: 'small' });
    assert.ok(Array.isArray(smallRes) && smallRes.length === 1);
    assert.strictEqual(sb.stats.races, 1, 'small download should use sources.race');

    const hiRes = sb.hooks['download-source']({ id: 'd2', uri: 'spotify:track:d2', title: 'DL Song', artist: 'Artist', durationMs: 180000, quality: 'hi-res' });
    assert.ok(Array.isArray(hiRes) && hiRes.length === 1 && hiRes[0].format === 'm4a');
    assert.strictEqual(sb.stats.races, 1, 'hi-res download must NOT call sources.race (sequential fallback preserves m4a)');
    ok('download-source races on quality="small" and runs sequentially on quality="hi-res"');
  }

  // 8b. v4.0.1 AUDIT-v4.0 fixes: status expired visitorData refresh + failure backoff + fan-upload guard
  console.log('\n4b. AUDIT-v4.0 fixes: visitorData freshness/backoff & title-only fan-upload guard');
  {
    let vdCalls = 0;
    let shouldFail = true;
    const storage = new Map();
    // Seed an EXPIRED visitorData entry
    storage.set('us40_yt_vd', { vd: 'CgtleHBpcmVkdG9rZW4xMjM0NTY3ODk=', ts: Date.now() - 7200000 });
    const sb = createSandbox({
      storage,
      httpSync: (req) => {
        if (req.url.includes('visitor_id')) {
          vdCalls++;
          if (shouldFail) return { status: 503, headers: {}, body: '' };
          return { status: 200, headers: {}, body: JSON.stringify({ responseContext: { visitorData: 'CgtyZWZyZXNoZWR0b2tlbjEyMzQ1Ng==' } }) };
        }
        return { status: 404, headers: {}, body: '' };
      }
    });
    // First status call sees expired token and attempts refresh -> fails -> sets 5-min STATUS-only backoff
    assert.deepStrictEqual(JSON.parse(JSON.stringify(sb.hooks['status']())), { live: true });
    assert.strictEqual(vdCalls, 1, 'status must try to refresh expired visitorData');
    assert.ok(storage.get('us40_yt_vd_sfail') > Date.now(), 'status failure cooldown must be stored');
    // Second status call must NOT retry immediately during backoff
    assert.deepStrictEqual(JSON.parse(JSON.stringify(sb.hooks['status']())), { live: true });
    assert.strictEqual(vdCalls, 1, 'status must back off instead of retrying on every call');
    // Live audio-source MUST still try fetching visitorData even during status backoff!
    sb.hooks['audio-source']({ id: 'liveVd1', uri: 'spotify:track:liveVd1', title: 'Test', artist: 'Artist', durationMs: 180000, source: 'youtube' });
    // After cooldown expires, refresh succeeds and clears failure key
    storage.set('us40_yt_vd_sfail', Date.now() - 1000);
    shouldFail = false;
    sb.hooks['status']();
    assert.strictEqual(vdCalls, 2, 'status should refresh once cooldown expires');
    assert.strictEqual(storage.get('us40_yt_vd_sfail'), undefined, 'success must clear status failure key');
    assert.strictEqual(storage.get('us40_yt_vd').vd, 'CgtyZWZyZXNoZWR0b2tlbjEyMzQ1Ng==');
    ok('status refreshes expired visitorData, backs off 5m (status-only), and clears backoff on success');
  }
  {
    // Verify live audio-source bypasses status failure backoff so it never poisons playback into LOGIN_REQUIRED
    let vdCalls = 0;
    const storage = new Map();
    storage.set('us40_yt_vd_sfail', Date.now() + 300000);
    const sb = createSandbox({
      storage,
      httpSync: (req) => {
        if (req.url.includes('visitor_id')) {
          vdCalls++;
          return { status: 200, headers: {}, body: JSON.stringify({ responseContext: { visitorData: 'CgtsbGl2ZWZldGNoMTIzNDU2Nzg5MA==' } }) };
        }
        if (req.url.includes('www.youtube.com/youtubei/v1/search')) {
          return { status: 200, headers: {}, body: ytSearchBody([{ id: 'vdLive11111', title: 'Song', owner: 'Artist', dur: '3:00', verified: true }]) };
        }
        if (req.url.includes('youtubei.googleapis.com/youtubei/v1/player')) {
          const b = JSON.parse(req.body);
          assert.ok(b.context.client.visitorData, 'live audio-source must send visitorData even during status backoff');
          return { status: 200, headers: {}, body: ytPlayerBody('vdLive11111', 180, 'OK', 'mp4') };
        }
        if (req.url.includes('googlevideo.com')) return fakeAudioResp('mp4', 2900000);
        return { status: 404, headers: {}, body: '' };
      }
    });
    const r = sb.hooks['audio-source']({ id: 'lv1', uri: 'spotify:track:lv1', title: 'Song', artist: 'Artist', durationMs: 180000, source: 'youtube' });
    assert.ok(r && r.url.includes('vdLive11111'));
    assert.strictEqual(vdCalls, 1);
    ok('Live audio-source bypasses status visitorData backoff (avoids LOGIN_REQUIRED poison)');
  }
  {
    // Single-candidate multi-client parallel fallback (VISIONOS -> IOS -> ANDROID_VR)
    const seenClients = [];
    const sb = createSandbox({
      httpSync: (req) => {
        if (req.url.includes('visitor_id')) return { status: 200, headers: {}, body: JSON.stringify({ responseContext: { visitorData: 'Cgt0ZXN0dmlzaXRvcmRhdGExMjM0NTY=' } }) };
        if (req.url.includes('www.youtube.com/youtubei/v1/search')) {
          return { status: 200, headers: {}, body: ytSearchBody([{ id: 'solo1111111', title: 'Solo Song', owner: 'Artist', dur: '3:00', verified: true }]) };
        }
        if (req.url.includes('youtubei.googleapis.com/youtubei/v1/player')) {
          const b = JSON.parse(req.body);
          seenClients.push(b.context.client.clientName);
          if (b.context.client.clientName !== 'IOS') return { status: 200, headers: {}, body: ytPlayerBody('solo1111111', 180, 'UNPLAYABLE') };
          return { status: 200, headers: {}, body: ytPlayerBody('solo1111111', 180, 'OK', 'mp4') };
        }
        if (req.url.includes('googlevideo.com')) return fakeAudioResp('mp4', 2900000);
        return { status: 404, headers: {}, body: '' };
      }
    });
    const r = sb.hooks['audio-source']({ id: 'mc1', uri: 'spotify:track:mc1', title: 'Solo Song', artist: 'Artist', durationMs: 180000, source: 'youtube' });
    assert.ok(r && r.url.includes('solo1111111'));
    assert.deepStrictEqual(seenClients.sort(), ['ANDROID_VR', 'IOS', 'VISIONOS']);
    ok('Single-candidate match races VISIONOS/IOS/ANDROID_VR in parallel');
  }
  {
    // Multi-candidate secondary-client retry when specs[0] returns UNPLAYABLE on all 3
    const seen = [];
    const sb = createSandbox({
      httpSync: (req) => {
        if (req.url.includes('visitor_id')) return { status: 200, headers: {}, body: JSON.stringify({ responseContext: { visitorData: 'Cgt0ZXN0dmlzaXRvcmRhdGExMjM0NTY=' } }) };
        if (req.url.includes('www.youtube.com/youtubei/v1/search')) {
          return {
            status: 200, headers: {},
            body: ytSearchBody([
              { id: 'multi111111', title: 'Multi Song', owner: 'Artist', dur: '3:00', verified: true },
              { id: 'multi222222', title: 'Multi Song (Official Audio)', owner: 'Artist - Topic', dur: '3:00', verified: true }
            ])
          };
        }
        if (req.url.includes('youtubei.googleapis.com/youtubei/v1/player')) {
          const b = JSON.parse(req.body);
          seen.push(b.context.client.clientName + ':' + b.videoId);
          if (b.context.client.clientName === 'VISIONOS') return { status: 200, headers: {}, body: ytPlayerBody(b.videoId, 180, 'LOGIN_REQUIRED') };
          return { status: 200, headers: {}, body: ytPlayerBody(b.videoId, 180, 'OK', 'mp4') };
        }
        if (req.url.includes('googlevideo.com')) return fakeAudioResp('mp4', 2900000);
        return { status: 404, headers: {}, body: '' };
      }
    });
    const r = sb.hooks['audio-source']({ id: 'mc2', uri: 'spotify:track:mc2', title: 'Multi Song', artist: 'Artist', durationMs: 180000, source: 'youtube' });
    assert.ok(r && r.url.includes('multi222222'));
    assert.ok(seen.some(x => x.startsWith('IOS:multi222222')), 'Must retry #1 candidate on secondary client IOS');
    ok('Multi-candidate batch retries #1 candidate on IOS when VISIONOS fails');
  }
  {
    // Mandopop / CJK / bracketed titles & reversed/unspaced bilingual artist + fancam rejection
    const sb = createSandbox({
      httpSync: (req) => {
        if (req.url.includes('visitor_id')) return { status: 200, headers: {}, body: JSON.stringify({ responseContext: { visitorData: 'Cgt0ZXN0dmlzaXRvcmRhdGExMjM0NTY=' } }) };
        if (req.url.includes('www.youtube.com/youtubei/v1/search')) {
          return {
            status: 200, headers: {},
            body: ytSearchBody([
              { id: 'OzQmlEKyrFA', title: '261031 閻奕格 Janice Yan |愛上現在的我+起始畫面+ All about you |【Fancam】', owner: 'TJ_mishu', dur: '2:52', verified: false },
              { id: '2fSsh16M2bY', title: '閻奕格 Janice Yan [ All about you ] Official Music Video', owner: 'Janice Yan閻奕格', dur: '2:52', verified: true }
            ])
          };
        }
        if (req.url.includes('youtubei.googleapis.com/youtubei/v1/player')) {
          const b = JSON.parse(req.body);
          return { status: 200, headers: {}, body: ytPlayerBody(b.videoId, 172, 'OK', 'mp4') };
        }
        if (req.url.includes('googlevideo.com')) return fakeAudioResp('mp4', 2800000);
        return { status: 404, headers: {}, body: '' };
      }
    });
    const r = sb.hooks['audio-source']({ id: 'm1', uri: 'spotify:track:m1', title: 'All about you', artist: '閻奕格 Janice Yan', durationMs: 172000, source: 'youtube' });
    assert.ok(r && r.url.includes('2fSsh16M2bY'), `Expected 2fSsh16M2bY, got ${JSON.stringify(r)}`);
    ok('Matched Mandopop bracketed title "閻奕格 Janice Yan [ All about you ] Official Music Video" on "Janice Yan閻奕格" and rejected Fancam');
  }
  {
    const playedIds = [];
    const sb = createSandbox({
      httpSync: (req) => {
        if (req.url.includes('visitor_id')) return { status: 200, headers: {}, body: JSON.stringify({ responseContext: { visitorData: 'Cgt0ZXN0dmlzaXRvcmRhdGExMjM0NTY=' } }) };
        if (req.url.includes('www.youtube.com/youtubei/v1/search')) {
          return {
            status: 200, headers: {},
            body: ytSearchBody([
              { id: 'fanLoose111', title: 'Kesariya | Pritam | Arijit Singh', owner: 'Random Fan Channel', dur: '4:37', verified: false },
              { id: 'fanExact111', title: 'Kesariya | Pritam | Arijit Singh', owner: 'Random Fan Channel', dur: '4:28', verified: false },
              { id: 'fanFuzzy111', title: 'Kesariy | Pritam | Arijit Singh', owner: 'Random Fan Channel', dur: '4:28', verified: false }
            ])
          };
        }
        if (req.url.includes('youtubei.googleapis.com/youtubei/v1/player')) {
          const b = JSON.parse(req.body);
          playedIds.push(b.videoId);
          return { status: 200, headers: {}, body: ytPlayerBody(b.videoId, 268, 'OK', 'mp4') };
        }
        if (req.url.includes('googlevideo.com')) return fakeAudioResp('mp4', 4300000);
        return { status: 404, headers: {}, body: '' };
      }
    });
    const res = sb.hooks['audio-source']({
      id: 'fg1', uri: 'spotify:track:fg1', title: 'Kesariya', artist: 'Pritam', artists: ['Pritam', 'Arijit Singh'], durationMs: 268000, source: 'youtube'
    });
    assert.ok(res && res.url.includes('fanExact111'), 'Only exact-title, <=5s fan upload should pass when no label upload exists');
    assert.deepStrictEqual(Array.from(new Set(playedIds)), ['fanExact111'], 'Must reject loose-duration (+9s) and fuzzy-title fan uploads');
    ok('Unverified title-only fan uploads require exact title and <=5s duration (label uploads still outrank them)');
  }

  // 9. LIVE integration check: Kesariya on JioSaavn (206 audio/mp4) + YouTube live search parser
  console.log('\n5. Live network checks (Kesariya — Pritam)');
  {
    const liveReq = async (req) => {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 5000);
      try {
        const res = await fetch(req.url, { method: req.method || 'GET', headers: req.headers || {}, body: req.body, redirect: 'manual', signal: ctrl.signal });
        const headers = {};
        res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
        const buf = Buffer.from(await res.arrayBuffer());
        const ct = headers['content-type'] || '';
        const isBinary = ct.includes('audio/') || ct.includes('mp4') || ct.includes('webm') || ct.includes('octet-stream');
        return { status: res.status, headers, body: buf.toString(isBinary ? 'latin1' : 'utf8') };
      } finally { clearTimeout(t); }
    };

    // Fetch live YouTube search JSON directly, then feed into real v4.0.0 pickTop
    const sr = await liveReq({
      url: 'https://www.youtube.com/youtubei/v1/search?prettyPrint=false',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36' },
      body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: '2.20260401.00.00', hl: 'en', gl: 'US' } }, query: 'Kesariya Pritam official audio' })
    });
    assert.strictEqual(sr.status, 200);
    const liveSb = createSandbox({
      httpSync: (req) => {
        if (req.url.includes('www.youtube.com/youtubei/v1/search')) return sr;
        if (req.url.includes('visitor_id')) return { status: 200, headers: {}, body: JSON.stringify({ responseContext: { visitorData: 'Cgt0ZXN0dmlzaXRvcmRhdGExMjM0NTY=' } }) };
        if (req.url.includes('youtubei.googleapis.com/youtubei/v1/player')) {
          const b = JSON.parse(req.body);
          return { status: 200, headers: {}, body: ytPlayerBody(b.videoId, 268, 'OK', 'mp4') };
        }
        if (req.url.includes('googlevideo.com')) return fakeAudioResp('mp4', 4300000);
        return { status: 404, headers: {}, body: '' };
      }
    });
    const ytLive = liveSb.hooks['audio-source']({
      id: 'lk1', uri: 'spotify:track:lk1', title: 'Kesariya', artist: 'Pritam', artists: ['Pritam', 'Arijit Singh'], durationMs: 268000, source: 'youtube'
    });
    assert.ok(ytLive && ytLive.url, 'Live YouTube Kesariya search should now pick an official upload!');
    console.log(`     Live YT Kesariya matched URL: ${ytLive.url.split('&expire=')[0]}`);
    ok('Live YouTube search JSON for Kesariya matched cleanly with pipe-title parser');

    // Live JioSaavn search + real DES decrypt + live Range probe
    const jr = await liveReq({
      url: 'https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&api_version=4&ctx=web6dot0&n=30&p=1&q=Kesariya+Pritam',
      headers: { 'User-Agent': 'Mozilla/5.0 Chrome/134.0.0.0', 'Accept': 'application/json', 'Referer': 'https://www.jiosaavn.com/' }
    });
    assert.strictEqual(jr.status, 200);
    // Extract the decrypted 320k URL by passing live search JSON into v4.0.0, then live-probing returned URL
    const probeReqs = [];
    const jioSb = createSandbox({
      httpSync: (req) => {
        if (req.url.includes('jiosaavn.com/api.php')) return jr;
        if (req.url.includes('saavncdn.com')) {
          probeReqs.push(req.url);
          return fakeAudioResp('mp4', 10720000);
        }
        return { status: 404, headers: {}, body: '' };
      }
    });
    const jioRes = jioSb.hooks['audio-source']({
      id: 'lj1', uri: 'spotify:track:lj1', title: 'Kesariya', artist: 'Pritam', artists: ['Pritam', 'Arijit Singh'], durationMs: 268000, source: 'jiosaavn'
    });
    assert.ok(jioRes && jioRes.url.includes('saavncdn.com'));
    const liveProbe = await liveReq({ url: jioRes.url, method: 'GET', headers: { Range: 'bytes=0-63', Referer: 'https://www.jiosaavn.com/', 'User-Agent': 'Mozilla/5.0 Chrome/134.0.0.0' } });
    assert.ok(liveProbe.status === 200 || liveProbe.status === 206, `Expected 200/206 from saavncdn, got ${liveProbe.status}`);
    assert.ok((liveProbe.headers['content-type'] || '').includes('mp4') || (liveProbe.headers['content-type'] || '').includes('audio'));
    console.log(`     Live JioSaavn Kesariya: HTTP ${liveProbe.status}, ${liveProbe.headers['content-type']}, ${jioRes.source}`);
    ok('Live JioSaavn Kesariya returned playable HTTP 206 audio/mp4');

    // Live YouTube Mandopop searches (the exact tracks from user screenshots!)
    for (const tc of [
      { q: 'All about you 閻奕格 Janice Yan official audio', expected: '2fSsh16M2bY', track: { id: 'lm1', uri: 'spotify:track:lm1', title: 'All about you', artist: '閻奕格 Janice Yan', durationMs: 172000 } },
      { q: '欲落未落 DIOR 大穎 official audio', expected: 'XyNHhf1cklQ', track: { id: 'lm2', uri: 'spotify:track:lm2', title: '欲落未落', artist: 'DIOR 大穎', durationMs: 256000 } },
      { q: '音乐就要酱玩 DIOR 大穎 official audio', expected: 'HPyU8xOIyCk', track: { id: 'lm3', uri: 'spotify:track:lm3', title: '音乐就要酱玩', artist: 'DIOR 大穎, Layla Sania, 东南亚华人', durationMs: 266000 } }
    ]) {
      const msr = await liveReq({
        url: 'https://www.youtube.com/youtubei/v1/search?prettyPrint=false',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36' },
        body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: '2.20260401.00.00', hl: 'en', gl: 'US' } }, query: tc.q })
      });
      assert.strictEqual(msr.status, 200);
      const msb = createSandbox({
        httpSync: (req) => {
          if (req.url.includes('www.youtube.com/youtubei/v1/search')) return msr;
          if (req.url.includes('visitor_id')) return { status: 200, headers: {}, body: JSON.stringify({ responseContext: { visitorData: 'Cgt0ZXN0dmlzaXRvcmRhdGExMjM0NTY=' } }) };
          if (req.url.includes('youtubei.googleapis.com/youtubei/v1/player')) {
            const b = JSON.parse(req.body);
            return { status: 200, headers: {}, body: ytPlayerBody(b.videoId, Math.round(tc.track.durationMs / 1000), 'OK', 'mp4') };
          }
          if (req.url.includes('googlevideo.com')) return fakeAudioResp('mp4', 3200000);
          return { status: 404, headers: {}, body: '' };
        }
      });
      const mres = msb.hooks['audio-source'](Object.assign({}, tc.track, { source: 'youtube' }));
      assert.ok(mres && mres.url.includes(tc.expected), `Expected ${tc.expected} for ${tc.track.title}, got ${JSON.stringify(mres)}`);
      console.log(`     Live YT ${tc.track.title} matched: ${tc.expected}`);
      ok(`Live YouTube search JSON for "${tc.track.title}" matched official upload ${tc.expected}`);
    }
  }

  console.log(`\nALL ${passed} TESTS PASSED!`);
}

main().catch(err => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
