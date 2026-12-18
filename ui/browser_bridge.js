'use strict';
/* MilkCode Desktop — docked real browser (driven by the browser_use agent tool).
 *
 * The dock holds one cross-origin iframe (the real page: scripts run, layout is real)
 *   #bdStage > iframe[data-mk-browser=1]
 * Tools are served over the parent chrome.webview host bridge:
 *   title     — read document.title from the C# host (postMessage covers cross-origin frames)
 *   exec      — run JS inside the page's REAL main frame (click / scroll / wait — never display:none)
 *   read      — take visible text as the accessible innerText tree
 *   screenshot— host CapturePreviewAsync of the embedded browser -> PNG data URL
 *   nav       — open a URL inside the same iframe (keeps focus, no new tab)
 *
 * Fallback: when there is no host (plain browser / node tests), tools talk straight to
 * the iframe's contentWindow (same-origin pages only) and report NO_BROWSER for cross-origin.
 */
(function () {
  if (typeof MC === 'undefined') return;

  var TIMEOUT = 12000;
  var IDC = 0;
  var pendingReq = {};
  var dockSA = null;

  function dock() { return document.getElementById('browserDock'); }
  function stage() { return document.getElementById('bdStage'); }
  function iframeEl() {
    var s = stage();
    if (!s) return null;
    return s.querySelector('iframe[data-mk-browser]');
  }
  function setStatus(t) {
    var el = document.getElementById('bdStatus'); if (el) el.textContent = t;
    if (window.__mkBrowserState) window.__mkBrowserState.status = t;
  }
  function setHead(url, title) {
    var u = document.getElementById('bdUrl'); if (u) u.textContent = url || '';
    var t = document.getElementById('bdTitle'); if (t) t.textContent = title || '浏览器';
    if (window.__mkBrowserState) { if (url) window.__mkBrowserState.url = url; if (title) window.__mkBrowserState.title = title; }
  }
  function showDock() {
    var d = dock(); if (!d) return;
    d.hidden = false;
    d.removeAttribute('hidden');
    d.style.display = 'flex';
  }
  function hideDock() {
    var d = dock(); if (!d) return;
    d.hidden = true;
    d.style.display = 'none';
  }

  /* one shared host-request channel (own listener, independent from app.js) */
  function sendHost(cmd, payload, timeout) {
    /* never reject with undefined id: host replies carry {type:'hostResult', id:'brN', result:'<json string>' | value} */
    return new Promise(function (resolve, reject) {
      var id = 'br' + (++IDC);
      if (typeof window.__milkHostRequest === 'function') {
        /* app.js registered a multiplexer: it will resolve this for us */
        try { resolve(window.__milkHostRequest(cmd, payload, timeout)); return; } catch (e) { reject(e); return; }
      }
      (window.__mkDbgPending || (window.__mkDbgPending = {}))[id] = 1;
      pendingReq[id] = { resolve: resolve, reject: reject };
      var timer = setTimeout(function () { if (pendingReq[id]) { delete pendingReq[id]; reject(new Error('host timeout: ' + cmd)); } }, timeout || TIMEOUT);
      pendingReq[id].timer = timer;
      try { window.chrome.webview.postMessage(JSON.stringify({ cmd: cmd, id: id, payload: payload || {} })); }
      catch (e) { clearTimeout(timer); delete pendingReq[id]; reject(e); }
    });
  }
    function onHost(msg) {
    try { if (typeof msg === 'string') msg = JSON.parse(msg); } catch (e) {}
    if (!msg || msg.type !== 'hostResult' && msg.type !== 'hostError') return;
    /* Host may send a bare id for bs.exec results: {type:'hostResult', id:'br7', result:<json string or value>} */
    if (typeof msg.id !== 'string' || !pendingReq[msg.id]) return;
    var p = pendingReq[msg.id]; delete pendingReq[msg.id];
    if (p.timer) clearTimeout(p.timer);
    if (msg.type === 'hostError') p.reject(new Error(msg.message || 'host error'));
    else {
      var out = msg;
      try { if (typeof out.result === 'string' && out.ok === undefined) { var parsed = JSON.parse(out.result); if (parsed && typeof parsed === 'object' && 'ok' in parsed) { out = { type: 'hostResult', id: msg.id, ok: !!parsed.ok, result: parsed.result, error: parsed.error || null }; if (parsed.ok === false) { p.reject(new Error(String(parsed.error || 'exec failed'))); return; } } } } catch (e) { console.warn('[browser_bridge] bad exec result', e); }
      p.resolve(out);
    }
  }
  window.addEventListener('message', function (ev) { if (ev && ev.data) onHost(ev.data); });
  if (window.chrome && window.chrome.webview && typeof window.chrome.webview.addEventListener === 'function') {
    try { window.chrome.webview.addEventListener('message', function (ev) { var raw = ev && ev.detail !== undefined ? ev.detail : (ev && ev.data); var msg = raw; if (typeof raw === 'string') { try { msg = JSON.parse(raw); } catch (e) { return; } } try { onHost(msg); } catch (e) { console.error('[browser_bridge] onHost error', e); } }); } catch (e) {}
  }

  /* the dock is a sibling of the app: its close button lives here, not in app.js */
  function wireDock() {
    var d = dock(); if (!d || d.__mkWired) return;
    d.__mkWired = true;
    var c = document.getElementById('bdClose');
    if (c) c.addEventListener('click', function () {
      /* clear the iframe, not just hide it */
      var s = stage(); if (s) s.innerHTML = '';
      hideDock();
    });
  }

  var hasHost = !!(window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function');

  /* is a request-level timeout error from canceling a floating promise */
  function isTimeoutError(e) { return /timeout/i.test(String(e && e.message || e)); }

  var Bridge = {
    /* ---- open(url): navigate the real iframe and wait for it to load ---- */
    open: async function (url) {
      wireDock(); showDock();
      var s = stage(); if (!s) throw new Error('browser dock missing');
      var frame = iframeEl();
      if (!frame) {
        frame = document.createElement('iframe');
        frame.setAttribute('data-mk-browser', '1');
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals');
        frame.setAttribute('referrerpolicy', 'no-referrer-when-downgrade');
        frame.style.cssText = 'width:100%;height:100%;border:0;background:#fff;display:block';
        frame.addEventListener('load', function () { frame.__mkLoaded = Date.now(); });
        s.appendChild(frame);
      }
      frame.__mkLoaded = 0;
      frame.src = url;
      setHead(url, '加载中…');
      setStatus('打开 ' + url);
      var loaded = await waitLoad(frame, 15000);
      if (!loaded) throw new Error('TIMEOUT: 页面 15 秒内没有加载完成（' + url + '）');
      var title = '', html = '', finalUrl = url;
      try {
        if (hasHost) {
          var t = await sendHost('bs.title', {}, 4000).catch(function () { return null; });
          if (t && t.title) title = t.title;
          finalUrl = (t && t.url) || url;
          var h = await sendHost('bs.html', {}, 4000).catch(function () { return null; });
          if (h && h.html) html = h.html;
        } else {
          var w = frame.contentWindow;
          if (w && w.document) { title = w.document.title || ''; html = w.document.documentElement.outerHTML || ''; finalUrl = w.location.href; }
        }
      } catch (e) { /* cross-origin without host: title/html stay empty */ }
      setHead(finalUrl, title || '网页');
      setStatus('已加载 ' + finalUrl + (title ? ' · ' + title : ''));
      window.__mkBrowserState = { status: setStatus, url: finalUrl, title: title };
      return { ok: true, url: finalUrl, title: title, html: html, status: 200 };
    },

    /* ---- exec(fnSource, ...args): run JS in the page's REAL main frame and return its JSON result ---- */
    exec: async function (source, arg) {
      if (hasHost) {
        var r = await sendHost('bs.exec', { source: source, arg: arg || {} }, TIMEOUT * 2);
        if (r && r.error) throw new Error(r.error);
        return r ? r.result : undefined;
      }
      var frame = iframeEl();
      if (!frame || !frame.contentWindow) throw new Error('NO_BROWSER: 浏览器没有打开');
      try {
        var w = frame.contentWindow;
        void w.document; // throws SecurityError on cross-origin without host
        /* Sources are IIFEs whose free variable rgs is the JSON argument; bind it in an outer scope with return. */
        var fn = w.Function('args', 'with (args) { return (' + source + '); }');
        return fn(arg || {});
      } catch (e) {
        if (e && /null/i.test(String(e.message)) && !/Security/i.test(String(e.message))) throw e;
        throw new Error('CROSS_ORIGIN: 当前页面跨域且没有宿主通道，无法读取 DOM（' + (e && e.message || e) + '）');
      }
    },

    /* ---- readText ---- */
    readText: async function () {
      var src = "(function(){ var a=arguments[0]; var t=(document.body?document.body.innerText:document.documentElement.innerText)||''; return {text:t, url:location.href, title:document.title, scrollY:window.scrollY, scrollHeight:document.documentElement.scrollHeight, innerHeight:window.innerHeight}; })()";
      var r = await Bridge.exec(src, {});
      return r || { text: '' };
    },

    info: async function () {
      var src = "(function(){ return {url:location.href,title:document.title,viewport:{w:innerWidth,h:innerHeight},scroll:{x:scrollX,y:scrollY,height:document.documentElement.scrollHeight},active:document.querySelectorAll('a,button,input,textarea,select').length,cookies:(document.cookie||'').length}; })()";
      try { return await Bridge.exec(src, {}); } catch (e) { return { url: window.__mkBrowserState ? window.__mkBrowserState.url : '', title: window.__mkBrowserState ? window.__mkBrowserState.title : '' }; }
    },

    find: async function (selector) {
      var sel = JSON.stringify(String(selector || ''));
      var src = "(function(a){ var sel=a.sel, out=[], all=document.querySelectorAll(sel), lim=Math.min(all.length,60); for (var i=0;i<lim;i++){ var e=all[i], r=e.getBoundingClientRect(); out.push({tag:e.tagName.toLowerCase(), id:e.id||null, name:(e.getAttribute('name')||null), type:(e.getAttribute('type')||null), text:((e.innerText||e.getAttribute('aria-label')||e.getAttribute('placeholder')||'')).replace(/\\s+/g,' ').trim().slice(0,120), href:e.getAttribute('href')||null, visible:r.width>0&&r.height>0&&r.bottom>0&&r.top<innerHeight}); } return {selector:sel,total:all.length,returned:out.length,elements:out}; })(args)";
      return await Bridge.exec(src, { sel: selector });
    },

    waitFor: async function (selector, timeoutMs) {
      var t0 = Date.now();
      var src = "(function(a){ var e=document.querySelector(a.sel); if(!e) return {found:false}; var r=e.getBoundingClientRect(); return {found:true, text:((e.innerText||'').replace(/\\s+/g,' ').trim().slice(0,300)), tag:e.tagName.toLowerCase(), rect:[Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height)]}; })(args)";
      while (Date.now() - t0 < (timeoutMs || 5000)) {
        var r = await Bridge.exec(src, { sel: selector }).catch(function () { return null; });
        if (r && r.found) return { found: true, waited: Date.now() - t0, text: r.text, tag: r.tag, rect: r.rect };
        await sleep(120);
      }
      return { found: false, waited: Date.now() - t0 };
    },

    click: async function (opt) {
      var a = opt || {};
      var src = "(function(a){ var sel=a.sel||'', x=(a.x==null?-1:a.x), y=(a.y==null?-1:a.y); var e=null; if(sel){ try{ e=document.querySelector(sel); }catch(err){ return {ok:false,error:'BAD_SELECTOR: '+err.message}; } if(!e) return {ok:false,error:'NOT_FOUND: '+sel}; } else { if(!(x>=0&&y>=0)) return {ok:false,error:'INVALID_ARGUMENT: 需要 selector 或 coordinate_x/coordinate_y'}; e=document.elementFromPoint(x,y); if(!e) return {ok:false,error:'NO_ELEMENT_AT_POINT'}; } var r=e.getBoundingClientRect(); if(!(r.width>0&&r.height>0)){ return {ok:false,error:'NOT_VISIBLE: 元素没有布局尺寸（可能是 display:none）', tag:e.tagName}; } var tag=e.tagName.toLowerCase(); var info={tag:tag,id:e.id||null,text:((e.innerText||e.value||e.getAttribute('aria-label')||'')).replace(/\\s+/g,' ').trim().slice(0,100),rect:[Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height)]}; " +
        "if(e.scrollIntoView) try{e.scrollIntoView({block:'center'});}catch(_){} " +
        "var pt={bubbles:true,cancelable:true,view:window,clientX:(x>=0?x:Math.round(r.left+r.width/2)),clientY:(y>=0?y:Math.round(r.top+r.height/2)),button:0}; " +
        "try{ e.focus&&e.focus(); }catch(_){} " +
        "if(tag==='input'||tag==='textarea'||tag==='select'){ if(a.text){ var proto=tag==='textarea'?HTMLTextAreaElement.prototype:(tag==='select'?HTMLSelectElement.prototype:HTMLInputElement.prototype); var setter=Object.getOwnPropertyDescriptor(proto,'value')&&Object.getOwnPropertyDescriptor(proto,'value').set; if(setter) setter.call(e,a.text); else e.value=a.text; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true})); } if(a.submit){ var f=e.form; if(f&&typeof f.requestSubmit==='function'){ try{f.requestSubmit(); }catch(_){f.submit();} } else if(e.form){ e.form.submit(); } } " +
        "else return Object.assign({ok:true}, info); } " +
        "else { e.dispatchEvent(new MouseEvent('mousedown',pt)); e.dispatchEvent(new MouseEvent('mouseup',pt)); if(typeof e.click==='function') e.click(); else e.dispatchEvent(new MouseEvent('click',pt)); } return Object.assign({ok:true}, info); })(args)";
      var r = await Bridge.exec(src, { sel: a.selector || '', x: a.x == null ? -1 : a.x, y: a.y == null ? -1 : a.y, text: a.text || '', submit: !!a.submit });
      if (r && r.ok) {
        setHead(null, null);
        await sleep(260); // let the click's navigation start
        return { ok: true, result: r };
      }
      return { ok: false, error: (r && r.error) || 'CLICK_FAILED', raw: r };
    },

    scroll: async function (opt) {
      var a = opt || {};
      var dy = a.deltaY || 600;
      var src = "(function(a){ var el=null; if(a.sel){ try{el=document.querySelector(a.sel);}catch(e){return {ok:false,error:'BAD_SELECTOR'};} if(!el) return {ok:false,error:'NOT_FOUND: '+a.sel}; } var before; if(el){ before=el.scrollTop; el.scrollTop=el.scrollTop+a.dy; } else { before=window.scrollY; window.scrollBy(0,a.dy); } return {ok:true, scrolled:(el?el.scrollTop:window.scrollY), delta:a.dy, scrollHeight:(el?el.scrollHeight:document.documentElement.scrollHeight), viewport:(el?el.clientHeight:innerHeight)}; })(args)";
      return await Bridge.exec(src, { sel: a.selector || '', dy: dy, x: a.x, y: a.y });
    },

    history: async function (act) {
      var src = "(function(a){ if(a.act==='reload') location.reload(); else if(a.act==='go_back') history.back(); else history.forward(); return {ok:true}; })(args)";
      return await Bridge.exec(src, { act: act });
    },

    screenshot: async function () {
      if (!hasHost) return { ok: false, error: 'NO_HOST: 无宿主通道时无法截图' };
      var r = await sendHost('bs.screenshot', {}, 9000);
      if (!r || !r.dataUrl) return { ok: false, error: (r && r.error) || 'empty' };
      var st = window.__mkBrowserState || {};
      window.__mkBrowserState = st;
      st.thumb = r.dataUrl;
      return { ok: true, dataUrl: r.dataUrl, width: r.width || 0, height: r.height || 0 };
    }
  };

  function sleep(ms) { return new Promise(function (res) { setTimeout(res, ms); }); }

  function waitLoad(frame, maxMs) {
    return new Promise(function (resolve) {
      var t0 = Date.now();
      (function poll() {
        if (frame.__mkLoaded) { resolve(true); return; }
        if (Date.now() - t0 > maxMs) { resolve(false); return; }
        setTimeout(poll, 60);
      })();
    });
  }

  MC.browser = Bridge;
  window.__milkBrowser = Bridge;
    window.addEventListener('DOMContentLoaded', wireDock);
})();
