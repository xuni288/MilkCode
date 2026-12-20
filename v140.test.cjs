'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeDom() {
  const els = {}, listeners = {};
  function makeEl(id = '') {
    const el = {
      id, value: '', checked: false, disabled: false, hidden: false, open: false,
      style: {}, dataset: {}, children: [], options: [], title: '', textContent: '',
      classList: {
        _s: new Set(),
        add(c) { this._s.add(c); },
        remove(c) { this._s.delete(c); },
        toggle(c, v) { const on = v === undefined ? !this._s.has(c) : !!v; if (on) this._s.add(c); else this._s.delete(c); return on; },
        contains(c) { return this._s.has(c); }
      },
      addEventListener(t, fn) { (this._ev = this._ev || {})[t] = ((this._ev || {})[t] || []).concat(fn); },
      removeEventListener() {},
      appendChild(c) { this.children.push(c); return c; },
      append(...a) { this.children.push(...a); },
      replaceChildren(...a) { this.children = [...a]; },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); const j = this.options.indexOf(c); if (j >= 0) this.options.splice(j, 1); },
      add(o) { this.options.push(o); this.children.push(o); },
      setAttribute() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      focus() {},
      showModal() { this.open = true; },
      close() { this.open = false; },
      click() { if (typeof this.onclick === 'function') this.onclick({ stopPropagation() {} }); }
    };
    let _html = '', _text = '';
    Object.defineProperty(el, 'innerHTML', { get() { return _html; }, set(v) { _html = String(v ?? ''); _text = _html.replace(/<[^>]*>/g, ''); this.children = []; } });
    Object.defineProperty(el, 'textContent', { get() { return _text; }, set(v) { _text = String(v ?? ''); _html = _text; this.children = []; } });
    Object.defineProperty(el, 'className', { get() { return [...el.classList._s].join(' '); }, set(v) { el.classList._s = new Set(String(v || '').split(/\s+/).filter(Boolean)); } });
    return el;
  }
  const getEl = (id) => els[id] || (els[id] = makeEl(id));
  getEl('streamChk').checked = true;
  getEl('streamDefault').checked = true;
  getEl('autoCompactSummary').checked = true;
  getEl('brInterval').value = '6';
  getEl('brVersion').value = 'auto';
  const document = {
    readyState: 'complete',
    getElementById: getEl,
    createElement: () => makeEl(''),
    createTextNode: (t) => ({ textContent: String(t ?? ''), children: [] }),
    querySelectorAll: () => [],
    addEventListener(t, fn) { (listeners['doc:' + t] = listeners['doc:' + t] || []).push(fn); },
    body: makeEl('body'),
    documentElement: makeEl('html')
  };
  return { els, document, listeners };
}

(async () => {
  // 1. P0: web_search URL unwrapping, ad/302 filtering, and anti-bot SEARCH_BLOCKED
  global.window = global;
  require('./ui/wire.js');
  require('./ui/agent_engine.js');

  const ddgHtml = '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fopenai.com%2Fresearch&amp;rut=abc">OpenAI Research</a><a class="result__snippet">Snippet A</a>';
  const rDdg = await MC.executeTool('web_search', { query: 'openai' }, { httpGet: async () => ({ status: 200, body: ddgHtml }) });
  assert.equal(rDdg.ok, true);
  assert.equal(JSON.parse(rDdg.output)[0].url, 'https://openai.com/research');

  const b64 = Buffer.from('https://github.com/xuni288/MilkCode', 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const bingHtml = `<h2><a href="https://cn.bing.com/search?q=x">Object moved to here</a></h2><h2><a href="https://www.bing.com/ck/a?!&&p=123&u=a1${b64}">MilkCode Repo</a></h2><p>Desktop workbench</p>`;
  const rBing = await MC.executeTool('web_search', { query: 'milkcode' }, { searchUrl: 'https://www.bing.com/search?q={q}', httpGet: async () => ({ status: 200, body: bingHtml }) });
  const pBing = JSON.parse(rBing.output);
  assert.equal(pBing.length, 1);
  assert.equal(pBing[0].url, 'https://github.com/xuni288/MilkCode');

  const baiduAdHtml = '<h3><a href="https://www.baidu.com/other.php?url=ad">推广链接</a></h3><h3><a href="https://example.org/real">真实结果</a></h3>';
  const rBaidu = await MC.executeTool('web_search', { query: 'real' }, { searchUrl: 'https://www.baidu.com/s?wd={q}', httpGet: async () => ({ status: 200, body: baiduAdHtml }) });
  const pBaidu = JSON.parse(rBaidu.output);
  assert.equal(pBaidu.length, 1);
  assert.equal(pBaidu[0].title, '真实结果');

  const rBlocked = await MC.executeTool('web_search', { query: 'test' }, { httpGet: async () => ({ status: 200, body: '<html><title>百度安全验证</title><body>wappass.baidu.com</body></html>' }) });
  assert.equal(rBlocked.ok, false);
  assert.match(rBlocked.output, /^SEARCH_BLOCKED:/);
  console.log('PASS P0 web_search URL unwrap, ad/302 filter, and SEARCH_BLOCKED detection');

  // 2. P1: MilkWire.shouldSummarize & summary-cached compact
  const longMsgs = [{ role: 'system', content: 'sys' }];
  for (let i = 0; i < 36; i++) {
    longMsgs.push({ role: 'user', content: `U${i}: ` + '上下文压力测试'.repeat(30) });
    longMsgs.push({ role: 'assistant', content: `A${i}: ` + '回答结论记录'.repeat(30) });
  }
  const plan1 = MilkWire.shouldSummarize(longMsgs, [], 8192, null);
  assert.ok(plan1 && plan1.evicted >= 3);
  const cached = { upto: plan1.evicted, text: '【结构化摘要】已完成阶段一验证，保留核心文件 MilkCodeDesktop.cs。' };
  assert.equal(MilkWire.shouldSummarize(longMsgs, [], 8192, cached), null);
  const comp = MilkWire.compact({ messages: longMsgs }, 8192, cached);
  assert.equal(comp.usedSummary, true);
  assert.ok(comp.body.messages.some(m => typeof m.content === 'string' && m.content.includes('【结构化摘要】')));
  assert.equal(comp.body.messages.at(-1), longMsgs.at(-1));

  // Anthropic encoding after summary compaction must NOT emit consecutive user messages, and malformed tool JSON must not throw
  const encAnth = MilkWire.encode(comp.body, 'anthropic');
  for (let i = 1; i < encAnth.messages.length; i++) {
    assert.notEqual(encAnth.messages[i].role, encAnth.messages[i - 1].role, 'Anthropic messages must alternate roles');
  }
  const badToolEnc = MilkWire.encode({ model: 'x', messages: [{ role: 'assistant', content: '', tool_calls: [{ id: '1', function: { name: 'f', arguments: '{bad' } }] }] }, 'anthropic');
  assert.deepEqual(badToolEnc.messages[0].content[0].input, {});
  console.log('PASS P1 context summary trigger, cache reuse, Anthropic role merge, and malformed tool JSON guard');

  // 3. Full VM integration for P1 lifecycle/tags/favorites/search, P2 skills/artifacts, P3 audit/envCheck
  const { els, document } = makeDom();
  const store = {}, hostSeen = [], wvListeners = [];
  const localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; }
  };
  function deliver(obj) {
    const raw = JSON.stringify(obj);
    wvListeners.slice().forEach((fn) => fn({ data: raw }));
  }
  const webview = {
    addEventListener(t, fn) { if (t === 'message') wvListeners.push(fn); },
    postMessage(str) {
      const msg = JSON.parse(str);
      hostSeen.push(msg);
      if (msg.cmd === 'env.info') deliver({ type: 'hostResult', id: msg.id, workspace: 'C:\\ws', os: 'Win11', user: 'tester' });
      else if (msg.cmd === 'env.check') deliver({ type: 'hostResult', id: msg.id, version: '1.4.0', webview: '159.0', sqlite: true, workspace: 'C:\\ws', workspaceOk: true, systemProxy: true, wsl: '未安装', ttsVoices: 2, sttRecognizers: 1, audioOut: 2, audioIn: 1, micReady: true });
      else if (msg.cmd === 'fs.stat') deliver({ type: 'hostResult', id: msg.id, items: (msg.paths || []).map(p => ({ path: p, exists: p !== 'gone.txt', size: p === 'gone.txt' ? 0 : 128 })) });
      else if (msg.cmd === 'fetch' && msg.url && msg.url.includes('raw.githubusercontent.com')) {
        deliver({ type: 'fetchResult', id: msg.id, status: 200, body: '---\nname: gh-demo\ndescription: Demo skill from GitHub\n---\n\n# Demo\nFollow clean steps.' });
      } else if (msg.cmd === 'fetch' && msg.url && msg.url.endsWith('/v1/chat/completions')) {
        deliver({ type: 'fetchResult', id: msg.id, status: 200, body: JSON.stringify({ choices: [{ message: { content: 'mock-reply' } }] }) });
      }
    }
  };
  const win = {
    location: { origin: 'http://localhost' },
    innerWidth: 1400,
    chrome: { webview },
    addEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    confirm: () => true
  };
  const ctx = {
    window: win, document, localStorage, console, Blob, URL, crypto: require('node:crypto').webcrypto,
    confirm: () => true, prompt: () => '', alert: () => {},
    Option: function (text, value) { return { text: String(text ?? ''), value: String(value ?? text ?? '') }; },
    setTimeout: (fn) => { fn; return 0; }, clearTimeout: () => {}, setInterval: () => 0,
    JSON, Math, Date, Object, Array, String, Number, Boolean, RegExp, Error, TypeError, Promise, Map, Set, WeakMap, parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent
  };
  win.window = win; win.document = document; win.localStorage = localStorage; ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const rel of ['ui/wire.js', 'ui/phase.js', 'ui/agent.js', 'ui/agent_engine.js', 'ui/mcp.js', 'ui/workbench.js', 'ui/app.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, rel), 'utf8'), ctx, { filename: rel });
  }
  await new Promise(r => setImmediate(r));
  assert.equal(hostSeen.some(m => m.cmd === 'env.check'), false, 'env.check must never fire automatically on boot');

  // P1: Chat lifecycle, 30-day trash purge, archive, tags, favorites, and search index
  vm.runInContext(`
    state.chats = [
      { id: 'c1', title: '内核调试分析', status: 'active', tags: ['rust', 'kernel'], messages: [{ role: 'user', content: '检查页表映射' }, { role: 'assistant', content: '定位到 CR3 切换异常', favorited: true }] },
      { id: 'c2', title: '归档旧笔记', status: 'archived', tags: ['notes'], messages: [{ role: 'user', content: '归档内容' }] },
      { id: 'c3', title: '过期回收站', status: 'trash', deletedAt: Date.now() - 31 * 86400 * 1000, messages: [] }
    ];
    saveState(); loadState();
  `, ctx);
  assert.equal(vm.runInContext('state.chats.length', ctx), 2);
  assert.equal(vm.runInContext('searchChatsIndex("", "active", "").length', ctx), 1);
  assert.equal(vm.runInContext('searchChatsIndex("", "archived", "").length', ctx), 1);
  assert.equal(vm.runInContext('searchChatsIndex("", "fav", "").length', ctx), 1);
  const hit = vm.runInContext('searchChatsIndex("rust CR3", "active", "")', ctx);
  assert.equal(hit.length, 1);
  assert.equal(hit[0].matchMsgIdx, 1);

  vm.runInContext('deleteChat(0)', ctx);
  assert.equal(vm.runInContext('state.chats[0].status', ctx), 'trash');
  vm.runInContext('restoreChat(0)', ctx);
  assert.equal(vm.runInContext('state.chats[0].status', ctx), 'active');
  vm.runInContext('deleteChat(0); deleteChat(0)', ctx);
  assert.equal(vm.runInContext('state.chats.length', ctx), 1);
  console.log('PASS P1 chat soft-delete, restore, hard-delete, 30-day purge, tags, favorites, and full-text locator');

  // P2: Custom skills persistence, tamper guard, path validation, and GitHub inspect
  assert.equal(vm.runInContext('isValidSkillResourcePath("references/guide.md")', ctx), true);
  assert.equal(vm.runInContext('isValidSkillResourcePath("../secret.md")', ctx), false);
  assert.equal(vm.runInContext('isValidSkillResourcePath("C:/win.ini")', ctx), false);
  assert.equal(vm.runInContext('isValidSkillResourcePath("payload.exe")', ctx), false);
  assert.throws(() => vm.runInContext('parseGitHubSkillUrl("http://github.com/a/b")', ctx));
  assert.throws(() => vm.runInContext('parseGitHubSkillUrl("https://evil.example.com/a/b/SKILL.md")', ctx));

  const ghInspected = await vm.runInContext('inspectGitHubSkill("https://github.com/demo/repo/tree/main/skills/gh-demo")', ctx);
  assert.equal(ghInspected.name, 'gh-demo');
  assert.equal(vm.runInContext('state.localDocs.length', ctx), 0);

  vm.runInContext(`
    openSkillDialog('create', null);
    document.getElementById('skillDlgName').value = 'persisted-skill';
    document.getElementById('skillDlgDesc').value = 'Survives reload';
    document.getElementById('skillDlgBody').value = '# Persisted Skill\\nBody ok';
    saveSkillDialog();
  `, ctx);
  assert.equal(vm.runInContext('state.localDocs.length', ctx), 1);
  assert.equal(vm.runInContext('skillEnabled(state.localDocs[0].id + "/SKILL.md")', ctx), false);
  const pkg = vm.runInContext('buildSkillPackage(state.localDocs[0])', ctx);
  assert.equal(pkg.format, 'milk-skill-1');
  assert.throws(() => vm.runInContext(`validateSkillPackage(${JSON.stringify({ ...pkg, text: pkg.text + ' tampered' })})`, ctx), /SHA-256/);
  vm.runInContext('state = JSON.parse(JSON.stringify(DEFAULTS)); loadState();', ctx);
  assert.equal(vm.runInContext('state.localDocs.length', ctx), 1);
  console.log('PASS P2 custom skills persistence, package SHA-256 tamper guard, path validation, and GitHub inspect');

  // P2: Artifact store & fs.stat reconciliation
  vm.runInContext(`
    Workbench.artifacts.record({ chatId: 'c2', chatTitle: '归档旧笔记', path: 'kept.txt', kind: 'file', bytes: 10 });
    Workbench.artifacts.record({ chatId: 'c2', chatTitle: '归档旧笔记', path: 'gone.txt', kind: 'file', bytes: 20 });
    Workbench.artifacts.record({ chatId: 'c2', chatTitle: '归档旧笔记', path: 'https://example.org/app?token=fixture123', kind: 'screenshot', bytes: 500 });
  `, ctx);
  assert.ok(!vm.runInContext('JSON.stringify(state.artifacts)', ctx).includes('fixture123'));
  const rec = await vm.runInContext('Workbench.artifacts.reconcile()', ctx);
  assert.equal(rec.checked, 2);
  assert.equal(rec.missing, 1);
  console.log('PASS P2 artifact indexing, URL sanitization, and fs.stat reconciliation');

  // P3: Persisted redacted audit & on-demand env.check
  vm.runInContext('state.key = "fixture-credential-token-140";', ctx);
  deliver({ type: 'approvalDecision', operation: '本地命令 fixture-credential-token-140', allowed: false });
  const auditDump = vm.runInContext('JSON.stringify(state.auditHistory)', ctx);
  assert.ok(auditDump.includes('[REDACTED]') && !auditDump.includes('fixture-credential-token-140'));
  vm.runInContext('state = JSON.parse(JSON.stringify(DEFAULTS)); loadState(); Workbench.drawAudit();', ctx);
  assert.ok(els.auditLog.textContent.includes('已拒绝'));

  // Cross-message multi-keyword search
  vm.runInContext(`
    state.chats.push({ id: 'cx', title: '跨消息', status: 'active', tags: [], messages: [{ role: 'user', content: 'alpha 问题' }, { role: 'assistant', content: 'beta 方案' }] });
  `, ctx);
  assert.equal(vm.runInContext('searchChatsIndex("alpha beta", "active", "").length', ctx), 1);

  // Archive last active chat must not fall back to selecting archived chat in active view
  vm.runInContext(`
    state.chats = [{ id: 'a1', title: 'A1', status: 'active', messages: [] }, { id: 'a2', title: 'A2', status: 'archived', messages: [] }];
    state.cur = 0; chatViewFilter = 'active'; toggleArchiveChat(0);
  `, ctx);
  assert.equal(vm.runInContext('state.cur', ctx), -1);

  // Send when only trashed chat exists must create a new active chat
  vm.runInContext(`
    state.base = 'https://api.example'; state.key = 'sk-fixture-123456'; state.models = ['m1']; state.model = 'm1'; state.stream = false;
    state.chats = [{ id: 't1', title: '回收站', status: 'trash', deletedAt: Date.now(), messages: [{ role: 'user', content: 'old' }] }];
    state.cur = 0; chatViewFilter = 'active';
  `, ctx);
  await vm.runInContext('send(null, "新对话")', ctx);
  assert.equal(vm.runInContext('state.chats.length', ctx), 2);
  assert.equal(vm.runInContext('state.chats[0].status', ctx), 'active');
  assert.equal(vm.runInContext('state.chats.find(c => c.id === "t1").messages.length', ctx), 1);

  // Provider switch isolates manualModel & empty models clears stale badge
  vm.runInContext(`
    state.providers = [
      { name: 'A', base: 'https://a.example', key: 'sk-a', model: 'manual-a', manualModel: 'manual-a', models: ['a1'], protocol: 'chat', vision: false, windowSize: 32000 },
      { name: 'B', base: 'https://b.example', key: 'sk-b', model: 'b1', manualModel: '', models: ['b1'], protocol: 'chat', vision: false, windowSize: 32000 }
    ];
    state.activeProvider = 0; state.model = 'manual-a'; state.manualModel = 'manual-a'; state.models = ['a1'];
    Phase.snapshot();
    document.getElementById('profiles').onchange({ target: { value: '1' } });
  `, ctx);
  assert.equal(vm.runInContext('state.manualModel', ctx), '');
  vm.runInContext('state.models = []; state.manualModel = ""; state.model = "stale-x"; syncModelBadge();', ctx);
  assert.equal(els.modelBadge.textContent, '未选择模型');

  // Whitespace-only localDocs stripped by normalize
  vm.runInContext('state.localDocs = [{ id: "local-ws", name: "blank", text: "   \\n  ", files: {} }]; normalize();', ctx);
  assert.equal(vm.runInContext('state.localDocs.length', ctx), 0);

  // Artifact rename + audit query-string redaction
  vm.runInContext('state.artifacts = [{ id: "r1", chatId: "", chatTitle: "", workspace: "C:\\\\ws", path: "old.txt", kind: "file", bytes: 5, missing: false, updatedAt: 0 }]; Workbench.artifacts.rename("old.txt", "new.txt");', ctx);
  assert.equal(vm.runInContext('state.artifacts[0].path', ctx), 'new.txt');

  deliver({ type: 'approvalDecision', operation: 'GET https://api.example.com/v1?api_key=FIXTURE_Q_SECRET_99', allowed: false });
  assert.ok(!vm.runInContext('state.auditHistory[0]', ctx).includes('FIXTURE_Q_SECRET_99'));

  const envRes = await vm.runInContext('runEnvCheck()', ctx);
  assert.equal(envRes.version, '1.4.0');
  const flatText = (n) => (n.textContent || '') + (n.children || []).map(flatText).join(' ');
  assert.ok(flatText(els.envCheckView).includes('winsqlite3.dll'));
  console.log('PASS P3 persisted redacted audit (incl. query tokens), artifact rename, trash-send guard, cross-msg search, manualModel isolation, and env.check');
})().catch(e => { console.error(e); process.exitCode = 1; });
