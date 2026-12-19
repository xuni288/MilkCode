// Pause only between operations: never replay a tool that already ran.
window.Workbench = (() => {
  const pane = document.getElementById("workbench");
  const toggle = document.getElementById("toggleBench");
  const pause = document.getElementById("pauseRun");
  let active, requested = false, wake;
  const byId = id => document.getElementById(id);
  const history = [];
  let pending;
  function record(kind, decision) {
    history.unshift(new Date().toLocaleTimeString() + " · " + kind + " · " + decision);
    history.length = Math.min(50,history.length);
    byId("auditLog").textContent = history.join("\n");
  }
  window.chrome?.webview?.addEventListener("message", ({data}) => {
    if (data?.type === "approvalDecision") record(data.operation, data.allowed ? "已允许" : "已拒绝");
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
  return { draw, resume, review, cancelReview: () => decide(false),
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

// Directory entries and previews are data, never HTML.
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
        await MC.host("fs."+action,payload); dialog.close(); await load(parts);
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
    } catch (err) { status.textContent = err.message || String(err); }
    finally { Workbench.switching = false; }
  }
  el("pickWorkspace").onclick = () => changeWorkspace(false);
  el("resetWorkspace").onclick = () => changeWorkspace(true);
  el("closePreview").onclick = clear;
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
    dir.disabled = input.disabled || !!current.live; el("termStop").disabled = !current.live || !!current.stopping;
    el("termClose").disabled = current.busy || current.live || sessions.size === 1;
    el("termNew").disabled = sessions.size >= 8;
  }
  function select(t) {
    current = t; tabs.value = t.id; input.value = t.draft; dir.value = t.cwd; render();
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
  window.chrome?.webview?.addEventListener("message", ({data:m}) => {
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
      await MC.host("term.send",{key:Number(t.id),cwd:t.cwd,line});
      t.live = !t.exited; t.draft = ""; if (current === t) input.value = "";
    } catch(err) { append(t,"错误：" + err.message + "\n"); }
    finally { t.busy = false; render(); if (current === t) input.focus(); }
  };
  Workbench.resetTerms();
})();
