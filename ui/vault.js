/* Desktop uses one encrypted, revision-checked transaction per snapshot. */
window.MilkVault = (()=>{
  const keys=["milkcode_state_v2","milkcode_state","milkcode.MEMORY.md","milkcode.CHARACTER.md","milkcode.agent.meta"];
  const native=location.origin==="https://app.milkcode.local";
  let store, data, failure;
  function commit(next){
    if(failure) throw failure;
    if(!store.Save(JSON.stringify(next))) throw Error("未写入数据库");
    data=next;
  }
  if(native) try {
    store=window.chrome.webview.hostObjects.sync.milkStore;
    const raw=store.Load();
    if(raw){data=JSON.parse(raw);if(!data || data.version!==1)throw Error("数据库版本不兼容");}
    else {
      const next={version:1};
      for(const k of keys){const value=localStorage.getItem(k);if(value!=null)next[k]=value;}
      next[keys[0]]=next[keys[0]]||next[keys[1]]||"{}";
      const old=JSON.parse(next[keys[0]]);
      if(!old||Array.isArray(old)||typeof old!=="object")throw Error("旧配置损坏");
      commit(next);
    }
    for(const k of keys)if(data[k]===localStorage.getItem(k))localStorage.removeItem(k);
  } catch(e){failure=e;document.addEventListener("DOMContentLoaded",()=>{document.body.replaceChildren();document.body.textContent="数据库初始化失败，已停止写入。请关闭其他窗口，检查权限并保留原数据。"+e.message;});}
  return {get failed(){return !!failure},getItem(k){if(failure)throw failure;return native?data[k]:localStorage.getItem(k)},
    setItem(k,v){try{if(native){if(data[k]!==v)commit({...data,[k]:v});}else localStorage.setItem(k,v);
      const el=document.getElementById("saveWarning");if(el)el.hidden=true;
    }catch(e){const el=document.getElementById("saveWarning");if(el){el.hidden=false;el.textContent="保存失败，请先导出备份："+e.message;}throw e;}},
    restore(s,mem){const next={...data,[keys[0]]:JSON.stringify(s)};for(const k of keys.slice(2))next[k]=mem[k]||"";if(!native)throw Error("请在桌面版恢复");commit(next);},
    memories(){return Object.fromEntries(keys.slice(2).map(k=>[k,this.getItem(k)||""]));}
  };
})();