const assert = require("node:assert/strict");
global.window=global;
const elements={};
global.document={createElement:()=>({append(){}}),getElementById:id=>elements[id]??={append(){},replaceChildren(){},setAttribute(){}}};
require("./ui/agent_engine.js");require("./ui/workbench.js");
async function exercise(stop){
  const chat={messages:[{role:"user",content:"test"}]};global.currentChat=()=>chat;
  let n=0,tools=0,aborted=false;
  Workbench.begin(chat);
  MC.callModel=async()=>++n===1?{toolCalls:[{function:{name:"fixture",arguments:"{}"}}]}:{toolCalls:[],text:"done"};
  MC.executeTool=async()=>{tools++;return {ok:true,output:"ok"}};
  const running=MC.run({chat,messages:[],isAborted:()=>aborted,checkpoint:Workbench.checkpoint,onEvent:e=>{
    Workbench.event(e);if(e.type==="assistant_tool_calls") elements.pauseRun.onclick();
  }});
  await new Promise(r=>setImmediate(r));
  assert.equal(chat.tasks[0].status,"已暂停");assert.equal(tools,0);
  aborted=stop;Workbench.resume();const result=await running;
  assert.equal(result.aborted,stop);assert.equal(tools,stop?0:1);assert.equal(n,stop?1:2);
  Workbench.end(stop?"已停止":"已完成");assert.ok(chat.tasks[0].finished);
}
const timeout=setTimeout(()=>{throw Error("pause deadlock")},3000);
async function approvals(){
  const chat={messages:[]};global.currentChat=()=>chat;global.showTab=()=>{};elements.denyOnce.focus=()=>{};
  Workbench.begin(chat);let calls=0;
  MC.executeTool=async()=>{calls++;return {ok:true,output:"ok"}};
  for(const choice of ["denyOnce","allowOnce","cancel"]){
    let n=0;MC.callModel=async()=>++n===1?{toolCalls:[{function:{name:"mcp__demo__test",arguments:JSON.stringify({value:"fixture-only"})}}]}:{toolCalls:[],text:"done"};
    const run=MC.run({chat,messages:[],onEvent:Workbench.event});await new Promise(r=>setImmediate(r));
    assert.equal(elements.approvalPrompt.hidden,false);
    if(choice==="cancel") Workbench.cancelReview();else elements[choice].onclick();
    await run;assert.equal(calls,choice==="denyOnce"?0:1);assert.equal(elements.reviewArgs.textContent,"");
  }
  assert.equal(Workbench.review("mcp__demo__test",{value:"X".repeat(16001)}),false);
  assert.ok(!elements.auditLog.textContent.includes("fixture-only"));assert.ok(!JSON.stringify(chat.tasks).includes("fixture-only"));
  assert.deepEqual(chat.tasks[0].tools.map(t=>t.status),["失败","成功","失败"]);Workbench.end("完成");
  console.log("PASS MCP reject, approve once, cancel, size limit and audit privacy");
}
exercise(false).then(()=>exercise(true)).then(approvals).then(()=>{clearTimeout(timeout);console.log("PASS pause, resume once, stop while paused")});