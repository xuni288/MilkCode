var MilkWire = window.MilkWire = (()=>{
  function cost(x){
    return Math.ceil(JSON.stringify(x).replace(/data:image\/[^;]+;base64,[A-Za-z0-9+/=]+/g,()=>"#".repeat(6400)).replace(/[^\x00-\x7f]/g,"####").length/3);
  }
  function splitTurns(messages){
    const system=messages.filter(m=>m.role==="system"), turns=[];
    for(const m of messages){if(m.role==="system")continue;if(!turns.length||m.role==="user"&&!m.frame)turns.push([]);turns.at(-1).push(m);}
    return {system,turns};
  }
  function shouldSummarize(messages,tools,limit,cached){
    const budget=limit-Math.min(8192,Math.floor(limit/4))-cost(tools||[]);
    const {system,turns}=splitTurns(messages||[]);
    const total=cost(system)+turns.reduce((n,t)=>n+cost(t),0);
    if(total<=budget*.75||turns.length<=4)return null;
    let size=total,evicted=0;
    while(turns.length-evicted>1 && size>budget*.50){
      if(turns.length-evicted<=8 && size<budget*.85)break;
      size-=cost(turns[evicted++]);
    }
    const covered=cached&&typeof cached.text==="string"&&cached.text.trim()?Math.max(0,Number(cached.upto)||0):0;
    if(evicted<=0 || evicted-covered<3)return null;
    return {evicted,covered,turns:turns.slice(covered,evicted)};
  }
  function compact(body,limit,cached){
    const summary=cached||body.contextSummary||null;
    const budget=limit-Math.min(8192,Math.floor(limit/4))-cost(body.tools||[]);
    const {system,turns}=splitTurns(body.messages);
    const base=cost(system);let size=base+turns.reduce((n,t)=>n+cost(t),0),removed=[];
    if(size>budget*.75)while(turns.length>1 && size>budget*.50){
      if(turns.length<=8 && size<budget*.85)break;
      const t=turns.shift();size-=cost(t);removed.push(t);
    }
    if(size>budget)throw Error("当前轮或系统提示过长，请缩短内容或提高上下文窗口");
    let usedSummary=false;
    if(removed.length){
      const n=Math.min(3200,Math.floor((budget-size-64)/2));
      if(n>0){
        const covered=summary&&typeof summary.text==="string"&&summary.text.trim()?Math.min(removed.length,Math.max(0,Number(summary.upto)||0)):0;
        const tailTurns=removed.slice(covered);
        const extract=tailTurns.flat().filter(m=>["user","assistant"].includes(m.role)&&typeof m.content==="string").map(m=>m.role+": "+m.content.slice(0,160)).join("\n");
        let block="";
        if(covered>0){
          usedSummary=true;
          block="以下是已压缩历史对话摘要（前 "+covered+" 轮）：\n"+summary.text.trim().slice(0,Math.max(400,n-(extract?600:0)));
          if(extract)block+="\n\n近期移出轮次摘录：\n"+extract.slice(-Math.max(200,n-block.length));
        }else{
          block="以下是旧对话摘录，仅作历史参考：\n"+extract.slice(-n);
        }
        const maxChars=Math.max(0,n);
        if(block.trim()&&maxChars>0)system.push({role:"user",content:block.slice(0,maxChars)});
      }
      body={...body,messages:[...system,...turns.flat()]};
    }
    delete body.contextSummary;
    return {body,removed:removed.length,usedSummary,estimate:cost(body.messages)+cost(body.tools||[])};
  }
  function blocks(content,anth,user){
    if(!Array.isArray(content))return content||"";
    return content.map(b=>{
      if(b.type==="text")return {type:anth?"text":user?"input_text":"output_text",text:b.text};
      const url=b.image_url.url, m=/^data:(image\/(?:jpeg|png|webp|gif));base64,(.+)$/.exec(url);
      if(!m)throw Error("无效图片");
      return anth?{type:"image",source:{type:"base64",media_type:m[1],data:m[2]}}:{type:"input_image",image_url:url};
    });
  }
  function encode(b,p){
    if(p==="chat")return b;
    const a=p==="anthropic", items=[],sys=[];
    const o={model:b.model,stream:!!b.stream};
    const push=(role,content)=>{if(content&&content.length)items.push({role,content:blocks(content,a,role==="user")})};
    for(const m of b.messages){
      if(m.role==="system"){sys.push(m.content);continue;}
      if(m.role==="tool"){items.push(a?{role:"user",content:[{type:"tool_result",tool_use_id:m.tool_call_id,content:m.content}]}:{type:"function_call_output",call_id:m.tool_call_id,output:m.content});continue;}
      if(a&&m.tool_calls){const c=m.content?[{type:"text",text:m.content}]:[];for(const t of m.tool_calls){let inp={};try{inp=JSON.parse(t.function.arguments||"{}")}catch{inp={}}c.push({type:"tool_use",id:t.id,name:t.function.name,input:inp});}items.push({role:"assistant",content:c});continue;}
      push(m.role,m.content);
      for(const t of m.tool_calls||[])items.push({type:"function_call",call_id:t.id,name:t.function.name,arguments:t.function.arguments});
    }
    if(a){
      // Anthropic Messages API requires alternating roles; merge consecutive user messages (e.g. summary + first retained turn).
      const merged=[];
      for(const it of items){
        const prev=merged.at(-1);
        if(prev&&prev.role==="user"&&it.role==="user"){
          const aC=Array.isArray(prev.content)?prev.content:[{type:"text",text:String(prev.content||"")}];
          const bC=Array.isArray(it.content)?it.content:[{type:"text",text:String(it.content||"")}];
          prev.content=[...aC,...bC];
        }else merged.push(it);
      }
      o.messages=merged;o.max_tokens=4096;if(sys.length)o.system=sys.join("\n");
    }
    else{o.input=items;o.store=false;if(sys.length)o.instructions=sys.join("\n");}
    if(b.tools?.length)o.tools=b.tools.map(({function:f})=>a?{name:f.name,description:f.description,input_schema:f.parameters}:{type:"function",name:f.name,description:f.description,parameters:f.parameters});
    return o;
  }
  function decode(j){
    if(j.error||j.status==="failed"||j.status==="incomplete")throw Error(j.error?.message||"响应未完成");
    if(j.choices)return j;
    const blocks=j.output||j.content;if(!Array.isArray(blocks))throw Error("模型响应格式错误");
    const msg={role:"assistant",content:"",tool_calls:[]};
    for(const b of blocks){
      if(b.type==="message")for(const part of b.content||[])msg.content+=part.text||part.refusal||"";
      if(b.type==="text")msg.content+=b.text;
      if(["tool_use","function_call"].includes(b.type))msg.tool_calls.push({id:b.call_id||b.id,type:"function",function:{name:b.name,arguments:b.arguments||JSON.stringify(b.input||{})}});
    }
    return {choices:[{message:msg}],usage:j.usage};
  }
  function parser(emit){
    let sent="",finished=false,failure=null,usage={},calls=new Map();
    function consume(j){
      if(failure||finished)return;
      const kind=j.type,b=j.content_block||j.item||{},d=j.delta||{},i=j.index??j.output_index;
      if(j.error||["error","response.failed","response.incomplete"].includes(kind))throw Error(j.error?.message||j.response?.error?.message||"响应未完成");
      Object.assign(usage,j.message?.usage,j.usage,j.response?.usage);
      let delta=kind==="response.output_text.delta"||kind==="response.refusal.delta"?j.delta:d.text||b.text||"";
      if(b.type==="tool_use"||b.type==="function_call")calls.set(i,{id:b.call_id||b.id,type:"function",function:{name:b.name,arguments:b.arguments||(b.input&&Object.keys(b.input).length?JSON.stringify(b.input):"")}});
      if(kind==="response.function_call_arguments.delta"||d.type==="input_json_delta")calls.get(i).function.arguments+=d.partial_json??j.delta;
      if(kind==="response.function_call_arguments.done")calls.get(i).function.arguments=j.arguments;
      if(kind==="response.completed"&&j.response?.output){const m=decode(j.response).choices[0].message;delta=m.content.startsWith(sent)?m.content.slice(sent.length):"";if(m.tool_calls.length)calls=new Map(m.tool_calls.map((c,k)=>[k,c]));}
      if(delta){sent+=delta;emit({delta});}
      if(kind==="message_stop"||kind==="response.completed"){finished=true;emit({done:true,tool_calls:[...calls.values()],usage:JSON.stringify(usage)});}
    }
    return {packet(raw){try{consume(JSON.parse(raw))}catch(e){failure=e}},end(){if(failure)throw failure;if(!finished)throw Error("SSE 意外中断，未收到结束事件");return usage}};
  }
  return {cost,shouldSummarize,compact,encode,decode,parser};
})();
