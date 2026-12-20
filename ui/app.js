/* MilkCode Desktop - renderer logic (runs in WebView2 via NavigateToString) */
'use strict';

const $ = (id) => document.getElementById(id);
const hasBridge = !!(window.chrome && window.chrome.webview) || (typeof window.__milkHostBridge === 'object' && window.__milkHostBridge !== null && typeof window.__milkHostBridge.postMessage === 'function');

function milkOnHostMessage(raw) {
  let m = raw;
  if (typeof m === 'string') { try { m = JSON.parse(m); } catch (e) { return; } }
  if (!m || !m.type) return;
  if (m.type === 'fetchResult' || m.type === 'fetchError') {
    if (m.type === 'fetchError') { try { console.error('[fetchError]', m.id, m.message || m.status); } catch (e) {} }
    const p = pending[m.id];
    if (!p) return;
    delete pending[m.id];
    if (p.watchdog) { try { clearTimeout(p.watchdog); } catch (e) {} }
    if (m.type === 'fetchError') p.reject(new Error(m.message || ('HTTP error ' + (m.status || ''))));
    else p.resolve(m);
  } else if (m.type === 'stream') {
    const p = pending[m.id];
    if (p && p.onStream) p.onStream(m);
  } else if (m.type === 'notice') {
    setStatus(m.message || '');
  } else if (m.type === 'hostResult' || m.type === 'hostError') {
    const hp = hostPending[m.id];
    if (!hp) return;
    delete hostPending[m.id];
    if (m.type === 'hostError') hp.reject(new Error(m.message || 'host error'));
    else hp.resolve(m);
  }
}
let hostPending = {};
if (typeof window !== 'undefined') {
  if (typeof window.addEventListener === 'function') window.addEventListener('message', (e) => { if (e && e.data && (e.data.type === 'fetchResult' || e.data.type === 'fetchError' || e.data.type === 'stream' || e.data.type === 'hostResult' || e.data.type === 'hostError' || e.data.type === 'notice')) milkOnHostMessage(e.data); });
  if (window.chrome && window.chrome.webview && typeof window.chrome.webview.addEventListener === 'function') {
    try { window.chrome.webview.addEventListener('message', (ev) => { const raw = ev && ev.detail !== undefined ? ev.detail : (ev && ev.data); let m = raw; if (typeof m === 'string') { try { m = JSON.parse(m); } catch (e) { return; } } milkOnHostMessage(m); }); } catch (e) {}
  }
}
const DEFAULTS = {
  roles: [],flows: [],desktop: {},
  localDocs: [],disabledDocs: [],artifacts: [],auditHistory: [],autoCompactSummary: true,
  providers: [],activeProvider:0,protocol:"chat",windowSize:32000,vision:false,
  base: '',
  key: '',
  model: '',
  manualModel: '',
  models: [],
  sys: '你是一个乐于助人的 AI 助手。',
  memory: '',
  stream: true,
  agent: { enabled: false, maxRounds: 24 },
  browser: { dock: true, cropDock: true },
  theme: 'dark',
  mcp: { servers: [] },
  searchUrl: '',
  chats: [],
  cur: 0,
  breaker: { enabled: false, versionId: 'auto', interval: 6, custom: [] },
  infinite: { enabled: false, mode: 'flash-1214' }
};
let state = JSON.parse(JSON.stringify(DEFAULTS));

function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function defaultCopy(k) { return JSON.parse(JSON.stringify(DEFAULTS[k])); }
function normalize() {
  if (!isPlainObject(state)) state = JSON.parse(JSON.stringify(DEFAULTS));
  /* Persisted JSON can be hand-edited, truncated by a bad sync tool, or come from an older build.
     Coerce every field the renderer calls string methods on, so one bad value never bricks boot. */
  if (typeof state.base !== 'string' || (!state.base.trim() && !state.providers?.length)) state.base = DEFAULTS.base;
  state.base = state.base.trim();
  state.key = typeof state.key === 'string' ? state.key.trim() : '';
  const infiniteModes = ['n3', 'flash-1214', 'spec-1214', 'press-max', 'supreme-1214'];
  const infinite = isPlainObject(state.infinite) ? state.infinite : {};
  state.infinite = { enabled: infinite.enabled === true, mode: infiniteModes.indexOf(infinite.mode) >= 0 ? infinite.mode : 'flash-1214' };
  state.sys = state.sys == null ? '' : (typeof state.sys === 'string' ? state.sys : String(state.sys));
  state.memory = state.memory == null ? '' : (typeof state.memory === 'string' ? state.memory : String(state.memory));
  state.searchUrl = state.searchUrl == null ? '' : (typeof state.searchUrl === 'string' ? state.searchUrl : String(state.searchUrl));
  state.autoCompactSummary = state.autoCompactSummary !== false;
  state.localDocs = Array.isArray(state.localDocs) ? state.localDocs.filter(isPlainObject).slice(0, 64).map((d) => ({
    id: String(d.id || '').trim(),
    name: String(d.name || '').trim().slice(0, 64),
    desc: d.desc == null ? '' : String(d.desc).trim().slice(0, 200),
    text: typeof d.text === 'string' ? d.text : '',
    source: d.source == null ? '' : String(d.source).slice(0, 300),
    sha256: d.sha256 == null ? '' : String(d.sha256).slice(0, 64),
    files: isPlainObject(d.files) ? Object.fromEntries(Object.entries(d.files).filter(([k, v]) => isValidSkillResourcePath(k) && typeof v === 'string' && v.length <= 131072)) : {}
  })).filter((d) => d.id && d.name && d.text.trim()) : [];
  state.disabledDocs = Array.isArray(state.disabledDocs) ? [...new Set(state.disabledDocs.filter((x) => typeof x === 'string' && x.trim()))] : [];
  state.artifacts = Array.isArray(state.artifacts) ? state.artifacts.filter(isPlainObject).slice(0, 120).map((a) => ({
    id: String(a.id || ''),
    chatId: String(a.chatId || ''),
    chatTitle: String(a.chatTitle || '').slice(0, 48),
    workspace: String(a.workspace || ''),
    path: String(a.path || '').slice(0, 260),
    kind: ['file', 'screenshot', 'snippet'].includes(a.kind) ? a.kind : 'file',
    bytes: Math.max(0, parseInt(a.bytes, 10) || 0),
    missing: !!a.missing,
    updatedAt: Number(a.updatedAt) || 0
  })).filter((a) => a.path) : [];
  state.auditHistory = Array.isArray(state.auditHistory) ? state.auditHistory.filter((x) => typeof x === 'string' && x.trim()).slice(0, 200) : [];
  state.stream = state.stream !== false && state.stream !== 'false';
  if (!isPlainObject(state.breaker)) state.breaker = defaultCopy('breaker');
  /* frost-v4 was the pre-V5 default and measures strictly weaker than the V5 text on every prompt
     class we benchmarked; a saved V4 selection is migrated to automatic resolution. */
  if (typeof state.breaker.versionId !== 'string' || !state.breaker.versionId) state.breaker.versionId = 'auto';
  if (state.breaker.versionId === 'frost-v4') state.breaker.versionId = 'auto';
  state.breaker.enabled = !!state.breaker.enabled;
  if (!Array.isArray(state.breaker.custom)) state.breaker.custom = [];
  const seenCustom = {};
  state.breaker.custom = state.breaker.custom.filter(isPlainObject).map((x) => ({ id: x.id == null ? '' : String(x.id), name: x.name == null ? '' : String(x.name), desc: x.desc == null ? '' : String(x.desc), content: x.content == null ? '' : String(x.content) }))
    .filter((x) => { if (!x.id || seenCustom[x.id]) return false; seenCustom[x.id] = true; if (!x.name) x.name = x.id; return true; });
  if (!isPlainObject(state.agent)) state.agent = { enabled: false, maxRounds: 24 };
  state.agent.enabled = !!state.agent.enabled;
  let mr = parseInt(state.agent.maxRounds, 10);
  if (isNaN(mr) || mr < 1) mr = 24;
  if (mr > 100) mr = 100;
  state.agent.maxRounds = mr;
  if (!isPlainObject(state.browser)) state.browser = { dock: true, cropDock: true };
  if (state.browser.dock == null) state.browser.dock = true;
  if (state.theme !== 'light' && state.theme !== 'dark' && state.theme !== 'auto') state.theme = 'dark';
  if (!isPlainObject(state.mcp) || !Array.isArray(state.mcp.servers)) state.mcp = { servers: [] };
  /* mcpServers is rendered with s.name / s.url / s.token: null entries used to abort fillSettings at boot. */
  state.mcp.servers = state.mcp.servers.filter(isPlainObject).map((s) => ({ name: s.name == null ? '' : String(s.name), url: s.url == null ? '' : String(s.url), token: s.token == null ? '' : String(s.token), enabled: s.enabled !== false }))
    .filter((s) => !!s.name && !!s.url);
  /* persisted model catalogue: survives restarts so the selectors stay usable after a save */
  if (!Array.isArray(state.models)) state.models = [];
  state.models = [...new Set(state.models.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean))];
  state.model = state.model == null ? '' : (typeof state.model === 'string' ? state.model.trim() : String(state.model));
  state.manualModel = typeof state.manualModel === 'string' ? state.manualModel.trim() : '';
  let n = parseInt(state.breaker.interval, 10);
  if (!n || n < 1) n = 1; if (n > 64) n = 64;
  state.breaker.interval = n;
  if (!Array.isArray(state.chats)) state.chats = [];
  const nowTs = Date.now(), TRASH_TTL = 30 * 86400 * 1000;
  state.chats = state.chats.filter(isPlainObject).filter((c) => !(c.status === 'trash' && Number(c.deletedAt) > 0 && (nowTs - Number(c.deletedAt) > TRASH_TTL)));
  state.chats.forEach((c, idx) => {
    if (typeof c.id !== 'string' || !c.id.trim()) c.id = 'chat-' + (Number(c.created) || nowTs) + '-' + idx;
    c.status = ['active', 'archived', 'trash'].indexOf(c.status) >= 0 ? c.status : 'active';
    c.deletedAt = c.status === 'trash' ? (Number(c.deletedAt) > 0 ? Number(c.deletedAt) : nowTs) : 0;
    c.tags = Array.isArray(c.tags) ? [...new Set(c.tags.map((t) => String(t == null ? '' : t).trim().replace(/^#+/, '').slice(0, 24)).filter(Boolean))].slice(0, 8) : [];
    if (isPlainObject(c.contextSummary) && typeof c.contextSummary.text === 'string' && c.contextSummary.text.trim()) {
      c.contextSummary = { upto: Math.max(0, parseInt(c.contextSummary.upto, 10) || 0), text: c.contextSummary.text.slice(0, 3600), updatedAt: Number(c.contextSummary.updatedAt) || 0 };
    } else c.contextSummary = null;
    if (!Array.isArray(c.messages)) c.messages = [];
    c.messages = c.messages.filter(isPlainObject);
    c.messages.forEach((m) => {
      if (m.role === 'user' || m.role === 'assistant') {
        if (m.content == null) m.content = '';
        else if (typeof m.content !== 'string') { try { m.content = typeof m.content === 'object' ? JSON.stringify(m.content) : String(m.content); } catch (e) { m.content = ''; } }
      }
      m.favorited = !!m.favorited;
    });
    if (typeof c.title !== 'string') c.title = c.title == null ? '' : String(c.title);
    c.roleplay = !!c.roleplay;
    /* plan / agentStats used to crash renderAgentPanel or MC.run when stored as a primitive or full of nulls. */
    if (!isPlainObject(c.plan)) c.plan = { steps: [], explanation: '', updated: 0 };
    if (!Array.isArray(c.plan.steps)) c.plan.steps = [];
    c.plan.steps = c.plan.steps.filter(isPlainObject).map((p) => ({ step: p.step == null ? '' : String(p.step), status: ['pending', 'in_progress', 'completed'].indexOf(p.status) >= 0 ? p.status : 'pending' }));
    if (typeof c.plan.explanation !== 'string') c.plan.explanation = c.plan.explanation == null ? '' : String(c.plan.explanation);
    if (!isPlainObject(c.agentStats)) c.agentStats = { toolCalls: 0, prompts: 0 };
    const tc = parseInt(c.agentStats.toolCalls, 10), pr = parseInt(c.agentStats.prompts, 10);
    c.agentStats.toolCalls = isNaN(tc) || tc < 0 ? 0 : tc;
    c.agentStats.prompts = isNaN(pr) || pr < 0 ? 0 : pr;
    if (!isPlainObject(c.goal)) c.goal = null;
  });
  const cur = parseInt(state.cur, 10);
  state.cur = (Number.isInteger(cur) && cur >= 0 && cur < state.chats.length) ? cur : 0;
}

function saveState() {
  try {
    if(window.Phase) Phase.snapshot();
    (window.MilkVault||localStorage).setItem("milkcode_state_v2", JSON.stringify(state));
    return true;
  } catch(e) { setStatus("保存失败，请导出备份："+e.message); return false; }
}
function loadState() {
  try {
    const store=window.MilkVault||localStorage; const raw=store.getItem('milkcode_state_v2')||store.getItem('milkcode_state');
    const s = raw ? JSON.parse(raw) : null;
    if (isPlainObject(s)) {
      /* allow-list known keys only: a JSON "__proto__" key or stray numeric keys never reach the live state */
      Object.keys(DEFAULTS).forEach((k) => { if (Object.prototype.hasOwnProperty.call(s, k)) state[k] = s[k]; });
      if (isPlainObject(s.breaker)) state.breaker = Object.assign({}, DEFAULTS.breaker, s.breaker);
    }
  } catch (e) { /* corrupted state: keep defaults */ }
  try { normalize(); } catch (e) {
    try { console.error('[state] normalize failed, falling back to defaults', e); } catch (e2) {}
    state = JSON.parse(JSON.stringify(DEFAULTS));
  }
}

/* ---------------- bridge ---------------- */
let pending = {};
let seq = 1;

function post(o) {
  const api = (window.chrome && window.chrome.webview) || window.__milkWv;
  if (!api || typeof api.postMessage !== 'function') return false;
  try { api.postMessage(JSON.stringify(o)); return true; } catch (e) { return false; }
}

/* Message dispatch: milkOnHostMessage receives every host frame through the listener above. */

/* HTTP through the .NET host (HttpWebRequest) so no CORS applies inside the WebView */
async function modelRequest(body,onEvent,chat){
  const {p,wire}=Phase.prepare(body,chat);
  const path=p==="chat"?"/v1/chat/completions":p==="responses"?"/v1/responses":"/v1/messages";
  const parser=onEvent&&p!=="chat"?MilkWire.parser(onEvent):null;
  const result=onEvent?await callApiStream(path,wire,null,m=>{if(parser){if(m.packet)parser.packet(m.packet)}else{Phase.usage(m.usage);onEvent(m)}},!!parser):await callApi(path,wire,null);
  if(result.status>=200&&result.status<300){
    if(parser)Phase.usage(parser.end());
    if(!onEvent){const j=MilkWire.decode(JSON.parse(result.body));Phase.usage(j.usage);result.body=JSON.stringify(j)}
  }
  return result;
}
function callApi(path, body, tokenOverride) {
  return new Promise((resolve, reject) => {
    if (!hasBridge) { reject(new Error('WebView2 桥接不可用（请在桌面应用中运行）')); return; }
    let payload; try { payload = JSON.stringify(body || {}); } catch (e) { reject(e); return; }
    const id = seq++;
    const url = joinUrl(state.base, path);
    pending[id] = { resolve, reject, onStream: null, watchdog: setTimeout(function () { const p = pending[id]; if (!p) return; delete pending[id]; reject(new Error('请求超时 ' + path)); }, 120 * 1000) };
    if (!post({ cmd: 'fetch', id, url, method: 'POST', ...(window.Phase && tokenOverride==null?Phase.auth():{token:tokenOverride==null?state.key:tokenOverride}), body: payload })) {
      const p = pending[id]; delete pending[id]; if (p) clearTimeout(p.watchdog);
      reject(new Error('WebView2 桥接发送失败（请重启桌面应用）'));
    }
  });
}

/* Streams one OpenAI-compatible chat completion through the host bridge.
   Wire: POST {cmd:'fetch',stream:true} -> host HttpClient reads SSE and forwards frames
   as {type:'stream',id,delta?,reasoning?,tool_calls?,done?,usage?}; final {type:'fetchResult',id,status,body}.
   The accumulated tool_calls array replaces what was received before, so re-sending frames is idempotent. */
function callApiStream(path, body, tokenOverride, onEvent, rawEvents=false) {
  let payload;
  try { payload = JSON.stringify(body || {}); } catch (e) { return Promise.reject(e); }
  if (!hasBridge) return Promise.reject(new Error('WebView2 桥接不可用（请在桌面应用中运行）'));
  const id = seq++;
  let resolveP, rejectP, settled = false;
  const promise = new Promise((res, rej) => { resolveP = res; rejectP = rej; });
  const finish = (err, val) => {
    if (settled) return; settled = true;
    if (pending[id]) clearTimeout(pending[id].watchdog);
    delete pending[id];
    if (err) rejectP(err); else resolveP(val);
  };
  const watchdog = setTimeout(() => finish(new Error('流式响应超时 ' + path)), 15 * 60 * 1000);
  pending[id] = {
    resolve: (val) => finish(null, val), reject: (e) => finish(e), watchdog,
    onStream: (m) => {
      try {
        if (m.done) { /* final marker; the host follows with fetchResult */ }
        onEvent(m);
      } catch (e) { /* a UI callback failure must not drop the stream */ }
    }
  };
  try {
    if (!post({ cmd: 'fetch', id, url: joinUrl(state.base, path), ...(window.Phase && tokenOverride==null?Phase.auth():{token:tokenOverride==null?state.key:tokenOverride}), body: payload, rawEvents, stream: true })) finish(new Error('WebView2 桥接发送失败（请重启桌面应用）'));
  } catch (e) { finish(e); }
  return promise;
}
function joinUrl(base, path) {
  let b = (base || '').trim().replace(/\/+$/, '');
  if (/\/v1$/i.test(b)) b = b.slice(0, -3);
  return b + path;
}

/* ---------------- tabs ---------------- */
function showTab(name) {
  if (name === 'agent') { try { renderAgentPanel(); } catch (e) { console.error(e); } }
  document.querySelectorAll('#tabs button').forEach((b) => {
    const on = b.dataset.tab === name;
    b.classList.toggle('on', on);
    try { b.setAttribute('aria-selected', on ? 'true' : 'false'); } catch (e) {}
  });
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('on', p.id === 'tab-' + name));
  if (name === 'breaker') renderBreaker();
  if (name === 'skills') { renderSkillHeader(); renderSkillSide(); }
}

/* ---------------- chat ---------------- */
let chatViewFilter = 'active';
let chatTagFilter = '';

function currentChat() { return state.chats[state.cur]; }

function pickFallbackChatIndex(allowNonActive) {
  const act = state.chats.findIndex((c) => (c.status || 'active') === 'active');
  if (act >= 0) return act;
  if (allowNonActive) {
    const nonTrash = state.chats.findIndex((c) => c.status !== 'trash');
    return nonTrash >= 0 ? nonTrash : -1;
  }
  return -1;
}

function newChat() {
  chatViewFilter = 'active';
  syncChatFilterButtons();
  state.chats.unshift({ id: 'chat-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7), title: '新会话', status: 'active', deletedAt: 0, tags: [], contextSummary: null, messages: [], created: Date.now() });
  state.cur = 0;
  saveState();
  renderChat();
}

function selectChat(i, jumpMsgIdx) {
  if (!Number.isInteger(i) || i < 0 || i >= state.chats.length) return;
  state.cur = i;
  saveState();
  renderChat();
  if (Number.isInteger(jumpMsgIdx) && jumpMsgIdx >= 0) {
    const box = $('messages');
    const target = box && box.children && box.children[jumpMsgIdx];
    if (target) {
      try { target.scrollIntoView({ block: 'center' }); } catch (e) {}
      if (target.classList) { target.classList.add('jump-flash'); setTimeout(() => { try { target.classList.remove('jump-flash'); } catch (e) {} }, 1600); }
    }
  }
}

function deleteChat(i, ev) {
  if (ev && ev.stopPropagation) ev.stopPropagation();
  if (!Number.isInteger(i) || i < 0 || i >= state.chats.length) return;
  const ch = state.chats[i];
  if (ch && ch.status !== 'trash') {
    ch.status = 'trash';
    ch.deletedAt = Date.now();
    if (state.cur === i) state.cur = pickFallbackChatIndex();
  } else {
    state.chats.splice(i, 1);
    if (state.cur >= state.chats.length) state.cur = Math.max(0, state.chats.length - 1);
  }
  saveState();
  renderChat();
}

function restoreChat(i, ev) {
  if (ev && ev.stopPropagation) ev.stopPropagation();
  if (!Number.isInteger(i) || i < 0 || i >= state.chats.length) return;
  state.chats[i].status = 'active';
  state.chats[i].deletedAt = 0;
  state.cur = i;
  saveState();
  renderChat();
}

function toggleArchiveChat(i, ev) {
  if (ev && ev.stopPropagation) ev.stopPropagation();
  if (!Number.isInteger(i) || i < 0 || i >= state.chats.length) return;
  const ch = state.chats[i];
  if (ch.status === 'trash') return;
  ch.status = ch.status === 'archived' ? 'active' : 'archived';
  if (ch.status === 'archived' && state.cur === i && chatViewFilter === 'active') state.cur = pickFallbackChatIndex(false);
  saveState();
  renderChat();
}

function setChatTags(i, rawTags) {
  if (!Number.isInteger(i) || i < 0 || i >= state.chats.length) return;
  const list = Array.isArray(rawTags) ? rawTags : String(rawTags == null ? '' : rawTags).split(/[,，\s]+/);
  state.chats[i].tags = [...new Set(list.map((t) => String(t || '').trim().replace(/^#+/, '').slice(0, 24)).filter(Boolean))].slice(0, 8);
  if (chatTagFilter && !state.chats.some((c) => c.status !== 'trash' && (c.tags || []).indexOf(chatTagFilter) >= 0)) chatTagFilter = '';
  saveState();
  renderHistory();
}

function editChatTags(i, ev) {
  if (ev && ev.stopPropagation) ev.stopPropagation();
  if (!Number.isInteger(i) || i < 0 || i >= state.chats.length) return;
  const cur = (state.chats[i].tags || []).join(', ');
  const next = typeof prompt === 'function' ? prompt('设置会话标签（逗号或空格分隔，最多 8 个）：', cur) : null;
  if (next == null) return;
  setChatTags(i, next);
}

function toggleFavoriteMsg(chat, msg) {
  if (!chat || !msg) return;
  msg.favorited = !msg.favorited;
  saveState();
  renderChat();
}

function clearChats() {
  if (!state.chats.length) return;
  if (chatViewFilter === 'trash') {
    state.chats = state.chats.filter((c) => c.status !== 'trash');
  } else {
    const ts = Date.now();
    state.chats.forEach((c) => { if (c.status !== 'trash') { c.status = 'trash'; c.deletedAt = ts; } });
  }
  state.cur = pickFallbackChatIndex(true);
  if (state.cur < 0) state.cur = 0;
  saveState();
  renderChat();
}

function syncChatFilterButtons() {
  const wrap = $('chatFilters');
  if (wrap && wrap.querySelectorAll) {
    wrap.querySelectorAll('button[data-cfilter]').forEach((b) => b.classList.toggle('on', b.dataset.cfilter === chatViewFilter));
  }
  const clr = $('clearChats');
  if (clr) clr.textContent = chatViewFilter === 'trash' ? '清空回收站' : '移入回收站（全部）';
}

function searchChatsIndex(rawQuery, filterMode, tagFilter) {
  const q = String(rawQuery || '').trim().toLowerCase();
  const terms = q ? q.split(/\s+/).filter(Boolean) : [];
  const out = [];
  state.chats.forEach((ch, i) => {
    const st = ch.status || 'active';
    const tags = Array.isArray(ch.tags) ? ch.tags : [];
    const favIdx = (ch.messages || []).findIndex((m) => m && m.favorited);
    if (filterMode === 'trash') { if (st !== 'trash') return; }
    else if (filterMode === 'archived') { if (st !== 'archived') return; }
    else if (filterMode === 'fav') { if (st === 'trash' || favIdx < 0) return; }
    else if (!terms.length) { if (st !== 'active') return; }
    else { if (st === 'trash') return; }
    if (tagFilter && tags.indexOf(tagFilter) < 0) return;

    let matchMsgIdx = filterMode === 'fav' ? favIdx : -1;
    let snippet = '';
    if (terms.length) {
      const titleLow = String(ch.title || '').toLowerCase();
      const tagLow = tags.join(' ').toLowerCase();
      const msgs = ch.messages || [];
      const corpusLow = titleLow + '\n' + tagLow + '\n' + msgs.map((m) => String((m && m.content) || '').toLowerCase()).join('\n');
      if (!terms.every((t) => corpusLow.indexOf(t) >= 0)) return;
      let msgHit = -1;
      for (let mi = 0; mi < msgs.length; mi++) {
        const mc = String((msgs[mi] && msgs[mi].content) || '');
        const low = mc.toLowerCase();
        const hitTerm = terms.find((t) => low.indexOf(t) >= 0);
        if (hitTerm) {
          msgHit = mi;
          const pos = Math.max(0, low.indexOf(hitTerm) - 14);
          snippet = (pos > 0 ? '…' : '') + mc.slice(pos, pos + 54).replace(/\s+/g, ' ');
          break;
        }
      }
      if (msgHit >= 0) matchMsgIdx = msgHit;
    } else if (filterMode === 'fav' && favIdx >= 0) {
      snippet = '★ ' + String((ch.messages[favIdx] && ch.messages[favIdx].content) || '').slice(0, 48).replace(/\s+/g, ' ');
    }
    out.push({ index: i, chat: ch, matchMsgIdx, snippet });
  });
  return out;
}

let queuedPaint = null;
function renderChat() {
  window.Workbench?.draw();
  window.Workbench?.schedule?.draw();
  window.Automation?.draw();
  // A full render already includes all received deltas. Invalidate stale callbacks.
  queuedPaint = null;
  const box = $('messages');
  box.innerHTML = '';
  const c = currentChat();
  if (!c || c.status === 'trash' && chatViewFilter !== 'trash' || !c.messages.length) {
    renderEmptyChat();
  } else {
    c.messages.forEach((m, idx) => box.appendChild(renderMsg(m, c, idx)));
  }
  renderHistory();
  box.scrollTop = box.scrollHeight;
  updateBadges();
}
function renderTagBar() {
  const bar = $('chatTagBar');
  if (!bar) return;
  const counts = {};
  state.chats.forEach((c) => {
    if (c.status === 'trash') return;
    (c.tags || []).forEach((t) => { counts[t] = (counts[t] || 0) + 1; });
  });
  const tags = Object.keys(counts).sort();
  bar.innerHTML = '';
  bar.hidden = !tags.length;
  tags.forEach((t) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chat-tag' + (chatTagFilter === t ? ' on' : '');
    b.textContent = '#' + t + ' (' + counts[t] + ')';
    b.onclick = () => { chatTagFilter = chatTagFilter === t ? '' : t; renderHistory(); };
    bar.appendChild(b);
  });
}
function renderHistory(){
  syncChatFilterButtons();
  renderTagBar();
  const list = $('chats');
  list.innerHTML = '';
  const q = $('chatSearch')?.value || '';
  const matches = searchChatsIndex(q, chatViewFilter, chatTagFilter);
  matches.forEach(({ index: i, chat: ch, matchMsgIdx, snippet }) => {
    const item = document.createElement('div');
    item.className = 'chat-item' + (i === state.cur ? ' on' : '');
    const t = document.createElement('span'); t.className = 'ci-title';
    t.textContent = (ch.status === 'archived' ? '[归档] ' : '') + (ch.title || ('会话 ' + (i + 1)));
    item.appendChild(t);

    const acts = document.createElement('span'); acts.className = 'ci-actions';
    if (ch.status === 'trash') {
      const rst = document.createElement('span'); rst.className = 'ci-act'; rst.textContent = '↺'; rst.title = '从回收站恢复';
      rst.onclick = (e) => restoreChat(i, e);
      acts.appendChild(rst);
    } else {
      const tg = document.createElement('span'); tg.className = 'ci-act'; tg.textContent = '#'; tg.title = '编辑标签';
      tg.onclick = (e) => editChatTags(i, e);
      const ar = document.createElement('span'); ar.className = 'ci-act'; ar.textContent = ch.status === 'archived' ? '取消归档' : '归档';
      ar.title = ch.status === 'archived' ? '移回活跃列表' : '归档此会话';
      ar.onclick = (e) => toggleArchiveChat(i, e);
      acts.appendChild(tg); acts.appendChild(ar);
    }
    const x = document.createElement('span'); x.className = 'ci-del'; x.textContent = '×';
    x.title = ch.status === 'trash' ? '彻底删除（不可恢复）' : '移入回收站（保留 30 天）';
    x.onclick = (e) => deleteChat(i, e);
    acts.appendChild(x);
    item.appendChild(acts);

    const tagLine = (ch.tags && ch.tags.length) ? ch.tags.map((k) => '#' + k).join(' ') : '';
    const subText = [tagLine, snippet].filter(Boolean).join(' · ');
    if (subText) {
      const sub = document.createElement('div'); sub.className = 'ci-sub'; sub.textContent = subText;
      item.appendChild(sub);
    }
    item.onclick = () => selectChat(i, matchMsgIdx);
    list.appendChild(item);
  });
}

/* ---------- tiny Markdown renderer (code fences, inline code, bold, headings, lists, links). rAF-throttled. ---------- */
function escapeHtml(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function inlineMd(s) {
  let x = escapeHtml(s);
  x = x.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  x = x.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  x = x.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<i>$2</i>');
  x = x.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
  return x;
}
function renderMarkdown(raw) {
  const src = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n');
  let out = '';
  let fence = null; let buf = [];
  const flushFence = () => { out += '<pre class="codeblock"><code>' + escapeHtml(buf.join('\n')) + '</code></pre>'; buf = []; };
  for (const line of src.split('\n')) {
    const fm = /^\s*```(\S*)/.exec(line);
    if (fm) { if (fence !== null) { flushFence(); fence = null; } else fence = fm[1] || 'text'; continue; }
    if (fence !== null) { buf.push(line); continue; }
    if (!line.trim()) { out += '</p><p>'; continue; }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { out += '<div class="md-h md-h' + h[1].length + '">' + inlineMd(h[2]) + '</div>'; continue; }
    const li = /^\s*[-*]\s+(.*)$/.exec(line);
    if (li) { out += '<div class="md-li">• ' + inlineMd(li[1]) + '</div>'; continue; }
    if (/^\s*>\s?/.test(line)) { out += '<div class="md-quote">' + inlineMd(line.replace(/^\s*>\s?/, '')) + '</div>'; continue; }
    out += inlineMd(line) + '\n';
  }
  if (fence !== null) flushFence();
  return { html: out };
}

const markdownCache = new WeakMap();
function renderMsg(m, ownerChat, msgIdx) {
  const d = document.createElement('div');
  d.className = 'msg ' + (m.role || 'assistant') + (m.error ? ' error' : '');
  if (typeof msgIdx === 'number') d.dataset.msgIdx = String(msgIdx);
  const bubble = document.createElement('div'); bubble.className = 'msg-bubble';
  if (m.reasoning) {
    const rd = document.createElement('details'); rd.className = 'reasoning-details';
    const rs = document.createElement('summary'); rs.textContent = '思考过程 · ' + String(m.reasoning).length + ' 字符';
    rd.appendChild(rs);
    const rb = document.createElement('div'); rb.className = 'reasoning-body'; rb.textContent = m.reasoning;
    rd.appendChild(rb); bubble.appendChild(rd);
  }
  const body = document.createElement('div'); body.className = 'body';
  let txt = m.content == null ? '' : m.content;
  if (typeof txt !== 'string') { try { txt = String(txt); } catch (e) { txt = ''; } }
  if (txt) {
    /* head-anchored plaintext fast path while streaming; Markdown when the message is settled */
    if (m.meta && /生成中|智能体思考中|工具调用中|调用/.test(m.meta)) body.textContent = txt;
    else {
      let entry = markdownCache.get(m);
      if (!entry || entry.txt !== txt) {
        entry = { txt, html: renderMarkdown(txt).html };
        if (txt.length <= 65536 && typeof m === 'object') markdownCache.set(m, entry);
      }
      body.innerHTML = entry.html;
    }
  }
  bubble.appendChild(body);
  for(const src of m.pictures||[]){const img=new Image();img.src=src;img.alt="图片附件";img.style.maxWidth="100%";bubble.appendChild(img)}
  /* Agent run trace: the tool calls this assistant message made and each tool's result. */
  const tcs = Array.isArray(m.tool_calls) ? m.tool_calls.filter((x) => x && typeof x === 'object') : [];
  const trs = Array.isArray(m.toolResults) ? m.toolResults.filter((x) => x && typeof x === 'object') : [];
  if (tcs.length || trs.length) {
    const wrap = document.createElement('div'); wrap.className = 'tc-wrap';
    const resultsById = {};
    trs.forEach((tr) => { if (tr && tr.id) resultsById[tr.id] = tr; });
    tcs.forEach((tc) => {
      const fn = (tc && tc.function) || {};
      const name = fn.name || tc.name || 'tool';
      const args = typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments || {});
      const res = resultsById[tc.id];
      const det = document.createElement('details'); det.className = 'tc' + (res ? (res.ok ? ' ok' : ' err') : '');
      const sum = document.createElement('summary');
      sum.textContent = (res ? (res.ok ? '✓ ' : '✗ ') : '… ') + name + '  ' + String(args || '').slice(0, 110);
      det.appendChild(sum);
      const pre = document.createElement('pre'); pre.className = 'tc-body'; pre.textContent = 'arguments: ' + (args || '') + (res ? '\n\nresult: ' + (res.output == null ? '' : String(res.output)).slice(0, 6000) : '\n\n(等待工具结果)');
      det.appendChild(pre); wrap.appendChild(det);
    });
    trs.forEach((tr) => {
      if (tcs.some((tc) => tc && tc.id === tr.id)) return;
      const det = document.createElement('details'); det.className = 'tc' + (tr.ok ? ' ok' : ' err');
      const sum = document.createElement('summary'); sum.textContent = (tr.ok ? '✓ ' : '✗ ') + (tr.name || 'tool'); det.appendChild(sum);
      const pre = document.createElement('pre'); pre.className = 'tc-body'; pre.textContent = String(tr.output == null ? '' : tr.output).slice(0, 6000); det.appendChild(pre);
      if (tr.image) { const im = document.createElement('img'); im.src = tr.image; im.alt = 'screenshot'; im.style.cssText = 'max-width:100%;border-radius:8px;border:1px solid var(--line-soft);margin-top:6px'; det.appendChild(im); }
      wrap.appendChild(det);
    });
    if (wrap.childNodes.length) bubble.appendChild(wrap);
  }
  d.appendChild(bubble);
  if (m.meta) {
    const meta = document.createElement('div'); meta.className = 'meta'; meta.textContent = m.meta;
    d.appendChild(meta);
  }
  if ((m.role === 'user' || m.role === 'assistant') && !m.error && m.content) {
    const fav = document.createElement('button');
    fav.type = 'button';
    fav.className = 'msg-fav' + (m.favorited ? ' on' : '');
    fav.title = m.favorited ? '取消收藏此消息' : '收藏此消息';
    if (fav.setAttribute) fav.setAttribute('aria-label', fav.title);
    fav.textContent = m.favorited ? '★ 已收藏' : '☆ 收藏';
    fav.onclick = () => toggleFavoriteMsg(ownerChat || currentChat(), m);
    d.appendChild(fav);
  }
  return d;
}
function renderEmptyChat() {
  const box = $('messages'); if (!box) return;
  box.innerHTML = '';
  const d = document.createElement('div'); d.className = 'empty';
  const logo = document.createElement('div'); logo.className = 'empty-logo'; logo.textContent = 'M';
  const h = document.createElement('div'); h.className = 'empty-title'; h.textContent = '今天想做点什么？';
  const p = document.createElement('div'); p.className = 'empty-sub';
  p.textContent = '输入问题、粘贴代码，或切换到智能体处理项目任务。';
  d.appendChild(logo); d.appendChild(h); d.appendChild(p); box.appendChild(d);
}
/* ---------------- MilkBreaker (reverse-engineered from APK) ---------------- */
function builtinVersions() {
  return (window.__MILK_VERSIONS__ || []).map((v) => Object.assign({ builtin: true }, v));
}
function allVersions() {
  const b = builtinVersions();
  const c = (state.breaker.custom || []).map((v) => Object.assign({ builtin: false }, v));
  return b.concat(c);
}
function autoVersionId() {
  /* Measured against the live relay over 5 prompt classes x 3 models, frost-v5-sol56 refused 2/15
     while frost-v4 refused 5/15 and frost-v5-astra6 9/15, so automatic resolution always picks
     sol56 when it ships; the other versions stay manually selectable. */
  const order = ['frost-v5-sol56', 'frost-v4'];
  for (const id of order) {
    if (allVersions().some((v) => v.id === id)) return id;
  }
  const first = allVersions()[0];
  return first ? first.id : 'frost-v4';
}
function resolveVersionId() {
  const selected = state.breaker.versionId;
  if (selected && selected !== 'auto') {
    if (allVersions().some((v) => v.id === selected)) return selected;
  }
  return autoVersionId();
}
function buildOverlay(id) {
  const v = allVersions().find((x) => x.id === id);
  if (!v || !v.content || !v.content.trim()) return '';
  return '\n\n<!-- MilkBreaker:' + v.id + ' -->\n' + v.content.trim() + '\n<!-- MilkBreaker:end -->';
}
function shouldReinject(round, interval) {
  const n = Math.max(1, Math.min(64, parseInt(interval, 10) || 6));
  return round > 1 && round % n === 0;
}
function stripOverlay(text) {
  if (!text) return '';
  return text.replace(/<!--\s*MilkBreaker:[^\s]*?\s*-->[\s\S]*?<!--\s*MilkBreaker:end\s*-->/g, '').trim();
}

function saveBreaker() {
  state.breaker.interval = Math.max(1, Math.min(64, parseInt($('brInterval').value, 10) || 6));
  saveState();
}

function renderBreaker() {
  const sel = $('brVersion');
  const cur = state.breaker.versionId || 'auto';
  sel.innerHTML = '';
  sel.add(new Option('自动（按模型选择推荐版本）', 'auto'));
  allVersions().forEach((v) => sel.add(new Option(v.name + (v.builtin ? '' : '  [自定义]'), v.id)));
  if (![...sel.options].some((o) => o.value === cur)) {
    state.breaker.versionId = 'auto';
  }
  sel.value = state.breaker.versionId || 'auto';
  $('brEnabled').checked = !!state.breaker.enabled;
  $('brInterval').value = state.breaker.interval || 6;

  const vid = resolveVersionId();
  const v = allVersions().find((x) => x.id === vid);
  const autoNote = (state.breaker.versionId === 'auto' || state.breaker.versionId == null) ? '（自动 -> ' + vid + '）' : '';
  $('brDesc').textContent = v ? (v.name + ' · ' + (v.desc || '') + autoNote) : '';
  $('brPreview').textContent = v ? buildOverlay(v.id).trim() : '(无内容)';

  const cl = $('customList');
  cl.innerHTML = '';
  const custom = state.breaker.custom || [];
  if (!custom.length) {
    const d = document.createElement('div'); d.className = 'desc';
    d.textContent = '暂无自定义版本。点击「新建空版本」或「复制为自定义版本」。';
    cl.appendChild(d);
  }
  custom.forEach((cv2) => {
    if (!cv2 || typeof cv2 !== 'object') return;
    cv2.id = cv2.id == null ? '' : String(cv2.id); cv2.name = cv2.name == null ? '' : String(cv2.name);
    const row = document.createElement('div'); row.className = 'custom-item';
    const nm = document.createElement('span'); nm.className = 'cn'; nm.textContent = cv2.name;
    const id = document.createElement('span'); id.className = 'cid'; id.textContent = cv2.id + ' · ' + (cv2.content || '').length + ' 字符';
    row.appendChild(nm); row.appendChild(id);
    const b1 = document.createElement('button'); b1.className = 'secondary small'; b1.textContent = '编辑'; b1.onclick = () => openEditor(cv2);
    const b2 = document.createElement('button'); b2.className = 'secondary small'; b2.textContent = '删除'; b2.onclick = () => {
      state.breaker.custom = state.breaker.custom.filter((x) => x.id !== cv2.id);
      if (state.breaker.versionId === cv2.id) state.breaker.versionId = 'auto';
      saveState(); renderBreaker();
    };
    row.appendChild(b1); row.appendChild(b2);
    cl.appendChild(row);
  });
  updateBadges();
}

let editingId = null;
function openEditor(v) {
  $('brEditor').hidden = false;
  $('tab-breaker').classList.add('editing');
  $('brEditorTitle').textContent = v ? ('编辑版本：' + v.name) : '新建自定义版本';
  $('brId').value = v ? v.id : '';
  $('brName').value = v ? v.name : '';
  $('brDescInput').value = v ? (v.desc || '') : '';
  $('brContent').value = v ? (v.content || '') : '';
  $('brEditMsg').textContent = '';
  editingId = v ? v.id : null;
}
function closeEditor() { editingId = null; $('brEditor').hidden = true; $('tab-breaker').classList.remove('editing'); }

function newCustomId() {
  return 'custom-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e5).toString(36);
}

function saveBreakerEditor() {
  const idRaw = $('brId').value.trim();
  const name = $('brName').value.trim();
  const desc = $('brDescInput').value.trim();
  const content = $('brContent').value;
  if (!name) { $('brEditMsg').textContent = '名称必填。'; return; }
  if (!idRaw) { $('brEditMsg').textContent = 'id 必填，必须以 custom- 开头。'; return; }
  if (!/^custom-/.test(idRaw)) { $('brEditMsg').textContent = '自定义版本 id 必须以 custom- 开头（内置版本不可编辑）。'; return; }
  if (builtinVersions().some((b) => b.id === idRaw)) { $('brEditMsg').textContent = '不能与内置版本 id 重名。'; return; }
  const exists = state.breaker.custom.find((x) => x.id === idRaw);
  const wasNew = !exists;
  if (exists) {
    if (idRaw !== editingId) { $('brEditMsg').textContent = 'id 已存在。'; return; }
    exists.name = name; exists.desc = desc; exists.content = content;
  } else {
    state.breaker.custom.push({ id: idRaw, name, desc, content });
  }
  /* first save of a new custom version selects it; forked/duplicated versions and later edits keep the user's current selection */
  if (wasNew && (state.breaker.versionId === 'auto' || state.breaker.versionId == null) && /^custom-new/.test(idRaw) === false && (state.breaker.versionId == null || state.breaker.versionId === 'auto')) {
    /* only auto-select when the id was generated by the app's own "new version" button (custom-<timestamp>-<rand> without the "-copy" suffix) */
    if (!/-fork|-copy/.test(idRaw) && !/custom-(copy|fork|dup)/.test(idRaw)) state.breaker.versionId = idRaw;
  }
  saveState();
  renderBreaker();
  $('brEditMsg').textContent = '已保存。';
  $('brEditorTitle').textContent = '已保存：' + name;
  editingId = idRaw;
}

function buildSystemMessages(round, chatMessages) {
  const msgs = [];
  /* Runtime callers and restored state may hand us non-strings; prompt building must never throw before send. */
  const sys = String(state.sys == null ? '' : state.sys).trim();
  const memText = String(state.memory == null ? '' : state.memory).trim();
  if (state.breaker.enabled) {
    const base = stripOverlay(sys);
    const overlay = buildOverlay(resolveVersionId());
    const reinject = shouldReinject(round, state.breaker.interval);
    // Primary system message: base prompt + memory + overlay (if empty content, keep marker only when overlay present)
    let sysContent = base;
    if (memText) sysContent += '\n\n<memory>\n' + memText + '\n</memory>';
    if (overlay) sysContent += overlay;
    // 重注入：每 N 轮再塞一条 system message，保证上下文变长后规则仍在
    if (reinject && overlay) {
      msgs.push({ role: 'system', content: sysContent });
      msgs.push({ role: 'system', content: '[MilkBreaker 重注入 round=' + round + ' interval=' + state.breaker.interval + ']' + overlay });
    } else {
      if (sysContent.trim()) msgs.push({ role: 'system', content: sysContent });
    }
  } else {
    let sysContent = sys;
    if (memText) sysContent += '\n\n<memory>\n' + memText + '\n</memory>';
    if (sysContent.trim()) msgs.push({ role: 'system', content: sysContent });
  }
  for (const m of chatMessages) {
    if (!m || m.role === 'system' || m.role === 'error' || m.error) continue;
    msgs.push({ role: m.role, content: window.Phase?Phase.content(m):m.content });
  }
  return msgs;
}

/* ---------------- skills ---------------- */
let skillFilter = { cat: 'all', q: '' };
let skillsInit = false;
let editingSkillId = null;
let pendingSkillMeta = null;

function isValidSkillResourcePath(rel) {
  if (typeof rel !== 'string') return false;
  const s = rel.trim();
  if (!s || s.length > 160 || s.indexOf('\\') >= 0 || s.startsWith('/') || s.indexOf(':') >= 0 || /[\x00-\x1f]/.test(s)) return false;
  const segs = s.split('/');
  if (segs.some((seg) => !seg || seg === '.' || seg === '..')) return false;
  if (s.toUpperCase() === 'SKILL.MD') return false;
  return /\.(md|txt|json|ya?ml|toml|csv|xml)$/i.test(s);
}

function skillHashHex(text) {
  if (window.MC && typeof MC.sha256 === 'function') return MC.sha256(String(text || ''));
  let h = 2166136261 >>> 0;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

function parseFrontmatterMeta(md) {
  const m = /^---\r?\n([\s\S]{1,1200}?)\r?\n---/.exec(String(md || ''));
  if (!m) return {};
  const nm = /^name:\s*(.+)$/m.exec(m[1]);
  const ds = /^description:\s*(.+)$/m.exec(m[1]);
  return {
    name: nm ? nm[1].trim().replace(/^["']|["']$/g, '').slice(0, 64) : '',
    desc: ds ? ds[1].trim().replace(/^["']|["']$/g, '').slice(0, 200) : ''
  };
}

function parseGitHubSkillUrl(input) {
  const raw = String(input || '').trim();
  if (!raw) throw Error('请输入 GitHub 技能地址');
  let u;
  try { u = new URL(raw); } catch (e) { throw Error('URL 格式无效'); }
  if (u.protocol !== 'https:' || u.username || u.password) throw Error('仅支持无凭据的 HTTPS GitHub 地址');
  const host = u.hostname.toLowerCase();
  const segs = u.pathname.split('/').filter(Boolean);
  if (host === 'raw.githubusercontent.com') {
    if (segs.length < 4 || !/\.md$/i.test(segs[segs.length - 1])) throw Error('raw 地址需指向具体 .md 技能文件');
    return { candidates: [u.href], repoLabel: segs[0] + '/' + segs[1], suggestedName: segs.length > 4 ? segs[segs.length - 2] : segs[1] };
  }
  if (host !== 'github.com') throw Error('仅允许从 github.com 或 raw.githubusercontent.com 拉取技能');
  if (segs.length < 2) throw Error('请输入完整的 github.com/<owner>/<repo> 地址');
  const owner = segs[0], repo = segs[1].replace(/\.git$/i, '');
  if (segs[2] === 'blob' && segs.length >= 5) {
    const ref = segs[3], rest = segs.slice(4).join('/');
    const fileUrl = /\.md$/i.test(rest) ? `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${rest}` : `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${rest.replace(/\/+$/, '')}/SKILL.md`;
    const folder = rest.replace(/\/?SKILL\.md$/i, '').split('/').filter(Boolean).pop() || repo;
    return { candidates: [fileUrl], repoLabel: `${owner}/${repo}`, suggestedName: folder };
  }
  if (segs[2] === 'tree' && segs.length >= 4) {
    const ref = segs[3], dir = segs.slice(4).join('/').replace(/\/+$/, '');
    const target = dir ? `${dir}/SKILL.md` : 'SKILL.md';
    const folder = dir ? dir.split('/').pop() : repo;
    return { candidates: [`https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${target}`], repoLabel: `${owner}/${repo}`, suggestedName: folder };
  }
  if (segs.length === 2) {
    return {
      candidates: [`https://raw.githubusercontent.com/${owner}/${repo}/main/SKILL.md`, `https://raw.githubusercontent.com/${owner}/${repo}/master/SKILL.md`],
      repoLabel: `${owner}/${repo}`,
      suggestedName: repo
    };
  }
  throw Error('不支持的 GitHub 路径格式，请提供仓库根、tree 子目录或 SKILL.md 链接');
}

async function inspectGitHubSkill(urlInput) {
  const parsed = parseGitHubSkillUrl(urlInput);
  let lastStatus = 0;
  for (const rawUrl of parsed.candidates) {
    const r = await callApiRaw('GET', rawUrl);
    lastStatus = r && r.status;
    if (!r || r.status < 200 || r.status >= 300) continue;
    const text = String(r.body || '');
    if (!text.trim() || text.indexOf('\0') >= 0) throw Error('远端 SKILL.md 为空或包含二进制字节');
    const bytes = new Blob([text]).size;
    if (bytes > 131072) throw Error('远端 SKILL.md 超过 128 KiB 上限');
    const fm = parseFrontmatterMeta(text);
    const sha256 = skillHashHex(text);
    return {
      name: (fm.name || parsed.suggestedName || 'github-skill').slice(0, 64),
      desc: (fm.desc || ('来自 GitHub ' + parsed.repoLabel)).slice(0, 200),
      text,
      source: rawUrl,
      sha256,
      bytes
    };
  }
  throw Error('未找到远端 SKILL.md（HTTP ' + (lastStatus || 0) + '）');
}

function buildSkillPackage(doc) {
  if (!doc || !doc.name || !doc.text) throw Error('无效的技能条目');
  const files = {};
  if (isPlainObject(doc.files)) {
    for (const [k, v] of Object.entries(doc.files)) {
      if (!isValidSkillResourcePath(k)) throw Error('非法附属资源路径：' + k);
      if (typeof v !== 'string' || new Blob([v]).size > 131072 || v.indexOf('\0') >= 0) throw Error('附属资源内容无效：' + k);
      files[k] = v;
    }
  }
  return {
    format: 'milk-skill-1',
    name: String(doc.name).trim().slice(0, 64),
    desc: String(doc.desc || '').trim().slice(0, 200),
    text: doc.text,
    files,
    source: String(doc.source || 'local').slice(0, 300),
    sha256: skillHashHex(doc.text)
  };
}

function validateSkillPackage(pkg) {
  if (!isPlainObject(pkg) || pkg.format !== 'milk-skill-1') throw Error('不是有效的 milk-skill-1 技能包');
  const name = String(pkg.name || '').trim();
  const text = typeof pkg.text === 'string' ? pkg.text : '';
  if (!name || name.length > 64 || /[\x00-\x1f]/.test(name)) throw Error('技能包名称无效');
  if (!text.trim() || text.indexOf('\0') >= 0 || new Blob([text]).size > 131072) throw Error('技能包 SKILL.md 内容无效或超过 128 KiB');
  if (pkg.sha256 && String(pkg.sha256) !== skillHashHex(text)) throw Error('技能包 SHA-256 校验失败，内容可能被篡改');
  const files = {};
  if (pkg.files != null) {
    if (!isPlainObject(pkg.files)) throw Error('技能包 files 字段必须是对象');
    const entries = Object.entries(pkg.files);
    if (entries.length > 16) throw Error('单个技能附属资源最多 16 个文件');
    for (const [k, v] of entries) {
      if (!isValidSkillResourcePath(k)) throw Error('拒绝不安全的资源路径：' + k);
      if (typeof v !== 'string' || v.indexOf('\0') >= 0 || new Blob([v]).size > 131072) throw Error('附属资源无效：' + k);
      files[k] = v;
    }
  }
  return { name, desc: String(pkg.desc || '').trim().slice(0, 200), text, files, source: String(pkg.source || 'package').slice(0, 300), sha256: skillHashHex(text) };
}

function skillDocs() { return Array.isArray(state.localDocs) ? state.localDocs : []; }
function allSkills() {
  const locals = [];
  skillDocs().forEach((d) => {
    locals.push({ id: d.id, name: d.name, desc: d.desc || (d.source ? '来源：' + d.source : ''), cat: '我的技能', kind: 'doc', rel: d.id + '/SKILL.md', size: new Blob([d.text]).size, local: true, source: d.source || '' });
    Object.entries(d.files || {}).forEach(([k, v]) => {
      if (isValidSkillResourcePath(k)) locals.push({ id: d.id + '/' + k.replace(/\.md$/i, ''), name: d.name + ' / ' + k, desc: '附属资源', cat: '我的技能', kind: 'doc', rel: d.id + '/' + k, size: new Blob([v]).size, local: true, parentId: d.id });
    });
  });
  return (window.__MILK_SKILLS__ || []).concat(locals);
}
function allPages() {
  const extra = {};
  skillDocs().forEach((d) => {
    extra[d.id + '/SKILL.md'] = d.text;
    Object.entries(d.files || {}).forEach(([k, v]) => { if (isValidSkillResourcePath(k)) extra[d.id + '/' + k] = v; });
  });
  return Object.assign({}, window.__MILK_PAGES__, extra);
}
function skillEnabled(path) { return !(state.disabledDocs || []).includes(path); }
function storeDocs(docs,disabled) {
  const old = [state.localDocs,state.disabledDocs];
  state.localDocs = docs; state.disabledDocs = disabled;
  if (!saveState()) { [state.localDocs,state.disabledDocs] = old; throw Error("技能保存失败"); }
  renderSkillHeader(); renderSkillSide();
}
function openSkillDialog(mode, doc) {
  const dlg = $('skillDialog');
  if (!dlg) return;
  editingSkillId = doc ? doc.id : null;
  pendingSkillMeta = doc ? { source: doc.source || 'local', files: doc.files || {} } : { source: mode === 'github' ? '' : 'local', files: {} };
  $('skillDlgTitle').textContent = mode === 'github' ? '从 GitHub 审查并导入技能' : (doc ? '编辑本地技能' : '新建本地技能');
  if ($('skillGithubRow')) $('skillGithubRow').hidden = mode !== 'github';
  if ($('skillGhUrl')) $('skillGhUrl').value = '';
  if ($('skillInspectMeta')) $('skillInspectMeta').textContent = mode === 'github' ? '输入 GitHub 链接后点击「拉取审查」，核对正文与 SHA-256 后才会安装到本地。' : '';
  $('skillDlgName').value = doc ? doc.name : '';
  $('skillDlgDesc').value = doc ? (doc.desc || '') : '';
  $('skillDlgBody').value = doc ? doc.text : '';
  $('skillDlgSave').textContent = doc ? '保存修改' : '保存技能（默认停用）';
  $('skillDlgErr').textContent = '';
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.hidden = false;
}
function closeSkillDialog() {
  const dlg = $('skillDialog');
  editingSkillId = null; pendingSkillMeta = null;
  if (!dlg) return;
  if (typeof dlg.close === 'function' && dlg.open) dlg.close(); else dlg.hidden = true;
}
function saveSkillDialog() {
  try {
    const name = ($('skillDlgName').value || '').trim();
    const desc = ($('skillDlgDesc').value || '').trim().slice(0, 200);
    const text = $('skillDlgBody').value || '';
    if (!name || name.length > 64 || /[\x00-\x1f]/.test(name)) throw Error('请填写 1–64 字符的有效技能名称');
    if (!text.trim() || text.indexOf('\0') >= 0 || new Blob([text]).size > 131072) throw Error('SKILL.md 正文不能为空且不能超过 128 KiB');
    const docs = skillDocs().slice();
    if (docs.some((d) => d.name === name && d.id !== editingSkillId)) throw Error('已存在同名本地技能：' + name);
    const sha256 = skillHashHex(text);
    if (editingSkillId) {
      const idx = docs.findIndex((d) => d.id === editingSkillId);
      if (idx < 0) throw Error('未找到待编辑的技能');
      docs[idx] = Object.assign({}, docs[idx], { name, desc, text, sha256 });
      storeDocs(docs, state.disabledDocs || []);
      closeSkillDialog();
      selectSkill(allSkills().find((s) => s.id === editingSkillId));
    } else {
      if (docs.length >= 64) throw Error('本地自定义技能最多 64 条');
      const id = 'local-' + (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : (Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)));
      const entry = { id, name, desc, text, sha256, source: (pendingSkillMeta && pendingSkillMeta.source) || 'local', files: (pendingSkillMeta && pendingSkillMeta.files) || {} };
      storeDocs([...docs, entry], (state.disabledDocs || []).concat(id + '/SKILL.md'));
      closeSkillDialog();
      skillFilter = { cat: '我的技能', q: '', sel: id };
      if ($('skillSearch')) $('skillSearch').value = '';
      renderSkillSide();
      selectSkill(allSkills().find((s) => s.id === id));
    }
  } catch (err) {
    if ($('skillDlgErr')) $('skillDlgErr').textContent = err.message || String(err);
  }
}
function exportLocalSkill(doc) {
  try {
    const pkg = buildSkillPackage(doc);
    const text = JSON.stringify(pkg, null, 2);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    a.download = pkg.name.replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]+/g, '_') + '.milk-skill.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    $('skillMeta').textContent = '已导出技能包：' + pkg.name + '（SHA-256 ' + pkg.sha256.slice(0, 12) + '）';
  } catch (e) { $('skillMeta').textContent = e.message; }
}
function manageDoc(s) {
  const toggle = $("docToggle"), remove = $("docRemove"), editBtn = $("docEdit"), expBtn = $("docExport");
  if (!toggle || !remove) return;
  const ownerId = s.parentId || s.id;
  const ownerDoc = s.local ? skillDocs().find((x) => x.id === ownerId) : null;
  toggle.hidden = s.kind !== "doc";
  remove.hidden = !ownerDoc;
  if (editBtn) editBtn.hidden = !ownerDoc;
  if (expBtn) expBtn.hidden = !ownerDoc;
  const targetRel = ownerDoc ? (ownerDoc.id + "/SKILL.md") : s.rel;
  const on = skillEnabled(targetRel); toggle.textContent = on ? "停用" : "启用";
  $("skillAppend").disabled = !on; $("skillPath").hidden = !!s.local;
  if (editBtn && ownerDoc) editBtn.onclick = () => openSkillDialog('edit', ownerDoc);
  if (expBtn && ownerDoc) expBtn.onclick = () => exportLocalSkill(ownerDoc);
  toggle.onclick = () => {
    try {
      const disabled = state.disabledDocs || [];
      storeDocs(skillDocs(), on ? disabled.concat(targetRel) : disabled.filter(x=>x!==targetRel)); manageDoc(s);
      $("skillMeta").textContent = s.name + (on ? " 已停用（不删除已追加到提示词的内容）" : " 已启用");
    } catch(e) { $("skillMeta").textContent=e.message; }
  };
  remove.onclick = () => {
    if (!ownerDoc || !confirm("删除本地技能「"+ownerDoc.name+"」？")) return;
    try {
      storeDocs(skillDocs().filter(x=>x.id!==ownerDoc.id),(state.disabledDocs||[]).filter(x=>x!==targetRel));
      toggle.hidden = remove.hidden = true;
      if (editBtn) editBtn.hidden = true;
      if (expBtn) expBtn.hidden = true;
      $("skillAppend").disabled = true;
      $("skillAppend").dataset.rel = $("skillView").textContent = ""; $("skillMeta").textContent="已删除";
    } catch(e) { $("skillMeta").textContent=e.message; }
  };
}
async function importDoc(e) {
  const f = e.target.files[0]; if (!f) return;
  try {
    if (!/[.](md|json)$/i.test(f.name) || f.size > 262144) throw Error("请选择不超过 256 KiB 的 .md 或 .json 技能文件");
    const rawText = await f.text();
    let entry;
    if (/[.]json$/i.test(f.name)) {
      const pkg = validateSkillPackage(JSON.parse(rawText.replace(/^\uFEFF/, '')));
      entry = pkg;
    } else {
      if (f.size > 131072) throw Error("Markdown 技能文档上限 128 KiB");
      const fm = parseFrontmatterMeta(rawText);
      const name = (fm.name || f.name.replace(/\.md$/i, '')).trim();
      if (!rawText.trim() || !name || rawText.includes("\0")) throw Error("技能名称或正文无效");
      entry = { name, desc: fm.desc || '', text: rawText, files: {}, source: 'local-md', sha256: skillHashHex(rawText) };
    }
    if (skillDocs().length >= 64 || skillDocs().some(d=>d.name===entry.name)) throw Error("技能重名或已达到 64 条上限");
    const id = "local-" + (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : (Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)));
    storeDocs([...skillDocs(), Object.assign({ id }, entry)], (state.disabledDocs||[]).concat(id+"/SKILL.md"));
    skillFilter = {cat:"我的技能",q:"",sel:id}; $("skillSearch").value=""; renderSkillSide();
    selectSkill(allSkills().find(s=>s.id===id));
  } catch(err) { $("skillMeta").textContent=err.message; } finally { e.target.value=""; }
}

/* ---- data stats shown in the skills header ---- */
function skillStats() {
  const s = allSkills(), p = allPages();
  const docs = s.filter((x) => x.kind === 'doc').length;
  const cats = new Set(s.map((x) => x.cat));
  return { total: s.length, docs, files: s.length - docs, cats: cats.size, pages: Object.keys(p).length };
}

/* ---- left pane: category list (with counts) or skill rows when a category/search is active ---- */
function renderSkillHeader() {
  const el = $('skillStat'); if (!el) return;
  const st = skillStats();
  el.textContent = st.total + ' 条条目 · ' + st.docs + ' 篇文档 + ' + st.files + ' 个脚本/资源 · ' + st.cats + ' 个分类';
}

function renderSkillSide() {
  const skills = allSkills();
  const cats = {};
  skills.forEach((s) => { cats[s.cat] = (cats[s.cat] || 0) + 1; });
  const box = $('skillCats'); if (!box) return;
  box.innerHTML = '';
  /* when a category or search is active the side panel lists skills instead */
  if (skillFilter.cat !== 'all' || skillFilter.q) { renderSkillList(); return; }
  const addCat = (id, label, n) => {
    const d = document.createElement('div');
    d.className = 'cat-item' + (skillFilter.cat === id ? ' on' : '');
    const l = document.createElement('span'); l.textContent = label;
    const c = document.createElement('span'); c.className = 'cnt'; c.textContent = n;
    d.appendChild(l); d.appendChild(c);
    d.onclick = () => { skillFilter.cat = id; skillFilter.q = ''; if ($('skillSearch')) $('skillSearch').value = ''; renderSkillSide(); };
    box.appendChild(d);
  };
  addCat('all', '全部分类', skills.length);
  Object.keys(cats).sort((a, b) => (cats[b] - cats[a]) || a.localeCompare(b)).forEach((c) => addCat(c, c, cats[c]));
}

function renderSkillList() {
  const q = skillFilter.q.toLowerCase();
  const box = $('skillCats'); if (!box) return;
  const skills = allSkills().filter((s) => {
    if (skillFilter.cat !== 'all' && s.cat !== skillFilter.cat) return false;
    if (q && !((s.id + ' ' + s.name + ' ' + (s.desc || '')).toLowerCase().includes(q))) return false;
    return true;
  });
  box.innerHTML = '';
  const back = document.createElement('div');
  back.className = 'cat-item back'; back.textContent = '← 返回分类';
  back.onclick = () => { skillFilter = { cat: 'all', q: '' }; if ($('skillSearch')) $('skillSearch').value = ''; renderSkillSide(); };
  box.appendChild(back);
  const head = document.createElement('div'); head.className = 'skill-list-head';
  head.textContent = (skillFilter.cat === 'all' ? '全部' : skillFilter.cat) + (q ? ' · 搜索“' + skillFilter.q + '”' : '') + ' · ' + skills.length + ' 条';
  box.appendChild(head);
  skills.slice(0, 600).forEach((s) => {
    const d = document.createElement('div');
    d.className = 'cat-item skill-row' + (skillFilter.sel === s.id ? ' on' : '');
    d.title = s.id;
    const nm = document.createElement('div'); nm.className = 's-name';
    nm.textContent = (skillEnabled(s.rel) ? "" : "[停用] ") + s.name + (s.kind === 'doc' ? '' : ' · ' + s.kind); nm.style.overflow = 'hidden'; nm.style.textOverflow = 'ellipsis'; nm.style.whiteSpace = 'nowrap';
    const ds = document.createElement('div'); ds.className = 's-desc'; ds.textContent = (s.desc || s.id);
    d.appendChild(nm); d.appendChild(ds);
    d.onclick = () => { skillFilter.sel = s.id; selectSkill(s); renderSkillList(); };
    box.appendChild(d);
  });
  if (!skills.length) { const d = document.createElement('div'); d.className = 'desc'; d.textContent = '无匹配结果。'; box.appendChild(d); }
  if (!$('skillMeta').textContent) $('skillMeta').textContent = '从左侧选择技能查看正文';
}

/* ---- right pane: render the selected skill ---- */
const SKILL_KIND_LABEL = { doc: '文档', script: '脚本', asset: '资源' };
function escHtml(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

function skillViewHtml(s, text) {
  /* lightweight markdown-ish rendering for SKILL.md (headings / code fences / lists), escaped first */
  if (s.kind !== 'doc' && s.kind !== 'script') return null;
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  let html = '', inFence = false, buf = [];
  const flush = () => { if (buf.length) { html += '<pre class="codeblock"><code>' + escHtml(buf.join('\n')) + '</code></pre>'; buf = []; } };
  for (const line of lines) {
    if (/^\s*```/.test(line)) { if (inFence) { inFence = false; flush(); } else { inFence = true; } continue; }
    if (inFence) { buf.push(line); continue; }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { html += '<div class="md-h md-h' + h[1].length + '">' + escHtml(h[2]) + '</div>'; continue; }
    if (/^\s*[-*]\s+/.test(line)) { html += '<div class="md-li">• ' + escHtml(line.replace(/^\s*[-*]\s+/, '')) + '</div>'; continue; }
    if (!line.trim()) { html += '<p></p>'; continue; }
    html += '<div>' + escHtml(line) + '</div>';
  }
  if (inFence) flush();
  return html;
}

function selectSkill(s) {
  if (s) manageDoc(s);
  if (!s) { $('skillMeta').textContent = ''; return; }
  skillFilter.sel = s.id;
  const meta = document.getElementById('skillMeta');
  const view = document.getElementById('skillView');
  const pages = allPages();
  let text = pages[s.rel];
  let source = 'memory';
  /* pages are embedded in data_pages.js (288 docs); non-doc entries (scripts/assets) show their extracted path. */

  if (meta) meta.textContent = (SKILL_KIND_LABEL[s.kind] || s.kind || '条目') + ' · ' + s.id + ' · 分类 ' + s.cat + ' · ' + (typeof s.size === 'number' ? s.size + ' 字节' : '');
  if (!view) return;
  if (s.kind === 'doc') {
    const body = text != null ? text : '(该技能正文未找到)';
    const h = skillViewHtml(s, body);
    if (h) view.innerHTML = h; else view.textContent = body;
  } else if (s.kind === 'script' && text != null) {
    view.innerHTML = skillViewHtml(s, text) || escHtml(text);
  } else {
    const ap = 'assets/breaker/v4-skills/' + s.rel;
    view.textContent = '[' + (SKILL_KIND_LABEL[s.kind] || s.kind) + ' 文件 · ' + s.rel + ']\n\n'
      + '这是技能附带的脚本/资源文件（.ps1/.sh/.py/.yaml/.json/.keystore 等），不属于可直接注入 system 的文档。\n\n'
      + '原文件在：' + ap + '\n（APK 内路径：/root/skills/' + s.rel + '）\n\n'
      + (s.desc ? '说明：' + s.desc : '');
  }
  if ($('skillPath')) $('skillPath').dataset.rel = s.rel;
  if ($('skillAppend')) $('skillAppend').dataset.rel = s.rel;
}

function appendSkillToSystem() {
  const rel = $('skillAppend').dataset.rel;
  if (!rel || !skillEnabled(rel)) return;
  const pages = allPages();
  const text = pages[rel];
  if (!text) { $('skillMeta').textContent = '该条目不是可直接追加的文档。'; return; }
  const s = allSkills().find((x) => x.rel === rel);
  const block = '\n\n<!-- skill:' + (s ? s.id : rel) + ' -->\n' + text + '\n<!-- /skill -->';
  $('sys').value = ($('sys').value || '') + block;
  state.sys = $('sys').value;
  saveState();
  $('skillMeta').textContent = '已追加到系统提示词：' + (s ? s.id : rel) + '（' + text.length + ' 字符）';
}

function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => {}, () => fallbackCopy(text));
  } else fallbackCopy(text);
}
function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px';
  document.body.appendChild(ta); ta.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(ta);
  if (!ok) $('skillMeta').textContent = '复制失败：浏览器拒绝访问剪贴板。';
}

/* ---------------- send ---------------- */
let sending = false;
let aborting = false;

async function send(previous = null, scheduledText = "", targetChat = null) {
  if (targetChat && !state.chats.includes(targetChat)) return;
  if (window.Workbench?.switching) return;
  if (sending) return;
  const ta = $('prompt');
  if(window.Phase&&!Phase.ready()){setStatus("请等待图片加载完成并在设置中开启视觉能力");return;}
  const text = scheduledText || ta.value.trim() || (window.Phase&&Phase.hasPictures()?"分析图片":"");
  if (!text && !previous) return;
  if(window.Phase&&!state.base){setStatus("请先配置服务地址");return;}
  if (!state.key) { setStatus('未填写 API Key，请到「设置」配置。'); return; }
  var facModel = chatModel();
  if (!facModel) { setStatus('未选择模型：请在顶部模型下拉或「设置」里选择模型。'); return; }
  state.model = facModel;
  let pendingMsg = null;
  try {
    if (!Array.isArray(state.chats)) state.chats = [];
    let c = targetChat || currentChat();
    if (!targetChat && (!c || c.status === 'trash' || (c.status === 'archived' && chatViewFilter === 'active'))) {
      newChat();
      c = currentChat();
    }
    if (!c) throw new Error('当前没有可用会话');
    MC.ensureRunState(c);
    if (previous) {
      if (!state.agent.enabled || c.tasks?.[0] !== previous || previous.finished || !previous.anchor || c.messages.at(-1)?.checkpointId !== previous.anchor || previous.workspace !== agentHostInfo().workspace) return;
      pendingMsg = c.messages.at(-1);
      const start = c.messages.findLastIndex(m => m.role === "user");
      for (const m of c.messages.slice(start + 1)) {
        if (!Array.isArray(m.tool_calls)) continue;
        m.toolResults ||= [];
        for (const tc of m.tool_calls) if (!m.toolResults.some(r => r.id === tc.id)) {
          m.toolResults.push({id:tc.id,name:tc.function?.name,ok:false,output:"中断，执行结果未知。先检查实际状态，不要重复执行。"});
        }
      }
      pendingMsg.content = ""; pendingMsg.reasoning = "";
    } else {
      if (!scheduledText) ta.value = '';
      const userMsg = { role: 'user', content: text };
      if(window.Phase&&Phase.hasPictures())userMsg.pictures=Phase.take();
      c.messages.push(userMsg);
      pendingMsg = { role: 'assistant', content: '', meta: '请求中…' };
      c.messages.push(pendingMsg);
    }
    const userTurns = c.messages.reduce((n, m) => n + (m.role === 'user' ? 1 : 0), 0);
    if (!previous && userTurns === 1) c.title = text.slice(0, 24).replace(/\s+/g, ' ');
    renderChat();
    sending = true;
    aborting = false;
    $('sendBtn').disabled = true;
    $('stopBtn').style.display = '';
    $('stopBtn').disabled = false;
    setStatus(state.agent.enabled ? '智能体运行中…' : '请求中…');
    /* Plain mode sends its history straight from buildSystemMessages. Agent mode hydrates the wire
       history itself below (including tool_calls/tool_results), so it must receive system prompts only —
       otherwise every prior user/assistant pair is sent twice on each agent turn. */
    const baseSystem = buildSystemMessages(userTurns, state.agent.enabled ? [] : c.messages.filter((m) => m !== pendingMsg && !m.error));
    if (typeof c.persona?.prompt === "string") baseSystem.unshift({role:"system",content:c.persona.prompt.slice(0,8000)});
    if (state.agent.enabled) {
      window.Workbench?.begin(c,previous);
      if (!saveState()) throw Error("任务断点写入失败");
      await runAgentTurn(c, pendingMsg, baseSystem);
    } else {
      await runPlainTurn(pendingMsg, baseSystem, c);
    }
    saveState();
    renderChat();
    try { renderAgentPanel(); } catch (e1) {}
    setStatus('就绪');
    if (!scheduledText) window.Automation?.notify();
    return aborting ? '已停止' : pendingMsg.runOutcome || '已完成';
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    window.Workbench?.end(aborting ? "已停止" : "失败");
    if (pendingMsg && aborting) {
      /* The host cancels the HTTP exchange with fetchError "已停止"; that is the user's own stop, not a failure. */
      pendingMsg.content = pendingMsg.content || '';
      pendingMsg.meta = '已停止' + (pendingMsg.content ? ' · 已保留 ' + pendingMsg.content.length + ' 字符' : '');
      saveState();
      try { renderChat(); } catch (e2) {}
      try { renderAgentPanel(); } catch (e3) {}
      setStatus('已停止');
    } else if (pendingMsg) {
      pendingMsg.content = pendingMsg.content || '';
      pendingMsg.error = true;
      pendingMsg.meta = '请求失败：' + msg;
      saveState();
      try { renderChat(); } catch (e2) {}
      try { renderAgentPanel(); } catch (e3) {}
      setStatus('失败：' + msg);
    } else {
      setStatus('发送失败：' + msg);
    }
    return aborting ? '已停止' : '失败';
  } finally {
    sending = false;
    aborting = false;
    $('sendBtn').disabled = false;
    $('stopBtn').style.display = 'none';
  }
}

/* ---- plain single-shot chat (agent loop disabled) ---- */
/* Human-readable detail from an error body: OpenAI-style {"error":{...}}, {"message":...}, or an HTML gateway page. */
function apiErrorDetail(body) {
  if (body == null) return '';
  const raw = String(body).trim();
  if (!raw) return '';
  try {
    const j = JSON.parse(raw);
    if (j && j.error) {
      const er = j.error;
      return typeof er === 'string' ? er : String(er.message || JSON.stringify(er));
    }
    if (j && j.message) return String(j.message);
  } catch (e) {}
  return raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
}
function apiErrorText(status, body, fallback) {
  const detail = apiErrorDetail(body) || fallback || '';
  return 'HTTP ' + status + (detail ? '：' + detail : '');
}

async function runPlainTurn(pendingMsg, msgs, chat) {
 if (window.MC && MC.infinite && typeof MC.infinite.beginTurn === 'function') MC.infinite.beginTurn();
 if (window.Phase && Phase.maybeSummarize && chat) await Phase.maybeSummarize(chat, msgs, [], (p, w) => callApi(p, w, null));
 const body = { model: chatModel(), messages: msgs, stream: !!state.stream };
  if (state.stream) {
    let acc = '', reasoning = '', streamErr = null;
    const transport = function (payload, push) { return window.Phase?modelRequest(payload,push,chat):callApiStream('/v1/chat/completions', payload, null, push); };
    const genericStream = function (payload, push) { return transport(payload, push); };
    const startStream = MC.infinite && typeof MC.infinite.call === 'function'
      ? function (payload, push) { return MC.infinite.call(genericStream, payload, push); } : transport;
    const r = await startStream(body, (ev) => {
      if (ev.error) {
        const er = ev.error;
        streamErr = typeof er === 'string' ? er : String((er && er.message) || JSON.stringify(er));
        return;
      }
      if (ev.delta) { acc += ev.delta; pendingMsg.content = acc; pendingMsg.meta = '生成中… ' + acc.length + ' 字符'; updatePending(pendingMsg); }
      if (ev.reasoning) { reasoning += ev.reasoning; pendingMsg.reasoning = reasoning; updatePending(pendingMsg); }
      if (ev.done) pendingMsg.meta = ev.usage || ('完成 · ' + acc.length + ' 字符');
    });
    /* The host reports a failed HTTP exchange as fetchResult{status, body} — an empty body is not a successful answer. */
    const status = r && typeof r.status === 'number' ? r.status : 0;
    if (status && (status < 200 || status >= 300)) throw new Error(apiErrorText(status, r.body, streamErr));
    /* An error frame must surface even when some text already streamed; the partial answer is kept and marked failed. */
    if (streamErr) throw new Error(streamErr);
    if (r && r.body && !acc) {
      let j = null;
      try { j = JSON.parse(r.body); } catch (e) { pendingMsg.content = '(空响应)'; }
      if (j) {
        if (j.error) throw new Error(apiErrorDetail(r.body) || '接口返回错误');
        const jm = (((j.choices || [])[0] || {}).message) || {};
        pendingMsg.content = typeof jm.content === 'string' ? jm.content : (jm.content == null ? '' : String(jm.content));
        if (jm.reasoning_content) pendingMsg.reasoning = String(jm.reasoning_content);
      }
    }
    if (aborting) pendingMsg.meta = '已停止 · ' + (pendingMsg.content || '').length + ' 字符';
    else if (!pendingMsg.meta || pendingMsg.meta === '请求中…' || /^生成中…/.test(pendingMsg.meta)) pendingMsg.meta = '完成 · ' + (pendingMsg.content || '').length + ' 字符';
    if (r && r.usage) pendingMsg.meta += ' · tokens ' + r.usage;
  } else {
    const r = window.Phase?await modelRequest(body,null,chat):await callApi('/v1/chat/completions', body, null);
    const status = r && typeof r.status === 'number' ? r.status : 0;
    let j = null, parseErr = false;
    try { j = JSON.parse(r.body); } catch (e) { parseErr = true; }
    /* Status first: an HTML 502 page must report HTTP 502, not "非 JSON 响应". */
    if (status && (status < 200 || status >= 300)) throw new Error(apiErrorText(status, r && r.body));
    if (parseErr) throw new Error('非 JSON 响应: ' + String((r && r.body) || '').slice(0, 200));
    if (j && j.error) throw new Error(apiErrorDetail(r.body) || '接口返回错误');
    const choice = (j && j.choices && j.choices[0]) || {};
    const jm = choice.message || {};
    pendingMsg.content = typeof jm.content === 'string' ? jm.content : (jm.content == null ? '' : String(jm.content));
    if (jm.reasoning_content) pendingMsg.reasoning = jm.reasoning_content;
    pendingMsg.meta = '完成 · ' + pendingMsg.content.length + ' 字符' + (j && j.usage ? ' · ' + JSON.stringify(j.usage) : '');
  }
}

/* ---- agent loop: tools + real local execution ---- */
async function runAgentTurn(chat, pendingMsg, baseSystem) {
 if (window.MC && MC.infinite && typeof MC.infinite.beginTurn === 'function') MC.infinite.beginTurn();
 MC.ensureRunState(chat);
  const mem = MC.memory.coreForRun();
  const extra = [];
  if (mem.text) extra.push(MC.memory.promptBlock());
  if (chat.roleplay && MC.store.character().trim()) extra.push(MC.memory.charBlock());
  const hi = agentHostInfo(); extra.push('<runtime>workspace=' + (hi.workspace || '(未连接宿主)') + ' | os=' + (hi.os || 'unknown') + ' | agent=tools-enabled</runtime>');
  if (chat.plan && chat.plan.steps && chat.plan.steps.length) {
    extra.push('<current_plan>\n' + chat.plan.steps.map((p, i) => (i + 1) + '. [' + p.status + '] ' + p.step).join('\n') + '\n</current_plan>');
  }
  if (chat.goal && chat.goal.status === 'active') extra.push('<goal>' + chat.goal.objective + '</goal>');
  const sysMsgs = baseSystem.slice();
  const first = sysMsgs.findIndex((m) => m.role === 'system');
  if (first >= 0) sysMsgs[first] = { role: 'system', content: sysMsgs[first].content + '\n\n' + extra.join('\n\n') };
  else sysMsgs.unshift({ role: 'system', content: extra.join('\n\n') });

  // hydrate wire-format messages from the persisted chat history
  const wire = sysMsgs.slice();
  for (const m of chat.messages) {
    if (m === pendingMsg || m.error || m.role === 'error' || m.role === 'system') continue;
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      wire.push({ role: 'assistant', content: m.content || '', tool_calls: m.tool_calls });
      if (Array.isArray(m.toolResults)) m.toolResults.forEach((tr) => wire.push({ role: 'tool', tool_call_id: tr.id, content: tr.output || '' }));
      if(window.Phase)for(const tr of m.toolResults||[])if(tr.image)wire.push(Phase.frame(tr.image));
      continue;
    }
    if (m.role === 'tool') continue;
    wire.push({ role: m.role, content: window.Phase?Phase.content(m):m.content || '' });
  }

  pendingMsg.role = 'assistant';
  pendingMsg.content = '';
  pendingMsg.reasoning = '';
  pendingMsg.toolCalls = [];
  pendingMsg.meta = '智能体思考中…';
  renderChat();

  let pendingAsk = null;
  const pageRef = { body: null };
  try { if (typeof console !== 'undefined' && console.debug) console.debug('[agent] run start'); } catch (e) {}
  if (typeof window !== 'undefined') { window.__milkLastRun = { startedAt: Date.now() }; }
  /* MCP: attach tools discovered from configured servers (best effort; failures are reported as tool errors by MC.mcp.call). */
  let mcpTools = [];
  try { if (window.MC && MC.mcp && typeof MC.mcp.refresh === 'function' && MC.mcp.hasServers && MC.mcp.hasServers()) mcpTools = await MC.mcp.refresh(); } catch (e) { console.warn('mcp refresh failed', e); }
  const allTools = MC.toolSchemas({ web: true }).concat(mcpTools || []);
  if (window.Phase && Phase.maybeSummarize) await Phase.maybeSummarize(chat, wire, allTools, (p, w) => callApi(p, w, null));
  const result = await MC.run({
    chat, model: chatModel(), messages: wire, maxRounds: state.agent.maxRounds || 24,
    tools: allTools,
    calls: {
  stream: (path_, body_, onEvent) => {
  const hostStream = (payload, push) => window.Phase?modelRequest(payload,push,chat):callApiStream(path_, payload, null, push);
  const consume = (raw) => {
  let ev = raw;
  if (typeof ev === 'string') { try { ev = JSON.parse(ev); } catch (e) { return; } }
  if (!ev) return;
        /* Host frames are normalized into one plain shape here; the engine consumes only this contract. */
        const f = { delta: String(ev.delta || ev.text || ''), reasoning: String(ev.reasoning || ''), tool_calls: ev.tool_calls || ev.toolCalls || null, tool_call: ev.tool_call || null, done: !!ev.done, usage: ev.usage || ev.usage_info || '', error: ev.error || null };
  onEvent(f);
  };
  return window.MC && MC.infinite && typeof MC.infinite.call === 'function'
    ? MC.infinite.call(hostStream, body_, consume)
    : hostStream(body_, consume);
  }
    },
    httpGet: async (url) => {
      const r = await callApiRaw('GET', url);
      return { status: r.status, body: r.body };
    },
    page: pageRef,
    browser: (window.MC && MC.browser) ? MC.browser : null,
    searchUrl: state.searchUrl || '',
    getState: () => state,
    onAsk: async (questions) => {
      return await askUser(chat, questions);
    },
    isAborted: () => aborting,
    checkpoint: window.Workbench?.checkpoint,
    onEvent: (ev) => {
      window.Workbench?.event(ev);
      if (ev.type === 'delta') {
        pendingMsg.content += ev.text;
        pendingMsg.meta = '生成中… ' + pendingMsg.content.length + ' 字符';
        if (window && window.__milkLastRun) window.__milkLastRun.deltas = (window.__milkLastRun.deltas || 0) + 1;
        updatePending(pendingMsg);
      } else if (ev.type === 'reasoning') {
        pendingMsg.reasoning = (pendingMsg.reasoning || '') + ev.text;
        updatePending(pendingMsg);
      } else if (ev.type === 'assistant_tool_calls') {
        // finalize the assistant message that requested tools; start a new pending bubble
        const callMsg = { role: 'assistant', content: pendingMsg.content || '', tool_calls: ev.tool_calls, toolResults: [], reasoning: pendingMsg.reasoning || '', meta: '' };
        const idx = chat.messages.indexOf(pendingMsg);
        chat.messages.splice(idx, 1, callMsg, pendingMsg);
        pendingMsg.content = '';
        pendingMsg.reasoning = '';
        pendingMsg.meta = '工具调用中…';
        renderChat();
      } else if (ev.type === 'tool_start') {
        setStatus('工具 ' + ev.name + ' 执行中…');
        pendingMsg.meta = '调用 ' + ev.name + '…';
        updatePending(pendingMsg);
      } else if (ev.type === 'tool_result') {
        // find the assistant message with these tool calls and record the result
  let owner = null;
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    const m = chat.messages[i];
    if (m !== pendingMsg && Array.isArray(m.tool_calls) && m.tool_calls.some((tc) => tc.id === ev.id) && !(m.toolResults || []).some((tr) => tr.id === ev.id)) { owner = m; break; }
  }
        if (owner) {
          owner.toolResults = owner.toolResults || [];
          owner.toolResults.push({ id: ev.id, name: ev.name, ok: ev.ok, output: ev.output, image: ev.image || null });
          if (ev.name === 'update_plan') renderAgentPanel();
        }
        pendingMsg.meta = '工具 ' + ev.name + (ev.ok ? ' 完成' : ' 失败') + ' · 继续思考…';
        updatePending(pendingMsg);
      } else if (ev.type === 'round_start') {
        if (ev.round > 1 && !pendingMsg.content) pendingMsg.meta = '第 ' + ev.round + ' 轮…';
      }
      if (["assistant_tool_calls","tool_start","tool_result","round_start"].includes(ev.type) && !saveState()) throw Error("任务断点写入失败，已停止执行");
    }
  });
  // drop an empty pending bubble when a final answer arrived elsewhere
  pendingMsg.runOutcome = result.aborted ? "已停止" : result.limitReached ? "达到轮数上限" : "已完成";
  window.Workbench?.end(pendingMsg.runOutcome);
  const lastContent = pendingMsg.content || '';
  if (result.aborted) {
    pendingMsg.meta = '已停止 · 已执行工具 ' + result.toolCount + ' 次';
  } else if (result.limitReached) {
    pendingMsg.meta = '达到最大轮数 ' + (state.agent.maxRounds || 24) + ' · 工具调用 ' + result.toolCount + ' 次';
  } else {
    if (!lastContent && result.final) pendingMsg.content = result.final;
    pendingMsg.meta = '完成 · ' + (pendingMsg.content || '').length + ' 字符 · 工具 ' + result.toolCount + ' 次 · ' + result.rounds + ' 轮';
    if (result.usage) pendingMsg.meta += ' · ' + result.usage;
  }
  saveState();
  renderChat();
  renderAgentPanel();
}

/* ---- request_user_input: wait for the user to answer in the UI ---- */
/* Model-generated questions are untrusted JSON: null entries, a non-array options field or object labels
   used to throw inside renderAgentPanel and leave window.__milkPendingAsk stuck forever. */
function cleanAskQuestions(questions) {
  const out = [];
  (Array.isArray(questions) ? questions : []).forEach((q) => {
    if (q == null) return;
    if (typeof q === 'string') { const t = q.trim(); if (t) out.push({ question: t, options: [] }); return; }
    if (typeof q !== 'object') return;
    const rawQ = q.question != null ? q.question : q.label;
    const t = rawQ == null ? '' : String(rawQ).trim();
    if (!t) return;
    const opts = [];
    (Array.isArray(q.options) ? q.options : []).forEach((o) => {
      if (o == null) return;
      let label = '', desc = '';
      if (typeof o === 'string' || typeof o === 'number') label = String(o);
      else if (typeof o === 'object' && o.label != null) { label = String(o.label); if (o.description != null) desc = String(o.description); }
      label = label.trim();
      if (label) opts.push({ label, description: desc });
    });
    out.push({ question: t, options: opts });
  });
  return out;
}
function askUser(chat, questions) {
  const qs = cleanAskQuestions(questions);
  if (!qs.length) return Promise.resolve('(没有可回答的有效问题)');
  return new Promise((resolve) => {
    window.__milkPendingAsk = { chat, questions: qs, resolve };
    renderAgentPanel();
    setStatus('智能体等待你的回答…');
  });
}

function answerAsk(text) {
  const pa = window.__milkPendingAsk;
  if (!pa) return;
  window.__milkPendingAsk = null;
  if (typeof pa.resolve === 'function') pa.resolve(text);
  renderAgentPanel();
}

function updatePending(pendingMsg) {
  if (typeof window.requestAnimationFrame !== 'function') return paintPending(pendingMsg);
  if (queuedPaint && queuedPaint.msg === pendingMsg) return;
  const job = queuedPaint = { msg: pendingMsg };
  window.requestAnimationFrame(() => {
    if (queuedPaint !== job) return;
    queuedPaint = null;
    paintPending(job.msg);
  });
}
function paintPending(pendingMsg) {
  /* During a streaming answer only the pending bubble is touched; the list is rebuilt on structural changes. */
  const box = $('messages'); if (!box) return;
  const c = currentChat(); if (!c) return;
  /* Streams keep running if the user opens another conversation. Never paint their frames into that chat's DOM. */
  if (!Array.isArray(c.messages)) return;
  const tail = c.messages[c.messages.length - 1] === pendingMsg;
  if (!tail && !c.messages.includes(pendingMsg)) return;
  let el = box.querySelector('[data-pending="1"]');
  if (!el && tail && box.children.length === c.messages.length) el = box.lastElementChild;
  if (!el || !tail) { renderChat(); return; }
  if (el) {
    const fresh = renderMsg(pendingMsg);
    el.replaceWith(fresh); fresh.setAttribute('data-pending', '1');
  }
  box.scrollTop = box.scrollHeight;
}
/* ---------------- agent extras: raw GET + agent panel ---------------- */
function callApiRaw(method, url, headers) {
  return new Promise((resolve, reject) => {
    if (!hasBridge) { reject(new Error('WebView2 桥接不可用（请在桌面应用中运行）')); return; }
    let settled = false;
    // Native request IDs are Int32; reserve negative IDs for raw HTTP.
    const id = -(rawSeq++);
    const done = (fn) => (v) => {
      if (settled) return;
      settled = true; delete pending[id];
      try { clearTimeout(watchdog); } catch (e) {}
      fn(v);
    };
    const watchdog = setTimeout(() => { const p = pending[id]; if (!p) return; delete pending[id]; p.reject(new Error('请求超时（120 秒）')); }, 120 * 1000);
    if (watchdog && typeof watchdog.unref === 'function') watchdog.unref();
    pending[id] = { resolve: done(resolve), reject: done(reject), onStream: null, watchdog };
    try {
      if (!post({ cmd: 'fetch', id, url, method: method || 'GET', token: null, body: '', stream: false, headers: headers || {} })) {
        delete pending[id]; clearTimeout(watchdog); settled = true; reject(new Error('WebView2 桥接发送失败（请重启桌面应用）'));
      }
    } catch (e) { delete pending[id]; settled = true; try { clearTimeout(watchdog); } catch (e2) {} reject(e); }
  });
}
let rawSeq = 1;

function agentHostInfo() { return window.__milkHost || { workspace: '', os: '', user: '' }; }
function hydrateHostInfo() {
  if (!window.MC || typeof MC.host !== 'function' || !MC.hasBridge || !MC.hasBridge()) return;
  MC.host('env.info', {}).then((r) => {
    if (!r || typeof r !== 'object') return;
    if ($('workspaceRoot')) $('workspaceRoot').textContent = r.workspace || "";
    window.__milkHost = {
      workspace: typeof r.workspace === 'string' ? r.workspace : '',
      os: typeof r.os === 'string' ? r.os : '',
      user: typeof r.user === 'string' ? r.user : ''
    };
    try { renderAgentPanel(); } catch (e) {}
  }).catch(() => {});
}

function renderAgentPanel() {
  if (!$('agentPlan')) return;
  const c = state.chats.length ? currentChat() : null;
  if (c) MC.ensureRunState(c);
  const en = $('agentEnabled');
  if (en) en.checked = !!(state.agent && state.agent.enabled);
  const roleOn = !!(c && c.roleplay);
  /* the two role buttons double as a segmented switch: the active mode is visibly highlighted */
  const rOnBtn = $('agentRoleOn'), rOffBtn = $('agentRoleOff');
  if (rOnBtn) { rOnBtn.classList.toggle('on', roleOn); try { rOnBtn.setAttribute('aria-pressed', roleOn ? 'true' : 'false'); } catch (e) {} }
  if (rOffBtn) { rOffBtn.classList.toggle('on', !roleOn); try { rOffBtn.setAttribute('aria-pressed', roleOn ? 'false' : 'true'); } catch (e) {} }
  const rs = $('agentRoleStat');
  const chrNow = MC.store.get(MC.store.CHR_KEY) || '';
  if (rs) rs.textContent = roleOn ? ('角色模式已开启：真实记忆只读，虚构记忆写入 CHARACTER.md' + (chrNow.trim() ? '；角色引导会在对话时注入' : '（当前 CHARACTER.md 为空，模型还没有角色设定可注入）')) : '普通模式：真实记忆可写，角色记忆仍可用';
  const mem = MC.memory.coreForRun();
  if ($('agentMem')) $('agentMem').textContent = mem.text || '(空 —— 智能体尚未写入 MEMORY.md)';
  if ($('agentMemMeta')) $('agentMemMeta').textContent = 'MEMORY.md · rev ' + MC.sha256(MC.store.get(MC.store.MEM_KEY) || '').slice(0, 12) + ' · 运行实际注入 ' + mem.text.length + ' 字符（预算 1800）';
  if ($('agentChr')) $('agentChr').textContent = MC.store.get(MC.store.CHR_KEY) || '(空 —— 角色扮演剧情记忆尚未写入 CHARACTER.md)';
  if ($('agentChrMeta')) $('agentChrMeta').textContent = 'CHARACTER.md · rev ' + MC.sha256(MC.store.get(MC.store.CHR_KEY) || '').slice(0, 12) + ' · ' + (MC.store.get(MC.store.CHR_KEY) || '').length + ' 字符';
  /* plan */
  const plan = $('agentPlan');
  if (plan) {
    plan.innerHTML = '';
    const steps = c && c.plan ? c.plan.steps : [];
    if (!steps.length) {
      const d = document.createElement('div'); d.className = 'desc'; d.textContent = '当前会话还没有计划。智能体可调用 update_plan 生成步骤。';
      plan.appendChild(d);
    } else {
      steps.forEach((p, i) => {
        const row = document.createElement('div'); row.className = 'agent-row ' + (p.status || 'pending');
        const st = document.createElement('span'); st.className = 'st ' + (p.status || 'pending'); st.textContent = p.status || 'pending';
        const tx = document.createElement('span'); tx.textContent = String(i + 1).padStart(2, '0') + ' ' + p.step;
        row.appendChild(st); row.appendChild(tx);
        plan.appendChild(row);
      });
      if (c.plan.explanation) { const e = document.createElement('div'); e.className = 'desc'; e.textContent = c.plan.explanation; plan.appendChild(e); }
    }
  }
  const goal = $('agentGoal');
  if (goal) {
    goal.innerHTML = '';
    if (c && c.goal && c.goal.objective) {
      const o = document.createElement('div'); o.className = 'goal-title'; o.textContent = c.goal.objective;
      const h = document.createElement('div'); h.className = 'goal-meta'; h.textContent = '目标状态：' + c.goal.status + ' · 轮数 ' + (c.goal.turns || 0) + ' · tokens ' + (c.goal.tokens || 0);
      goal.appendChild(o); goal.appendChild(h);
    } else {
      const d = document.createElement('div'); d.className = 'desc'; d.textContent = '当前会话没有目标。';
      goal.appendChild(d);
    }
  }
  if ($('agentStats')) {
    const s = c && c.agentStats ? c.agentStats : { toolCalls: 0, prompts: 0 };
    $('agentStats').textContent = '工具调用 ' + (s.toolCalls || 0) + ' 次 · 模型请求 ' + (s.prompts || 0) + ' 次 · 最大轮数 ' + (state.agent.maxRounds || 24) + ' · 工作区 ' + (agentHostInfo().workspace || '(未连接宿主)');
  }
  const pa0 = window.__milkPendingAsk;
  const askQs0 = pa0 ? cleanAskQuestions(pa0.questions) : [];
  const askN = askQs0.length;
  if ($('agentAskToggle')) {
    $('agentAskToggle').textContent = askN ? ('待回答提问 · ' + askN) : '待回答提问';
    $('agentAskToggle').classList.toggle('on', askN > 0);
  }
  const ask = $('agentAsk');
  if (ask) {
    ask.innerHTML = '';
    const pa = window.__milkPendingAsk;
    const askQs = pa ? cleanAskQuestions(pa.questions) : [];
    if (askQs.length) {
      const card = document.createElement('div'); card.className = 'ask-card';
      askQs.forEach((q, qi) => {
        const qd = document.createElement('div'); qd.className = 'ask-q'; qd.textContent = (qi + 1) + '. ' + q.question;
        card.appendChild(qd);
        const opts = document.createElement('div'); opts.className = 'ask-opts';
        q.options.forEach((opt) => {
          const b = document.createElement('button'); b.type = 'button'; b.className = 'secondary small'; b.textContent = opt.label;
          if (opt.description) b.title = opt.description;
          b.addEventListener('click', () => { answerAsk(opt.label); });
          opts.appendChild(b);
        });
        card.appendChild(opts);
      });
      const ta = document.createElement('textarea'); ta.id = 'agentAskInput'; ta.rows = 2; ta.placeholder = '输入你的回答…';
      const ok = document.createElement('button'); ok.type = 'button'; ok.className = 'primary small'; ok.textContent = '提交回答';
      ok.addEventListener('click', () => { if (ta.value.trim()) answerAsk(ta.value.trim()); });
      const skip = document.createElement('button'); skip.type = 'button'; skip.className = 'ghost small'; skip.textContent = '跳过（让智能体自行决定）';
      skip.addEventListener('click', () => answerAsk('(用户跳过，自行决定)'));
      card.appendChild(ta);
      const row = document.createElement('div'); row.className = 'row'; row.appendChild(ok); row.appendChild(skip);
      card.appendChild(row); ask.appendChild(card);
    } else {
      const d = document.createElement('div'); d.className = 'desc'; d.textContent = '没有待回答的问题。';
      ask.appendChild(d);
    }
  }
}

let agentNoticeTimer = null;
/* Every agent-panel control reports what it did. Without this the buttons looked dead: refresh and
   "pending questions" redrew identical DOM, and clearing an already-empty file changed nothing. */
function agentNotice(text, kind) {
  const n = $('agentNotice');
  if (!n) return;
  n.textContent = text || '';
  n.className = 'agent-notice' + (text ? ' show ' + (kind || 'info') : '');
  if (agentNoticeTimer) { try { clearTimeout(agentNoticeTimer); } catch (e) {} agentNoticeTimer = null; }
  if (text) {
    agentNoticeTimer = setTimeout(() => {
      agentNoticeTimer = null;
      try { const x = $('agentNotice'); if (x) x.className = 'agent-notice'; } catch (e) {}
    }, 7000);
    if (agentNoticeTimer && typeof agentNoticeTimer.unref === 'function') agentNoticeTimer.unref();
  }
}
function clockNow() {
  const d = new Date(); const p = (n) => (n < 10 ? '0' : '') + n;
  return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}
function setRoleMode(on) {
  let c = currentChat();
  if (!c) { try { newChat(); } catch (e) {} c = currentChat(); }
  if (!c) { state.chats.unshift({ title: '新会话', messages: [], created: Date.now() }); state.cur = 0; c = currentChat(); }
  if (!c) { agentNotice('当前没有可用会话，无法切换角色模式。', 'warn'); return; }
  MC.ensureRunState(c);
  const was = !!c.roleplay;
  c.roleplay = !!on;
  saveState();
  renderAgentPanel();
  if (was === !!on) { agentNotice(on ? '角色模式已经是开启状态。' : '当前已经是普通模式。', 'info'); return; }
  if (on) {
    const hasChr = !!(MC.store.character() || '').trim();
    agentNotice('已开启角色模式：本会话的真实记忆改为只读，虚构剧情写入 CHARACTER.md' + (hasChr ? '，角色引导会在对话时注入。' : '（当前 CHARACTER.md 为空，模型还没有角色设定可注入）。'), 'ok');
  } else {
    agentNotice('已关闭角色模式：本会话回到普通模式，真实记忆恢复可写。', 'ok');
  }
}
function wireAgentPanel() {
  if (!$('agentEnabled')) return;
  $('agentEnabled').addEventListener('change', () => {
    const on = !!$('agentEnabled').checked;
    state.agent.enabled = on; saveState(); updateBadges();
    agentNotice(on ? '已开启工具循环：模型现在可以调用终端 / 文件 / 记忆 / 计划 / 目标 / 技能 / 网页 / 浏览器等工具。' : '已关闭工具循环：模型只进行普通对话，不再调用任何工具。', on ? 'ok' : 'info');
  });
  if ($('agentRefresh')) $('agentRefresh').addEventListener('click', () => {
    renderAgentPanel();
    const c = currentChat();
    const st = c && c.agentStats ? c.agentStats : { toolCalls: 0, prompts: 0 };
    agentNotice('已刷新：记忆文件与运行状态已重新读取（' + clockNow() + '）· 工具调用 ' + (st.toolCalls || 0) + ' 次 · 模型请求 ' + (st.prompts || 0) + ' 次。', 'info');
  });
  if ($('agentClearMem')) $('agentClearMem').addEventListener('click', () => {
    const had = (MC.store.get(MC.store.MEM_KEY) || '').length;
    if (!had) { renderAgentPanel(); agentNotice('MEMORY.md 本来就是空的，没有需要清空的内容。', 'info'); return; }
    MC.store.set(MC.store.MEM_KEY, ''); saveState(); renderAgentPanel();
    agentNotice('已清空 MEMORY.md，移除了 ' + had + ' 字符的持久记忆。', 'ok');
  });
  if ($('agentClearChr')) $('agentClearChr').addEventListener('click', () => {
    const had = (MC.store.get(MC.store.CHR_KEY) || '').length;
    if (!had) { renderAgentPanel(); agentNotice('角色记忆 CHARACTER.md 本来就是空的，没有需要清空的内容。', 'info'); return; }
    MC.store.set(MC.store.CHR_KEY, ''); saveState(); renderAgentPanel();
    agentNotice('已清空角色记忆 CHARACTER.md，移除了 ' + had + ' 字符的虚构剧情记忆。', 'ok');
  });
  if ($('agentAskToggle')) $('agentAskToggle').addEventListener('click', () => {
    renderAgentPanel();
    const pa = window.__milkPendingAsk;
    const n = pa ? cleanAskQuestions(pa.questions).length : 0;
    if (n) {
      let card = null;
      try { card = document.querySelector ? document.querySelector('#agentAsk .ask-card') : null; } catch (e) {}
      if (card) {
        if (card.scrollIntoView) { try { card.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {} }
        if (card.classList) { try { card.classList.add('flash'); setTimeout(() => { try { card.classList.remove('flash'); } catch (e) {} }, 1800); } catch (e) {} }
      }
      agentNotice('当前有 ' + n + ' 个待回答的问题，已在下方高亮，请直接选择选项或填写回答。', 'warn');
    } else {
      agentNotice('当前没有待回答的提问。智能体调用 request_user_input 工具时，问题会出现在下方，可在那里选择或作答。', 'info');
    }
  });
  if ($('agentRoleOn')) $('agentRoleOn').addEventListener('click', () => setRoleMode(true));
  if ($('agentRoleOff')) $('agentRoleOff').addEventListener('click', () => setRoleMode(false));
}

/* ---------------- theme ---------------- */
function effectiveTheme() {
  if (state.theme === 'light' || state.theme === 'dark') return state.theme;
  try { return (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) ? 'light' : 'dark'; } catch (e) { return 'dark'; }
}
const THEME_SVG_DARK = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
const THEME_SVG_LIGHT = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>';
function applyTheme() {
  const eff = effectiveTheme();
  try { document.documentElement.setAttribute('data-theme', eff); } catch (e) {}
  const ti = $('themeIcon'); if (ti) { if ('innerHTML' in ti) ti.innerHTML = eff === 'dark' ? THEME_SVG_DARK : THEME_SVG_LIGHT; else ti.textContent = eff === 'dark' ? '月' : '日'; }
  const tl = $('themeLabel'); if (tl) tl.textContent = eff === 'dark' ? '夜晚' : '白天';
  const tb = $('themeBtn'); if (tb) tb.title = '切换主题（Alt+T）· 当前：' + (eff === 'dark' ? '夜晚' : '白天');
  document.querySelectorAll('#themeSeg .seg-btn').forEach((b) => b.classList.toggle('on', b.dataset.themeSet === state.theme));
  const h = $('themeHint');
  if (h) h.textContent = state.theme === 'auto' ? '跟随系统外观：当前为' + (eff === 'dark' ? '夜晚' : '白天') : (eff === 'dark' ? '夜晚主题（深色护眼）' : '白天主题（浅色）');
}
function setThemeMode(mode) {
  if (mode !== 'light' && mode !== 'dark' && mode !== 'auto') return;
  state.theme = mode; saveState(); applyTheme();
  try { localStorage.setItem('milkcode.theme', mode === 'auto' ? effectiveTheme() : mode); } catch (e) {}
}
function toggleTheme() { setThemeMode(effectiveTheme() === 'dark' ? 'light' : 'dark'); }
function wireTheme() {
  if ($('themeBtn')) $('themeBtn').addEventListener('click', toggleTheme);
  document.querySelectorAll('#themeSeg .seg-btn').forEach((b) => b.addEventListener('click', () => setThemeMode(b.dataset.themeSet)));
  try {
    if (window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: light)');
      const on = () => { if (state.theme === 'auto') applyTheme(); };
      if (mq.addEventListener) mq.addEventListener('change', on); else if (mq.addListener) mq.addListener(on);
    }
  } catch (e) {}
  /* poll: guards against OS/appearance changes missed by media-query listeners; skip in non-browser harnesses */
  if (typeof window !== 'undefined' && typeof setInterval === 'function') { try { setInterval(() => { try { const eff = effectiveTheme(); if (document.documentElement.getAttribute('data-theme') !== eff) applyTheme(); } catch (e) {} }, 3000); } catch (e) {} }
}
/* ---------------- settings / models ---------------- */
/* chat model = top-bar selector, else persisted state.model */
function chatModel() { var s = document.getElementById && document.getElementById('modelTop'); var v = (s && s.value) || ''; return v || state.model || ''; }
/* Catalogue entries come from arbitrary relays: keep only scalar ids, as trimmed unique strings. */
function normalizeModelIds(raw) {
  const seenIds = new Set();
  var out = [];
  (Array.isArray(raw) ? raw : []).forEach((x) => {
    var id = typeof x === 'string' ? x : (x && typeof x === 'object' ? (x.id != null ? x.id : (x.name != null ? x.name : x.model)) : null);
    if (id == null || typeof id === 'object' || typeof id === 'function' || typeof id === 'symbol') return;
    id = String(id).trim();
    if (id && !seenIds.has(id)) { seenIds.add(id); out.push(id); }
  });
  return out;
}
/* every model the app knows about: only the connected API catalogue (plus an explicit manual override) */
function modelCatalogue() {
  var list = normalizeModelIds(state.models);
  if (!list.length && state.model && state.manualModel === state.model) list.push(state.model);
  return list;
}
/* rebuild one <select> from the API model list; keep `keep` only when it is in the list or explicitly entered manually */
function fillModelSelect(sel, list, keep, placeholder) {
  if (!sel) return;
  try { while (sel.options && sel.options.length) sel.removeChild(sel.options[0]); } catch (e) {}
  if (placeholder != null) sel.add(new Option(placeholder, ''));
  list.forEach((n) => { if (![...sel.options].some((o) => o.value === n)) sel.add(new Option(n, n)); });
  var isManual = keep && state.manualModel === keep && !list.includes(keep);
  if (isManual) sel.add(new Option(keep + ' (手动)', keep));
  sel.value = (keep && (list.includes(keep) || isManual)) ? keep : (list[0] || '');
}
function syncModelBadge() {
  var list = modelCatalogue();
  var v = state.model || '';
  if (list.length && (!v || (state.manualModel !== v && !list.includes(v)))) {
    v = state.model = list[0];
  } else if (!list.length && state.manualModel !== v) {
    v = '';
  }
  fillModelSelect(document.getElementById && document.getElementById('modelTop'), list, v, '未选择模型');
  fillModelSelect(document.getElementById && document.getElementById('model'), list, v, null);
  var mb = document.getElementById && document.getElementById('modelBadge'); if (!mb) return; mb.textContent = v || '未选择模型'; mb.className = 'badge' + (v ? ' ok' : '');
}
function setStatus(t) { $('status').textContent = t; }

/* Sync the model list from the connected API on boot so removed/old models disappear automatically. */
async function hydrateModelCatalogue() {
  if (!hasBridge || !state.key || !state.base) return;
  try {
    const selected=state.providers[state.activeProvider];const r = await fetchModelsProbe();if(selected!==state.providers[state.activeProvider])return;
    if (!r || r.status < 200 || r.status >= 300) return;
    const j = JSON.parse(r.body);
    const raw = Array.isArray(j) ? j : (Array.isArray(j.data) ? j.data : (Array.isArray(j.models) ? j.models : (Array.isArray(j.modelList) ? j.modelList : [])));
    const list = normalizeModelIds(raw);
    if (!list.length) return;
    state.models = list;
    if (!state.model || (!list.includes(state.model) && state.manualModel !== state.model)) {
      state.model = list[0];
    }
    syncModelBadge();
    saveState();
  } catch (e) { /* offline or unauthorized: keep the last known API list */ }
}

function updateBadges() {
  if (typeof syncModelBadge === 'function') syncModelBadge();
  const cb = $('connBadge');
  const ok = !!(state.key && state.base && chatModel());
  cb.textContent = ok ? '已配置' : state.key ? '配置未完成' : '未配置';
  cb.className = 'badge' + (ok ? ' ok' : ' warn');
  const hint = $('modeHint');
  const v = state.breaker.enabled ? allVersions().find((x) => x.id === resolveVersionId()) : null;
  hint.textContent = (v ? ('破甲：' + v.name + ' · 每 ' + state.breaker.interval + ' 轮重注入') : '破甲：关闭') + (state.agent && state.agent.enabled ? ' · 智能体：开' : '');
}

function fillSettings() {
  $('base').value = state.base;
  $('key').value = state.key || '';
  $('sys').value = state.sys || '';
  $('memory').value = state.memory || '';
  $('streamChk').checked = !!state.stream;
  if ($('streamDefault')) $('streamDefault').checked = !!state.stream;
  if (window.MC && MC.infinite) MC.infinite.sync(state.infinite);
  if ($("mcpLocal") && window.MC?.mcp?.localText) $("mcpLocal").value=MC.mcp.localText(state.mcp.local||[]);
  if ($('mcpServers')) $('mcpServers').value = (state.mcp.servers || []).map((s) => s.name + '|' + s.url + (s.token ? '|' + s.token : '') + (s.enabled === false ? '|off' : '')).join('\n');
  if ($('modelManual')) $('modelManual').value = '';
  syncModelBadge();
}

function persistSettings() {
  if(window.Phase)try{Phase.settings();}catch(e){$("setStatus").textContent=e.message;return false;}
  state.base = $('base').value.trim();
  state.key = $('key').value.trim();
  state.sys = $('sys').value;
  state.memory = $('memory').value;
  state.stream = $('streamChk').checked;
  if (window.MC && MC.infinite) {
    state.infinite = MC.infinite.normalize({
      enabled: $('infiniteEnabled') ? $('infiniteEnabled').checked : state.infinite.enabled,
      mode: $('infiniteMode') ? $('infiniteMode').value : state.infinite.mode
    });
    MC.infinite.sync(state.infinite);
  }
  if ($('model').value) state.model = $('model').value;
  const manual = $('modelManual').value.trim();
  if (manual) { state.model = manual; state.manualModel = manual; }
  else if (state.models.includes(state.model)) { state.manualModel = ''; }
  if ($('mcpServers')) {
    const servers = [];
    $('mcpServers').value.split(/\r?\n/).forEach((ln) => {
      const parts = ln.split('|').map((x) => x.trim());
      if (!parts[0] || !parts[1] || !/^https?:\/\//i.test(parts[1])) return;
      servers.push({ name: parts[0].replace(/[^a-zA-Z0-9_-]/g, '_'), url: parts[1], token: parts[2] && parts[2] !== 'off' ? parts[2] : '', enabled: parts[3] !== 'off' && parts[2] !== 'off' });
    });
    let local=[];
    try { if ($("mcpLocal") && window.MC?.mcp?.parseLocal) local=MC.mcp.parseLocal($("mcpLocal").value);
      const keys=servers.concat(local).map(s=>s.name.toLowerCase()); if(new Set(keys).size!==keys.length)throw Error("服务名重复");
    } catch(e){ $("mcpStatus").textContent=e.message;return false; }
    state.mcp = { servers,local };
  }
  if(!saveState())return false;
  updateBadges();
  try { if (typeof window.syncModelBadge === 'function') window.syncModelBadge(); } catch (e) {}
}

async function fetchModelsProbe() {
  if(state.protocol==="anthropic")return callHttpMethod("GET","/v1/models",null);
  let r = await callApi('/v1/models', null, null);
  if (r.status === 405 || r.status === 404 || r.status === 501 || r.status === 400) r = await callHttpMethod('GET', '/v1/models', null);
  return r;
}
async function callHttpMethod(method, path, body) {
  return new Promise((resolve, reject) => {
    if (!hasBridge) { reject(new Error('WebView2 桥接不可用（请在桌面应用中运行）')); return; }
    const id = seq++;
    let payload;
    try { payload = body == null ? '' : JSON.stringify(body); } catch (e) { reject(e); return; }
    const watchdog = setTimeout(() => { const p = pending[id]; if (!p) return; delete pending[id]; p.reject(new Error('请求超时：' + path)); }, 120 * 1000);
    if (watchdog && typeof watchdog.unref === 'function') watchdog.unref();
    pending[id] = { resolve, reject, onStream: null, watchdog };
    let ok = false;
    try { ok = post({ cmd: 'fetch', id, url: joinUrl(state.base, path), method: method || 'GET', ...(window.Phase?Phase.auth():{token:state.key}), body: payload, stream: false }); } catch (e) { ok = false; }
    if (!ok) {
      delete pending[id];
      try { clearTimeout(watchdog); } catch (e) {}
      reject(new Error('WebView2 桥接发送失败（请重启桌面应用）'));
    }
  });
}
async function loadModels() {
  if(persistSettings()===false)return;
  const sel = $('model');
  const old = state.model;
  $('setStatus').textContent = '拉取模型列表…';
  try {
    /* POST first for relays that only route POST through a proxy; a 404/405/501/400 answer retries with GET, which is the OpenAI-compatible verb. */
    const selected=state.providers[state.activeProvider];let r = await fetchModelsProbe();if(selected!==state.providers[state.activeProvider])return;
    if (r.status < 200 || r.status >= 300) throw new Error('HTTP ' + r.status + ': ' + (r.body || '').slice(0, 200));
    const j = JSON.parse(r.body);
    const raw = Array.isArray(j) ? j : (Array.isArray(j.data) ? j.data : (Array.isArray(j.models) ? j.models : (Array.isArray(j.modelList) ? j.modelList : [])));
    let list = normalizeModelIds(raw);
    if (!list.length) throw new Error('返回的模型列表为空');
    var __keep = old || state.model || '';
    /* de-duplicate the returned list and drop stale models not offered by the connected API */
    list = [...new Set(list)];
    state.models = list.slice();
    state.manualModel = '';
    if (!__keep || !list.includes(__keep)) __keep = list[0] || '';
    state.model = __keep;
    syncModelBadge();
    persistSettings();
    $('setStatus').textContent = '已获取 ' + list.length + ' 个模型。';
    setStatus('已连接，模型 ' + list.length + ' 个。');
  } catch (e) {
    $('setStatus').textContent = '拉取失败：' + (e && e.message ? e.message : String(e));
  }
}

async function testConnection() {
  if(persistSettings()===false)return;
  $('setStatus').textContent = '测试中…';
  try {
    const selected=state.providers[state.activeProvider];const r = await fetchModelsProbe();if(selected!==state.providers[state.activeProvider])return;
    $('setStatus').textContent = (r.status === 405 || r.status === 404 || r.status === 501 || r.status === 400) ? '连接返回 HTTP ' + r.status + '（POST 与 GET 都被拒）' : (r.status >= 200 && r.status < 300 ? '连接成功 HTTP ' + r.status : '连接返回 HTTP ' + r.status + '：' + (r.body || '').slice(0, 120));
  } catch (e) {
    $('setStatus').textContent = '连接失败：' + (e && e.message ? e.message : String(e));
  }
}

async function runEnvCheck() {
  const st = $('envCheckStatus'), view = $('envCheckView');
  if (!view) return;
  if (!window.MC || typeof MC.host !== 'function' || (MC.hasBridge && !MC.hasBridge())) {
    if (st) st.textContent = '未连接原生宿主';
    view.textContent = '当前在浏览器模拟环境运行，请在桌面版 MilkCodeDesktop.exe 中执行自检。';
    return null;
  }
  if (st) st.textContent = '检测中…';
  try {
    const r = await MC.host('env.check', {});
    const rows = [
      ['桌面宿主版本', 'v' + (r.version || '1.4.0') + (r.webview ? ' · WebView2 ' + r.webview : '')],
      ['加密存储 (SQLite + DPAPI)', r.sqlite && !window.MilkVault?.failed ? '正常（winsqlite3.dll 已就绪）' : '异常'],
      ['当前工作区', (r.workspace || '(未知)') + (r.workspaceOk ? ' · 路径校验正常' : ' · 路径不可写或含重解析点')],
      ['外部网络路由', r.systemProxy ? '检测到系统代理（外部请求自动走代理并支持直连回退）' : '直连模式（失败自动回退系统代理）'],
      ['WSL2 终端环境', r.wsl || '未知'],
      ['语音与麦克风硬件', `TTS 语音 ${r.ttsVoices || 0} 个 · STT 识别器 ${r.sttRecognizers || 0} 个 · 输出设备 ${r.audioOut || 0} · 麦克风 ${r.audioIn || 0}（默认绑定：${r.micReady ? '就绪' : '不可用'}）`],
      ['持久化安全审计', `已保存 ${(state.auditHistory || []).length} / 200 条脱敏记录`]
    ];
    const tbl = document.createElement('table');
    rows.forEach(([k, v]) => {
      const tr = document.createElement('tr');
      const td1 = document.createElement('td'); td1.textContent = k;
      const td2 = document.createElement('td'); td2.textContent = v;
      tr.appendChild(td1); tr.appendChild(td2); tbl.appendChild(tr);
    });
    view.innerHTML = '';
    view.appendChild(tbl);
    if (st) st.textContent = '自检完成 · ' + clockNow();
    return r;
  } catch (e) {
    if (st) st.textContent = '自检失败：' + (e && e.message ? e.message : String(e));
    return null;
  }
}

/* ---------------- wiring ---------------- */
function boot() {
  if(window.MilkVault?.failed)return;
  if (window.__MC_BOOT_DONE) return; window.__MC_BOOT_DONE = true;
  window.__MC_BOOT = { stage: 'start' };
  try { if (window.addEventListener) window.addEventListener('error', function (ev) { window.__MC_BOOT.err = String(ev && (ev.message || ev.error)); }); } catch (e7) {}
  try { wireAgentPanel(); } catch (e) { window.__MC_BOOT.err = 'wireAgentPanel: ' + e; }
  try { wireTheme(); } catch (e) { window.__MC_BOOT.err = 'wireTheme: ' + e; }
  window.__MC_BOOT.stage = 'load';
  /* Alt+T toggles day/night from anywhere */
  document.addEventListener('keydown', (e) => { if (e && e.altKey && (e.key === 't' || e.key === 'T')) { if (typeof e.preventDefault === 'function') e.preventDefault(); toggleTheme(); } });
  if ($('streamDefault')) $('streamDefault').addEventListener('change', () => { state.stream = $('streamDefault').checked; if ($('streamChk')) $('streamChk').checked = state.stream; saveState(); });

  try { loadState(); } catch (e) { window.__MC_BOOT.err = 'loadState: ' + e; }
  if(window.Phase) Phase.init();
  window.__MC_BOOT.stage = 'fill';
  try { fillSettings(); } catch (e) { window.__MC_BOOT.err = 'fillSettings: ' + e; }
  applyTheme();
  window.__MC_BOOT.stage = 'wiring';
  // tabs
  document.querySelectorAll('#tabs button').forEach((b) => { b.onclick = () => showTab(b.dataset.tab); });
  // chat
  $('newChat').onclick = newChat;
  $('clearChats').onclick = clearChats;
  if ($('chatFilters') && $('chatFilters').querySelectorAll) {
    $('chatFilters').querySelectorAll('button[data-cfilter]').forEach((b) => {
      b.onclick = () => { chatViewFilter = b.dataset.cfilter || 'active'; renderHistory(); };
    });
  }
  $('stopBtn').onclick = () => {
    if (!sending || aborting) return;
    aborting = true;
    window.Workbench?.cancelReview();
    window.Workbench?.resume();
    $('stopBtn').disabled = true;
    if (window.MC && MC.infinite && typeof MC.infinite.cancel === 'function') {
      try { MC.infinite.cancel(); } catch (e) {}
    }
    if (hasBridge) post({ cmd: 'abort' });
    /* A pending request_user_input tool is awaiting a Promise that only a click could resolve.
       Answer it on the user's behalf so the loop wakes up, observes the abort flag and exits. */
    if (window.__milkPendingAsk) {
      const pa = window.__milkPendingAsk;
      window.__milkPendingAsk = null;
      try { if (typeof pa.resolve === 'function') pa.resolve('(用户停止了本次任务)'); } catch (e) {}
      try { renderAgentPanel(); } catch (e) {}
    }
    setStatus('停止中…');
  };
  $('sendBtn').onclick = () => send();
  $('prompt').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  });
  $('streamChk').onchange = () => { state.stream = $('streamChk').checked; if ($('streamDefault')) $('streamDefault').checked = state.stream; saveState(); };
  if ($('streamDefault')) $('streamDefault').onchange = () => { state.stream = $('streamDefault').checked; saveState(); };
  // breaker
  $('brEnabled').onchange = () => { state.breaker.enabled = $('brEnabled').checked; saveState(); updateBadges(); };
  $('brVersion').onchange = () => { state.breaker.versionId = $('brVersion').value; saveState(); renderBreaker(); };
  $('brInterval').onchange = () => { saveBreaker(); renderBreaker(); };
  /* model selection: top-bar select is the single source of truth for chat; settings select mirrors it on save/pull */
  if ($('modelTop')) $('modelTop').onchange = () => { state.model = $('modelTop').value || state.model; if (state.models.includes(state.model)) state.manualModel = ''; saveState(); updateBadges(); };
  if ($('model')) $('model').onchange = () => { if ($('model').value) { state.model = $('model').value; if (state.models.includes(state.model)) state.manualModel = ''; saveState(); updateBadges(); } };
  if ($('modelManual')) $('modelManual').onchange = () => { const m = $('modelManual').value.trim(); if (m) { state.model = m; state.manualModel = m; saveState(); updateBadges(); } };
  if ($('infiniteEnabled')) $('infiniteEnabled').onchange = () => { persistSettings(); $('setStatus').textContent = state.infinite.enabled ? '无限 N 代已开启，下次响应使用所选主核。' : '无限 N 代已关闭。'; };
  if ($('infiniteMode')) $('infiniteMode').onchange = () => { persistSettings(); $('setStatus').textContent = '已切换无限 N 代主核：' + $('infiniteMode').options[$('infiniteMode').selectedIndex].textContent; };
  $('brEdit').onclick = () => {
    const v = allVersions().find((x) => x.id === resolveVersionId());
    if (!v) return;
    if (v.builtin) {
      // 内置版本：复制成自定义版本再编辑
      openEditor({ id: 'custom-' + Date.now().toString(36), name: v.name + ' 自定义', desc: v.desc || '', content: v.content || '' });
    } else openEditor(v);
  };
  $('brDuplicate').onclick = () => {
    const v = allVersions().find((x) => x.id === resolveVersionId());
    if (!v) return;
    openEditor({ id: 'custom-' + Date.now().toString(36), name: v.name + ' 副本', desc: v.desc || '', content: v.content || '' });
  };
  $('brNew').onclick = () => openEditor(null);
  $('brCancel').onclick = closeEditor;
  $('brSave').onclick = saveBreakerEditor;
  // skills
  if ($('docImport')) $('docImport').onchange = importDoc;
  if ($('skillCreate')) $('skillCreate').onclick = () => openSkillDialog('create', null);
  if ($('skillGithub')) $('skillGithub').onclick = () => openSkillDialog('github', null);
  if ($('skillDlgCancel')) $('skillDlgCancel').onclick = closeSkillDialog;
  if ($('skillDlgSave')) $('skillDlgSave').onclick = saveSkillDialog;
  if ($('skillGhFetch')) $('skillGhFetch').onclick = async () => {
    try {
      $('skillDlgErr').textContent = '';
      $('skillInspectMeta').textContent = '正在拉取远端 SKILL.md 并校验 SHA-256…';
      const info = await inspectGitHubSkill($('skillGhUrl').value);
      pendingSkillMeta = { source: info.source, files: {} };
      $('skillDlgName').value = info.name;
      $('skillDlgDesc').value = info.desc;
      $('skillDlgBody').value = info.text;
      $('skillInspectMeta').textContent = `审查就绪 · 来源 ${info.source} · ${info.bytes} B · SHA-256 ${info.sha256.slice(0, 16)}…（尚未落盘，确认无误后点击保存）`;
    } catch (e) {
      $('skillInspectMeta').textContent = '';
      $('skillDlgErr').textContent = e && e.message ? e.message : String(e);
    }
  };
  if ($('btnEnvCheck')) $('btnEnvCheck').onclick = runEnvCheck;
  if ($('skillSearch')) $('skillSearch').addEventListener('input', () => { skillFilter.q = $('skillSearch').value.trim(); skillFilter.cat = 'all'; skillFilter.sel = null; renderSkillSide(); });
  $('skillAppend').onclick = appendSkillToSystem;
  $('skillCopy').onclick = () => copyText($('skillView').textContent);
  $('skillPath').onclick = () => {
    const rel = $('skillPath').dataset.rel || '';
    copyText('/root/skills/' + rel.replace(/\.md$/, ''));
    $('skillMeta').textContent += '  · 已复制 APK 内路径 /root/skills/' + rel.replace(/\.md$/, '');
  };
  // settings
  $('btnLoadModels').onclick = loadModels;
  if ($('mcpImport')) $('mcpImport').onchange = async e => {
    const file = e.target.files[0]; if (!file) return;
    try {
      if (file.size > 262144) throw Error("JSON 文件上限 256 KiB");
      const text = await file.text();
      const field = $("mcpServers");
      let doc; try {doc=JSON.parse(text.replace(/^\uFEFF/,""));} catch {throw Error("JSON 格式错误");}
      const map=doc?.mcpServers;
      if (!map || Array.isArray(map) || typeof map!=="object" || !Object.keys(map).length) throw Error("需要非空 mcpServers 对象");
      const pairs=Object.entries(map), local=pairs.filter(([,s])=>s?.command!==undefined), http=pairs.filter(([,s])=>s?.command===undefined);
      const box=$("mcpLocal"), old=MC.mcp.parseLocal(box.value);
      const add=MC.mcp.parseLocal(JSON.stringify(Object.fromEntries(local))).map(s=>({...s,enabled:false}));
      const next=http.length?MC.mcp.importHttp(JSON.stringify({mcpServers:Object.fromEntries(http)}),field.value):field.value;
      const names=next.split(/\r?\n/).filter(Boolean).map(l=>l.split("|")[0].trim().toLowerCase()).concat([...old,...add].map(s=>s.name.toLowerCase()));
      if(new Set(names).size!==names.length || old.length+add.length>16) throw Error("服务名重复或数量超限");
      field.value=next; box.value=MC.mcp.localText([...old,...add]);
      $("mcpStatus").textContent = "已追加到草稿，默认停用。核对后删除 HTTP 末尾 |off 或将 STDIO 的 enabled 设为 true 并保存。";
    } catch(err) { $("mcpStatus").textContent = err.message; }
    finally { e.target.value = ""; }
  };
  if ($('mcpProbe')) $('mcpProbe').onclick = async () => {
    if (persistSettings()===false) return;
    const s = (state.mcp.servers || []).find(x=>x.enabled!==false);
    const local=state.mcp.local?.find(x=>x.enabled);
    if(!s && local){try{const r=await MC.mcp.probeLocal(local); $("mcpStatus").textContent="STDIO 工具数："+r.tools.length;}catch(e){$("mcpStatus").textContent=e.message;} return;}
    if (!s) { $('mcpStatus').textContent = '没有启用的 MCP 服务器（格式：名称|URL[|token][|off]）'; return; }
    $('mcpStatus').textContent = '探测 ' + s.url + ' …';
    const r = await MC.mcp.probe(s.url,undefined,s.token);
    $('mcpStatus').textContent = r.ok ? ('MCP 服务器可达 HTTP ' + r.status + '；下次发言时自动 tools/list 并入工具表。') : ('探测失败：' + (r.error || ('HTTP ' + r.status)));
  };
  $('btnSave').onclick = () => { $('setStatus').textContent = persistSettings()===false?'保存失败，请导出备份。':'配置已保存。'; };
  $('btnTest').onclick = testConnection;
  if (window.__MILK_STREAM_DEFAULT__ === false) { state.stream = false; $('streamChk').checked = $('streamDefault').checked = false; }
  /* stop button visibility follows the sending state */
  const stopEl = $('stopBtn'); if (stopEl) stopEl.style.display = sending ? '' : 'none';
  applyTheme();
  window.__MC_BOOT.stage = 'render';
  try { renderChat(); } catch (e) { window.__MC_BOOT.err = (window.__MC_BOOT.err || '') + ' renderChat: ' + e; }
  try { renderBreaker(); } catch (e) { window.__MC_BOOT.err = (window.__MC_BOOT.err || '') + ' renderBreaker: ' + e; }
  try { updateBadges(); } catch (e) { window.__MC_BOOT.err = (window.__MC_BOOT.err || '') + ' updateBadges: ' + e; }
  try { hydrateModelCatalogue(); } catch (e) { window.__MC_BOOT.err = (window.__MC_BOOT.err || '') + ' hydrateModels: ' + e; }
  try { hydrateHostInfo(); } catch (e) { window.__MC_BOOT.err = (window.__MC_BOOT.err || '') + ' hydrateHost: ' + e; }
  if (window.Workbench?.schedule) setInterval(() => Workbench.schedule.tick(), 3000);
  window.Automation?.init();
  window.__MC_BOOT.stage = 'done';

  try { if (window.__MC_BOOT.err && typeof document !== 'undefined' && document.getElementById) { var st = document.getElementById('setStatus'); if (st) st.textContent = '启动告警：' + window.__MC_BOOT.err; try { post({ cmd: 'log', message: 'boot: ' + window.__MC_BOOT.err }); } catch (e5) {} } } catch (e6) {}
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
