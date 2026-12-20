/* MilkCode Desktop - Agent engine: tool schemas, executor and the tool-calling loop.
   Reconstructed from the APK's AgentLoop / Agent*ToolCatalog contracts; local tools call MC.* (host bridge). */
'use strict';

(function () {
  if (typeof window === 'undefined') return;
  var MC = window.MC = window.MC || {};

  function bool(v, d) { return v === undefined || v === null ? d : !!v; }
  function int(v, d, lo, hi) {
    var n = parseInt(v, 10);
    if (isNaN(n)) n = d;
    if (lo != null && n < lo) n = lo;
    if (hi != null && n > hi) n = hi;
    return n;
  }
  function str(v) { return v == null ? '' : String(v); }

  /* -------------------------------------------------------------------------
   * Tool schemas (OpenAI function-calling format).
   * Core tools are always present; optional ones are included when enabled.
   * ----------------------------------------------------------------------- */
  MC.toolSchemas = function (enabled) {
    enabled = enabled || {};
    var T = [];
    function add(name, desc, props, required) {
      T.push({ type: 'function', function: { name: name, description: desc, parameters: { type: 'object', properties: props || {}, required: required || [] } } });
    }
    add('update_plan',
      '更新当前会话的任务计划。plan 为步骤数组，每步含 step 与 status（pending | in_progress | completed），最多一个 in_progress。',
      { explanation: { type: 'string' }, plan: { type: 'array', items: { type: 'object', properties: { step: { type: 'string' }, status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] } }, required: ['step', 'status'] } } },
      ['plan']);
    add('memory_get',
      '读取持久跨会话记忆 MEMORY.md。运行开始时已注入 <memory_core> 与标题索引，只在需要详情、回答记得什么或冲突后刷新时调用。',
      { query: { type: 'string', description: '可选，不区分大小写在全文搜索' }, start_line: { type: 'integer', minimum: 1, description: 'query 省略时的起始行（1-based），默认 1' }, max_chars: { type: 'integer', minimum: 1, maximum: 32000, description: '最多返回字符数，默认 12000，最大 32000' } });
    add('memory_write',
      '原子更新持久记忆 MEMORY.md。只存长期事实、偏好、关系与项目背景；不要存密钥、验证码或临时请求。保持 "# 核心记忆" 简洁，优先替换旧章节。',
      { mode: { type: 'string', enum: ['replace_range', 'append', 'clear'] }, revision: { type: 'string', description: '运行开始时 memory 上下文的 SHA-256 或最近一次 memory_get 返回的 revision' }, start_line: { type: 'integer', minimum: 1 }, end_line: { type: 'integer', minimum: 1 }, content: { type: 'string', maxLength: 3500 } },
      ['mode', 'revision']);
    add('skills_list', '列出已安装技能的 id、名称、描述与能力。', {}, []);
    add('skills_read', '按 id / 名称 / SKILL.md 路径读取技能正文 SKILL.md。', { skillId: { type: 'string', description: '技能 id、名称或 SKILL.md 路径' }, maxChars: { type: 'integer', minimum: 512, maximum: 64000 } }, ['skillId']);
    add('skills_read_resource', '读取技能根目录内的相对文本资源，例如 references/guide.md。不会执行脚本，也不会读取技能目录之外的文件。', { skillId: { type: 'string' }, relativePath: { type: 'string' } }, ['skillId', 'relativePath']);
    add('read_file', '读取文件文本内容。相对路径解析到工作区目录。offset_bytes 从第 0 字节开始，max_bytes 1..262144，默认 65536。', { path: { type: 'string' }, offset_bytes: { type: 'integer', minimum: 0 }, max_bytes: { type: 'integer', minimum: 1, maximum: 262144 } }, ['path']);
    add('write_file', '写入文件（覆盖或追加），父目录自动创建。content 与 source_path 二选一。', { path: { type: 'string' }, content: { type: 'string' }, source_path: { type: 'string' }, append: { type: 'boolean' } }, ['path']);
    add('list_directory', '列出目录内容。limit 1..200，默认 80；offset 翻页；show_hidden 包含隐藏项。', { path: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 200 }, offset: { type: 'integer', minimum: 0 }, show_hidden: { type: 'boolean' } }, ['path']);
    add('run_command', '在工作区用 Windows cmd 执行一条非交互命令，返回 stdout / stderr / 退出码。每次调用是新 shell。', { command: { type: 'string' }, cwd: { type: 'string' }, timeout_seconds: { type: 'integer', minimum: 1, maximum: 600, description: '超时秒数，默认 60' } }, ['command']);
    add('web_search', '用搜索接口查询互联网，返回标题、链接与摘要。', { query: { type: 'string' }, max_results: { type: 'integer', minimum: 1, maximum: 10 } }, ['query']);
    add('browser_use', '抓取或打开网页并提取文本/可读正文。action: open | get_text | get_readable | get_links | info | screenshot。', { action: { type: 'string', enum: ['open', 'get_text', 'get_readable', 'get_links', 'info', 'screenshot'] }, url: { type: 'string' }, max_chars: { type: 'integer', minimum: 200, maximum: 50000 } }, ['action']);
    add('conversation_history', '读取当前会话的历史消息（分页）。', { limit: { type: 'integer', minimum: 1, maximum: 200 }, offset: { type: 'integer', minimum: 0 } }, []);
    add('request_user_input', '向用户提出一个或多个选择题，等待回答后继续。', { questions: { type: 'array', items: { type: 'object', properties: { question: { type: 'string' }, header: { type: 'string' }, options: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, description: { type: 'string' } }, required: ['label'] } } }, required: ['question'] } } }, ['questions']);
    add('create_goal', '当用户明确要求创建或替换目标时调用；未完成目标已存在时失败。', { objective: { type: 'string' } }, ['objective']);
    add('get_goal', '获取当前会话目标状态与用量。', {}, []);
    add('update_goal', '更新目标状态：complete（目标已达成）或 blocked（同一阻塞连续三轮）。', { status: { type: 'string', enum: ['complete', 'blocked'] }, note: { type: 'string' } }, ['status']);
    add('character_memory_get', '读取角色扮演的虚构剧情记忆 CHARACTER.md（与真实 MEMORY.md 分离）。', { query: { type: 'string' }, start_line: { type: 'integer', minimum: 1 }, max_chars: { type: 'integer', minimum: 1, maximum: 32000 } }, []);
    add('character_memory_write', '原子更新角色扮演的虚构剧情记忆 CHARACTER.md（不写入真实记忆）。', { mode: { type: 'string', enum: ['replace_range', 'append', 'clear'] }, revision: { type: 'string' }, start_line: { type: 'integer', minimum: 1 }, end_line: { type: 'integer', minimum: 1 }, content: { type: 'string', maxLength: 3500 } }, ['mode', 'revision']);
    add('list_versions', '列出 MilkBreaker 提示词版本（内置与自定义）。', {}, []);
    add('set_version', '切换 MilkBreaker 版本并启用，或传 version=off 停用。', { version: { type: 'string' } }, ['version']);
    if (enabled.web !== false) {
      add('fetch_url', '通过宿主 HTTP 客户端以 GET 获取一个 URL 的响应文本（绕开页面 CORS）。', { url: { type: 'string' }, max_chars: { type: 'integer', minimum: 100, maximum: 200000 } }, ['url']);
    }
    return T;
  };

  /* -------------------------------------------------------------------------
   * Runtime state helpers: plan/goal/roleplay live on the chat object;
   * they are persisted with state.chats by app.js saveState().
   * ----------------------------------------------------------------------- */
  MC.ensureRunState = function (chat) {
    if (!chat || typeof chat !== 'object') return;
    /* Persisted or model-edited state may hold primitives where objects belong (plan: 5, steps: [null]). */
    if (!chat.plan || typeof chat.plan !== 'object' || Array.isArray(chat.plan)) chat.plan = { steps: [], explanation: '', updated: 0 };
    if (!Array.isArray(chat.plan.steps)) chat.plan.steps = [];
    else chat.plan.steps = chat.plan.steps.filter(function (p) { return p && typeof p === 'object' && !Array.isArray(p); }).map(function (p) {
      return { step: str(p.step), status: ['pending', 'in_progress', 'completed'].indexOf(p.status) >= 0 ? p.status : 'pending' };
    });
    if (typeof chat.plan.explanation !== 'string') chat.plan.explanation = str(chat.plan.explanation);
    if (!chat.goal || typeof chat.goal !== 'object' || Array.isArray(chat.goal)) chat.goal = null;
    chat.roleplay = !!chat.roleplay;
    if (!chat.agentStats || typeof chat.agentStats !== 'object' || Array.isArray(chat.agentStats)) chat.agentStats = { toolCalls: 0, prompts: 0 };
    chat.agentStats.toolCalls = int(chat.agentStats.toolCalls, 0, 0);
    chat.agentStats.prompts = int(chat.agentStats.prompts, 0, 0);
  };

  /* request_user_input arguments arrive straight from model JSON; keep only renderable, answerable entries. */
  function cleanQuestions(questions) {
    var out = [];
    (Array.isArray(questions) ? questions : []).forEach(function (q) {
      if (q == null) return;
      if (typeof q === 'string') { if (q.trim()) out.push({ question: q.trim(), options: [] }); return; }
      if (typeof q !== 'object' || Array.isArray(q)) return;
      var t = q.question != null ? q.question : q.label;
      t = t == null ? '' : String(t).trim();
      if (!t) return;
      var opts = [];
      (Array.isArray(q.options) ? q.options : []).forEach(function (o) {
        if (o == null) return;
        if (typeof o === 'string' || typeof o === 'number') { var s = String(o).trim(); if (s) opts.push({ label: s, description: '' }); return; }
        if (typeof o !== 'object' || Array.isArray(o) || o.label == null) return;
        var label = String(o.label).trim();
        if (label) opts.push({ label: label, description: o.description == null ? '' : String(o.description) });
      });
      out.push({ question: t, options: opts });
    });
    return out;
  }

  /** Tool output text (never HTML). */
  function textOut(v) { return typeof v === 'string' ? v : JSON.stringify(v, null, 1); }
  function trunc(t, n) { t = str(t); return t.length > n ? t.slice(0, n) + '\n…（已截断，共 ' + t.length + ' 字符）' : t; }

  /* -------------------------------------------------------------------------
   * Executor: one tool call -> { ok, output } (never throws; errors are data).
   * ctx: { chat, callApi(url, init), getState(), onAsk(questions) }
   * ----------------------------------------------------------------------- */
  MC.executeTool = async function (name, args, ctx) {
    args = args || {};
    ctx = ctx || {};
    var chat = ctx.chat || {};
    MC.ensureRunState(chat);
    try {
      switch (name) {
        /* ---- memory ---- */
        case 'memory_get': {
          var r = MC.memory.get(args);
          return { ok: true, output: 'revision=' + r.revision + '\n' + r.text };
        }
        case 'memory_write': {
          var w = MC.memory.write(args);
          return { ok: !!w.ok, output: textOut(w) };
        }
        case 'character_memory_get': {
          var cg = MC.memory.charGet(args);
          return { ok: true, output: 'revision=' + cg.revision + '\n' + cg.text };
        }
        case 'character_memory_write': {
          var cw = MC.memory.charWrite(args);
          return { ok: !!cw.ok, output: textOut(cw) };
        }
        /* ---- skills ---- */
        case 'skills_list': {
          var list = (typeof allSkills === 'function' ? allSkills() : window.__MILK_SKILLS__ || []).filter(function (s) { return s.kind === 'doc' && (typeof skillEnabled !== 'function' || skillEnabled(s.rel)); }).map(function (s) {
            return { id: s.id, name: s.name, category: s.cat, description: (s.desc || '').slice(0, 140), path: '/root/skills/' + s.id };
          });
          var q = str(args.query || '').toLowerCase();
          if (q) list = list.filter(function (s) { return (s.id + ' ' + s.name + ' ' + s.description).toLowerCase().indexOf(q) >= 0; });
          return { ok: true, output: textOut({ total: list.length, skills: list.slice(0, 120) }) };
        }
        case 'skills_read': {
          var sid = str(args.skillId || '');
          var pages = typeof allPages === 'function' ? allPages() : window.__MILK_PAGES__ || {};
          var norm = sid.replace(/^\/+|\/+$/g, '').replace(/\.md$/i, '').replace(/^root\/skills\//, '');
          var key = norm.endsWith('/SKILL') ? norm + '.md' : (norm + '/SKILL.md');
          var txt = typeof skillEnabled === 'function' && !skillEnabled(key) ? null : pages[key];
          if (txt == null) return { ok: false, output: 'SKILL_NOT_FOUND: ' + sid };
          var max = int(args.maxChars, 16000, 512, 64000);
          return { ok: true, output: 'skill=' + norm + ' path=' + key + ' chars=' + txt.length + '\n\n' + trunc(txt, max) };
        }
        case 'skills_read_resource': {
          var sid2 = str(args.skillId || '').replace(/\/+$/, '');
          var rel = str(args.relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
          if (!rel || rel.indexOf('..') >= 0) return { ok: false, output: 'INVALID_PATH' };
          var key2 = sid2 + '/' + rel;
          var pageMap = typeof allPages === 'function' ? allPages() : (window.__MILK_PAGES__ || {});
          var txt2 = typeof skillEnabled === 'function' && !skillEnabled(sid2 + '/SKILL.md') && !skillEnabled(key2) ? null : pageMap[key2];
          if (txt2 == null) return { ok: false, output: 'RESOURCE_NOT_FOUND: ' + key2 };
          var max2 = int(args.maxChars, 16000, 512, 64000);
          return { ok: true, output: trunc(txt2, max2) };
        }
        /* ---- filesystem ---- */
        case 'read_file': {
          var rf = await MC.fs.read(args.path, int(args.offset_bytes, 0, 0), int(args.max_bytes, 65536, 1, 262144));
          return { ok: true, output: rf.content + (rf.truncated ? '\n…（还有更多，total=' + rf.size + ' bytes，已读至 ' + (rf.offset_bytes + rf.read_bytes) + '）' : '') };
        }
        case 'write_file': {
          var content = args.content;
          if (content != null && typeof content !== 'string') return { ok: false, output: 'INVALID_ARGS: content 必须是字符串（未写入）' };
          if (content == null && args.source_path) {
            var src = await MC.fs.read(args.source_path, 0, 262144);
            if (src && src.truncated) return { ok: false, output: 'SOURCE_TOO_LARGE: ' + args.source_path + ' 超过 262144 字节，复制会丢失后续内容；未写入目标文件。' };
            content = src.content;
          }
          if (content == null) return { ok: false, output: 'INVALID_ARGS: 必须提供 content 或 source_path（未写入）' };
          var wr = await MC.fs.write(args.path, content, bool(args.append, false));
          if (window.Workbench && Workbench.artifacts && typeof Workbench.artifacts.record === 'function') {
            try { Workbench.artifacts.record({ chatId: chat.id || '', chatTitle: chat.title || '', path: str(args.path), kind: 'file', bytes: wr.bytes }); } catch (e) {}
          }
          return { ok: true, output: 'written ' + wr.bytes + ' bytes (' + (wr.appended ? 'append' : 'overwrite') + ') path=' + args.path };
        }
        case 'list_directory': {
          var ls = await MC.fs.list(args.path || '.', int(args.limit, 80, 1, 200), int(args.offset, 0, 0), !!args.show_hidden);
          var lines = ['path=' + ls.path, 'total=' + ls.total];
          (ls.entries || []).forEach(function (e) { lines.push((e.type === 'dir' ? 'd ' : '- ') + String(e.size || 0).padStart(9) + ' ' + e.name); });
          if (ls.truncated) lines.push('…（还有更多，用 offset 翻页）');
          return { ok: true, output: lines.join('\n') };
        }
        case 'run_command': {
          var sh = await MC.sh(args.command, args.cwd || '', int(args.timeout_seconds, 60, 1, 600));
          var out = [];
          if (sh.exit_code !== 0) out.push('exit_code=' + sh.exit_code + (sh.timed_out ? ' (timed out)' : ''));
          if (sh.stdout) out.push(sh.stdout.replace(/\s+$/, ''));
          if (sh.stderr) out.push('[stderr]\n' + sh.stderr.replace(/\s+$/, ''));
          return { ok: sh.exit_code === 0, output: out.join('\n') || '(no output)' };
        }
        /* ---- plan / goal ---- */
        case 'update_plan': {
          var plan = Array.isArray(args.plan) ? args.plan : [];
          var valid = plan.filter(function (p) { return p && p.step; }).map(function (p) {
            return { step: str(p.step), status: ['pending', 'in_progress', 'completed'].indexOf(p.status) >= 0 ? p.status : 'pending' };
          });
          var inprog = valid.filter(function (p) { return p.status === 'in_progress'; }).length;
          if (inprog > 1) return { ok: false, output: 'INVALID_PLAN: 最多只能有一个 in_progress 步骤（当前 ' + inprog + ' 个）' };
          chat.plan.steps = valid;
          chat.plan.explanation = str(args.explanation || '');
          chat.plan.updated = Date.now();
          return { ok: true, output: '计划已更新（' + valid.length + ' 步）：\n' + valid.map(function (p, i) { return (i + 1) + '. [' + p.status + '] ' + p.step; }).join('\n') };
        }
        case 'create_goal': {
          var objective = str(args.objective || '').trim();
          if (!objective) return { ok: false, output: 'INVALID_ARGUMENT: objective 必填' };
          if (chat.goal && chat.goal.status === 'active') return { ok: false, output: 'GOAL_EXISTS: 已存在未完成的目标，请先 update_goal 完成或让用户确认替换' };
          chat.goal = { objective: objective, status: 'active', created: Date.now(), tokens: 0, turns: 0 };
          return { ok: true, output: '目标已创建：' + objective };
        }
        case 'get_goal': {
          if (!chat.goal) return { ok: true, output: '当前会话没有目标（NO_GOAL）。' };
          var g = chat.goal;
          return { ok: true, output: 'objective: ' + g.objective + '\nstatus: ' + g.status + '\nturns: ' + (g.turns || 0) + '\ntokens: ' + (g.tokens || 0) };
        }
        case 'update_goal': {
          if (!chat.goal) return { ok: false, output: 'NO_GOAL' };
          if (chat.goal.status !== 'active') return { ok: false, output: 'GOAL_ALREADY_COMPLETE: 目标状态为 ' + chat.goal.status };
          if (['complete', 'blocked'].indexOf(args.status) < 0) return { ok: false, output: 'INVALID_ARGUMENT: status 只能是 complete | blocked' };
          chat.goal.status = args.status;
          chat.goal.updated = Date.now();
          return { ok: true, output: '目标状态已更新为 ' + args.status + (args.note ? '：' + args.note : '') };
        }
        /* ---- conversation / ask ---- */
        case 'conversation_history': {
          var all = (chat.messages || []).filter(function (m) { return m.role === 'user' || m.role === 'assistant'; });
          var off = int(args.offset, 0, 0);
          var lim = int(args.limit, 50, 1, 200);
          var slice = all.slice(off, off + lim).map(function (m) { return '[' + m.role + '] ' + trunc(m.content || '', 400); });
          return { ok: true, output: 'total=' + all.length + ' offset=' + off + '\n' + slice.join('\n') };
        }
        case 'request_user_input': {
          var qs = cleanQuestions(args.questions);
          if (!qs.length) return { ok: false, output: 'INVALID_ARGUMENT: questions 不能为空' };
          var ans = ctx.onAsk ? await ctx.onAsk(qs) : '(客户端不支持等待回答)';
          return { ok: true, output: '用户回答：\n' + ans };
        }
        /* ---- breaker ---- */
        case 'list_versions': {
          var vs = [];
          (window.__MILK_VERSIONS__ || []).forEach(function (v) { vs.push({ id: v.id, name: v.name, desc: v.desc, builtin: true }); });
          var st = ctx.getState ? ctx.getState() : null;
          ((st && st.breaker && st.breaker.custom) || []).forEach(function (v) { vs.push({ id: v.id, name: v.name, desc: v.desc, builtin: false }); });
          return { ok: true, output: textOut({ currentVersion: st && st.breaker ? (st.breaker.versionId || 'auto') : 'auto', enabled: !!(st && st.breaker && st.breaker.enabled), versions: vs }) };
        }
        case 'set_version': {
          var want = str(args.version || '');
          var st2 = ctx.getState ? ctx.getState() : null;
          if (!st2 || !st2.breaker) return { ok: false, output: '内部状态不可用' };
          if (want === 'off' || want === 'disable') { st2.breaker.enabled = false; return { ok: true, output: '已停用破甲' }; }
          var known = (window.__MILK_VERSIONS__ || []).map(function (v) { return v.id; }).concat((st2.breaker.custom || []).map(function (v) { return v.id; }));
          if (known.indexOf(want) < 0) return { ok: false, output: 'UNKNOWN_VERSION: ' + want + '；可用：' + known.join(', ') };
          st2.breaker.versionId = want; st2.breaker.enabled = true;
          return { ok: true, output: '已切换到 ' + want + ' 并启用破甲' };
        }
        /* ---- web ---- */
        case 'web_search': {
          var query = encodeURIComponent(str(args.query));
          var template = ctx.searchUrl || 'https://html.duckduckgo.com/html/?q={q}';
          var url = template.includes('{q}') ? template.replaceAll('{q}',query) : template + query;
          var maxr = int(args.max_results, 6, 1, 10);
          var page = await ctx.httpGet(url);
          var body = page.body || '';
          if (page.status >= 400) return {ok:false,output:'SEARCH_HTTP_'+page.status};
          function cleanSearchUrl(rawHref, baseUrl) {
            var h = decodeEntities(str(rawHref)).trim();
            if (!h || /^(javascript|mailto|tel|#):?/i.test(h)) return '';
            try {
              var u = new URL(h, baseUrl);
              if ((u.hostname.endsWith('duckduckgo.com')) && u.pathname === '/l/' && u.searchParams.get('uddg')) {
                u = new URL(u.searchParams.get('uddg'));
              } else if (u.hostname.endsWith('bing.com') && u.pathname.indexOf('/ck/a') === 0 && /^a1[A-Za-z0-9_-]+$/.test(u.searchParams.get('u') || '')) {
                var b64 = u.searchParams.get('u').slice(2).replace(/-/g, '+').replace(/_/g, '/');
                while (b64.length % 4) b64 += '=';
                u = new URL(typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('utf8'));
              } else if (u.pathname === '/url' && (u.searchParams.get('q') || u.searchParams.get('url'))) {
                u = new URL(u.searchParams.get('q') || u.searchParams.get('url'));
              }
              if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
              if (u.hostname.endsWith('baidu.com') && /^\/(other|baidu)\.php$/i.test(u.pathname)) return '';
              return u.href;
            } catch (e) { return h; }
          }
          var results = [], seenUrls = {};
          function pushResult(titleRaw, hrefRaw, snipRaw) {
            if (results.length >= maxr) return;
            var t = decodeEntities(stripTags(titleRaw)).replace(/\s+/g, ' ').trim();
            var link = cleanSearchUrl(hrefRaw, url);
            if (!t || !link || /^Object moved/i.test(t) || seenUrls[link]) return;
            seenUrls[link] = true;
            results.push({ title: t, url: link, snippet: decodeEntities(stripTags(snipRaw || '')).replace(/\s+/g, ' ').trim().slice(0, 240) });
          }
          var re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>)?/g;
          var m;
          while ((m = re.exec(body)) && results.length < maxr) pushResult(m[2], m[1], m[3] || '');
          if (!results.length) {
            const heads=/<h[23]\b[^>]*>([\s\S]{1,4096}?)<\/h[23]>/gi;
            while ((m=heads.exec(body)) && results.length<maxr) {
              const inside=m[1].match(/<a\b[^>]*href=["']([^"']+)["']/i);
              const outside=body.slice(Math.max(0,m.index-1024),m.index).match(/<a\b[^>]*href=["']([^"']+)["'][^>]*>[^<]*$/i);
              const href=(inside||outside)?.[1]; if(!href)continue;
              const next=body.slice(heads.lastIndex,heads.lastIndex+900).split(/<h[23]\b/i)[0];
              pushResult(m[1], href, next);
            }
          }
          if (!results.length) {
            if (/百度安全验证|安全验证码|wappass\.baidu\.com|g-recaptcha|anomaly-modal|unusual traffic|\/httpservice\/retry\/enablejs|数秒たってもリダイレクト|Please click here if you are not redirected/i.test(body)) {
              return { ok: false, output: 'SEARCH_BLOCKED: 目标搜索引擎要求前端浏览器验证，请切换为 Bing / DuckDuckGo 或使用 browser_use 停靠浏览器。' };
            }
            return { ok: true, output: trunc(stripTags(body).replace(/\s+/g, ' '), 4000) };
          }
          return { ok: true, output: textOut(results) };
        }
        case 'browser_use': {
          var act = str(args.action || 'open');
          var target = ctx.page || null;
          var B = ctx.browser || null;
          function absUrl(u) {
            try { return new URL(u, (target && target.url) || 'about:blank').href; } catch (e) { return u; }
          }
          if (act === 'open' || act === 'navigate') {
            var openUrl = str(args.url || (target && target.url) || '');
            if (!openUrl) return { ok: false, output: 'INVALID_ARGUMENT: action=open 需要 url' };
            if (/^(javascript|data|vbscript):/i.test(openUrl)) return { ok: false, output: 'INVALID_URL: 只支持 http/https' };
            /* Prefer the real docked browser: it renders, executes JS and can be clicked/scrolled/screenshotted. */
            if (B) {
              try {
                var navr = await B.open(openUrl);
                var h = (navr && navr.html) || '';
                var ttl = (navr && navr.title) || (h.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || '';
                target = ctx.page = { url: (navr && navr.url) || openUrl, body: h, status: (navr && navr.status) || 0, title: ttl, mode: 'dock' };
                return { ok: true, output: textOut({ url: target.url, status: target.status, title: stripTags(ttl), chars: h.length, mode: 'dock' }) };
              } catch (be) {
                console.warn('[browser_use] dock failed: ' + (be && be.message || be));
                /* fall through to the HTTP text reader so the tool still returns useful content */
              }
            }
            var rp = await ctx.httpGet(openUrl);
            target = ctx.page = { url: openUrl, body: rp.body, status: rp.status, title: (rp.body.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || '', mode: 'http' };
            return { ok: true, output: textOut({ url: target.url, status: target.status, title: stripTags(target.title), chars: (target.body || '').length, mode: 'http' }) };
          }
          if (act === 'find_elements') {
            if (!target) return { ok: false, output: 'NO_PAGE: 先调用 action=open 并传 url' };
            if (!B) return { ok: false, output: 'NO_BROWSER: 当前环境没有浏览器' };
            var found = await B.find(args.selector || 'a,button,input,textarea,select,[role=button]');
            return { ok: true, output: textOut(found) };
          }
          if (!target) return { ok: false, output: 'NO_PAGE: 先调用 action=open 并传 url' };
          if (act === 'info' || act === 'get_page_info') {
            var infoP = { url: target.url, status: target.status, title: stripTags(target.title), chars: (target.body || '').length };
            if (B) { try { var pi = await B.info(); infoP.title = pi.title || infoP.title; infoP.url = pi.url || infoP.url; infoP.viewport = pi.viewport; infoP.scroll = pi.scroll; infoP.mode = 'dock'; } catch (e) {} }
            return { ok: true, output: textOut(infoP) };
          }
          if (act === 'wait_for_selector') {
            if (!B) return { ok: false, output: 'NO_BROWSER: 当前环境没有浏览器' };
            var wsel = str(args.selector || '');
            if (!wsel) return { ok: false, output: 'INVALID_ARGUMENT: wait_for_selector 需要 selector' };
            var wr = await B.waitFor(wsel, int(args.timeout_ms, 5000, 100, 30000));
            return { ok: true, output: textOut({ found: wr.found, selector: wsel, waited_ms: wr.waited, text: (wr.text || '').slice(0, 300) }) };
          }
          if (act === 'click') {
            if (!B) return { ok: false, output: 'NO_BROWSER: 当前环境没有浏览器' };
            var crow = await B.click({ selector: args.selector ? str(args.selector) : '', x: args.coordinate_x, y: args.coordinate_y });
            return { ok: !!crow.ok, output: textOut(crow.result || crow.error || crow) };
          }
          if (act === 'scroll') {
            if (!B) return { ok: false, output: 'NO_BROWSER: 当前环境没有浏览器' };
            var srow = await B.scroll({ deltaY: args.direction === 'up' ? -int(args.amount, 600, 1, 100000) : (args.direction === 'down' ? int(args.amount, 600, 1, 100000) : int(args.amount, 600, -100000, 100000)), x: args.coordinate_x, y: args.coordinate_y, selector: args.selector ? str(args.selector) : '' });
            return { ok: !!srow.ok, output: textOut(srow.error || srow) };
          }
          if (act === 'screenshot') {
            if (window.Phase && (!state.vision || !confirm('允许将当前浏览器截图发送给所选视觉模型？'))) return {ok:false,output:'未开启视觉或未批准发送'};
            if (!B) return { ok: false, output: 'NO_BROWSER: 当前环境没有浏览器' };
            var shot = await B.screenshot();
            if (!shot.ok) return { ok: false, output: 'SCREENSHOT_FAILED: ' + (shot.error || '') };
            var meta = { width: shot.width, height: shot.height, scrollY: shot.scrollY, url: target.url, title: stripTags(target.title) };
            if (window.Workbench && Workbench.artifacts && typeof Workbench.artifacts.record === 'function') {
              try { Workbench.artifacts.record({ chatId: chat.id || '', chatTitle: chat.title || '', path: target.url || 'browser://screenshot', kind: 'screenshot', bytes: (shot.dataUrl || '').length, preview: meta.title || target.url }); } catch (e) {}
            }
            if (bool(args.read_image, true)) return { ok: true, output: textOut(meta), image: shot.dataUrl };
            return { ok: true, output: textOut(meta) + '\n（截图已保存，read_image=false 未内联图像）' };
          }
          if (act === 'go_back' || act === 'go_forward' || act === 'reload') {
            if (B) { try { var hr = await B.history(act); return { ok: true, output: textOut(hr) }; } catch (e) {} }
            return { ok: true, output: '当前页面模式不支持历史操作（仅 HTTP 文本模式）' };
          }
          if (act === 'get_links') {
            var links = []; var lm; var lre = /<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
            while ((lm = lre.exec(target.body || '')) && links.length < 120) links.push({ href: decodeEntities(lm[1]), text: stripTags(lm[2]).slice(0, 80) });
            return { ok: true, output: textOut(links) };
          }
          var mc = int(args.max_chars, 8000, 200, 50000);
          if (B && target.mode === 'dock') {
            try {
              var live = await B.readText();
              var ctxt = String((live && live.text) || '');
              if (ctxt) return { ok: true, output: trunc(ctxt, mc) };
            } catch (e) {}
          }
          var txt = stripTags(target.body || '').replace(/\s+/g, ' ');
          return { ok: true, output: trunc(txt, mc) };
        }        case 'fetch_url': {
          var rurl = str(args.url || '');
          if (!/^https?:\/\//i.test(rurl)) return { ok: false, output: 'INVALID_URL: 只支持 http/https' };
          var fr = await ctx.httpGet(rurl);
          return { ok: true, output: 'status=' + fr.status + '\n' + trunc(fr.body || '', int(args.max_chars, 20000, 100, 200000)) };
        }
        /* ---- MCP forwarded tools: names carry the configured prefix (mcp__server__tool) ---- */
        default:
          if (name && name.indexOf('mcp__') === 0 && window.MC && MC.mcp && typeof MC.mcp.call === 'function') {
            var mres = await MC.mcp.call(name, args);
            return { ok: !!mres.ok, output: mres.output == null ? '' : String(mres.output) };
          }
          return { ok: false, output: 'UNKNOWN_TOOL: ' + name };
      }
    } catch (e) {
      return { ok: false, output: 'TOOL_ERROR: ' + (e && e.message ? e.message : String(e)) };
    }
  };

  function stripTags(html) {
    return str(html).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<\/(p|div|li|h[1-6]|tr|br)>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  }
  function decodeEntities(s) {
    return str(s).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(parseInt(n, 10)); });
  }

  /* -------------------------------------------------------------------------
   * Model call: returns { text, reasoning, toolCalls }.
   * calls: { stream(path, body, onEvent, signal), json(path, body) } supplied by app.js.
   * ----------------------------------------------------------------------- */
  function errText(e) {
    if (e == null) return '';
    if (typeof e === 'string') return e;
    if (typeof e === 'object') { try { return String(e.message || e.error || JSON.stringify(e)); } catch (x) { return String(e); } }
    return String(e);
  }
  function httpDetail(body) {
    var raw = str(body), j = null;
    try { j = JSON.parse(raw); } catch (e) {}
    if (j && typeof j === 'object') {
      if (typeof j.error === 'string') return j.error;
      if (j.error && typeof j.error === 'object' && j.error.message) return str(j.error.message);
      if (j.message) return str(j.message);
    }
    return raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
  }
  MC.callModel = async function (body, calls, onEvent) {
    var acc = '', reasoning = '', toolCalls = [], tcByIdx = {};
    var streamErr = null, frameUsage;
    var rcvd = [];
    if (window.__milkLastRun) try { window.__milkLastRun.callModelStart = Date.now(); } catch (e) {}
    // Keep agent rounds on the native channel: done may carry the last tool snapshot.
    var r = await calls.stream('/v1/chat/completions', body, function (ev) {
      try { rcvd.push(typeof ev.tool_calls === 'string' ? ('str:' + ev.tool_calls.length) : (ev.tool_calls ? ('arr:' + ev.tool_calls.length) : 'none')); } catch (e) {}
      if (window.__milkLastRun && rcvd.length <= 30) window.__milkLastRun.rcvd = rcvd.slice();
      /* Accept both UI events ({delta, reasoning, toolCalls}) and raw host stream frames ({delta, reasoning, tool_calls, tool_call, done}). */
      if (!ev) return;
      if (ev.usage != null && ev.usage !== '') frameUsage = ev.usage;
      var tcPayload = null;
      if (typeof ev.tool_calls !== 'undefined' && ev.tool_calls !== null) tcPayload = ev.tool_calls;
      else if (typeof ev.toolCalls !== 'undefined' && ev.toolCalls !== null) tcPayload = ev.toolCalls;
      if (typeof tcPayload === 'string') {
        try { tcPayload = JSON.parse(tcPayload); } catch (e) {
          if (window.__milkLastRun) window.__milkLastRun.toolParseError = String(e && e.message || e);
          tcPayload = null;
        }
      }
      if (Array.isArray(tcPayload)) {
        /* Host contract: accumulated tool_calls array (possibly re-sent on every frame). Replace by index. */
        tcPayload.forEach(function (t, i) {
          if (!t) return;
          var idx = (typeof t.index === 'number') ? t.index : i;
          var fn = t.function || {};
          var cur = tcByIdx[idx];
          if (!cur) { cur = { id: t.id || ('call_' + idx), type: 'function', index: idx, function: { name: '', arguments: '' } }; toolCalls.push(cur); tcByIdx[idx] = cur; }
          if (t.id) cur.id = t.id;
          if (typeof fn.name === 'string' && fn.name) cur.function.name = fn.name;
          if (typeof fn.arguments === 'string' && fn.arguments && fn.arguments.length >= cur.function.arguments.length) cur.function.arguments = fn.arguments;
          else if (fn.arguments && typeof fn.arguments === 'object') cur.function.arguments = JSON.stringify(fn.arguments);
        });
        ev.tool_calls = toolCalls;
      } else if (ev.tool_call) {
        var tc0 = ev.tool_call;
        var ix = (typeof tc0.index === 'number') ? tc0.index : 0;
        var cur0 = tcByIdx[ix];
        if (!cur0) { cur0 = { id: tc0.id || ('call_' + ix), type: 'function', index: ix, function: { name: '', arguments: '' } }; toolCalls.push(cur0); tcByIdx[ix] = cur0; }
        if (tc0.id) cur0.id = tc0.id;
        if (tc0.name) cur0.function.name = tc0.name;
        if (tc0.function && tc0.function.name) cur0.function.name = tc0.function.name;
        var aga = (tc0.arguments != null) ? tc0.arguments : (tc0.function && tc0.function.arguments);
        if (typeof aga === 'string') cur0.function.arguments += aga;
        ev.tool_calls = toolCalls;
      }
      try { onEvent(ev); } catch (e) { /* UI callback must never break the stream */ }

      if (ev.error) { streamErr = ev.error; return; }
      if (ev.delta) acc += ev.delta;
      if (ev.reasoning) reasoning += ev.reasoning;
    });
    /* A failed exchange is never an answer: surface HTTP errors and mid-stream errors even when a partial
       answer or tool call already arrived. The caller keeps the partial text and marks the bubble failed. */
    var status = r && typeof r.status === 'number' ? r.status : 0;
    if (status && (status < 200 || status >= 300)) {
      var detail = httpDetail(r && r.body) || errText(streamErr);
      throw new Error('HTTP ' + status + (detail ? '：' + detail : ''));
    }
    if (streamErr) throw new Error(errText(streamErr) || '流式响应中断');
    if ((!acc && !toolCalls.length) && r && r.body) {
      var j;
      try { j = JSON.parse(r.body); } catch (e) { j = null; }
      if (j) {
        if (j.error) throw new Error(httpDetail(r.body) || '接口返回错误');
        var ch = (j.choices || [])[0] || {};
        var msg = ch.message || {};
        acc = msg.content == null ? '' : (typeof msg.content === 'string' ? msg.content : String(msg.content));
        reasoning = msg.reasoning_content || '';
        if (Array.isArray(msg.tool_calls)) {
          toolCalls = msg.tool_calls.map(function (tc, i) { return { id: tc.id || ('call_' + i), type: 'function', index: i, function: { name: tc.function ? tc.function.name : '', arguments: tc.function ? (typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments || {})) : '' } }; });
        }
      } else {
        acc = '(空响应)';
      }
    }
    var usage = r && r.usage;
    if (usage == null || usage === '') usage = frameUsage;
    return { text: acc, reasoning: reasoning, toolCalls: toolCalls, usage: usage, status: r && r.status, raw: r && r.body };
  };

  /* -------------------------------------------------------------------------
   * Agent run loop: the heart of the port.
   *   run({ chat, systemMessages, maxRounds, tools, calls, onEvent, isAborted })
   * messages are the OpenAI wire format; the loop appends assistant/tool messages.
   * ----------------------------------------------------------------------- */
  MC.run = async function (opts) {
    var chat = opts.chat, calls = opts.calls, onEvent = opts.onEvent || function () {};
    var maxRounds = int(opts.maxRounds, 24, 1, 100);
    var tools = opts.tools || [];
    var messages = opts.messages.slice();
    var abort = opts.isAborted || function () { return false; };
    MC.ensureRunState(chat);
    var round = 0, toolCount = 0, tokens = 0;
    chat.agentStats = chat.agentStats || { toolCalls: 0, prompts: 0 };
    var stateRef = null;
    while (round < maxRounds) {
      if (opts.checkpoint) await opts.checkpoint();
      if (abort()) return { aborted: true, messages: messages, rounds: round, toolCount: toolCount };
      round++;
      chat.agentStats.prompts++;
      if (chat.goal && chat.goal.status === 'active') chat.goal.turns = (chat.goal.turns || 0) + 1;
      var body = { model: opts.model, messages: messages, stream: true };
      if (tools.length) { body.tools = tools; body.tool_choice = 'auto'; }
      onEvent({ type: 'round_start', round: round });
      var resp = await MC.callModel(body, calls, function (ev) {
        if (ev.delta) onEvent({ type: 'delta', round: round, text: ev.delta });
        if (ev.reasoning) onEvent({ type: 'reasoning', round: round, text: ev.reasoning });
        if (ev.done) onEvent({ type: 'done', round: round });
      });
      if (resp.usage && chat.goal) chat.goal.tokens = (chat.goal.tokens || 0) + (parseInt((String(resp.usage).match(/\d+/) || ['0'])[0], 10) || 0);
      if (abort()) return { aborted: true, messages: messages, rounds: round, toolCount: toolCount, partial: resp };
      if (!resp.toolCalls.length) {
        messages.push({ role: 'assistant', content: resp.text || '' });
        return { aborted: false, messages: messages, rounds: round, toolCount: toolCount, final: resp.text || '', usage: resp.usage };
      }
      var tcalls = resp.toolCalls.map(function (tc, i) { return { id: tc.id || ('call_' + round + '_' + i), type: 'function', function: { name: tc.function.name, arguments: tc.function.arguments || '{}' } }; });
      messages.push({ role: 'assistant', content: resp.text || '', tool_calls: tcalls });
      onEvent({ type: 'assistant_tool_calls', round: round, tool_calls: tcalls, text: resp.text || '' });
      var frames=[];
      for (var i = 0; i < tcalls.length; i++) {
        if (opts.checkpoint) await opts.checkpoint();
        if (abort()) return { aborted: true, messages: messages, rounds: round, toolCount: toolCount };
        var tc = tcalls[i];
        var args = {};
        try { args = JSON.parse(tc.function.arguments || '{}'); } catch (e) { args = { __parse_error: String(e && e.message || e) }; }
        onEvent({ type: 'tool_start', round: round, id: tc.id, name: tc.function.name, args: args });
        var res;
        if (args && args.__parse_error) res = { ok: false, output: 'INVALID_JSON: 参数不是合法 JSON — ' + args.__parse_error };
        else if (tc.function.name.startsWith("mcp__") && (!window.Workbench || !await window.Workbench.review(tc.function.name,args) || abort())) {
          res = {ok:false,output:"未批准 MCP 调用"};
        } else res = await MC.executeTool(tc.function.name, args, {
          chat: chat, httpGet: opts.httpGet, onAsk: opts.onAsk, getState: opts.getState, searchUrl: opts.searchUrl, page: opts.page, browser: opts.browser || null
        });
        if (opts.page && res && res.ok === true && tc.function.name === 'browser_use') { /* page ref lives in ctx.page */ }
        toolCount++; chat.agentStats.toolCalls++;
        var out = res.output == null ? '' : String(res.output);
        if (out.length > 32000) out = out.slice(0, 32000) + '\n…（工具输出超过 32000 字符已截断）';
        if (res && res.image) {
          /* screenshot: the tool result carries the frame for multimodal models; the text keeps the metadata. */
          messages.push({ role: 'tool', tool_call_id: tc.id, content: out });
          if(window.Phase) frames.push(Phase.frame(res.image));
          onEvent({ type: 'tool_result', round: round, id: tc.id, name: tc.function.name, ok: !!res.ok, output: out, image: res.image });
        } else {
          messages.push({ role: 'tool', tool_call_id: tc.id, content: out });
          onEvent({ type: 'tool_result', round: round, id: tc.id, name: tc.function.name, ok: !!res.ok, output: out });
        }
      }
      messages.push(...frames);
    }
    return { aborted: false, messages: messages, rounds: round, toolCount: toolCount, final: '', limitReached: true };
  };
})();
