// Pause only between operations: never replay a tool that already ran.
var Workbench = window.Workbench = (() => {
  const pane = document.getElementById("workbench");
  const toggle = document.getElementById("toggleBench");
  const pause = document.getElementById("pauseRun");
  let active, requested = false, wake;
  const byId = id => document.getElementById(id);
  const fallbackHistory = [];
  let pending;

  function liveState() { return typeof state === "object" && state ? state : null; }
  function redactAudit(text) {
    let s = String(text == null ? "" : text).replace(/[\r\n\t]+/g, " ").trim().slice(0, 140);
    const st = liveState();
    if (st) {
      const secrets = [st.key, ...(Array.isArray(st.providers) ? st.providers.map(p => p && p.key) : []), ...(Array.isArray(st.mcp?.servers) ? st.mcp.servers.map(x => x && x.token) : [])]
        .filter(v => typeof v === "string" && v.length >= 8);
      for (const sec of secrets) s = s.replaceAll(sec, "[REDACTED]");
    }
    return s
      .replace(/sk-[A-Za-z0-9_-]{8,}/g, "[REDACTED]")
      .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
      .replace(/([?&](?:api[_-]?key|access[_-]?token|auth[_-]?token|token|key|secret|password)=)[^&#\s]+/gi, "$1[REDACTED]");
  }
  function auditList() {
    const st = liveState();
    if (!st) return fallbackHistory;
    if (!Array.isArray(st.auditHistory)) st.auditHistory = [];
    return st.auditHistory;
  }
  function drawAudit() {
    const list = auditList();
    const el = byId("auditLog");
    if (el) el.textContent = list.length ? list.slice(0, 50).join("\n") : "暂无记录";
  }
  function record(kind, decision) {
    const line = redactAudit(new Date().toLocaleTimeString() + " · " + kind + " · " + decision);
    const list = auditList();
    list.unshift(line);
    list.length = Math.min(200, list.length);
    if (liveState() && typeof saveState === "function") try { saveState(); } catch {}
    drawAudit();
  }
  if (byId("clearAudit")) byId("clearAudit").onclick = () => {
    const list = auditList();
    list.length = 0;
    if (liveState() && typeof saveState === "function") try { saveState(); } catch {}
    drawAudit();
  };
  window.chrome?.webview?.addEventListener("message", ({data}) => {
    let m = data; if (typeof m === "string") { try { m = JSON.parse(m); } catch { return; } }
    if (m?.type === "approvalDecision") record(m.operation, m.allowed ? "已允许" : "已拒绝");
  });
  function decide(yes) {
    if (!pending) return;
    const {name,resolve} = pending; pending = null;
    byId("approvalPrompt").hidden = true; byId("reviewArgs").textContent = "";
    record(name, yes ? "已允许" : "已拒绝"); resolve(yes);
  }
  byId("denyOnce").onclick = () => decide(false);
  byId("allowOnce").onclick = () => decide(true);
  function review(name, args) {
    if (pending) return false;
    const text = JSON.stringify(args,null,2);
    if (!text || text.length > 16000) { record(name,"参数过长，已拒绝"); return false; }
    showTab("chat"); if (pane.hidden) toggle.click();
    byId("approvalCenter").open = true; byId("approvalPrompt").hidden = false;
    byId("reviewArgs").textContent = name + "\n" + text;
    byId("denyOnce").focus();
    return new Promise(resolve => { pending = {name,resolve}; });
  }
  function draw() {
    drawAudit();
    if (Workbench.artifacts) Workbench.artifacts.draw();
    const chat = active?.chat || currentChat();
    const tasks = chat?.tasks || [];
    pause.hidden = !active;
    pause.textContent = requested ? "继续执行" : "暂停任务";
    const list = document.getElementById("runList");
    list.replaceChildren();
    if (!tasks.length) list.textContent = "启用智能体并发送消息后，这里会显示任务进度。";
    for (const task of tasks) {
      const row = document.createElement("details");
      const summary = document.createElement("summary");
      const live = task === active?.task;
      const status = live ? task.status : task.finished ? task.status : "已中断";
      summary.textContent = status + " · " + task.title;
      row.open = live || task === tasks[0];
      row.append(summary);
      const info = document.createElement("small");
      info.textContent = new Date(task.start).toLocaleString() + " · 第 " + task.round + " 轮";
      row.append(info);
      if (!live && !task.finished && task === tasks[0] && task.anchor && chat.messages.at(-1)?.checkpointId === task.anchor) {
        const button = document.createElement("button"); button.textContent = "从断点继续";
        button.onclick = () => {
          if (sending || currentChat() !== chat || chat.tasks[0] !== task || task.finished) return;
          if (!state.agent.enabled) return setStatus("请先启用智能体");
          if (!task.workspace || task.workspace !== agentHostInfo().workspace) return setStatus("请切换回原工作区：" + (task.workspace || "未知"));
          if (confirm("从已保存的工具结果继续。未返回的操作可能已经生效，请先核对实际状态。不会自动重放旧工具调用。")) send(task);
        }; row.append(button);
      }
      for (const tool of task.tools) {
        const line = document.createElement("div");
        line.textContent = tool.name + " · " + (tool.status || (live ? "执行中" : "未返回"));
        if (tool.start) {
          const meta = document.createElement("small");
          meta.textContent = "第 " + tool.round + " 轮 · " + tool.fields + " 个参数" + (tool.end ? " · " + (tool.end-tool.start) + " ms（含审批） · " + tool.chars + " 字符" : "");
          line.append(meta);
        }
        row.append(line);
      }
      list.append(row);
    }
  }
  function resume() {
    requested = false;
    if (active) active.task.status = "运行中";
    const release = wake; wake = null; release?.(); draw();
  }
  pause.onclick = () => {
    if (!active) return;
    if (requested) return resume();
    requested = true; active.task.status = "等待当前步骤结束"; draw();
  };
  toggle.onclick = () => {
    pane.hidden = !pane.hidden; toggle.setAttribute("aria-expanded", String(!pane.hidden)); draw();
  };
  pane.hidden = window.innerWidth < 1100;
  toggle.setAttribute("aria-expanded", String(!pane.hidden));
  return { draw, drawAudit, resume, review, cancelReview: () => decide(false),
    begin(chat, previous) {
      if (previous) {
        previous.status = "运行中"; active = {chat,task:previous,base:previous.round}; draw(); return;
      }
      const title = [...chat.messages].reverse().find(m => m.role === "user")?.content;
      const task = {title: String(title || "图片任务").slice(0,48), start: Date.now(), status:"运行中", round:0, tools:[]};
      task.anchor = String(task.start); task.workspace = window.__milkHost?.workspace || "";
      if (chat.messages.at(-1)?.role === "assistant") chat.messages.at(-1).checkpointId = task.anchor;
      chat.tasks = [task, ...(chat.tasks || []).slice(0,29)];
      active = {chat, task}; draw();
    },
    checkpoint() {
      if (!requested || !active) return;
      active.task.status = "已暂停"; draw();
      return new Promise(resolve => { wake = resolve; });
    },
    event(ev) {
      if (!active) return;
      const task = active.task;
      if (ev.type === "round_start") task.round = (active.base || 0) + ev.round;
      else if (ev.type === "tool_start") task.tools.push({name:ev.name,round:task.round,start:Date.now(),fields:Object.keys(ev.args || {}).length});
      else if (ev.type === "tool_result") Object.assign(task.tools.at(-1),{status:ev.ok ? "成功" : "失败",end:Date.now(),chars:String(ev.output || "").length});
      else return;
      draw();
    },
    end(status) {
      decide(false);
      if (!active) return;
      delete active.chat.messages.at(-1)?.checkpointId;
      Object.assign(active.task, {status, finished:Date.now()}); active = null; resume();
    }
  };
})();

// Directory entries, previews, and artifact index are data, never HTML.
(() => {
  const el = id => document.getElementById(id);
  const status = el("fileStatus"), preview = el("filePreview"), entries = el("fileEntries");
  let parts = [], offset = 0, epoch = 0;
  function clear() {
    preview.replaceChildren(); preview.hidden = el("closePreview").hidden = true;
    status.textContent = ""; return ++epoch;
  }
  const dialog = el("fileDialog"), field = el("fileValue");
  function edit(action,path,original="") {
    if (Workbench.switching || dialog.open) return;
    const saving = action === "save", removing = action === "remove";
    el("fileTitle").textContent = ({save:"编辑文本",remove:"永久删除（仅文件或空目录）",rename:"重命名",create:"新建文件",mkdir:"新建文件夹"})[action]+" · "+path;
    field.hidden = removing; field.rows = saving ? 14 : 1;
    field.value = saving ? original.replace(/^\uFEFF/,"") : action === "rename" ? path.split("/").pop() : "";
    el("fileError").textContent = ""; dialog.showModal();
    const ok = el("fileAccept");
    ok.onclick = async () => {
      ok.disabled = true;
      try {
        const name = field.value;
        if (!saving && !removing && (!name.trim() || /[\x00-\x1f<>:"/\\|?*]|[. ]$/.test(name))) throw Error("请输入有效的单个名称");
        const payload = {path};
        if (saving) {
          payload.original = original;
          payload.content = (original.startsWith("\uFEFF") ? "\uFEFF" : "") + (original.includes("\r\n") ? name.replace(/\n/g,"\r\n") : name);
        } else if (action === "rename") payload.newName = name;
        else if (!removing) payload.path = [...parts,name].join("/");
        await MC.host("fs."+action,payload); dialog.close();
        if ((action === "create" || action === "save") && Workbench.artifacts) {
          const ch = typeof currentChat === "function" ? currentChat() : null;
          Workbench.artifacts.record({ chatId: ch?.id || "", chatTitle: ch?.title || "", path: payload.path, kind: "file", bytes: payload.content ? new Blob([payload.content]).size : 0 });
        } else if (action === "rename" && Workbench.artifacts) {
          const dirParts = payload.path.split("/"); dirParts.pop();
          Workbench.artifacts.rename(payload.path, [...dirParts, payload.newName].join("/"));
        } else if (action === "remove" && Workbench.artifacts) {
          Workbench.artifacts.markMissing(payload.path);
        }
        await load(parts);
      } catch(err) { el("fileError").textContent = err.message; }
      finally { ok.disabled = false; }
    };
  }
  el("fileCancel").onclick = () => dialog.close();
  el("newFile").onclick = () => edit("create",parts.join("/")||".");
  el("newFolder").onclick = () => edit("mkdir",parts.join("/")||".");
  async function show(file, size) {
    const token = clear(); status.textContent = "读取中…";
    try {
      if (/[.](png|jpe?g|gif|webp)$/i.test(file)) {
        if (size > 4194304) throw Error("图片预览上限 4 MiB");
        const r = await MC.host("fs.readImage", {path:file});
        if (token !== epoch) return;
        if (!["image/png","image/jpeg","image/gif","image/webp"].includes(r.mime) || r.size > 4194304) throw Error("无法预览图片");
        const img = document.createElement("img"); img.alt = file;
        img.src = "data:" + r.mime + ";base64," + r.data; preview.append(img);
        status.textContent = file;
      } else {
        const r = await MC.fs.read(file,0,65536);
        if (token !== epoch) return;
        if (r.content.includes("\0")) throw Error("不支持二进制预览");
        if (!r.truncated && !r.content.includes("\ufffd")) {
          const button = document.createElement("button"); button.textContent = "编辑";
          button.onclick = () => edit("save",file,r.content); preview.append(button,document.createElement("br"));
        }
        preview.append(document.createTextNode(r.content)); status.textContent = file + (r.truncated ? " · 仅前 64 KiB" : "");
      }
      preview.hidden = el("closePreview").hidden = false;
    } catch (err) { if (token === epoch) status.textContent = err.message || String(err); }
  }
  async function load(next, start=0) {
    const token = clear(); status.textContent = "加载中…";
    try {
      const r = await MC.fs.list(next.join("/") || ".",40,start,true);
      if (token !== epoch) return;
      parts = next; offset = start; entries.replaceChildren();
      el("filePath").textContent = "工作区 / " + parts.join(" / ");
      el("fileUp").disabled = !parts.length; el("filePrev").hidden = !offset; el("fileNext").hidden = !r.truncated;
      status.textContent = r.total + " 项 · 第 " + (1 + offset / 40) + " 页";
      for (const item of r.entries) {
        const dir = item.type === "dir", button = document.createElement("button");
        button.className = "ghost small"; button.textContent = (dir ? "▸ " : "") + item.name + (dir ? "" : " · " + item.size + " B");
        const path = [...next,item.name];
        button.onclick = () => dir ? load(path) : show(path.join("/"),item.size); entries.append(button);
        const actions = document.createElement("div"); actions.className = "fileActions";
        for (const [action,label] of [["rename","重命名"],["remove","删除"]]) {
          const a = document.createElement("button"); a.textContent = label; a.className = "ghost small";
          a.onclick = () => edit(action,path.join("/")); actions.append(a);
        } entries.append(actions);
      }
    } catch (err) { if (token === epoch) status.textContent = err.message || String(err); }
  }
  el("fileRefresh").onclick = () => load(parts); el("fileUp").onclick = () => load(parts.slice(0,-1));
  el("filePrev").onclick = () => load(parts, Math.max(0,offset-40)); el("fileNext").onclick = () => load(parts,offset+40);
  async function changeWorkspace(reset) {
    if (sending || Workbench.switching || Workbench.termBusy()) { status.textContent = "请先结束当前任务"; return; }
    Workbench.switching = true;
    try {
      const r = await MC.host(reset ? "workspace.reset" : "workspace.pick", {});
      Workbench.resetTerms(); clear(); parts = []; offset = 0; entries.replaceChildren();
      el("filePrev").hidden = el("fileNext").hidden = true; el("fileUp").disabled = true;
      window.__milkHost = {...agentHostInfo(),workspace:r.workspace};
      el("filePath").textContent = ""; el("workspaceRoot").textContent = r.workspace;
      status.textContent = "已切换，点击加载目录查看文件"; renderAgentPanel();
      if (Workbench.artifacts) Workbench.artifacts.reconcile();
    } catch (err) { status.textContent = err.message || String(err); }
    finally { Workbench.switching = false; }
  }
  el("pickWorkspace").onclick = () => changeWorkspace(false);
  el("resetWorkspace").onclick = () => changeWorkspace(true);
  el("closePreview").onclick = clear;

  // Artifact Store & Viewer (aligned with APK data/artifact/ArtifactStore)
  const fallbackArtifacts = [];
  let flashLock = false;
  function artifactStore() {
    if (typeof state === "object" && state) {
      if (!Array.isArray(state.artifacts)) state.artifacts = [];
      return state.artifacts;
    }
    return fallbackArtifacts;
  }
  function currentWs() { return (typeof agentHostInfo === "function" ? agentHostInfo().workspace : window.__milkHost?.workspace) || ""; }
  function cleanArtifactPath(p, kind) {
    let s = String(p || "").trim();
    if (!s) return "";
    if (kind === "screenshot" && /^https?:\/\//i.test(s)) {
      try { const u = new URL(s); s = u.origin + u.pathname; } catch {}
    } else s = s.replace(/\\/g, "/").replace(/^\.\/+/, "");
    return s.slice(0, 260);
  }
  function drawArtifacts() {
    const box = el("artifactList"), stEl = el("artifactStatus");
    if (!box) return;
    const ws = currentWs();
    const all = artifactStore();
    const visible = ws ? all.filter(a => !a.workspace || a.workspace === ws) : all;
    box.replaceChildren();
    if (stEl && !flashLock) stEl.textContent = visible.length ? `当前工作区 ${visible.length} 项产物` : "暂无已记录产物";
    for (const item of visible.slice(0, 60)) {
      const row = document.createElement("div");
      row.className = "artifact-row" + (item.missing ? " missing" : "");
      const title = document.createElement("div");
      title.textContent = (item.missing ? "[已移除] " : "") + (item.kind === "screenshot" ? "📷 " : "📄 ") + item.path;
      const meta = document.createElement("small");
      meta.textContent = `${item.bytes || 0} B · ${item.chatTitle || "工作区"}${item.updatedAt ? " · " + new Date(item.updatedAt).toLocaleTimeString() : ""}`;
      const acts = document.createElement("div");
      acts.className = "fileActions";
      if (item.kind === "file" && !item.missing) {
        const btnOpen = document.createElement("button");
        btnOpen.className = "ghost small"; btnOpen.textContent = "预览";
        btnOpen.onclick = () => { el("filesPanel").open = true; show(item.path, item.bytes || 0); };
        acts.append(btnOpen);
      }
      if (item.chatId && typeof state === "object" && Array.isArray(state.chats) && typeof selectChat === "function") {
        const ci = state.chats.findIndex(c => c && c.id === item.chatId);
        if (ci >= 0) {
          const btnChat = document.createElement("button");
          btnChat.className = "ghost small"; btnChat.textContent = "定位会话";
          btnChat.onclick = () => selectChat(ci);
          acts.append(btnChat);
        }
      }
      const btnDel = document.createElement("button");
      btnDel.className = "ghost small"; btnDel.textContent = "移除索引";
      btnDel.onclick = () => {
        const list = artifactStore();
        const ix = list.indexOf(item);
        if (ix >= 0) { list.splice(ix, 1); if (typeof saveState === "function") try { saveState(); } catch {} drawArtifacts(); }
      };
      acts.append(btnDel);
      row.append(title, meta, acts);
      box.append(row);
    }
  }
  function recordArtifact(entry) {
    if (!entry) return;
    const kind = ["file", "screenshot", "snippet"].includes(entry.kind) ? entry.kind : "file";
    const path = cleanArtifactPath(entry.path, kind);
    if (!path) return;
    const ws = entry.workspace != null ? String(entry.workspace) : currentWs();
    const list = artifactStore();
    const idx = list.findIndex(a => a && a.path === path && a.kind === kind && (a.workspace || "") === ws);
    const next = {
      id: (idx >= 0 && list[idx].id) || ("art-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6)),
      chatId: String(entry.chatId || (idx >= 0 ? list[idx].chatId : "") || ""),
      chatTitle: String(entry.chatTitle || (idx >= 0 ? list[idx].chatTitle : "") || "").slice(0, 48),
      workspace: ws,
      path,
      kind,
      bytes: Math.max(0, parseInt(entry.bytes, 10) || 0),
      missing: false,
      updatedAt: Date.now()
    };
    if (idx >= 0) list.splice(idx, 1);
    list.unshift(next);
    if (list.length > 120) list.length = 120;
    if (typeof saveState === "function") try { saveState(); } catch {}
    drawArtifacts();
  }
  function renameArtifact(oldPath, newPath) {
    const o = cleanArtifactPath(oldPath, "file"), n = cleanArtifactPath(newPath, "file");
    if (!o || !n) return;
    const ws = currentWs();
    for (const a of artifactStore()) {
      if (a.kind === "file" && (!a.workspace || a.workspace === ws)) {
        if (a.path === o) { a.path = n; a.missing = false; a.updatedAt = Date.now(); }
        else if (a.path.startsWith(o + "/")) { a.path = n + a.path.slice(o.length); a.missing = false; a.updatedAt = Date.now(); }
      }
    }
    if (typeof saveState === "function") try { saveState(); } catch {}
    drawArtifacts();
  }
  function markMissing(relPath) {
    const p = cleanArtifactPath(relPath, "file");
    const ws = currentWs();
    for (const a of artifactStore()) {
      if (a.kind === "file" && a.path === p && (!a.workspace || a.workspace === ws)) a.missing = true;
    }
    if (typeof saveState === "function") try { saveState(); } catch {}
    drawArtifacts();
  }
  async function reconcileArtifacts() {
    const stEl = el("artifactStatus");
    const ws = currentWs();
    const files = artifactStore().filter(a => a.kind === "file" && (!ws || !a.workspace || a.workspace === ws));
    if (!files.length) { drawArtifacts(); return { checked: 0, missing: 0 }; }
    if (!window.MC || typeof MC.host !== "function" || (MC.hasBridge && !MC.hasBridge())) { drawArtifacts(); return { checked: 0, missing: 0 }; }
    try {
      const paths = [...new Set(files.map(f => f.path))].slice(0, 120);
      const r = await MC.host("fs.stat", { paths });
      const map = new Map((r.items || []).map(x => [x.path, x]));
      let miss = 0;
      for (const f of files) {
        const hit = map.get(f.path);
        if (hit) {
          f.missing = !hit.exists;
          if (hit.exists && typeof hit.size === "number") f.bytes = hit.size;
          if (f.missing) miss++;
        }
      }
      if (typeof saveState === "function") try { saveState(); } catch {}
      if (stEl) {
        flashLock = true;
        stEl.textContent = `已核对 ${files.length} 个文件产物 · 缺失 ${miss} 项`;
        setTimeout(() => { flashLock = false; }, 3000);
      }
      drawArtifacts();
      return { checked: files.length, missing: miss };
    } catch (err) {
      if (stEl) stEl.textContent = "核对失败：" + (err.message || String(err));
      return { checked: 0, missing: 0 };
    }
  }
  if (el("artifactRefresh")) el("artifactRefresh").onclick = () => reconcileArtifacts();
  if (el("artifactClear")) el("artifactClear").onclick = () => {
    artifactStore().length = 0;
    if (typeof saveState === "function") try { saveState(); } catch {}
    drawArtifacts();
  };
  Workbench.artifacts = { record: recordArtifact, rename: renameArtifact, reconcile: reconcileArtifacts, markMissing, draw: drawArtifacts };
})();

(() => {
  const el = id => document.getElementById(id);
  const tabs = el("termTabs"), input = el("termInput"), dir = el("termDir"), log = el("termLog");
  const sessions = new Map();
  let seq = 0, current;
  function render() {
    for (const t of sessions.values()) t.option.textContent = "终端 " + t.id + (t.live || t.busy ? " · 运行中" : "");
    log.textContent = current.output; log.scrollTop = log.scrollHeight;
    input.disabled = el("termRun").disabled = !!(current.busy || current.stopping);
    el("termKind").disabled = dir.disabled = input.disabled || !!current.live; el("termStop").disabled = !current.live || !!current.stopping;
    el("termClose").disabled = current.busy || current.live || sessions.size === 1;
    el("termNew").disabled = sessions.size >= 8;
  }
  function select(t) {
    current = t; tabs.value = t.id; input.value = t.draft; dir.value = t.cwd; el("termKind").value=t.kind||"cmd"; render();
  }
  function create() {
    if (sessions.size >= 8) return;
    const id = String(++seq), option = document.createElement("option");
    option.value = id; tabs.append(option);
    const t = {id,option,cwd:".",draft:"",busy:false,output:""}; sessions.set(id,t); select(t);
  }
  Workbench.termBusy = () => [...sessions.values()].some(t=>t.busy || t.live || t.stopping);
  Workbench.resetTerms = () => { sessions.clear(); tabs.replaceChildren(); create(); };
  tabs.onchange = () => select(sessions.get(tabs.value));
  input.oninput = () => current.draft = input.value;
  el("termKind").onchange = () => current.kind=el("termKind").value;
  dir.oninput = () => current.cwd = dir.value;
  el("termNew").onclick = create;
  el("termClose").onclick = () => {
    if (current.busy || current.live || sessions.size === 1) return;
    current.option.remove(); sessions.delete(current.id); select(sessions.values().next().value);
  };
  el("termClear").onclick = () => { current.output = ""; render(); };
  function append(t, text) {
    t.output = (t.output + text).slice(-65536);
    if (t === current) render();
  }
  window.chrome?.webview?.addEventListener("message", ({data}) => {
    let m = data; if (typeof m === "string") { try { m = JSON.parse(m); } catch { return; } }
    const t = sessions.get(String(m?.key)); if (!t) return;
    if (m.type === "termData") append(t,m.text);
    if (m.type === "termExit") { t.live = false; t.exited = true; append(t,"\n[会话已结束]\n"); }
  });
  el("termStop").onclick = async () => {
    const t = current; if (!t.live || t.stopping) return;
    t.stopping = true; render();
    try { await MC.host("term.stop",{key:Number(t.id)}); t.live = false; t.exited = true; append(t,"\n[已中断]\n"); }
    catch(err) { append(t,err.message+"\n"); }
    finally { t.stopping = false; render(); }
  };
  el("termForm").onsubmit = async e => {
    e.preventDefault();
    const t = current, line = input.value;
    if (t.busy || t.stopping || (!t.live && !line.trim()) || Workbench.switching) return;
    t.cwd = dir.value.trim() || "."; t.busy = true; t.exited = false; render();
    try {
      await MC.host("term.send",{key:Number(t.id),cwd:t.cwd,line,linux:t.kind==="wsl"});
      t.live = !t.exited; t.draft = ""; if (current === t) input.value = "";
    } catch(err) { append(t,"错误：" + err.message + "\n"); }
    finally { t.busy = false; render(); if (current === t) input.focus(); }
  };
  Workbench.resetTerms();
})();

// Only schedules explicitly armed in this window can send a message.
(() => {
  const el = id => document.getElementById(id);
  const armed = new WeakMap();
  const valid = j => j && Number.isSafeInteger(j.at) && j.at > 0 && j.at < 8640000000000000 && typeof j.text === "string" && j.text.trim() && j.text.length <= 4000;
  function binding(c) { return JSON.stringify([c?.persona,state.searchUrl,state.base,chatModel(),state.protocol,state.activeProvider,!!state.agent.enabled,agentHostInfo().workspace]); }
  const periods = ["仅一次","每天","每周"];
  let running = false;
  function jobs(c) {
    if (!c) return [];
    if (!Array.isArray(c.schedules)) c.schedules = [];
    if (valid(c.schedule)) { c.schedules.push({...c.schedule,period:0}); delete c.schedule; }
    return c.schedules;
  }
  function draw() {
    const c = currentChat(), list = el("scheduleList"), items = jobs(c).filter(valid);
    list.replaceChildren();
    el("scheduleState").textContent = `当前会话 ${items.length} / 20`;
    el("scheduleAdd").disabled = items.length >= 20;
    for (const j of items.sort((a,b)=>a.at-b.at)) {
      const row = document.createElement("div"), live = armed.has(j);
      row.textContent = `${periods[j.period] || "仅一次"} · ${new Date(j.at).toLocaleString()} · ${live ? "等待执行" : "已暂停"}\n${j.text.slice(0,100)}`;
      const controls = document.createElement("div");
      for (const label of [live ? "暂停" : "恢复","取消任务"]) {
        const btn = document.createElement("button"); btn.className = "ghost small"; btn.textContent = label;
        btn.onclick = () => {
          if (currentChat() !== c || !jobs(c).includes(j)) return;
          if (label === "恢复") return arm(j);
          if (label === "取消任务") {
            const old = c.schedules; c.schedules = old.filter(x=>x!==j);
            if (!saveState()) { c.schedules = old; return; }
          }
          armed.delete(j); draw();
        }; controls.append(btn);
      }
      row.append(controls); list.append(row);
    }
    const history = Array.isArray(c?.scheduleHistory) ? c.scheduleHistory : [];
    el("scheduleHistory").textContent = history.slice(0,30).map(r=>new Date(r?.time).toLocaleString()+" · "+(r?.status || "状态未知")+" · "+String(r?.title||"").slice(0,48)).join("\n") || "暂无记录";
  }
  function arm(previous) {
    const c = currentChat(); if (!c) return setStatus("请先新建会话");
    const old = jobs(c); if (!previous && old.filter(valid).length >= 20) return;
    const at = new Date(el("scheduleTime").value).getTime() || previous?.at;
    const flow = previous ? previous.flow : state.flows?.[el("scheduleFlow").value];
    const j = {at,flow,text:flow?.name || previous?.text || el("scheduleText").value.trim(),period:previous?.period ?? Number(el("schedulePeriod").value)};
    if (!valid(j) || at <= Date.now() || ![0,1,2].includes(j.period)) return setStatus("请输入任务和未来的执行时间");
    if (!chatModel() || !state.base || !state.key || !agentHostInfo().workspace) return setStatus("请先连接工作区并配置模型");
    if (!confirm(`在当前会话发送给 ${chatModel()}（${state.agent.enabled?"智能体":"普通聊天"}）？\n${periods[j.period]} · ${new Date(at).toLocaleString()}\n${j.text}${flow?"\n"+flow.body:""}`)) return;
    c.schedules = previous ? old.map(x=>x===previous?j:x) : [...old,j];
    if (!saveState()) { c.schedules = old; return; }
    armed.set(j,binding(c)); if (!previous) el("scheduleText").value = ""; el("scheduleTime").value = ""; draw();
  }
  async function tick(now = Date.now()) {
    if (running || window.Automation?.busy) return;
    const due = (state.chats || [currentChat()]).flatMap(c=>jobs(c).filter(j=>valid(j) && armed.has(j) && j.at <= now).map(j=>({c,j}))).sort((a,b)=>a.j.at-b.j.at);
    for (const {c,j} of due) {
      if (now-j.at > 60000 || binding(c) !== armed.get(j) || !state.key) { armed.delete(j); draw(); continue; }
      if (sending || Workbench.switching || window.Phase?.hasPictures()) return;
      if (c.messages.at(-1)?.checkpointId) continue;
      const old = c.schedules, history = c.scheduleHistory, date = new Date(j.at);
      const entry = {time:now,title:j.text.slice(0,48),status:"已调度，结果未确认"};
      c.scheduleHistory = [entry,...(Array.isArray(history)?history.slice(0,29):[])];
      c.schedules = old.filter(x=>x!==j); armed.delete(j);
      let next;
      if (j.period) {
        date.setDate(date.getDate()+(j.period===1?1:7));
        next = {...j,at:date.getTime()}; c.schedules.push(next);
      }
      if (!saveState()) { c.schedules = old; c.scheduleHistory = history; draw(); return; }
      if (next) armed.set(next,binding(c));
      running = true;
      try { draw(); entry.status = (j.flow ? await Automation.execute(c,j.flow) : await send(null,j.text,c)) || "未发送"; if(!j.flow) window.Automation?.notify(); }
      catch { entry.status = "失败"; }
      finally {
        running = false;
        if (entry.status !== "已完成" && next) armed.delete(next);
        if (!saveState() && next) armed.delete(next); draw();
      }
      return;
    }
  }
  el("scheduleAdd").onclick = () => arm(null);
  Workbench.schedule = {draw,tick,binding};
})();
