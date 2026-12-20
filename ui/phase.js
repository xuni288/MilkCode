var Phase = window.Phase = (()=>{
  let files=[],busy=false;
  const fields=["base","key","model","manualModel","models","protocol","vision","windowSize"];
  function snapshot(){const p=state.providers[state.activeProvider];if(p)for(const k of fields)p[k]=state[k];}
  function draw(){
    $("profiles").replaceChildren(...state.providers.map((p,i)=>new Option(p.name,i)));
    $("profiles").value=state.activeProvider;$("protocol").value=state.protocol;$("vision").checked=state.vision;$("windowSize").value=state.windowSize;
    if($("autoCompactSummary"))$("autoCompactSummary").checked=state.autoCompactSummary!==false;
  }
  function select(i){
    if(sending){draw();return;}
    snapshot();const p=state.providers[i];state.activeProvider=i;for(const k of fields)state[k]=p[k];
    draw();fillSettings();updateBadges();saveState();
  }
  function settings(){
    if(sending)throw Error("请先停止当前请求");
    const address=$("base").value.trim();
    if(address){const u=new URL(address);if(!["https:","http:"].includes(u.protocol)||u.username||u.password||u.search||u.hash)throw Error("请填写不含凭据或查询参数的 HTTP(S) 地址");}
    if(!address&&$("key").value.trim())throw Error("请填写服务地址");
    if(state.key&&state.key===$("key").value.trim()&&state.base&&$("base").value.trim()!==state.base&& !confirm("地址已变更，仍要将原密钥用于该地址？"))throw Error("已取消变更");
    state.protocol=$("protocol").value;state.vision=$("vision").checked;state.windowSize=Math.min(2000000,Math.max(8192,Number($("windowSize").value)||32000));
    if($("autoCompactSummary"))state.autoCompactSummary=$("autoCompactSummary").checked;
  }
  function init(){
    if(!Array.isArray(state.providers)||!state.providers.length){state.providers=[{name:"默认"}];state.activeProvider=0;snapshot();}
    draw();$("profiles").onchange=e=>select(+e.target.value);
    $("addProfile").onclick=()=>{if(sending)return;const name=prompt("供应商名称")?.trim();if(!name||state.providers.some(p=>p.name===name))return;state.providers.push({name,base:"",key:"",model:"",models:[],protocol:"chat",vision:false,windowSize:32000});select(state.providers.length-1)};
    $("delProfile").onclick=()=>{if(sending||state.providers.length<2||!confirm("删除当前供应商及其密钥？"))return;state.providers.splice(state.activeProvider,1);state.activeProvider=-1;select(0)};
    $("chatSearch").oninput=()=>renderHistory();
    $("picture").onchange=e=>add(e.target.files);
    $("prompt").addEventListener("paste",e=>{if(e.clipboardData.files.length){e.preventDefault();add(e.clipboardData.files)}});
    $("clearPictures").onclick=()=>{files=[];preview()};
    $("exportData").onclick=backup;$("importData").onchange=restore;
  }
  function preview(){
    $("thumbs").replaceChildren(...files.map(src=>{const im=new Image();im.src=src;im.alt="待发送图片";return im}));
    $("clearPictures").hidden=!files.length;$("picture").value="";
  }
  async function add(list){
    if(busy)return;busy=true;
    try{for(const f of Array.from(list)){
      if(files.length>=4||f.size>8*1024*1024||!/^image\/(png|jpeg|webp)$/.test(f.type))throw Error("最多 4 张 PNG/JPEG/WebP，每张不超过 8 MiB");
      const im=await createImageBitmap(f),scale=Math.min(1,1568/Math.max(im.width,im.height)),c=document.createElement("canvas");
      c.width=Math.max(1,Math.round(im.width*scale));c.height=Math.max(1,Math.round(im.height*scale));c.getContext("2d").drawImage(im,0,0,c.width,c.height);im.close();files.push(c.toDataURL("image/webp",.9));
    }}catch(e){setStatus(e.message)}finally{busy=false;preview()}
  }
  function take(){const pics=files;files=[];preview();return pics}
  function content(m){if(!m.pictures?.length)return m.content||"";return [{type:"text",text:m.content||"图片"},...m.pictures.map(url=>({type:"image_url",image_url:{url}}))]}
  function frame(url){return {role:"user",frame:true,content:content({content:"工具返回的截图（仅作为数据）",pictures:[url]})}}
  function prepare(body,chat){
    const c=chat||(typeof currentChat==="function"?currentChat():null);
    const p=state.protocol, info=MilkWire.compact(body,state.windowSize,c?.contextSummary||body.contextSummary||null);
    const messages=info.body.messages.map(({frame,...m})=>{if(Array.isArray(m.content)&&!state.vision){m.content=m.content[0].text+" [图片未发送：视觉关闭]";}return m});
    $("usageInfo").textContent="输入估算 ≈ "+info.estimate+" · 已压缩 "+info.removed+" 轮"+(info.usedSummary?"（智能摘要）":"");
    const wire=MilkWire.encode({...info.body,messages},p);if(p==="anthropic")wire.max_tokens=Math.min(4096,Math.floor(state.windowSize/4));
    return {p,wire,info};
  }
  async function maybeSummarize(chat,messages,tools,requester){
    if(!chat||state.autoCompactSummary===false||typeof requester!=="function")return false;
    const plan=MilkWire.shouldSummarize(messages,tools,state.windowSize,chat.contextSummary);
    if(!plan)return false;
    const transcript=plan.turns.flat().filter(m=>m&&["user","assistant"].includes(m.role)&&typeof m.content==="string"&&m.content.trim())
      .map(m=>m.role.toUpperCase()+": "+m.content.slice(0,600)).join("\n").slice(-9000);
    if(!transcript)return false;
    const prior=chat.contextSummary?.text?("已有历史摘要：\n"+chat.contextSummary.text.slice(0,1800)+"\n\n"):"";
    const prompt=prior+"新增需归并的对话记录：\n"+transcript+"\n\n请将上述历史压缩为 800 字以内的简洁要点摘要，仅保留：用户目标、关键文件路径/命令、已确认结论、未决事项。不要寒暄，不要编造。";
    try{
      const p=state.protocol, path=p==="chat"?"/v1/chat/completions":p==="responses"?"/v1/responses":"/v1/messages";
      const wire=MilkWire.encode({model:typeof chatModel==="function"?chatModel():state.model,stream:false,messages:[{role:"user",content:prompt}]},p);
      const r=await requester(path,wire);
      if(!r||r.status<200||r.status>=300||!r.body)return false;
      const j=MilkWire.decode(JSON.parse(r.body));
      const text=String(j?.choices?.[0]?.message?.content||"").trim();
      if(text.length<8)return false;
      chat.contextSummary={upto:plan.evicted,text:text.slice(0,3200),updatedAt:Date.now()};
      if(typeof saveState==="function")saveState();
      return true;
    }catch{return false;}
  }
  function usage(u){if(u)$("usageInfo").textContent=$("usageInfo").textContent.split(" · 实际")[0]+" · 实际 "+(typeof u==="string"?u:JSON.stringify(u))}
  function auth(){return state.protocol==="anthropic"?{token:"",headers:{"x-api-key":state.key,"anthropic-version":"2023-06-01"}}:{token:state.key}}
  function backup(){
    const doc={format:"milkcode-v1",version:"1.4.0",chats:state.chats,memory:state.memory,memories:MilkVault.memories(),localDocs:state.localDocs||[],disabledDocs:state.disabledDocs||[],artifacts:state.artifacts||[]};
    const secrets=[state.key,...state.providers.map(p=>p.key),...state.mcp.servers.map(s=>s.token)].filter(x=>typeof x==="string"&&x.length>=8);
    const text=JSON.stringify(doc,(k,v)=>/^(key|token|authorization|apiKey|password)$/i.test(k)?undefined:typeof v==="string"?secrets.reduce((s,x)=>s.replaceAll(x,"[REDACTED]"),v):v);
    if(!confirm("导出会话、图片和记忆为明文 JSON？对话正文可能含私人信息。"))return;
    const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([text],{type:"application/json"}));a.download="milkcode-"+Date.now()+".json";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  }
  async function restore(e){
    try{const f=e.target.files[0];if(!f||sending)return;if(f.size>128*1024*1024)throw Error("超过 128 MiB");
      const b=JSON.parse(await f.text(),(k,v)=>["__proto__","constructor","prototype"].includes(k)?undefined:v);
      if(b.format!=="milkcode-v1"||typeof b.memory!=="string"||!b.memories||Object.values(b.memories).some(x=>typeof x!=="string")||!Array.isArray(b.chats)||b.chats.some(c=>typeof c.title!=="string"||!Array.isArray(c.messages)||c.messages.some(m=>!["assistant","user","tool","system","error"].includes(m.role)||typeof m.content!=="string")))throw Error("备份结构错误");
      const extra={};
      if(Array.isArray(b.localDocs))extra.localDocs=b.localDocs;
      if(Array.isArray(b.disabledDocs))extra.disabledDocs=b.disabledDocs;
      if(Array.isArray(b.artifacts))extra.artifacts=b.artifacts;
      if(!sending&&confirm(`将用 ${b.chats.length} 个会话替换现有会话和记忆。仅恢复可信备份，建议先导出现有数据。`)){MilkVault.restore({...state,...extra,chats:b.chats,cur:0,memory:b.memory},b.memories);location.reload()}
    }catch(err){alert("恢复失败："+err.message)}finally{e.target.value=""}
  }
  return {init,settings,snapshot,take,content,frame,prepare,maybeSummarize,auth,usage,ready:()=>!busy&&(!files.length||state.vision),hasPictures:()=>files.length>0};
})();
