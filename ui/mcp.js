'use strict';
/* MilkCode Desktop — minimal MCP client.
 *
 * Transports:
 *   - "http":  Streamable HTTP (JSON-RPC 2.0 over POST; Accept: application/json, text/event-stream).
 *              initialize -> notifications/initialized -> tools/list -> tools/call.
 *              An Mcp-Session-Id response header is echoed on later calls when the server issues one.
 *   - "stdio": not handled here (browser sandbox); the host exposes mcp.* via C# — see McpHost notes in ANALYSIS.
 *
 * Tool names are namespaced: mcp__<server>__<tool>. Schemas are converted to OpenAI function-calling format.
 * Everything here is best-effort: a dead server yields [] tools and call() returns { ok:false }.
 */
(function () {
  if (typeof MC === 'undefined') return;
  var PROTO = '2025-06-18';
  var state = window.__mkMcp || { servers: [], sessions: {}, tools: [], init: false };
  window.__mkMcp = state;

  function randId() { return 'mcp-' + Math.random().toString(36).slice(2, 10); }
  function joinPath(base, path) { return String(base || '').replace(/\/+$/, '') + path; }

  var DEFAULT_TIMEOUT_MS = 30000;
  var PROBE_TIMEOUT_MS = 10000;
  function timeoutOf(value, fallback) {
    var n = Number(value);
    return isFinite(n) && n > 0 ? n : fallback;
  }
  function errorText(e) { return String((e && e.message) || e || 'unknown'); }
  function brief(text) {
    var s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    return s.length > 160 ? s.slice(0, 160) + '…' : s;
  }

  /* A stalled TCP connection or an unresponsive endpoint must not hold the chat turn forever. */
  function post(url, options, timeoutMs, label) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var ac = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      if (ac) { try { options.signal = ac.signal; } catch (e) { /* options may be frozen */ } }
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        if (ac) { try { ac.abort(); } catch (e) { /* already settled */ } }
        reject(new Error(label + '_TIMEOUT: ' + timeoutMs + ' ms 内无响应'));
      }, timeoutMs);
      Promise.resolve().then(function () { return fetch(url, options); }).then(function (res) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(res);
      }, function (err) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  /* Headers arriving is not enough: a proxy can send 200 and then stall the response body. */
  function readBody(res, timeoutMs, label) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        reject(new Error(label + '_TIMEOUT: ' + timeoutMs + ' ms 内未读完响应'));
      }, timeoutMs);
      Promise.resolve().then(function () { return res.text(); }).then(function (text) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(text);
      }, function (err) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  /* Collect application/json or SSE-framed JSON-RPC messages. An SSE event may span several data: lines. */
  function rpcMessages(text, contentType) {
    var out = [];
    function add(raw) {
      var s = String(raw || '').trim();
      if (!s || s === '[DONE]') return;
      var parsed;
      try { parsed = JSON.parse(s); } catch (e) { return; }
      if (Array.isArray(parsed)) { for (var n = 0; n < parsed.length; n++) if (parsed[n] && typeof parsed[n] === 'object') out.push(parsed[n]); }
      else if (parsed && typeof parsed === 'object') out.push(parsed);
    }
    if (String(contentType || '').toLowerCase().indexOf('text/event-stream') >= 0) {
      var lines = String(text || '').split(/\r?\n/);
      var data = [];
      function dispatch() { if (data.length) { add(data.join('\n')); data = []; } }
      for (var i = 0; i < lines.length; i++) {
        var ln = lines[i];
        if (ln === '') { dispatch(); continue; }
        if (ln.charAt(0) === ':') continue;
        var colon = ln.indexOf(':');
        var field = colon < 0 ? ln : ln.slice(0, colon);
        if (field !== 'data') continue;
        var value = colon < 0 ? '' : ln.slice(colon + 1);
        if (value.charAt(0) === ' ') value = value.slice(1);
        data.push(value);
      }
      dispatch();
    } else {
      add(text);
    }
    return out;
  }

  function findResponse(messages, id) {
    for (var i = 0; i < messages.length; i++) {
      var m = messages[i];
      if (m && m.id === id && (m.error !== undefined || Object.prototype.hasOwnProperty.call(m, 'result'))) return m;
    }
    return null;
  }

  function readServers() {
    try {
      var st = JSON.parse((window.MilkVault || localStorage).getItem('milkcode_state_v2') || '{}');
      var list = (st.mcp && st.mcp.servers) || [];
      return Array.isArray(list) ? list : [];
    } catch (e) { return []; }
  }
  function hasServers() { return readServers().filter(function (s) { return s && s.enabled !== false && s.url; }).length > 0; }

  /* JSON-RPC over HTTP. The webview origin is app.milkcode.local; a remote MCP server must allow CORS.
     The in-app host also proxies "/mcp-proxy?url=..." through C# HttpClient — used when direct CORS fails. */
  async function rpc(server, method, params, isNotify) {
    var id = randId();
    var body = { jsonrpc: '2.0', method: method };
    if (params !== undefined) body.params = params || {};
    if (!isNotify) body.id = id;
    var url = server.url;
    var headers = { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' };
    var sid = state.sessions[server.name];
    if (sid) headers['Mcp-Session-Id'] = sid;
    if (server.headers && typeof server.headers === 'object') for (var k in server.headers) headers[k] = String(server.headers[k]);
    var timeoutMs = timeoutOf(state.timeoutMs, DEFAULT_TIMEOUT_MS);
    var res = await post(url, { method: 'POST', headers: headers, body: JSON.stringify(body) }, timeoutMs, 'MCP_RPC');
    var session = res.headers && res.headers.get ? res.headers.get('mcp-session-id') : null;
    if (session) state.sessions[server.name] = session;
    var ct = (res.headers && res.headers.get ? res.headers.get('content-type') : '') || '';
    var text = await readBody(res, timeoutMs, 'MCP_RPC');
    var messages = rpcMessages(text, ct);
    var payload = isNotify ? null : findResponse(messages, id);
    if (res && res.ok === false) {
      if (payload && payload.error) throw new Error('MCP_HTTP_' + res.status + ': ' + (payload.error.message || JSON.stringify(payload.error)));
      throw new Error('MCP_HTTP_' + res.status + (brief(text) ? ': ' + brief(text) : ''));
    }
    if (isNotify) return null;
    if (!payload) {
      if (String(ct).toLowerCase().indexOf('text/event-stream') >= 0) throw new Error(messages.length ? 'MCP_ID_MISMATCH' : 'MCP_EMPTY_RESPONSE');
      throw new Error('MCP_INVALID_JSON: ' + (brief(text) || '(空响应)'));
    }
    if (payload.error) throw new Error('MCP_ERROR: ' + (payload.error.message || JSON.stringify(payload.error)));
    return payload.result;
  }

  async function initServer(server) {
    var r = await rpc(server, 'initialize', { protocolVersion: PROTO, capabilities: {}, clientInfo: { name: 'MilkCode-Desktop', version: '1.0.0' } });
    await rpc(server, 'notifications/initialized', {}, true).catch(function () {});
    state.sessions[server.name] = state.sessions[server.name] || (r && r.sessionId) || null;
    return r;
  }

  function toOpenAiTool(serverName, t) {
    var schema = (t && t.inputSchema) || { type: 'object', properties: {} };
    /* keep only the fields OpenAI function-calling accepts */
    var params = { type: schema.type || 'object', properties: schema.properties || {} };
    if (Array.isArray(schema.required)) params.required = schema.required;
    if (schema.additionalProperties !== undefined) params.additionalProperties = schema.additionalProperties;
    return { type: 'function', function: { name: 'mcp__' + serverName + '__' + t.name, description: 'MCP [' + serverName + '] ' + (t.description || t.name), parameters: params } };
  }

  /* Names with characters outside [a-zA-Z0-9_-] are rejected by OpenAI-compatible APIs: sanitise the display name, keep a map. */
  var nameMap = {};
  function sanitizeToolName(raw) { return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64); }

  var MCmcp = {
    hasServers: hasServers,

    /* initialize + list tools for every enabled server; returns OpenAI tool schema array */
    refresh: async function () {
      var servers = readServers().filter(function (s) { return s && s.enabled !== false && s.url; });
      var out = [];
      state.tools = [];
      nameMap = {};
      for (var i = 0; i < servers.length; i++) {
        var srv = servers[i];
        try {
          await initServer(srv);
          var r = await rpc(srv, 'tools/list', {});
          var tools = (r && r.tools) || [];
          for (var j = 0; j < tools.length; j++) {
            var t = tools[j];
            if (!t || !t.name) continue;
            var oai = toOpenAiTool(srv.name, t);
            var safe = sanitizeToolName(oai.function.name);
            var suffix = 2;
            var base = safe.slice(0, 60);
            while (Object.prototype.hasOwnProperty.call(nameMap, safe)) {
              safe = base + '_' + suffix;
              suffix++;
            }
            nameMap[safe] = { server: srv, tool: t.name };
            oai.function.name = safe;
            out.push(oai);
            state.tools.push({ server: srv.name, name: t.name, description: t.description || '' });
          }
        } catch (e) {
          state.lastError = String(e && e.message || e);
          console.warn('[mcp] server ' + srv.name + ' failed: ' + state.lastError);
        }
      }
      return out;
    },

    /* call a namespaced MCP tool with parsed JSON arguments; returns { ok, output } */
    call: async function (name, args) {
      var m = nameMap[name];
      if (!m) {
        /* not refreshed yet — try a refresh then look again */
        await MCmcp.refresh();
        m = nameMap[name];
        if (!m) return { ok: false, output: 'MCP_TOOL_NOT_FOUND: ' + name };
      }
      try {
        var r = await rpc(m.server, 'tools/call', { name: m.tool, arguments: args || {} });
        var parts = (r && Array.isArray(r.content)) ? r.content : [];
        var text = parts.map(function (c) { return (c && c.type === 'text') ? c.text : ('[' + ((c && c.type) || 'unknown') + ' ' + (c && c.mimeType || '') + ']'); }).join('\n');
        if (!text && r && r.structuredContent) text = JSON.stringify(r.structuredContent);
        return { ok: !(r && r.isError), output: text };
      } catch (e) {
        return { ok: false, output: 'MCP_CALL_FAILED: ' + (e && e.message || e) };
      }
    },

    /* quick probe for the settings UI */
    probe: async function (url) {
      try {
        var timeoutMs = timeoutOf(arguments[1], PROBE_TIMEOUT_MS);
        var res = await post(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 'probe', method: 'initialize', params: { protocolVersion: PROTO, capabilities: {}, clientInfo: { name: 'MilkCode-Desktop', version: '1.0.0' } } }) }, timeoutMs, 'MCP_PROBE');
        var ct = (res.headers && res.headers.get ? res.headers.get('content-type') : '') || '';
        var text = await readBody(res, timeoutMs, 'MCP_PROBE');
        var payload = findResponse(rpcMessages(text, ct), 'probe');
        if (res.ok === false) return { ok: false, status: res.status, error: 'HTTP ' + res.status + (payload && payload.error ? ' · ' + (payload.error.message || JSON.stringify(payload.error)) : '') };
        if (!payload) return { ok: false, status: res.status, error: '响应不是有效的 MCP initialize 应答（需要 JSON-RPC id=probe）' };
        if (payload.error) return { ok: false, status: res.status, error: 'MCP_ERROR: ' + (payload.error.message || JSON.stringify(payload.error)) };
        return { ok: true, status: res.status };
      } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
    }
  };

  MC.mcp = MCmcp;
})();
