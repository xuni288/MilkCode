/* MilkCode Desktop - host bridge layer + persistent store + tool implementations.
   Mirrors the APK's local data layer (MEMORY.md / character memory / plans / goals) and
   the tool surface of com.milkcode.agent.model.Agent*ToolCatalog. Runs in WebView2. */
'use strict';

var MC = (typeof window !== 'undefined') ? (window.MC = window.MC || {}) : {};

/* ----------------------------------------------------------------------------
 * 1. Host bridge over chrome.webview.postMessage
 *    cmd values: fetch | abort | fs.read | fs.write | fs.list | fs.delete
 *                | sh.run | sh.kill | fs.readImage
 * -------------------------------------------------------------------------- */
(function () {
  var hasBridge = !!(typeof window !== 'undefined' && window.chrome && window.chrome.webview);
  var pending = {};
  var seq = 1;
  var bound = false;

  MC.hasBridge = function () { return hasBridge; };

  function onMessage(ev) {
    var m = ev && ev.detail !== undefined ? ev.detail : ev && ev.data;
    if (typeof m === 'string') { try { m = JSON.parse(m); } catch (e) { return; } }
    if (!m || !m.type) return;
    if (m.type === 'stream') {
      var ps = pending[m.id];
      if (ps && ps.onStream) ps.onStream(m);
      return;
    }
    if (m.type === 'fetchResult' || m.type === 'fetchError' || m.type === 'hostResult' || m.type === 'hostError') {
      var p = pending[m.id];
      if (!p) return;
      delete pending[m.id];
      if (m.type === 'fetchError' || m.type === 'hostError') p.reject(new Error(m.message || ('host error ' + (m.status || ''))));
      else p.resolve(m);
    } else if (m.type === 'notice') {
      MC.onNotice && MC.onNotice(m.message || '');
    } else if (m.type === 'hostExit') {
      // background process died: notify subscriber
      if (MC.onProcExit) MC.onProcExit(m.id, m.code);
    }
  }

  MC.bindBridge = function () {
    if (!hasBridge || bound) return;
    bound = true;
    window.chrome.webview.addEventListener('message', onMessage);
  };

  MC.rawPost = function (o) {
    if (!hasBridge) throw new Error('WebView2 桥接不可用（请在桌面应用中运行）');
    window.chrome.webview.postMessage(JSON.stringify(o));
  };

  MC.host = function (cmd, payload) {
    return new Promise(function (resolve, reject) {
      if (!hasBridge) { reject(new Error('WebView2 桥接不可用（请在桌面应用中运行）')); return; }
      var id = seq++;
      pending[id] = { resolve: resolve, reject: reject, onStream: payload && payload.onStream || null };
      payload = payload || {};
      var o = {};
      for (var k in payload) o[k] = payload[k];
      o.cmd = cmd; o.id = id;
      window.chrome.webview.postMessage(JSON.stringify(o));
    });
  };

  MC.abortHttp = function () { if (hasBridge) window.chrome.webview.postMessage(JSON.stringify({ cmd: 'abort' })); };

  /* WebView2 allows several message listeners. The host-backed tools used to define this binder but
     never call it, so MC.fs / MC.sh requests waited forever while app.js ignored their numeric ids. */
  if (hasBridge && typeof window.chrome.webview.addEventListener === 'function') {
    try { MC.bindBridge(); } catch (e) {}
  }
})();

/* ----------------------------------------------------------------------------
 * 2. Host-backed tool implementations (native side).
 *    Windows maps:
 *      workspace = %USERPROFILE%\MilkCode\workspace
 *      files shim (cat/ls/grep) is emulated by the renderer below.
 * -------------------------------------------------------------------------- */
MC.fs = {
  read: function (path, offsetBytes, maxBytes) {
    return MC.host('fs.read', { path: String(path || ''), offset_bytes: offsetBytes || 0, max_bytes: maxBytes || 65536 });
  },
  write: function (path, content, append) {
    return MC.host('fs.write', { path: String(path || ''), content: content == null ? '' : String(content), append: !!append });
  },
  list: function (path, limit, offset, showHidden) {
    return MC.host('fs.list', { path: String(path || '.'), limit: limit || 80, offset: offset || 0, show_hidden: !!showHidden });
  },
  remove: function (path) {
    return MC.host('fs.delete', { path: String(path || '') });
  }
};

MC.sh = function (command, cwd, timeoutSeconds) {
  return MC.host('sh.run', { command: String(command || ''), cwd: cwd || '', timeout_seconds: timeoutSeconds || 0 });
};
MC.shKill = function (id) { return MC.host('sh.kill', { id: id }); };

/* ----------------------------------------------------------------------------
 * 3. Persistent store (localStorage namespaces; optional host mirror later)
 *    MEMORY.md      : cross-conversation real memory (memory_get / memory_write)
 *    character.json : roleplay/fiction memory (character_memory_get/write)
 *    workspace.json : plan / goals / run logs metadata
 * -------------------------------------------------------------------------- */
MC.store = {
  MEM_KEY: 'milkcode.MEMORY.md',
  CHR_KEY: 'milkcode.CHARACTER.md',
  META_KEY: 'milkcode.agent.meta',
  get: function (k, dflt) { try { var v = (window.MilkVault || localStorage).getItem(k); return v == null ? dflt : v; } catch (e) { return dflt; } },
  set: function (k, v) { try { (window.MilkVault || localStorage).setItem(k, String(v)); } catch (e) { throw e; } },
  memory: function () { return MC.store.get(MC.store.MEM_KEY, ''); },
  setMemory: function (t) { MC.store.set(MC.store.MEM_KEY, t); },
  character: function () { return MC.store.get(MC.store.CHR_KEY, ''); },
  setCharacter: function (t) { MC.store.set(MC.store.CHR_KEY, t); },
  getMeta: function (dflt) {
    try { var v = JSON.parse((window.MilkVault || localStorage).getItem(MC.store.META_KEY) || 'null'); return v || dflt || {}; } catch (e) { return dflt || {}; }
  },
  setMeta: function (o) { try { (window.MilkVault || localStorage).setItem(MC.store.META_KEY, JSON.stringify(o)); } catch (e) { throw e; } }
};

/* SHA-256 (synchronous) for memory revision tokens: FIPS 180-4, UTF-16 -> UTF-8. */
MC.sha256_K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
MC.sha256 = function (str) {
  var SHA256_K = MC.sha256_K;
  var bytes = [];
  for (var i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xC0 | (c >> 6), 0x80 | (c & 63));
    else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < str.length) {
      var c2 = str.charCodeAt(++i);
      var cp = 0x10000 + ((c & 0x3FF) << 10) + (c2 & 0x3FF);
      bytes.push(0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    } else bytes.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  var len = bytes.length;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  var bits = len * 8;
  var hi = Math.floor(bits / 0x100000000), lo = bits >>> 0;
  bytes.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255);
  bytes.push((lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
  var K = SHA256_K, H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  var W = new Array(64);
  for (var off = 0; off < bytes.length; off += 64) {
    for (var t = 0; t < 16; t++) {
      W[t] = ((bytes[off + t * 4] & 255) * 16777216) + ((bytes[off + t * 4 + 1] & 255) * 65536) + ((bytes[off + t * 4 + 2] & 255) * 256) + (bytes[off + t * 4 + 3] & 255);
    }
    for (t = 16; t < 64; t++) {
      var x = W[t - 15], y = W[t - 2];
      var s0 = (((x >>> 7) ^ (x << 25)) ^ ((x >>> 18) ^ (x << 14)) ^ (x >>> 3)) % 0x100000000;
      if (s0 < 0) s0 += 0x100000000;
      var s1 = (((y >>> 17) ^ (y << 15)) ^ ((y >>> 19) ^ (y << 13)) ^ (y >>> 10)) % 0x100000000;
      if (s1 < 0) s1 += 0x100000000;
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) % 0x100000000;
    }
    var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (t = 0; t < 64; t++) {
      var S1 = (((e >>> 6) ^ (e << 26)) ^ ((e >>> 11) ^ (e << 21)) ^ ((e >>> 25) ^ (e << 7))) % 0x100000000;
      if (S1 < 0) S1 += 0x100000000;
      var ch = ((e & f) ^ (~e & g)) % 0x100000000;
      if (ch < 0) ch += 0x100000000;
      var temp1 = (h + S1 + ch + K[t] + W[t]) % 0x100000000;
      var S0 = (((a >>> 2) ^ (a << 30)) ^ ((a >>> 13) ^ (a << 19)) ^ ((a >>> 22) ^ (a << 10))) % 0x100000000;
      if (S0 < 0) S0 += 0x100000000;
      var maj = ((a & b) ^ (a & c) ^ (b & c)) % 0x100000000;
      if (maj < 0) maj += 0x100000000;
      var temp2 = (S0 + maj) % 0x100000000;
      h = g; g = f; f = e; e = (d + temp1) % 0x100000000; d = c; c = b; b = a; a = (temp1 + temp2) % 0x100000000;
    }
    H[0] = (H[0] + a) % 0x100000000; H[1] = (H[1] + b) % 0x100000000; H[2] = (H[2] + c) % 0x100000000; H[3] = (H[3] + d) % 0x100000000;
    H[4] = (H[4] + e) % 0x100000000; H[5] = (H[5] + f) % 0x100000000; H[6] = (H[6] + g) % 0x100000000; H[7] = (H[7] + h) % 0x100000000;
  }
  var out = '';
  for (var hi2 = 0; hi2 < 8; hi2++) { var hx = H[hi2] % 0x100000000; if (hx < 0) hx += 0x100000000; out += ('00000000' + hx.toString(16)).slice(-8); }
  return out;
};

/* ----------------------------------------------------------------------------
 * 4. memory_get / memory_write implementation (from APK schema strings)
 *    - revision = SHA-256 of the whole MEMORY.md text
 *    - replace_range: inclusive 1-based lines; empty content deletes range
 *    - append: adds a distinct section ("\n\n" + content)
 *    - clear: resets file to empty
 *    - query: case-insensitive search, returns matching lines with numbers
 *    - core at run start: '# 核心记忆' section + heading index
 * -------------------------------------------------------------------------- */
MC.memory = {
  MAX_CONTENT: 3500,
  CORE_BUDGET: 1800,
  rev: function () { return MC.sha256(MC.store.memory()); },

  /** run-start context block (mirrors AgentPromptBuilder memory injection). */
  coreForRun: function () {
    var t = MC.store.memory();
    if (!t) return { text: '', revision: MC.sha256(''), lines: 0 };
    var lines = t.split(/\r?\n/);
    return { text: t, revision: MC.sha256(t), lines: lines.length };
  },

  /** Run-start <memory_core>/<memory_headings> prompt block. */
  promptBlock: function () {
    var t = MC.store.memory();
    if (!t.trim()) return '';
    var lines = t.split(/\r?\n/);
    var heads = [];
    for (var i = 0; i < lines.length; i++) {
      if (/^#{1,6}\s/.test(lines[i])) heads.push((i + 1) + ' ' + lines[i].replace(/^#{1,6}\s+/, '').slice(0, 60));
    }
    var core = t.slice(0, MC.memory.CORE_BUDGET);
    var parts = ['<memory_core>\n' + core + (t.length > MC.memory.CORE_BUDGET ? '\n…（已截断，共 ' + t.length + ' 字符）' : '') + '\n</memory_core>'];
    if (heads.length) parts.push('<memory_headings>\n' + heads.join('\n') + '\n</memory_headings>');
    parts.push('<memory_revision>' + MC.sha256(t) + '</memory_revision>');
    return parts.join('\n');
  },

  /** memory_get tool schema behaviour. args: {query?, start_line?, max_chars?} */
  get: function (args) {
    args = args || {};
    var t = MC.store.memory();
    var lines = t.split(/\r?\n/);
    var maxChars = Math.max(1, Math.min(32000, args.max_chars || 12000));
    if (args.query) {
      var q = String(args.query).toLowerCase();
      var hits = [];
      for (var i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().indexOf(q) >= 0) hits.push((i + 1) + ': ' + lines[i]);
      }
      var joined = hits.join('\n');
      if (joined.length > maxChars) joined = joined.slice(0, maxChars) + '\n…（已截断）';
      return { revision: MC.sha256(t), query: q, matches: hits.length, text: joined || '(无匹配)' };
    }
    var start = Math.max(1, parseInt(args.start_line || 1, 10));
    var out = [], total = 0, lastLine = start - 1;
    for (var j = start - 1; j < lines.length; j++) {
      var ln = (j + 1) + ': ' + lines[j];
      if (total + ln.length + 1 > maxChars) { if (out.length === 0) { out.push(ln.slice(0, maxChars)); lastLine = j + 1; } break; }
      out.push(ln); total += ln.length + 1; lastLine = j + 1;
    }
    var truncated = lastLine < lines.length;
    return { revision: MC.sha256(t), start_line: start, end_line: lastLine, total_lines: lines.length, truncated: truncated, next_start_line: truncated ? lastLine + 1 : null, text: out.join('\n') || '(空)' };
  },

  /** memory_write tool schema behaviour. args: {mode, revision, start_line?, end_line?, content} */
  write: function (args) {
    args = args || {};
    var t = MC.store.memory();
    var curRev = MC.sha256(t);
    if (!args.mode || ['replace_range', 'append', 'clear'].indexOf(args.mode) < 0) return { ok: false, error: 'mode 必须是 replace_range | append | clear' };
    if (args.revision !== curRev) return { ok: false, code: 'CONFLICT', error: 'revison 不匹配：当前 ' + curRev.slice(0, 12) + '，调用方提供 ' + String(args.revision || '').slice(0, 12) + '，请先 memory_get 刷新', current_revision: curRev };
    var content = args.content == null ? '' : String(args.content);
    if (content.length > MC.memory.MAX_CONTENT) return { ok: false, error: 'content 超过 3500 字符上限（' + content.length + '）' };
    var lines = t.split(/\r?\n/);
    if (args.mode === 'clear') {
      MC.store.setMemory('');
      return { ok: true, mode: 'clear', revision: MC.sha256(''), lines: 0 };
    }
    if (args.mode === 'append') {
      if (!content.trim()) return { ok: false, error: 'append 的 content 不能为空' };
      var nt = (t ? t.replace(/\s+$/, '') + '\n\n' : '') + content;
      MC.store.setMemory(nt);
      return { ok: true, mode: 'append', revision: MC.sha256(nt), lines: nt.split(/\r?\n/).length };
    }
    // replace_range
    var s = parseInt(args.start_line, 10), e = parseInt(args.end_line, 10);
    if (!(s >= 1) || !(e >= s)) return { ok: false, error: 'replace_range 需要 start_line >= 1 且 end_line >= start_line' };
    if (e > lines.length) return { ok: false, error: 'end_line 超出范围（当前共 ' + lines.length + ' 行）' };
    var replacement = content === '' ? null : content.split(/\r?\n/);
    if (replacement === null) lines.splice(s - 1, e - s + 1);
    else Array.prototype.splice.apply(lines, [s - 1, e - s + 1].concat(replacement));
    var out = lines.join('\n');
    MC.store.setMemory(out);
    return { ok: true, mode: 'replace_range', revision: MC.sha256(out), lines: lines.length };
  },

  /** character memory (roleplay fiction; separate file). */
  charGet: function (args) {
    args = args || {};
    var t = MC.store.character();
    var lines = t.split(/\r?\n/);
    var maxChars = Math.max(1, Math.min(32000, args.max_chars || 12000));
    if (args.query) {
      var q = String(args.query).toLowerCase();
      var hits = [];
      for (var i = 0; i < lines.length; i++) if (lines[i].toLowerCase().indexOf(q) >= 0) hits.push((i + 1) + ': ' + lines[i]);
      return { revision: MC.sha256(t), query: q, matches: hits.length, text: hits.join('\n').slice(0, maxChars) || '(无匹配)' };
    }
    var start = Math.max(1, parseInt(args.start_line || 1, 10));
    var out = [], total = 0, last = start - 1;
    for (var j = start - 1; j < lines.length; j++) {
      var ln = (j + 1) + ': ' + lines[j];
      if (total + ln.length + 1 > maxChars) break;
      out.push(ln); total += ln.length + 1; last = j + 1;
    }
    return { revision: MC.sha256(t), start_line: start, end_line: last, total_lines: lines.length, truncated: last < lines.length, text: out.join('\n') || '(空)' };
  },
  charWrite: function (args) {
    args = args || {};
    var t = MC.store.character();
    var curRev = MC.sha256(t);
    if (!args.mode || ['replace_range', 'append', 'clear'].indexOf(args.mode) < 0) return { ok: false, error: 'mode 必须是 replace_range | append | clear' };
    if (args.revision !== curRev) return { ok: false, code: 'CONFLICT', error: 'revision 不匹配', current_revision: curRev };
    var content = args.content == null ? '' : String(args.content);
    if (content.length > MC.memory.MAX_CONTENT) return { ok: false, error: 'content 超过 3500 字符上限' };
    if (args.mode === 'clear') { MC.store.setCharacter(''); return { ok: true, mode: 'clear', revision: MC.sha256('') }; }
    if (args.mode === 'append') { if (!content.trim()) return { ok: false, error: 'append 的 content 不能为空' }; var nt = (t ? t.replace(/\s+$/, '') + '\n\n' : '') + content; MC.store.setCharacter(nt); return { ok: true, mode: 'append', revision: MC.sha256(nt) }; }
    var lines = t.split(/\r?\n/);
    var s = parseInt(args.start_line, 10), e = parseInt(args.end_line, 10);
    if (!(s >= 1) || !(e >= s)) return { ok: false, error: 'replace_range 需要 start_line >= 1 且 end_line >= start_line' };
    if (e > lines.length) return { ok: false, error: 'end_line 超出范围' };
    var rep = content === '' ? null : content.split(/\r?\n/);
    if (rep === null) lines.splice(s - 1, e - s + 1);
    else Array.prototype.splice.apply(lines, [s - 1, e - s + 1].concat(rep));
    var out = lines.join('\n');
    MC.store.setCharacter(out);
    return { ok: true, mode: 'replace_range', revision: MC.sha256(out), lines: lines.length };
  },

  /** prompt block for character memory (roleplay context). */
  charBlock: function () {
    var t = MC.store.character();
    if (!t.trim()) return '';
    return '<character_memory>\n' + t.slice(0, 6000) + '\n</character_memory>';
  }
};
