/* UltraStream Instant v4.1.0 — Zero-Settings, Ultra-Fast Audio & Download Extension for Revera / Myspoti
 *
 * Pure single-mode design focused 100% on speed, hit rate, and zero bugs:
 *   - No settings page, no dead/auth-gated FLAC mirrors, no undocumented race query fields.
 *   - Exact 5 network hosts only (`www.youtube.com`, `youtubei.googleapis.com`, `*.googlevideo.com`,
 *     `www.jiosaavn.com`, `*.saavncdn.com`).
 *   - Native first-wins `myspoti.sources.race` across ONLY the 2 live zero-config engines:
 *       1. `youtube`  — www.youtube.com WEB search with pipe-title (`|`), CJK/bracketed-title,
 *                       and bilingual artist matching, verified-artist / -Topic badges,
 *                       strict slowed/reverb/nightcore/cover/remix/live/karaoke/fancam rejection,
 *                       top-3 parallel player resolution + multi-client fallback, pre-warmed visitorData.
 *       2. `jiosaavn` — pure ES5 DES-ECB decryption, up to 320 kbps AAC.
 *   - v4.1.0 fixes from real-device Mandopop / v3.0.0 regression report:
 *       * Preserves bracketed song titles (`Artist [ Song Title ] Official MV`, `《Song》`, `【...】`),
 *         handles full-width punctuation (`｜`, `（`, `）`), CJK noise suffixes (`歌詞版`, `動態歌詞`,
 *         `高音質`), ` l ` separators, bilingual titles (`欲落未落 Almost,But Still Here`), and
 *         script-boundary/reversed bilingual artists (`閻奕格 Janice Yan` <-> `Janice Yan閻奕格`).
 *       * Keeps the 5-min `visitorData` failure backoff ONLY inside the background `status` pre-warm
 *         so a transient blip never poisons live playback into `LOGIN_REQUIRED`.
 *       * Restores v3.0.0's `IOS` + `ANDROID_VR` multi-client fallback when a single candidate
 *         is found, and retries the #1 candidate on a secondary client if all player calls fail.
 *
 * Credits (GPL-3.0):
 *   - Melzo — Spotify Pro / Upgrade: https://github.com/prakha194/Melzo-Extension & melzo--upgrade
 *   - Melzo — JioSaavn: https://github.com/prakha194/Melzo-JioSaavn-Extension
 *   - Lossless FLAC-Myspoti (InnerTube patterns): https://gitlab.com/solidsnakeater/lossless-flac-myspoti
 *
 * SPDX-License-Identifier: GPL-3.0-only
 */
(function () {
    'use strict';

    // ------------------------------------------------------------------ constants

    var STREAM_BUDGET_TARGET_MS = 9000;
    var DOWNLOAD_BUDGET_TARGET_MS = 14000;
    var PREFETCH_BUDGET_TARGET_MS = 2400; // Target inside Revera's ~3s queue-event window
    var STREAM_REQ_TIMEOUT_MS = 2800;
    var DOWNLOAD_REQ_TIMEOUT_MS = 4800;
    var PROBE_TIMEOUT_MS = 1800;

    var COOLDOWN_TRANSIENT_MS = 15000;
    var COOLDOWN_RATE_MS = 30000;
    var PREFETCH_MISS_TTL_MS = 15000;
    var PREFETCH_MISS_MAX = 48;
    var CACHE_TTL_MS = 600000; // 10 min max (matches Revera)
    var VISITOR_TTL_MS = 3600000; // 1 hour
    var VISITOR_FAIL_COOLDOWN_MS = 300000; // 5 min backoff when visitor_id fails
    var MEM_CACHE_MAX = 96;
    var STORED_CACHE_MAX = 32;
    var MAX_REDIRECT_HOPS = 3;
    var MIN_MEDIA_BYTES = 24576;
    var MAX_MEDIA_BYTES = 1073741824;

    var YT_WEB_SEARCH_URL = 'https://www.youtube.com/youtubei/v1/search?prettyPrint=false';
    var YTM_API_BASE = 'https://youtubei.googleapis.com/youtubei/v1/';
    var JIOSAAVN_API = 'https://www.jiosaavn.com/api.php';
    var JIOSAAVN_DES_KEY = '38346591';

    var UA_WEB = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
    var UA_VISIONOS = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
    var UA_IOS = 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_1 like Mac OS X;)';
    var UA_ANDROID_VR = 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip';

    var JIOSAAVN_HEADERS = {
        'User-Agent': UA_WEB,
        'Accept': 'application/json',
        'Accept-Language': 'en-IN,en;q=0.9',
        'X-Requested-With': 'XMLHttpRequest',
        'Referer': 'https://www.jiosaavn.com/',
        'Origin': 'https://www.jiosaavn.com'
    };

    var FORBIDDEN_MEDIA_HEADERS = {
        'host': 1, 'content-length': 1, 'connection': 1, 'cookie': 1,
        'set-cookie': 1, 'transfer-encoding': 1, 'proxy-authorization': 1,
        'upgrade': 1, 'x-forwarded-for': 1
    };

    var HARD_EDITION_TERMS = [
        'slowed', 'reverb', 'reverbed', 'nightcore', 'sped up', 'speed up', 'lofi', 'lo fi',
        'remix', 'cover', 'karaoke', 'instrumental', 'mashup', 'medley', 'tribute',
        '8d', 'jhankar', 'hypertechno', 'techno', 'dubstep', 'phonk', 'chipmunk',
        'acapella', 'a cappella', 'backing track', 'ringtone', 'flip', 'bootleg',
        'female version', 'male version', 'sad version', 'bass boosted', 'piano cover',
        'guitar cover', 'violin cover', 'drum cover', 'festival', 'live at', 'live from',
        'live performance', 'performs', 'subtitulos', 'traduccion', 'translated',
        '1 hour', 'loop', 'extended mix', 'club mix', 'edit by', 'fan made', 'reaction',
        'tutorial', 'lesson', 'teaser', 'trailer', 'snippet', 'preview', 'short', 'shorts',
        'resurrection', 'fancam', 'concert'
    ];
    var SOFT_EDITION_TERMS = ['live', 'acoustic', 'unplugged', 'reprise', 'demo', 'alternate'];

    var NOISE_SUFFIXES = [
        'official music video', 'official lyric video', 'official visualizer', 'official video',
        'official audio', 'official lyric', 'official mv', 'music video', 'lyric video', 'with lyrics', 'lyrics video',
        'full song', 'full video', 'full audio', 'video song', 'audio song', 'lyrical video',
        'lyrical', 'lyrics', 'visualizer', 'hq audio', 'hd audio', 'audio', 'video',
        'mv', 'hq', 'hd', '4k',
        '\u6b4c\u8a5e\u7248', '\u52d5\u614b\u6b4c\u8a5e', '\u9ad8\u97f3\u8cea', '\u6b4c\u8bcd\u7248',
        '\u6b4c\u8bcd', '\u539f\u8072\u7248', '\u5b8c\u6574\u7248'
    ];

    var MULTILINGUAL_EDITION_RE = /\b(live|cover|remix|acoustic|instrumental|karaoke|slowed|reverb(?:ed)?|sped[ -]?up|nightcore|8d|fancam)\b|\u30e9\u30a4\u30d6|\u30ab\u30d0\u30fc|\u6b4c\u3063\u3066\u307f\u305f|\u30ab\u30e9\u30aa\u30b1|\ub77c\uc774\ube0c|\ucee4\ubc84|\ub9ac\ubbf9\uc2a4|\ub178\ub798\ubc29|\u7ffb\u5531|\u73b0\u573a|\u73fe\u5834|\u6df7\u97f3|\u4f34\u594f|\u043a\u0430\u0432\u0435\u0440|\u043a\u0430\u0440\u0430\u043e\u043a\u0435|\u0440\u0435\u043c\u0438\u043a\u0441|\u0438\u043d\u0441\u0442\u0440\u0443\u043c\u0435\u043d\u0442\u0430\u043b/i;

    var PUNCT_RE = /[!"#$%&'()*+,\-.\/:;<=>?@\[\\\]^_`{|}~\u2010-\u2015\u2022\u3001\u3002\uff0c\uff0e\uff5c\u300a\u300b\u300c\u300d\u300e\u300f\u3010\u3011\uff08\uff09]+/g;
    var ACCENTS_RE = /[\u0300-\u036f]/g;
    var CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
    var LABEL_CHANNEL_RE = /(?:vevo$|\b(?:t-?series|yrf|sony\s*music|zee\s*music|saregama|tips\s*official|universal\s*music|warner\s*(?:music|records)|atlantic\s*records|republic\s*records|columbia\s*records|rca\s*records|interscope|def\s*jam|epic\s*records|island\s*records|capitol\s*(?:music|records)|records|recordings|music\s*(?:india|group|label|entertainment))\b)/i;

    // Per-key storage keys (avoids cross-lane overwrite races)
    var KEY_CB_PREFIX = 'us40_cb_';
    var KEY_POS_CACHE = 'us40_pos_cache';
    var KEY_YT_VD = 'us40_yt_vd';
    var KEY_YT_VD_STATUS_FAIL = 'us40_yt_vd_sfail';
    var KEY_YT_CLIENT = 'us40_yt_client';

    // ------------------------------------------------------------------ in-memory state

    var memCache = {};
    var memCacheOrder = [];
    var memCircuits = {};
    var memPrefetchMiss = {}; // Pruned, capped at PREFETCH_MISS_MAX; never blocks live taps
    var memYtSession = null;
    var memLastYtClient = '';
    var prefetchInFlight = false;

    // ------------------------------------------------------------------ helpers

    function nowMs() { return Date.now(); }

    function log(msg) {
        try {
            if (typeof myspoti !== 'undefined' && myspoti && typeof myspoti.log === 'function') {
                myspoti.log('[UltraStream] ' + msg);
            }
        } catch (e) {}
    }

    function hasFeature(name) {
        try {
            return typeof myspoti !== 'undefined' && myspoti &&
                Array.isArray(myspoti.features) && myspoti.features.indexOf(name) >= 0;
        } catch (e) { return false; }
    }

    function isArray(v) { return Object.prototype.toString.call(v) === '[object Array]'; }
    function trim(s) { return String(s === null || s === undefined ? '' : s).replace(/^\s+|\s+$/g, ''); }

    function decodeHtml(s) {
        return String(s === null || s === undefined ? '' : s)
            .replace(/&amp;/g, '&').replace(/&quot;/g, '"')
            .replace(/&#039;/g, "'").replace(/&#39;/g, "'")
            .replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    }

    function safeJson(text) {
        if (!text || typeof text !== 'string') return null;
        try { return JSON.parse(text); } catch (e) { return null; }
    }

    function encodeQuery(params) {
        if (typeof myspoti !== 'undefined' && myspoti && typeof myspoti.query === 'function') {
            return myspoti.query(params);
        }
        var parts = [];
        for (var k in params) {
            if (Object.prototype.hasOwnProperty.call(params, k) && params[k] !== null && params[k] !== undefined) {
                parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(params[k])));
            }
        }
        return parts.join('&');
    }

    function getHeader(headers, name) {
        if (!headers) return '';
        var target = String(name).toLowerCase();
        for (var k in headers) {
            if (Object.prototype.hasOwnProperty.call(headers, k) && String(k).toLowerCase() === target) {
                return String(headers[k] === null || headers[k] === undefined ? '' : headers[k]);
            }
        }
        return '';
    }

    function sanitizeHeaders(headers) {
        if (!headers) return undefined;
        var out = {}, count = 0;
        for (var k in headers) {
            if (!Object.prototype.hasOwnProperty.call(headers, k)) continue;
            if (FORBIDDEN_MEDIA_HEADERS[String(k).toLowerCase()]) continue;
            if (headers[k] === null || headers[k] === undefined) continue;
            var v = String(headers[k]);
            if (v.indexOf('\n') >= 0 || v.indexOf('\r') >= 0) continue;
            out[k] = v.substring(0, 1900);
            if (++count >= 20) break;
        }
        return count > 0 ? out : undefined;
    }

    function nonce(len) {
        var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-', out = '';
        for (var i = 0; i < len; i++) out += chars.charAt(Math.floor(Math.random() * chars.length));
        return out;
    }

    // ------------------------------------------------------------------ shared storage helpers

    function storageGet(key) {
        try {
            if (typeof myspoti !== 'undefined' && myspoti && myspoti.storage && typeof myspoti.storage.get === 'function') {
                return myspoti.storage.get(key);
            }
        } catch (e) {}
        return undefined;
    }

    function storageSet(key, val) {
        try {
            if (typeof myspoti !== 'undefined' && myspoti && myspoti.storage && typeof myspoti.storage.set === 'function') {
                myspoti.storage.set(key, val);
            }
        } catch (e) {}
    }

    function storageRemove(key) {
        try {
            if (typeof myspoti !== 'undefined' && myspoti && myspoti.storage && typeof myspoti.storage.remove === 'function') {
                myspoti.storage.remove(key);
            }
        } catch (e) {}
    }

    // ------------------------------------------------------------------ per-key circuit breakers

    function isHealthy(key) {
        var stored = storageGet(KEY_CB_PREFIX + key);
        var until = typeof stored === 'number' ? stored : (memCircuits[key] || 0);
        if (!until) return true;
        if (nowMs() >= until) {
            delete memCircuits[key];
            storageRemove(KEY_CB_PREFIX + key);
            return true;
        }
        memCircuits[key] = until;
        return false;
    }

    function tripCircuit(key, status, reason) {
        if (!key || status === 404) return;
        var r = String(reason || '');
        // Never trip on race cancellation or Revera's own rate-limit error
        if (/interrupt|cancel|closed|http:\s*null\b|requests in a minute/i.test(r)) return;
        var ms = status === 429 ? COOLDOWN_RATE_MS : COOLDOWN_TRANSIENT_MS;
        var until = nowMs() + ms;
        memCircuits[key] = until;
        storageSet(KEY_CB_PREFIX + key, until);
        log('circuit tripped (' + (ms / 1000) + 's): ' + key + ' (' + (r || ('HTTP ' + status)) + ')');
    }

    function clearCircuit(key) {
        if (!key) return;
        if (memCircuits[key] || storageGet(KEY_CB_PREFIX + key)) {
            delete memCircuits[key];
            storageRemove(KEY_CB_PREFIX + key);
        }
    }

    // ------------------------------------------------------------------ positive cache (memory + persistent)

    function loadStoredPosCache() {
        var raw = storageGet(KEY_POS_CACHE);
        return (raw && typeof raw === 'object') ? raw : {};
    }

    function cacheGet(key) {
        if (!key) return null;
        var now = nowMs();
        var e = memCache[key];
        if (e && now < e.expiresAt) {
            var pos = memCacheOrder.indexOf(key);
            if (pos >= 0) memCacheOrder.splice(pos, 1);
            memCacheOrder.push(key);
            return e.value;
        }
        if (e) {
            delete memCache[key];
            var idx = memCacheOrder.indexOf(key);
            if (idx >= 0) memCacheOrder.splice(idx, 1);
        }
        var stored = loadStoredPosCache();
        var se = stored[key];
        if (se && se.value && now < (se.expiresAt || 0)) {
            memCache[key] = se;
            memCacheOrder.push(key);
            return se.value;
        }
        return null;
    }

    function cacheSet(key, value, ttlMs) {
        if (!key || !value) return;
        var ttl = Math.max(10000, Math.min(ttlMs || CACHE_TTL_MS, CACHE_TTL_MS));
        var entry = { value: value, expiresAt: nowMs() + ttl };
        memCache[key] = entry;
        var pos = memCacheOrder.indexOf(key);
        if (pos >= 0) memCacheOrder.splice(pos, 1);
        memCacheOrder.push(key);
        while (memCacheOrder.length > MEM_CACHE_MAX) {
            var evict = memCacheOrder.shift();
            if (evict) delete memCache[evict];
        }
        var stored = loadStoredPosCache();
        var now = nowMs(), keys = [];
        for (var k in stored) {
            if (Object.prototype.hasOwnProperty.call(stored, k)) {
                if (!stored[k] || (stored[k].expiresAt || 0) <= now) delete stored[k];
                else keys.push(k);
            }
        }
        if (keys.length >= STORED_CACHE_MAX) {
            keys.sort(function (a, b) { return (stored[a].expiresAt || 0) - (stored[b].expiresAt || 0); });
            delete stored[keys[0]];
        }
        stored[key] = entry;
        storageSet(KEY_POS_CACHE, stored);
    }

    function recordPrefetchMiss(key) {
        var now = nowMs();
        var keys = [];
        for (var k in memPrefetchMiss) {
            if (Object.prototype.hasOwnProperty.call(memPrefetchMiss, k)) {
                if (memPrefetchMiss[k] <= now) delete memPrefetchMiss[k];
                else keys.push(k);
            }
        }
        if (keys.length >= PREFETCH_MISS_MAX) {
            keys.sort(function (a, b) { return memPrefetchMiss[a] - memPrefetchMiss[b]; });
            delete memPrefetchMiss[keys[0]];
        }
        memPrefetchMiss[key] = now + PREFETCH_MISS_TTL_MS;
    }

    function extractUrlExpiresInMs(url) {
        var m = /[?&]expire=(\d{9,12})(?:&|$)/.exec(String(url || ''));
        if (m) {
            var left = Number(m[1]) * 1000 - nowMs() - 120000;
            return left > 30000 ? Math.min(left, CACHE_TTL_MS) : Math.max(0, left);
        }
        return CACHE_TTL_MS;
    }

    // ------------------------------------------------------------------ HTTP helpers (no duplicate retry on http.all throw)

    function httpReq(req, deadlineMs) {
        var left = deadlineMs ? (deadlineMs - nowMs()) : STREAM_REQ_TIMEOUT_MS;
        if (deadlineMs && left <= 150) {
            return { ok: false, status: 0, headers: {}, body: '', error: 'deadline-passed' };
        }
        var cap = Math.max(1000, Math.min(req.timeout || STREAM_REQ_TIMEOUT_MS, Math.max(1000, left), 10000));
        try {
            var r = myspoti.http.request({
                url: req.url,
                method: req.method || 'GET',
                headers: req.headers || {},
                body: req.body,
                timeout: cap
            });
            var st = Number((r && r.status) || 0);
            return {
                ok: st >= 200 && st < 300,
                status: st,
                headers: (r && r.headers) || {},
                body: (r && typeof r.body === 'string') ? r.body : '',
                error: null
            };
        } catch (e) {
            return {
                ok: false,
                status: 0,
                headers: {},
                body: '',
                error: String((e && e.message) || e)
            };
        }
    }

    function httpBatch(reqs, deadlineMs) {
        if (!reqs || !reqs.length) return [];
        var left = deadlineMs - nowMs();
        if (left <= 150) return [];
        var cap = Math.max(1000, Math.min(left, STREAM_REQ_TIMEOUT_MS));
        var bounded = [];
        for (var i = 0; i < reqs.length; i++) {
            var r = reqs[i];
            bounded.push({
                url: r.url,
                method: r.method || 'GET',
                headers: r.headers || {},
                body: r.body,
                timeout: Math.max(1000, Math.min(r.timeout || cap, cap))
            });
        }
        if (bounded.length > 1 && typeof myspoti.http.all === 'function') {
            try {
                return myspoti.http.all(bounded);
            } catch (e) {
                // Do NOT re-send sequentially — http.all may have already dispatched some/all requests
                log('http.all error: ' + String((e && e.message) || e));
                return [];
            }
        }
        var out = [];
        for (var k = 0; k < bounded.length; k++) {
            if ((deadlineMs - nowMs()) <= 150) break;
            out.push(httpReq(bounded[k], deadlineMs));
        }
        return out;
    }

    function probeStream(url, headers, deadlineMs) {
        if (!url || !/^https:\/\//i.test(url)) return null;
        var cur = url;
        for (var hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
            if ((deadlineMs - nowMs()) <= 150 && hop > 0) return null;
            var h = { 'Range': 'bytes=0-63' };
            if (headers) {
                for (var k in headers) {
                    if (Object.prototype.hasOwnProperty.call(headers, k)) h[k] = headers[k];
                }
            }
            var r = httpReq({ url: cur, method: 'GET', headers: h, timeout: PROBE_TIMEOUT_MS }, deadlineMs);
            if (r.status >= 300 && r.status < 400) {
                var loc = getHeader(r.headers, 'location');
                if (loc && /^https:\/\//i.test(loc)) {
                    cur = loc;
                    continue;
                }
                return null;
            }
            if (r.status !== 200 && r.status !== 206) {
                return { ok: false, status: r.status, error: r.error, url: cur };
            }
            var ct = getHeader(r.headers, 'content-type').toLowerCase();
            if (ct.indexOf('text/html') >= 0 || ct.indexOf('application/json') >= 0 || ct.indexOf('text/plain') >= 0) {
                return { ok: false, status: r.status, error: 'non-audio-content-type', url: cur };
            }
            var totalBytes = 0;
            var cr = getHeader(r.headers, 'content-range');
            var crM = /\/(\d+)\s*$/.exec(cr);
            if (crM) totalBytes = parseInt(crM[1], 10) || 0;
            else if (r.status === 200) totalBytes = parseInt(getHeader(r.headers, 'content-length') || '0', 10) || 0;
            if (totalBytes > 0 && (totalBytes < MIN_MEDIA_BYTES || totalBytes > MAX_MEDIA_BYTES)) {
                return { ok: false, status: r.status, error: 'bad-size', url: cur };
            }

            var b = r.body || '';
            var format = '', mimeType = ct.split(';')[0] || '';
            if ((b.length >= 8 && b.substring(4, 8) === 'ftyp') || ct.indexOf('mp4') >= 0 || ct.indexOf('m4a') >= 0 || ct.indexOf('aac') >= 0) {
                format = 'm4a';
                mimeType = 'audio/mp4';
            } else if (ct.indexOf('webm') >= 0 || ct.indexOf('opus') >= 0 || ct.indexOf('ogg') >= 0 || b.indexOf('OggS') === 0) {
                format = 'webm';
                mimeType = ct.indexOf('ogg') >= 0 ? 'audio/ogg' : 'audio/webm';
            } else if (b.indexOf('ID3') === 0 || ct.indexOf('mpeg') >= 0 || ct.indexOf('mp3') >= 0) {
                format = 'mp3';
                mimeType = 'audio/mpeg';
            } else if (ct.indexOf('audio/') === 0 || ct.indexOf('application/octet-stream') === 0) {
                format = 'm4a';
                mimeType = 'audio/mp4';
            } else {
                return { ok: false, status: r.status, error: 'unknown-format', url: cur };
            }

            return {
                ok: true, status: r.status, url: cur,
                format: format, mimeType: mimeType,
                totalBytes: totalBytes || undefined
            };
        }
        return null;
    }

    // ------------------------------------------------------------------ text normalization & upgraded matcher

    function normText(v) {
        var s = decodeHtml(v);
        if (typeof s.normalize === 'function') { try { s = s.normalize('NFKD'); } catch (e) {} }
        s = s.replace(ACCENTS_RE, '').toLowerCase();
        s = s.replace(/&/g, ' and ').replace(/[\u2018\u2019\u02bc\u00b4]/g, "'").replace(PUNCT_RE, ' ');
        return trim(s.replace(/\s+/g, ' '));
    }

    function squashText(v) { return normText(v).replace(/\s+/g, ''); }

    function hasCjk(s) { return CJK_RE.test(s || ''); }

    function normalizeBrackets(s) {
        return String(s || '')
            .replace(/\uff08/g, '(').replace(/\uff09/g, ')')
            .replace(/[\u3010\u300c\u300e\u300a]/g, '[')
            .replace(/[\u3011\u300d\u300f\u300b]/g, ']')
            .replace(/\uff5c/g, '|');
    }

    function splitScriptParts(s) {
        var str = trim(decodeHtml(s).replace(/\s*-\s*topic$/i, '').replace(/vevo$/i, ''));
        if (!str) return [];
        var out = [], cur = '', prevCjk = null;
        for (var i = 0; i < str.length; i++) {
            var ch = str.charAt(i);
            var isSpace = /\s/.test(ch);
            if (isSpace) {
                cur += ch;
                continue;
            }
            var isC = CJK_RE.test(ch);
            if (prevCjk !== null && isC !== prevCjk && trim(cur)) {
                out.push(normText(cur));
                cur = ch;
            } else {
                cur += ch;
            }
            prevCjk = isC;
        }
        if (trim(cur)) out.push(normText(cur));
        return out.filter ? out.filter(function (x) { return !!x; }) : out;
    }

    function cleanTitle(v) {
        var s = normalizeBrackets(decodeHtml(v));
        s = s.replace(/[\(\[\{]\s*([^\)\]\}]*)\s*[\)\]\}]/g, function (full, inner) {
            var ni = normText(inner);
            if (!ni) return ' ';
            if (/\b(feat|ft|featuring|with|from|official|music video|mv|lyric|lyrics|audio|video|remaster|remastered|mono|stereo|explicit|clean|radio edit|album version|original mix|bonus|deluxe|anniversary|visualizer|4k|hd|hq|film version|subtitle|subtitles|terjemahan|pin|cn|eng)\b/i.test(ni) ||
                /(\u9ad8\u97f3\u8cea|\u52d5\u614b\u6b4c\u8a5e|\u6b4c\u8a5e|\u6b4c\u8bcd|\u539f\u8072\u7248|\u5b8c\u6574\u7248|\u96fb\u5f71|\u7535\u5f71|\u4e3b\u984c\u66f2|\u7247\u5c3e\u66f2|\u63d2\u66f2|\u6700\u65b0\u5355\u66f2|\u5076\u50cf\u5287)/.test(inner)) {
                return ' ';
            }
            if (hasTerm(ni, HARD_EDITION_TERMS) || hasTerm(ni, SOFT_EDITION_TERMS)) return ' ' + inner + ' ';
            // Keep bracketed title text (e.g. "Artist [ All about you ] Official Music Video")
            return ' ' + inner + ' ';
        });
        s = s.replace(/\s+[-\u2013\u2014]\s+(?:remaster(?:ed)?|radio edit|single version|album version|original version|mono|stereo|explicit|clean|official\s+lyric|official\s+audio|official\s+mv|full\s+audio|full\s+song|from\s+.+|feat\.?\s+.+|ft\.?\s+.+|with\s+.+)$/i, ' ');
        s = s.replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.*$/i, ' ');
        var out = normText(s);
        var changed = true;
        while (changed) {
            changed = false;
            for (var i = 0; i < NOISE_SUFFIXES.length; i++) {
                var tail = ' ' + NOISE_SUFFIXES[i];
                if (out.length > tail.length && out.slice(-tail.length) === tail) {
                    out = trim(out.slice(0, -tail.length));
                    changed = true;
                }
            }
        }
        return out;
    }

    function hasTerm(norm, list) {
        if (!norm) return false;
        var pad = ' ' + norm + ' ';
        for (var i = 0; i < list.length; i++) if (pad.indexOf(' ' + list[i] + ' ') >= 0) return true;
        return false;
    }

    function hasForbiddenEdition(reqNorm, candRawTitle) {
        var candNorm = normText(candRawTitle);
        if (/originally\s+perf(?:or)?med\s+by/i.test(candRawTitle || '')) return true;
        var reqPad = ' ' + reqNorm + ' ', candPad = ' ' + candNorm + ' ';
        for (var i = 0; i < HARD_EDITION_TERMS.length; i++) {
            var t = ' ' + HARD_EDITION_TERMS[i] + ' ';
            if (candPad.indexOf(t) >= 0 && reqPad.indexOf(t) < 0) return true;
        }
        return MULTILINGUAL_EDITION_RE.test(candNorm) && !MULTILINGUAL_EDITION_RE.test(reqNorm);
    }

    function extractArtists(raw) {
        var out = [], seen = {};
        function add(name) {
            if (!name) return;
            var parts = String(name).split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\band\b|\bx\b|\u3001|\/)\s*/i);
            for (var i = 0; i < parts.length; i++) {
                var n = trim(decodeHtml(parts[i])), k = normText(n);
                if (k && !seen[k]) { seen[k] = 1; out.push(n); }
            }
        }
        if (raw && isArray(raw.artists)) {
            for (var i = 0; i < raw.artists.length; i++) {
                var a = raw.artists[i];
                if (typeof a === 'string') add(a);
                else if (a && a.name) add(a.name);
            }
        }
        if (raw && raw.artist) add(raw.artist);
        return out;
    }

    function normalizeTrack(raw) {
        if (!raw) return null;
        var artists = extractArtists(raw);
        var durMs = Number(raw.durationMs || 0);
        if (!durMs && raw.duration) durMs = Number(raw.duration) > 1000 ? Number(raw.duration) : Number(raw.duration) * 1000;
        var title = trim(decodeHtml(raw.title || raw.name || ''));
        var album = trim(decodeHtml(raw.album && typeof raw.album === 'object' ? (raw.album.name || '') : (raw.album || '')));
        var key = raw.uri ? ('uri:' + String(raw.uri)) :
            (raw.id ? ('id:' + String(raw.id)) : ('ta:' + normText(artists[0] || '') + '::' + cleanTitle(title)));
        return {
            id: raw.id ? String(raw.id) : '',
            uri: raw.uri ? String(raw.uri) : '',
            title: title, coreTitle: cleanTitle(title), normTitle: normText(title),
            artist: artists.join(', '), primaryArtist: artists[0] || '', artists: artists,
            album: album, durationMs: Math.max(0, Math.round(durMs)),
            durationSec: durMs > 0 ? Math.round(durMs / 1000) : 0,
            cacheKey: key
        };
    }

    function jaroWinkler(s1, s2) {
        if (s1 === s2) return 1;
        if (!s1 || !s2) return 0;
        var l1 = s1.length, l2 = s2.length;
        var dist = Math.max(0, Math.floor(Math.max(l1, l2) / 2) - 1);
        var m1 = new Array(l1), m2 = new Array(l2), matches = 0;
        for (var i = 0; i < l1; i++) {
            var st = Math.max(0, i - dist), en = Math.min(i + dist + 1, l2);
            for (var j = st; j < en; j++) {
                if (m2[j] || s1.charAt(i) !== s2.charAt(j)) continue;
                m1[i] = true; m2[j] = true; matches++; break;
            }
        }
        if (!matches) return 0;
        var t = 0, k = 0;
        for (var x = 0; x < l1; x++) {
            if (!m1[x]) continue;
            while (!m2[k]) k++;
            if (s1.charAt(x) !== s2.charAt(k)) t++;
            k++;
        }
        var jaro = ((matches / l1) + (matches / l2) + ((matches - t / 2) / matches)) / 3, p = 0;
        for (var q = 0; q < Math.min(4, l1, l2); q++) { if (s1.charAt(q) === s2.charAt(q)) p++; else break; }
        return jaro + p * 0.1 * (1 - jaro);
    }

    function artistMatches(reqArtists, candArtistOrChannel) {
        if (!reqArtists.length) return false;
        var cList = isArray(candArtistOrChannel) ? candArtistOrChannel : extractArtists({ artist: String(candArtistOrChannel || '') });
        for (var c = 0; c < cList.length; c++) {
            var cRaw = String(cList[c]).replace(/\s*-\s*topic$/i, '').replace(/vevo$/i, '');
            var cn = normText(cRaw);
            var cs = cn.replace(/\s+/g, '');
            if (!cn) continue;
            var cParts = hasCjk(cRaw) ? splitScriptParts(cRaw) : null;
            for (var i = 0; i < reqArtists.length; i++) {
                var rRaw = String(reqArtists[i]);
                var rn = normText(rRaw), rs = squashText(rRaw);
                if (!rn) continue;
                if (rn === cn || rs === cs) return true;
                var sh = rn.length <= cn.length ? rn : cn, lg = rn.length <= cn.length ? cn : rn;
                if (sh.length >= 4 && lg.indexOf(sh + ' ') === 0) return true;
                if (jaroWinkler(rn, cn) >= 0.90) return true;
                // Handle reversed/unspaced bilingual CJK + Latin artists (e.g. "閻奕格 Janice Yan" vs "Janice Yan閻奕格")
                if (cParts && cParts.length && hasCjk(rRaw)) {
                    var rParts = splitScriptParts(rRaw);
                    for (var rp = 0; rp < rParts.length; rp++) {
                        var rt = rParts[rp];
                        var rtMin = hasCjk(rt) ? 2 : 4;
                        if (rt.length < rtMin) continue;
                        for (var cp = 0; cp < cParts.length; cp++) {
                            var ct = cParts[cp];
                            if (rt === ct || rt.replace(/\s+/g, '') === ct.replace(/\s+/g, '')) return true;
                        }
                    }
                }
            }
        }
        return false;
    }

    function parseYtTitleParts(rawTitle, reqArtists) {
        var decoded = normalizeBrackets(decodeHtml(rawTitle));
        var altTitles = [];
        var artistHint = '';
        var hasStructured = false;

        // Capture bracketed segments as candidate song titles (e.g. "閻奕格 Janice Yan [ All about you ] Official Music Video")
        var brRe = /\[\s*([^\[\]]{2,80}?)\s*\]/g, bm;
        while ((bm = brRe.exec(decoded)) !== null) {
            var inner = trim(bm[1]);
            if (inner) {
                altTitles.push(inner);
                if (!artistHint && bm.index > 1) {
                    var beforeBr = trim(decoded.slice(0, bm.index).replace(/[-\u2013\u2014|]+$/, ''));
                    if (beforeBr && artistMatches(reqArtists, beforeBr)) artistHint = beforeBr;
                }
                hasStructured = true;
            }
        }

        // Split on pipe (ASCII or normalized full-width ｜) and CJK lyric-channel ' l ' separator
        if (decoded.indexOf('|') >= 0 || /\s+l\s+/.test(decoded)) {
            hasStructured = true;
            var segs = decoded.split(/\s*\|\s*|\s+l\s+/);
            var cleanSegs = [];
            for (var s = 0; s < segs.length; s++) {
                var part = trim(segs[s]);
                if (!part) continue;
                if (!artistHint && artistMatches(reqArtists, part)) artistHint = part;
                cleanSegs.push(part);
                altTitles.push(part);
            }
            for (var i = 0; i < Math.min(2, cleanSegs.length); i++) {
                var sub = stripDashOrBy(cleanSegs[i], reqArtists);
                if (sub.artistHint && !artistHint) artistHint = sub.artistHint;
                var subCore = cleanTitle(sub.title);
                if (subCore && subCore.length >= 2) {
                    altTitles.push(sub.title);
                    return { title: sub.title, artistHint: artistHint, altTitles: altTitles };
                }
            }
        }

        var d = stripDashOrBy(decoded, reqArtists);
        if (d.artistHint && !artistHint) artistHint = d.artistHint;
        if (d.title !== decoded) altTitles.push(d.title);
        return { title: d.title, artistHint: artistHint, altTitles: hasStructured ? altTitles : null };
    }

    function stripDashOrBy(decoded, reqArtists) {
        var m = /^([^-\u2013\u2014]{2,60})\s*[-\u2013\u2014]\s+(.+)$/.exec(decoded);
        if (m && artistMatches(reqArtists, trim(m[1]))) return { title: trim(m[2]), artistHint: trim(m[1]) };
        var mDashNoSpace = /^([^-\u2013\u2014]{2,40})[-\u2013\u2014]\s*(.+)$/.exec(decoded);
        if (mDashNoSpace && artistMatches(reqArtists, trim(mDashNoSpace[1]))) return { title: trim(mDashNoSpace[2]), artistHint: trim(mDashNoSpace[1]) };
        var mBy = /^(.+?)\s+by\s+([^()\[\]]{2,60})(?:\s*[\(\[].*)?$/i.exec(decoded);
        if (mBy && artistMatches(reqArtists, trim(mBy[2]))) return { title: trim(mBy[1]), artistHint: trim(mBy[2]) };
        return { title: decoded, artistHint: '' };
    }

    function titleCreditsArtist(rawTitle, reqArtists) {
        var normFull = ' ' + normText(rawTitle) + ' ';
        for (var i = 0; i < reqArtists.length; i++) {
            var rn = normText(reqArtists[i]);
            if (rn && rn.length >= 3 && normFull.indexOf(' ' + rn + ' ') >= 0) return true;
        }
        return false;
    }

    function isLabelChannel(name) {
        return !!name && LABEL_CHANNEL_RE.test(trim(decodeHtml(name)));
    }

    function topicSnippetMatchesArtist(reqArtists, snippet) {
        if (!snippet || !reqArtists || !reqArtists.length) return false;
        var clean = String(snippet).replace(/[\u2026]+|\.{3,}/g, ' ');
        var parts = clean.split(/\s*[\u00b7\u2022,|\/\u3001]\s*/);
        var cleaned = [];
        for (var i = 0; i < parts.length; i++) {
            var p = trim(parts[i]);
            if (p) cleaned.push(p);
        }
        return cleaned.length > 0 && artistMatches(reqArtists, cleaned);
    }

    function scoreCandidate(track, cand, forDownload) {
        if (!cand || !cand.title) return -1;
        var rawTitle = String(cand.title);
        if (hasForbiddenEdition(track.normTitle, rawTitle)) return -1;

        var parsed = cand.isYtWeb ? parseYtTitleParts(rawTitle, track.artists) : { title: rawTitle, artistHint: '', altTitles: null };
        var candCore = cleanTitle(parsed.title);
        var titleSim = jaroWinkler(track.coreTitle, candCore);
        var reqHasCjk = hasCjk(track.coreTitle);

        // Bilingual CJK MV titles (e.g. "欲落未落 almost but still here" vs "欲落未落")
        if (reqHasCjk && track.coreTitle.length >= 2 && candCore.indexOf(track.coreTitle + ' ') === 0) {
            titleSim = Math.max(titleSim, 0.96);
            candCore = track.coreTitle;
        }

        // Check pipe-separated, ' l '-separated, and bracketed segments for best title match
        if (parsed.altTitles && titleSim < 0.86) {
            for (var p = 0; p < parsed.altTitles.length; p++) {
                var pc = cleanTitle(parsed.altTitles[p]);
                var ps = jaroWinkler(track.coreTitle, pc);
                if (reqHasCjk && track.coreTitle.length >= 2 && pc.indexOf(track.coreTitle + ' ') === 0) {
                    ps = Math.max(ps, 0.96);
                    pc = track.coreTitle;
                }
                if (ps > titleSim) { titleSim = ps; candCore = pc; }
            }
        }

        var aList = isArray(cand.artists) ? cand.artists.slice() : [];
        if (cand.artist) aList.push(cand.artist);
        var viaChannel = artistMatches(track.artists, aList);
        if (!viaChannel && cand.isYtWeb && cand.isTopic && cand.snippet) {
            viaChannel = topicSnippetMatchesArtist(track.artists, cand.snippet);
        }
        var viaTitleOnly = !viaChannel && cand.isYtWeb && (!!parsed.artistHint || titleCreditsArtist(rawTitle, track.artists));
        if (!viaChannel && !viaTitleOnly) return -1;

        var isTrustedLabel = !!(cand.isYtWeb && isLabelChannel(cand.artist));
        var isUnverifiedTitleOnly = viaTitleOnly && !cand.isVerified && !cand.isTopic && !isTrustedLabel;

        // Unverified fan channels matched only by artist text in the title must have an exact title match
        if (isUnverifiedTitleOnly) {
            if (candCore !== track.coreTitle) return -1;
        } else if (candCore !== track.coreTitle && titleSim < 0.86) {
            return -1;
        }

        var durScore = 0;
        if (track.durationSec > 0 && cand.durationSec > 0) {
            var diff = cand.durationSec - track.durationSec;
            if (isUnverifiedTitleOnly && Math.abs(diff) > 5.2) return -1;
            if (forDownload) {
                if (diff < -5.2 || diff > 15.2) return -1;
            } else {
                var maxDiff = (cand.isVerified || cand.isTopic) ? 20 : 12;
                if (Math.abs(diff) > maxDiff) return -1;
            }
            durScore = Math.max(0, 25 - Math.abs(diff));
        } else if (cand.isYtWeb && !cand.durationSec) return -1;

        var score = Math.round(titleSim * 100) + durScore;
        if (candCore === track.coreTitle) score += 30;
        if (cand.isTopic) score += 35;
        if (cand.isVerified) score += 28;
        if (isTrustedLabel) score += 12;
        if (isUnverifiedTitleOnly) score -= 30;
        if (/\bofficial\s+audio\b|\bfull\s+audio\b/i.test(rawTitle)) score += 18;
        else if (/\bofficial\s+lyric/i.test(rawTitle)) score += 14;
        else if (/\bofficial\s+(?:music\s+)?video\b|\bofficial\s+mv\b/i.test(rawTitle)) score += 10;
        if (cand.album && track.album && normText(cand.album) === normText(track.album)) score += 10;
        if (hasTerm(normText(rawTitle), SOFT_EDITION_TERMS) && !hasTerm(track.normTitle, SOFT_EDITION_TERMS)) score -= 45;
        return score;
    }

    function pickBest(track, items, mapper, forDownload) {
        var top = pickTop(track, items, mapper, forDownload, 1);
        return top.length ? top[0] : null;
    }

    function pickTop(track, items, mapper, forDownload, limit) {
        if (!isArray(items) || !items.length) return [];
        var scored = [], seen = {};
        for (var i = 0; i < items.length; i++) {
            var c = mapper ? mapper(items[i]) : items[i];
            if (!c || !c.id || seen[c.id]) continue;
            var sc = scoreCandidate(track, c, forDownload);
            if (sc > 0) { seen[c.id] = 1; c._score = sc; scored.push(c); }
        }
        scored.sort(function (a, b) { return b._score - a._score; });
        return scored.slice(0, limit || 3);
    }

    // ------------------------------------------------------------------ pure ES5 DES-ECB (JioSaavn)

    var PC1 = [57,49,41,33,25,17,9,1,58,50,42,34,26,18,10,2,59,51,43,35,27,19,11,3,60,52,44,36,63,55,47,39,31,23,15,7,62,54,46,38,30,22,14,6,61,53,45,37,29,21,13,5,28,20,12,4];
    var PC2 = [14,17,11,24,1,5,3,28,15,6,21,10,23,19,12,4,26,8,16,7,27,20,13,2,41,52,31,37,47,55,30,40,51,45,33,48,44,49,39,56,34,53,46,42,50,36,29,32];
    var SHIFTS = [1,1,2,2,2,2,2,2,1,2,2,2,2,2,2,1];
    var IP = [58,50,42,34,26,18,10,2,60,52,44,36,28,20,12,4,62,54,46,38,30,22,14,6,64,56,48,40,32,24,16,8,57,49,41,33,25,17,9,1,59,51,43,35,27,19,11,3,61,53,45,37,29,21,13,5,63,55,47,39,31,23,15,7];
    var FP = [40,8,48,16,56,24,64,32,39,7,47,15,55,23,63,31,38,6,46,14,54,22,62,30,37,5,45,13,53,21,61,29,36,4,44,12,52,20,60,28,35,3,43,11,51,19,59,27,34,2,42,10,50,18,58,26,33,1,41,9,49,17,57,25];
    var EXP = [32,1,2,3,4,5,4,5,6,7,8,9,8,9,10,11,12,13,12,13,14,15,16,17,16,17,18,19,20,21,20,21,22,23,24,25,24,25,26,27,28,29,28,29,30,31,32,1];
    var PERM = [16,7,20,21,29,12,28,17,1,15,23,26,5,18,31,10,2,8,24,14,32,27,3,9,19,13,30,6,22,11,4,25];
    var SBOX = [
        [14,4,13,1,2,15,11,8,3,10,6,12,5,9,0,7,0,15,7,4,14,2,13,1,10,6,12,11,9,5,3,8,4,1,14,8,13,6,2,11,15,12,9,7,3,10,5,0,15,12,8,2,4,9,1,7,5,11,3,14,10,0,6,13],
        [15,1,8,14,6,11,3,4,9,7,2,13,12,0,5,10,3,13,4,7,15,2,8,14,12,0,1,10,6,9,11,5,0,14,7,11,10,4,13,1,5,8,12,6,9,3,2,15,13,8,10,1,3,15,4,2,11,6,7,12,0,5,14,9],
        [10,0,9,14,6,3,15,5,1,13,12,7,11,4,2,8,13,7,0,9,3,4,6,10,2,8,5,14,12,11,15,1,13,6,4,9,8,15,3,0,11,1,2,12,5,10,14,7,1,10,13,0,6,9,8,7,4,15,14,3,11,5,2,12],
        [7,13,14,3,0,6,9,10,1,2,8,5,11,12,4,15,13,8,11,5,6,15,0,3,4,7,2,12,1,10,14,9,10,6,9,0,12,11,7,13,15,1,3,14,5,2,8,4,3,15,0,6,10,1,13,8,9,4,5,11,12,7,2,14],
        [2,12,4,1,7,10,11,6,8,5,3,15,13,0,14,9,14,11,2,12,4,7,13,1,5,0,15,10,3,9,8,6,4,2,1,11,10,13,7,8,15,9,12,5,6,3,0,14,11,8,12,7,1,14,2,13,6,15,0,9,10,4,5,3],
        [12,1,10,15,9,2,6,8,0,13,3,4,14,7,5,11,10,15,4,2,7,12,9,5,6,1,13,14,0,11,3,8,9,14,15,5,2,8,12,3,7,0,4,10,1,13,11,6,4,3,2,12,9,5,15,10,11,14,1,7,6,0,8,13],
        [4,11,2,14,15,0,8,13,3,12,9,7,5,10,6,1,13,0,11,7,4,9,1,10,14,3,5,12,2,15,8,6,1,4,11,13,12,3,7,14,10,15,6,8,0,5,9,2,6,11,13,8,1,4,10,7,9,5,0,15,14,2,3,12],
        [13,2,8,4,6,15,11,1,10,9,3,14,5,0,12,7,1,15,13,8,10,3,7,4,12,5,6,11,0,14,9,2,7,11,4,1,9,12,14,2,0,6,10,13,15,3,5,8,2,1,14,7,4,10,8,13,15,12,9,0,3,5,6,11]
    ];
    function toBits(b) { var o = []; for (var i = 0; i < b.length; i++) for (var k = 7; k >= 0; k--) o.push((b[i] >> k) & 1); return o; }
    function toBytes(b) { var o = []; for (var i = 0; i < b.length; i += 8) { var v = 0; for (var k = 0; k < 8; k++) v = (v << 1) | b[i + k]; o.push(v); } return o; }
    function permute(a, t) { var o = new Array(t.length); for (var i = 0; i < t.length; i++) o[i] = a[t[i] - 1]; return o; }
    function rotl(a, n) { return a.slice(n).concat(a.slice(0, n)); }
    function desSubkeys(kb) { var pk = permute(toBits(kb), PC1), c = pk.slice(0, 28), d = pk.slice(28), keys = []; for (var i = 0; i < 16; i++) { c = rotl(c, SHIFTS[i]); d = rotl(d, SHIFTS[i]); keys.push(permute(c.concat(d), PC2)); } return keys; }
    function feistel(r, k) {
        var e = permute(r, EXP), out = [];
        for (var i = 0; i < 8; i++) {
            var b = []; for (var j = 0; j < 6; j++) b.push(e[i * 6 + j] ^ k[i * 6 + j]);
            var val = SBOX[i][((b[0] << 1) | b[5]) * 16 + ((b[1] << 3) | (b[2] << 2) | (b[3] << 1) | b[4])];
            for (var s = 3; s >= 0; s--) out.push((val >> s) & 1);
        }
        return permute(out, PERM);
    }
    function desBlock(bl, keys) {
        var b = permute(toBits(bl), IP), l = b.slice(0, 32), r = b.slice(32);
        for (var i = 15; i >= 0; i--) { var t = r, f = feistel(t, keys[i]), nr = new Array(32); for (var j = 0; j < 32; j++) nr[j] = l[j] ^ f[j]; l = t; r = nr; }
        return toBytes(permute(r.concat(l), FP));
    }
    function b64Bytes(s) {
        var alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', clean = String(s || '').replace(/[^A-Za-z0-9+/=]/g, ''), out = [];
        for (var i = 0; i < clean.length; i += 4) {
            var c1 = alpha.indexOf(clean.charAt(i)), c2 = alpha.indexOf(clean.charAt(i + 1));
            var c3 = alpha.indexOf(clean.charAt(i + 2)), c4 = alpha.indexOf(clean.charAt(i + 3));
            if (c1 < 0 || c2 < 0) break;
            out.push((c1 << 2) | (c2 >> 4));
            if (c3 >= 0) out.push(((c2 & 15) << 4) | (c3 >> 2));
            if (c4 >= 0) out.push(((c3 & 3) << 6) | c4);
        }
        return out;
    }
    var jioKeys = null;
    function jioDesDecrypt(b64) {
        if (!b64) return '';
        try {
            var data = b64Bytes(b64);
            if (!data.length || data.length % 8 !== 0) return '';
            if (!jioKeys) { var kb = []; for (var k = 0; k < JIOSAAVN_DES_KEY.length; k++) kb.push(JIOSAAVN_DES_KEY.charCodeAt(k)); jioKeys = desSubkeys(kb); }
            var plain = [];
            for (var i = 0; i < data.length; i += 8) { var dec = desBlock(data.slice(i, i + 8), jioKeys); for (var j = 0; j < dec.length; j++) plain.push(dec[j]); }
            var pad = plain[plain.length - 1];
            if (pad >= 1 && pad <= 8) plain = plain.slice(0, plain.length - pad);
            var url = ''; for (var m = 0; m < plain.length; m++) url += String.fromCharCode(plain[m]);
            url = trim(url).replace(/^http:\/\//i, 'https://');
            return /^https:\/\//i.test(url) ? url : '';
        } catch (e) { return ''; }
    }

    // ------------------------------------------------------------------ format helpers

    function formatAudioAnswer(probe, meta) {
        var out = {
            url: probe.url,
            mimeType: probe.mimeType,
            durationMs: meta.durationMs || undefined,
            expiresInMs: extractUrlExpiresInMs(probe.url),
            codec: meta.codec || (probe.format === 'm4a' ? 'aac' : probe.format)
        };
        if (out.codec === 'opus') out.source = 'Opus · ' + (meta.kbps || 130) + ' kbps';
        else if (probe.format === 'mp3') out.source = 'MP3 · ' + (meta.kbps || 320) + ' kbps';
        else out.source = 'AAC · ' + (meta.kbps || 128) + ' kbps';
        var sh = sanitizeHeaders(meta.headers);
        if (sh) out.headers = sh;
        return out;
    }

    function formatDownloadEntry(probe, meta) {
        if (probe.format !== 'm4a' && probe.format !== 'mp3') return null;
        var entry = {
            url: probe.url, format: probe.format,
            provider: meta.provider || 'UltraStream Instant',
            isrcMatched: false
        };
        if (probe.totalBytes) entry.sizeHint = probe.totalBytes;
        var sh = sanitizeHeaders(meta.headers);
        if (sh) entry.headers = sh;
        return entry;
    }

    // ------------------------------------------------------------------ Lane 1: YouTube

    function parseDurText(text) {
        if (!/^\d{1,3}:\d{2}(?::\d{2})?$/.test(text || '')) return 0;
        var p = text.split(':'), s = 0;
        for (var i = 0; i < p.length; i++) s = s * 60 + Number(p[i]);
        return s;
    }

    function parseYtWebSearch(data) {
        var seen = {}, hits = [];
        function walk(node, depth) {
            if (!node || typeof node !== 'object' || depth > 22) return;
            var vr = node.videoRenderer;
            if (vr && /^[a-zA-Z0-9_-]{11}$/.test(vr.videoId || '') && !seen[vr.videoId]) {
                var tRuns = (vr.title && vr.title.runs) || [], oRuns = (vr.ownerText && vr.ownerText.runs) || [];
                var title = '', owner = '';
                for (var i = 0; i < tRuns.length; i++) title += tRuns[i].text || '';
                for (var j = 0; j < oRuns.length; j++) owner += oRuns[j].text || '';
                var durSec = parseDurText((vr.lengthText && vr.lengthText.simpleText) || '');
                var badges = vr.ownerBadges || [], isVerified = false;
                for (var b = 0; b < badges.length; b++) {
                    if (((badges[b] && badges[b].metadataBadgeRenderer && badges[b].metadataBadgeRenderer.style) || '') === 'BADGE_STYLE_TYPE_VERIFIED_ARTIST') {
                        isVerified = true;
                    }
                }
                var snippet = '';
                var dms = vr.detailedMetadataSnippets;
                if (isArray(dms) && dms.length && dms[0] && dms[0].snippetText && isArray(dms[0].snippetText.runs)) {
                    var sr = dms[0].snippetText.runs;
                    for (var sri = 0; sri < sr.length; sri++) snippet += sr[sri].text || '';
                } else if (vr.descriptionSnippet && isArray(vr.descriptionSnippet.runs)) {
                    var dr = vr.descriptionSnippet.runs;
                    for (var dri = 0; dri < dr.length; dri++) snippet += dr[dri].text || '';
                }
                if (title && owner && durSec > 0) {
                    var cleanOwner = trim(owner.replace(/\s+and\s+\d+\s+more$/i, ''));
                    seen[vr.videoId] = 1;
                    hits.push({
                        id: vr.videoId, title: title, artist: cleanOwner || owner, artists: [cleanOwner || owner],
                        durationSec: durSec, isYtWeb: true, isVerified: isVerified,
                        isTopic: /\s*-\s*topic$/i.test(owner),
                        snippet: snippet
                    });
                }
            }
            var keys = Object.keys(node);
            for (var k = 0; k < keys.length; k++) walk(node[keys[k]], depth + 1);
        }
        walk(data, 0);
        return hits;
    }

    function isVisitorDataFresh(entry) {
        return !!(entry && typeof entry.vd === 'string' && entry.vd.length > 10 &&
            (nowMs() - (entry.ts || 0)) < VISITOR_TTL_MS);
    }

    function getYtVisitorData(deadlineMs, isBackgroundStatus) {
        if (isVisitorDataFresh(memYtSession)) return memYtSession.vd;
        var stored = storageGet(KEY_YT_VD);
        if (isVisitorDataFresh(stored)) {
            memYtSession = stored;
            return stored.vd;
        }
        if (isBackgroundStatus) {
            var failUntil = Number(storageGet(KEY_YT_VD_STATUS_FAIL) || 0);
            if (failUntil && nowMs() < failUntil) return '';
        }
        var r = httpReq({
            url: YTM_API_BASE + 'visitor_id?prettyPrint=false',
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'User-Agent': UA_VISIONOS, 'X-Goog-Api-Format-Version': '2' },
            body: JSON.stringify({
                context: {
                    client: {
                        clientName: 'VISIONOS', clientVersion: '1.02', deviceMake: 'Apple',
                        deviceModel: 'RealityDevice17,1', osName: 'visionOS', osVersion: '26.5.23O471',
                        platform: 'MOBILE', hl: 'en', gl: 'US'
                    }
                }
            }),
            timeout: 1500
        }, deadlineMs);
        if (r.ok) {
            var d = safeJson(r.body), vd = d && d.responseContext && d.responseContext.visitorData;
            if (typeof vd === 'string' && vd.length > 10 && vd.length < 4096) {
                memYtSession = { vd: vd, ts: nowMs() };
                storageSet(KEY_YT_VD, memYtSession);
                storageRemove(KEY_YT_VD_STATUS_FAIL);
                return vd;
            }
        }
        if (isBackgroundStatus && r.error !== 'deadline-passed') {
            storageSet(KEY_YT_VD_STATUS_FAIL, nowMs() + VISITOR_FAIL_COOLDOWN_MS);
        }
        return '';
    }

    function extractYtStream(playerData, expectedId, track, forDownload, ua) {
        if (!playerData || typeof playerData !== 'object') return null;
        if ((playerData.playabilityStatus || {}).status !== 'OK') return null;
        var vd = playerData.videoDetails || {};
        if (vd.isLiveContent) return null;
        if (expectedId && vd.videoId && vd.videoId !== expectedId) return null;
        var durSec = Number(vd.lengthSeconds || 0);
        if (track.durationSec > 0 && durSec > 0) {
            var diff = durSec - track.durationSec;
            if (forDownload ? (diff < -5.2 || diff > 15.2) : (Math.abs(diff) > 20)) return null;
        }
        var fmts = (playerData.streamingData || {}).adaptiveFormats || [], list = [];
        for (var i = 0; i < fmts.length; i++) {
            var f = fmts[i];
            if (!f || !f.url || f.signatureCipher || f.cipher) continue;
            if (f.drmFamilies && f.drmFamilies.length) continue;
            if (f.audioTrack && f.audioTrack.audioIsDefault === false) continue;
            var mt = String(f.mimeType || '').toLowerCase();
            var isMp4 = /^audio\/mp4\s*;.*mp4a\./.test(mt);
            var isWebm = !forDownload && /^audio\/webm\s*;.*opus/.test(mt);
            if (!isMp4 && !isWebm) continue;
            if (!/^https:\/\/[^/?#@\\]+\.googlevideo\.com\/videoplayback\?/.test(f.url)) continue;
            var clen = Number(f.contentLength || 0);
            if (clen > 0 && (clen < MIN_MEDIA_BYTES || clen > MAX_MEDIA_BYTES)) continue;
            var br = Number(f.averageBitrate || f.bitrate || 0);
            list.push({
                url: f.url, isMp4: isMp4, codec: isMp4 ? 'aac' : 'opus', bitrate: br,
                kbps: br > 0 ? Math.round(br / 1000) : 128,
                durationMs: durSec > 0 ? durSec * 1000 : (track.durationMs || undefined),
                headers: { 'User-Agent': ua }, provider: 'YouTube'
            });
        }
        if (!list.length) return null;
        list.sort(function (a, b) {
            if (a.isMp4 !== b.isMp4 && Math.abs(a.bitrate - b.bitrate) < 24000) return a.isMp4 ? -1 : 1;
            return b.bitrate - a.bitrate;
        });
        return list[0];
    }

    function searchYtCandidates(track, queryText, forDownload, deadlineMs) {
        var sr = httpReq({
            url: YT_WEB_SEARCH_URL,
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'User-Agent': UA_WEB },
            body: JSON.stringify({
                context: { client: { clientName: 'WEB', clientVersion: '2.20260401.00.00', hl: 'en', gl: 'US' } },
                query: queryText
            }),
            timeout: forDownload ? DOWNLOAD_REQ_TIMEOUT_MS : STREAM_REQ_TIMEOUT_MS
        }, deadlineMs);
        if (!sr.ok) {
            if (sr.status === 429 || sr.status >= 500 || sr.status === 0) tripCircuit('youtube', sr.status, sr.error);
            return null;
        }
        var sj = safeJson(sr.body);
        if (!sj) return [];
        clearCircuit('youtube');
        return pickTop(track, parseYtWebSearch(sj), null, forDownload, 3);
    }

    function resolveYoutubeLane(track, forDownload, deadlineMs) {
        if (!isHealthy('youtube')) return null;

        var baseQ = trim((track.coreTitle || track.title) + ' ' + track.primaryArtist);
        var pickedList = searchYtCandidates(track, baseQ + ' official audio', forDownload, deadlineMs);
        if (pickedList === null) return null;
        if (!pickedList.length && (deadlineMs - nowMs()) > 1500) {
            pickedList = searchYtCandidates(track, baseQ, forDownload, deadlineMs) || [];
        }
        if (!pickedList.length) return null;

        var vd = getYtVisitorData(deadlineMs);
        var cpn = nonce(16);
        var specs = [
            { id: 'visionos', ua: UA_VISIONOS, client: { clientName: 'VISIONOS', clientVersion: '1.02', deviceMake: 'Apple', deviceModel: 'RealityDevice17,1', osName: 'visionOS', osVersion: '26.5.23O471', platform: 'MOBILE', hl: 'en', gl: 'US' } },
            { id: 'ios', ua: UA_IOS, client: { clientName: 'IOS', clientVersion: '20.10.4', osName: 'iPhone', osVersion: '18.3.1.22D72', deviceMake: 'Apple', deviceModel: 'iPhone16,2', hl: 'en', gl: 'US' } },
            { id: 'vr', ua: UA_ANDROID_VR, client: { clientName: 'ANDROID_VR', clientVersion: '1.65.10', osName: 'Android', osVersion: '12L', deviceMake: 'Oculus', deviceModel: 'Quest 3', androidSdkVersion: '32', hl: 'en', gl: 'US' } }
        ];
        var lastWinner = memLastYtClient || storageGet(KEY_YT_CLIENT) || '';
        if (lastWinner) {
            specs.sort(function (a, b) { return a.id === lastWinner ? -1 : (b.id === lastWinner ? 1 : 0); });
        }

        var playerReqs = [], playerMeta = [];
        function addPlayerReq(cand, sp) {
            var cc = {};
            for (var ck in sp.client) if (Object.prototype.hasOwnProperty.call(sp.client, ck)) cc[ck] = sp.client[ck];
            if (vd) cc.visitorData = vd;
            playerMeta.push({ cand: cand, spec: sp });
            playerReqs.push({
                url: YTM_API_BASE + 'player?prettyPrint=false&id=' + encodeURIComponent(cand.id) + '&t=' + nonce(12),
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'User-Agent': sp.ua, 'X-Goog-Api-Format-Version': '2' },
                body: JSON.stringify({ context: { client: cc }, videoId: cand.id, cpn: cpn, contentCheckOk: true, racyCheckOk: true }),
                timeout: 2400
            });
        }

        for (var pIdx = 0; pIdx < pickedList.length && playerReqs.length < 3; pIdx++) {
            addPlayerReq(pickedList[pIdx], specs[0]);
        }
        // When only 1 candidate matches, race all 3 InnerTube clients in the same batch (restores v3.0.0 behavior)
        if (pickedList.length === 1) {
            for (var sIdx = 1; sIdx < specs.length && playerReqs.length < 3; sIdx++) {
                addPlayerReq(pickedList[0], specs[sIdx]);
            }
        }

        function tryBatch(reqs, meta) {
            var res = httpBatch(reqs, deadlineMs);
            if (!res || !res.length) return { aborted: true, answer: null };
            var tried = {};
            for (var j = 0; j < res.length; j++) {
                var pr = res[j];
                if (!pr || pr.error || pr.status < 200 || pr.status >= 300) continue;
                var pm = meta[j];
                var stream = extractYtStream(safeJson(pr.body), pm.cand.id, track, forDownload, pm.spec.ua);
                if (!stream) continue;
                var url = stream.url + (stream.url.indexOf('cpn=') < 0 ? '&cpn=' + encodeURIComponent(cpn) : '');
                var dk = url.split('&expire=')[0] + '|' + pm.cand.id;
                if (tried[dk]) continue;
                tried[dk] = 1;
                var probed = probeStream(url, stream.headers, deadlineMs);
                if (probed && probed.ok) {
                    memLastYtClient = pm.spec.id;
                    storageSet(KEY_YT_CLIENT, pm.spec.id);
                    return { aborted: false, answer: forDownload ? formatDownloadEntry(probed, stream) : formatAudioAnswer(probed, stream) };
                }
            }
            return { aborted: false, answer: null };
        }

        var first = tryBatch(playerReqs, playerMeta);
        if (first.answer) return first.answer;
        if (first.aborted) return null;

        // If multi-candidate batch completed normally on specs[0] with zero playable streams, retry #1 on specs[1]
        if (pickedList.length > 1 && specs.length > 1 && (deadlineMs - nowMs()) > 1600) {
            playerReqs = [];
            playerMeta = [];
            addPlayerReq(pickedList[0], specs[1]);
            return tryBatch(playerReqs, playerMeta).answer;
        }
        return null;
    }

    // ------------------------------------------------------------------ Lane 2: JioSaavn (320 kbps AAC)

    function mapJioSaavn(it) {
        if (!it || !it.id) return null;
        var mi = it.more_info || {}, names = [], amap = mi.artistMap || {};
        var prim = isArray(amap.primary_artists) ? amap.primary_artists : [];
        for (var i = 0; i < prim.length; i++) if (prim[i] && prim[i].name) names.push(prim[i].name);
        if (!names.length && isArray(amap.artists)) {
            for (var j = 0; j < amap.artists.length; j++) if (amap.artists[j] && amap.artists[j].name) names.push(amap.artists[j].name);
        }
        if (!mi.encrypted_media_url) return null;
        return {
            id: String(it.id), title: decodeHtml(it.title || it.song || ''),
            artists: names, artist: names.join(', '),
            album: decodeHtml(mi.album || it.album || ''),
            durationSec: Number(mi.duration || it.duration || 0),
            has320: String(mi['320kbps']) === 'true', encUrl: mi.encrypted_media_url
        };
    }

    function resolveJioSaavnLane(track, forDownload, deadlineMs) {
        if (!isHealthy('jiosaavn')) return null;
        var q = trim((track.coreTitle || track.title) + ' ' + track.primaryArtist);
        var sr = httpReq({
            url: JIOSAAVN_API + '?' + encodeQuery({
                __call: 'search.getResults', _format: 'json', _marker: '0',
                api_version: '4', ctx: 'web6dot0', n: '30', p: '1', q: q
            }),
            method: 'GET', headers: JIOSAAVN_HEADERS,
            timeout: forDownload ? DOWNLOAD_REQ_TIMEOUT_MS : STREAM_REQ_TIMEOUT_MS
        }, deadlineMs);
        if (!sr.ok) {
            if (sr.status === 429 || sr.status >= 500 || sr.status === 0) tripCircuit('jiosaavn', sr.status, sr.error);
            return null;
        }
        var sj = safeJson(sr.body);
        var list = sj && (isArray(sj.results) ? sj.results : (isArray(sj.songs) ? sj.songs : []));
        clearCircuit('jiosaavn');
        var picked = pickBest(track, list, mapJioSaavn, forDownload);
        if (!picked) return null;

        var dec = jioDesDecrypt(picked.encUrl);
        if (!dec) return null;
        var candidates = [];
        if (picked.has320) candidates.push({ url: dec.replace(/_96\.mp4(\?|$)/, '_320.mp4$1'), kbps: 320 });
        candidates.push({ url: dec.replace(/_96\.mp4(\?|$)/, '_160.mp4$1'), kbps: 160 });
        candidates.push({ url: dec, kbps: 96 });

        for (var i = 0; i < candidates.length && (deadlineMs - nowMs()) > 150; i++) {
            var c = candidates[i];
            var hdrs = { 'User-Agent': UA_WEB, 'Referer': 'https://www.jiosaavn.com/' };
            var probed = probeStream(c.url, hdrs, deadlineMs);
            if (probed && probed.ok) {
                if (track.durationSec > 0 && probed.totalBytes && c.kbps > 0) {
                    var est = (probed.totalBytes * 8) / (c.kbps * 1000);
                    if (Math.abs(est - track.durationSec) > 35) continue;
                }
                var meta = {
                    codec: 'aac', kbps: c.kbps,
                    durationMs: picked.durationSec ? picked.durationSec * 1000 : (track.durationMs || undefined),
                    headers: hdrs, provider: 'JioSaavn (AAC ' + c.kbps + ')'
                };
                return forDownload ? formatDownloadEntry(probed, meta) : formatAudioAnswer(probed, meta);
            }
        }
        return null;
    }

    // ------------------------------------------------------------------ lane dispatcher

    function runLane(lane, track, forDownload, deadlineMs) {
        if (lane === 'youtube') return resolveYoutubeLane(track, forDownload, deadlineMs);
        if (lane === 'jiosaavn') return resolveJioSaavnLane(track, forDownload, deadlineMs);
        return null;
    }

    function healthyLanes() {
        var out = [];
        if (isHealthy('youtube')) out.push('youtube');
        if (isHealthy('jiosaavn')) out.push('jiosaavn');
        if (!out.length) {
            clearCircuit('youtube');
            clearCircuit('jiosaavn');
            out = ['youtube', 'jiosaavn'];
        }
        return out;
    }

    // ------------------------------------------------------------------ audio-source hook

    myspoti.provide('audio-source', function (rawTrack) {
        try {
            var track = normalizeTrack(rawTrack);
            if (!track || !track.title) return null;

            // Inside a sources.race worker lane
            if (rawTrack && rawTrack.source) {
                return runLane(String(rawTrack.source), track, false, nowMs() + STREAM_BUDGET_TARGET_MS);
            }

            // Root: instant positive cache hit (0ms!) — NO negative miss cache blocking manual taps!
            var cached = cacheGet(track.cacheKey);
            if (cached) {
                log('cache hit (0ms): ' + track.title + ' -> ' + (cached.source || cached.codec));
                return cached;
            }

            var t0 = nowMs();
            var deadline = t0 + STREAM_BUDGET_TARGET_MS;
            var lanes = healthyLanes();
            var result = null;

            if (hasFeature('sources.race') && myspoti.sources && typeof myspoti.sources.race === 'function' && lanes.length > 1) {
                // Pure documented Revera sources.race call (no custom undocumented fields!)
                result = myspoti.sources.race('audio-source', rawTrack, lanes);
            } else {
                for (var i = 0; i < lanes.length && (deadline - nowMs()) > 150 && !result; i++) {
                    result = runLane(lanes[i], track, false, deadline);
                }
            }

            if (result && result.url) {
                cacheSet(track.cacheKey, result, result.expiresInMs || CACHE_TTL_MS);
                delete memPrefetchMiss[track.cacheKey];
                log('resolved in ' + (nowMs() - t0) + 'ms: ' + track.title + ' -> ' + (result.source || result.codec));
                return result;
            }
            return null;
        } catch (e) {
            log('audio-source error: ' + String((e && e.message) || e));
            return null;
        }
    });

    // ------------------------------------------------------------------ download-source hook

    myspoti.provide('download-source', function (rawTrack) {
        try {
            var track = normalizeTrack(rawTrack);
            if (!track || !track.title) return [];

            if (rawTrack && rawTrack.source) {
                var one = runLane(String(rawTrack.source), track, true, nowMs() + DOWNLOAD_BUDGET_TARGET_MS);
                return one ? [one] : [];
            }

            var deadline = nowMs() + DOWNLOAD_BUDGET_TARGET_MS;
            var lanes = healthyLanes();
            // For small downloads we can race both lanes directly; for cd/hi-res run sequentially so
            // Revera's lossless race validator never drops a valid 320 kbps AAC / M4A file.
            if (rawTrack && rawTrack.quality === 'small' && hasFeature('sources.race') && myspoti.sources && typeof myspoti.sources.race === 'function' && lanes.length > 1) {
                var res = myspoti.sources.race('download-source', rawTrack, lanes);
                return res && res.length ? res : [];
            }
            var order = isHealthy('jiosaavn') ? ['jiosaavn', 'youtube'] : lanes;
            for (var i = 0; i < order.length && (deadline - nowMs()) > 150; i++) {
                var r = runLane(order[i], track, true, deadline);
                if (r) return [r];
            }
            return [];
        } catch (e) {
            log('download-source error: ' + String((e && e.message) || e));
            return [];
        }
    });

    // ------------------------------------------------------------------ status (pre-warms YouTube visitorData!)

    myspoti.provide('status', function () {
        // Silently pre-warm or refresh expired YouTube visitorData asynchronously at load/background probe.
        // Revera probes live extensions behind playback requests; failure backs off for 5 min (status only).
        try {
            if (!isVisitorDataFresh(memYtSession) && !isVisitorDataFresh(storageGet(KEY_YT_VD))) {
                getYtVisitorData(nowMs() + 1500, true);
            }
        } catch (e) {}
        return { live: true };
    });

    // ------------------------------------------------------------------ silent queue prefetch

    try {
        myspoti.on('queue', function (evt) {
            if (prefetchInFlight) return;
            if (!evt || !isArray(evt.next) || !evt.next.length) return;
            var nextTrack = normalizeTrack(evt.next[0]);
            if (!nextTrack || !nextTrack.title || cacheGet(nextTrack.cacheKey)) return;
            var pMiss = memPrefetchMiss[nextTrack.cacheKey] || 0;
            if (pMiss && nowMs() < pMiss) return;
            prefetchInFlight = true;
            try {
                var deadline = nowMs() + PREFETCH_BUDGET_TARGET_MS;
                var fastLane = isHealthy('youtube') ? 'youtube' : (isHealthy('jiosaavn') ? 'jiosaavn' : '');
                if (fastLane) {
                    var pref = runLane(fastLane, nextTrack, false, deadline);
                    if (pref && pref.url) cacheSet(nextTrack.cacheKey, pref, pref.expiresInMs || CACHE_TTL_MS);
                    else recordPrefetchMiss(nextTrack.cacheKey);
                }
            } catch (pe) {
                log('prefetch skipped: ' + String((pe && pe.message) || pe));
            } finally {
                prefetchInFlight = false;
            }
        });
    } catch (e) {}
})();
