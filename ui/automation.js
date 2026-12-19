"use strict";
window.Automation = (() => {
  const el=id=>document.getElementById(id);
  const status=text=>el("studioStatus").textContent=text;
  const click=(id,fn)=>el(id).onclick=async()=>{try{await fn()}catch(e){status(e.message)}};
  const engines={bing:"https://www.bing.com/search?q={q}",baidu:"https://www.baidu.com/s?wd={q}",google:"https://www.google.com/search?q={q}"};
  function clean(s,max){if(typeof s!=="string"||!s.trim()||s.length>max)throw Error("内容为空或超出长度限制："+max);return s.trim()}
  function role(r){return {name:clean(r.name,60),prompt:clean(r.prompt,8000)}}
  function flow(f){
    const body=clean(f.body,4000),steps=body.split(/\r?\n/);
    if(steps[0].startsWith("?"))throw Error("第一步必须是普通提示");
    if(steps.length>20 || steps.some(s=>!s.trim() || (s.startsWith("?") && (s.split("|").length!==3 || !s.split("|")[0].slice(1).trim()))))throw Error("最多 20 步，不可空行；条件格式 ?词|是|否");
    return {name:clean(f.name,60),body,retry:f.retry===true};
  }
  function job(j){
    if(!Number.isSafeInteger(j.at)||j.at<=0||j.at>8640000000000000||![0,1,2].includes(j.period))throw Error("任务时间或周期无效");
    return {at:j.at,period:j.period,text:clean(j.text,4000),flow:j.flow?flow(j.flow):null};
  }
  function collection(a,parse,max){if(!Array.isArray(a)||a.length>max)throw Error("条目数量超限");return a.map(parse)}
  function commit(obj,key,value){const old=obj[key];obj[key]=value;if(!saveState()){obj[key]=old;throw Error("保存失败")}status("已保存")}
  function choose(id,items,first){
    const box=el(id);box.replaceChildren(new Option(first,""));items.forEach((x,i)=>box.add(new Option(x.name,String(i))));
  }
  function refresh(){
    choose("rolePick",state.roles,"新建角色");choose("flowPick",state.flows,"选择工作流");choose("scheduleFlow",state.flows,"发送消息");
    el("roleName").value=el("roleBody").value="";draw();
  }
  function draw(){
    const c=currentChat();el("roleStatus").textContent="当前角色："+(c?.persona?.name||"默认");
    el("flowLog").textContent=(Array.isArray(c?.flowHistory)?c.flowHistory:[]).slice(0,30).map(r=>`${new Date(r?.time).toLocaleString()} · ${r?.name} · ${r?.status}\n${Array.isArray(r?.steps)?r.steps.join(" / "):""}`).join("\n")||"暂无记录";
  }
  function selected(){const f=state.flows[el("flowPick").value];if(!f)throw Error("请选择工作流");return f}
  function download(name,data){
    const serialized=JSON.stringify(data,null,2);
    if([state.key,...state.providers.map(p=>p.key),...state.mcp.servers.map(s=>s.token)].some(v=>typeof v==="string"&&v.length>=8&&serialized.includes(JSON.stringify(v).slice(1,-1))))throw Error("导出内容含已配置的凭据，请先移除");
    if(new Blob([serialized]).size>1048576)throw Error("文件超过 1 MiB，请减少任务数量");
    const link=document.createElement("a"); link.download=name+".json";link.href=URL.createObjectURL(new Blob([serialized],{type:"application/json"}));link.click();setTimeout(()=>URL.revokeObjectURL(link.href),3000);
  }
  function importJSON(id,fn){el(id).onchange=async e=>{
    const file=e.target.files[0];e.target.value="";if(!file)return;const c=currentChat();
    try{if(file.size>1048576)throw Error("上限 1 MiB");const data=JSON.parse(await file.text());if(c!==currentChat())throw Error("会话已切换");fn(data,c);refresh();Workbench.schedule.draw()}catch(err){status(err.message)}
  }}
  let busy=false;
  async function execute(c,f){
    if(busy||sending||!c||c.messages.at(-1)?.checkpointId||window.Phase?.hasPictures())return "当前忙碌";
    f=flow(f);busy=true;const steps=f.body.split(/\r?\n/);let output="",result="失败";
    const log={time:Date.now(),name:f.name,steps:[],status:"已中断"};
    c.flowHistory=[log,...(Array.isArray(c.flowHistory)?c.flowHistory.slice(0,29):[])];
    const config=Workbench.schedule.binding(c);
    try{
      for(const [i,line] of steps.entries()){
        let text=line;
        if(line.startsWith("?")){const [test,yes,no]=line.slice(1).split("|");text=output.includes(test.trim())?yes:no}
        if(!text.trim()){log.steps.push("跳过");continue}
        text=text.replaceAll("{{上一步}}",()=>output.slice(0,16000));
        if(text.length>32000)return result="步骤内容过长";
        for(let attempt=0;attempt<2;attempt++){
          if(!state.chats.includes(c)||config!==Workbench.schedule.binding(c)||window.Phase?.hasPictures())return result="上下文变更";
          el("flowProgress").textContent=f.name+" · "+(i+1)+"/"+steps.length;
          if(!saveState())return result="保存失败";
          result=await send(null,text,c)||"未发送";
          log.steps.push(`${i+1} ${result}`);
          if(result!=="失败"||!f.retry||state.agent.enabled)break;
        }
        if(result!=="已完成")return result;
        output=String(c.messages.at(-1)?.content||"");
      }
      return result="已完成";
    }finally{busy=false;log.status=result;el("flowProgress").textContent=f.name+" · "+result;saveState();draw();notify()}
  }
  function notify(){if(state.desktop?.notice)MC.host("desktop.notify",{}).catch(e=>status(e.message))}
  function init(){
    for(const [key,fn] of [["flows",flow],["roles",role]]){try{state[key]=collection(state[key]||[],fn,50)}catch{state[key]=[];status("无效数据："+key)}}
    state.desktop=state.desktop&&typeof state.desktop==="object"?state.desktop:{};
    refresh();
    el("rolePick").onchange=()=>{const r=state.roles[el("rolePick").value];el("roleName").value=r?.name||"";el("roleBody").value=r?.prompt||""};
    click("roleSave",()=>{const r=role({name:el("roleName").value,prompt:el("roleBody").value}),i=el("rolePick").value;const a=state.roles.slice();if(i==="")a.push(r);else a[i]=r;commit(state,"roles",collection(a,role,50));refresh();el("rolePick").value=i||String(a.length-1);el("rolePick").onchange()});
    click("roleApply",()=>{const r=state.roles[el("rolePick").value];if(!r||!currentChat())throw Error("请先选择角色和会话");commit(currentChat(),"persona",role(r));draw()});
    click("roleOff",()=>{if(currentChat())commit(currentChat(),"persona",null);draw()});
    click("roleDelete",()=>{const i=el("rolePick").value;if(i!==""&&confirm("删除角色？已应用的会话保留角色快照。")){commit(state,"roles",state.roles.filter((_,k)=>String(k)!==i));refresh()}});
    click("roleExport",()=>download("MilkCode-role",{format:"milk-role-1",...role({name:el("roleName").value,prompt:el("roleBody").value})}));
    importJSON("roleFile",data=>{const r=role(data);if(confirm("导入角色："+r.name+"？不会自动应用。"))commit(state,"roles",collection([...state.roles,r],role,50))});
    click("flowSave",()=>{const f=flow({name:el("flowName").value,body:el("flowBody").value,retry:el("flowRetry").checked});commit(state,"flows",collection([...state.flows,f],flow,50));refresh();el("flowPick").value=String(state.flows.length-1)});
    el("flowPick").onchange=()=>{const f=state.flows[el("flowPick").value];el("flowName").value=f?.name||"";el("flowBody").value=f?.body||"";el("flowRetry").checked=!!f?.retry};
    click("flowDelete",()=>{const f=selected();if(confirm("删除工作流？定时任务保留独立副本。")){commit(state,"flows",state.flows.filter(x=>x!==f));refresh()}});
    click("flowRun",async()=>{const f=selected();if(confirm("在当前会话运行？\n"+f.body))status(await execute(currentChat(),f))});
    click("flowExport",()=>download("MilkCode-automation",{format:"milk-auto-1",flows:state.flows,jobs:(currentChat()?.schedules||[]).map(job)}));
    importJSON("flowFile",(data,c)=>{
      if(data.format!=="milk-auto-1"||!c)throw Error("需要当前会话和 milk-auto-1 文件");
      const flows=collection(data.flows,flow,50),jobs=collection(data.jobs,job,20);
      const old=state.flows,prev=c.schedules||[];if(old.length+flows.length>50||prev.length+jobs.length>20)throw Error("超过 50 个工作流或 20 个任务");
      if(!confirm(`导入 ${flows.length} 个工作流和 ${jobs.length} 个暂停任务？`))return;
      state.flows=old.concat(flows);c.schedules=prev.concat(jobs);if(!saveState()){state.flows=old;c.schedules=prev;throw Error("保存失败")}
    });
    el("searchPick").value=Object.keys(engines).find(k=>engines[k]===state.searchUrl)||(state.searchUrl?"custom":"");el("searchTemplate").value=state.searchUrl||"";
    click("searchSave",()=>{const k=el("searchPick").value;let url=engines[k]||"";if(k==="custom"){url=clean(el("searchTemplate").value,1000);const u=new URL(url);if(u.protocol!=="https:"||u.username||u.password||!u.search.includes("{q}"))throw Error("请用 HTTPS 模板，查询参数必须包含 {q}")}commit(state,"searchUrl",url);el("searchTemplate").value=url});
    for(const [id,key,cmd] of [["trayMode","tray","tray"],["bubbleMode","bubble","bubble"],["noticeMode","notice",null]]){
      const input=el(id);input.checked=state.desktop[key]===true;
      const apply=async()=>{try{if(cmd)await MC.host("desktop."+cmd,{value:input.checked});commit(state,"desktop",{...state.desktop,[key]:input.checked})}catch(e){input.checked=!input.checked;status(e.message)}};
      input.onchange=apply;if(input.checked&&cmd)MC.host("desktop."+cmd,{value:true}).catch(e=>status(e.message));
    }
    click("voiceListen",async()=>{const c=currentChat();status("正在听写…");const r=await MC.host("desktop.listen",{});if(currentChat()!==c)throw Error("会话已切换，听写已取消");if(r.text){el("prompt").value+=r.text;el("prompt").dispatchEvent(new Event("input"))}status(r.text?"已填入草稿":"未识别到语音")});
    click("voiceSpeak",async()=>{const text=currentChat()?.messages.findLast(m=>m.role==="assistant"&&m.content)?.content;if(!text)throw Error("暂无回复");await MC.host("desktop.speak",{text:String(text).slice(0,8000)})});
    click("voiceStop",()=>MC.host("desktop.stop",{}));
    window.chrome?.webview?.addEventListener("message",({data})=>{if(data?.type==="schedulePulse")Workbench.schedule.tick();if(data?.type==="startVoice")el("voiceListen").click()});
  }
  return {init,draw,execute,notify,job,flow,role,get busy(){return busy}};
})();
