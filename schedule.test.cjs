const assert = require("node:assert/strict");
const nodes = {}, chat = {messages:[],schedule:{at:Date.now()+100000,text:"legacy"}}, sent=[];
const make=()=>({children:[],append(...a){this.children.push(...a)},replaceChildren(){this.children=[]},setAttribute(){}});
const el=id=>nodes[id]??=make();
Object.assign(global,{window:global,document:{getElementById:el,createElement:make},currentChat:()=>chat,confirm:()=>true,saveState:()=>true,agentHostInfo:()=>({workspace:"test"}),state:{base:"fixture",key:"x",agent:{enabled:false}},chatModel:()=>"demo",sending:false,send:async (_,text)=>{sent.push(text);return text==="fail"?"失败":"已完成"}});
require("./ui/workbench.js");
function add(text,period=0){el("scheduleText").value=text;el("scheduleTime").value="2099-12-31T10:00";el("schedulePeriod").value=String(period);el("scheduleAdd").onclick()}
const control=(row=0,i=0)=>el("scheduleList").children[row].children[0].children[i];
(async()=>{
  const {tick,draw}=Workbench.schedule;draw();assert.equal(control().textContent,"恢复");control(0,1).onclick();
  add("daily",1);add("weekly",2);const t=chat.schedules[0].at;await tick(t-1);assert.equal(sent.length,0);
  await Promise.all([tick(t),tick(t)]);assert.deepEqual(sent,["daily"]);await tick(t);assert.deepEqual(sent,["daily","weekly"]);
  assert.deepEqual(chat.schedules.map(j=>j.at),[1,7].map(day=>new Date(2100,0,day,10).getTime()));
  assert.equal(chat.scheduleHistory[0].status,"已完成");control().onclick();assert.equal(control().textContent,"恢复");control().onclick();
  control(0,1).onclick();control(0,1).onclick();add("expired");await tick(t+60001);assert.equal(control().textContent,"恢复");
  control().onclick();state.base="changed";await tick(t);assert.equal(sent.length,2);control(0,1).onclick();
  add("fail",1);await tick(t);assert.equal(control().textContent,"恢复");assert.equal(chat.scheduleHistory[0].status,"失败");control(0,1).onclick();
  add("once");global.saveState=()=>false;await tick(t);assert.equal(sent.length,3);assert.equal(chat.schedules[0].at,t);assert.equal(control().textContent,"恢复");
  console.log("PASS migration, queue, deduplication, calendar rollover, pause, cancel, overdue, binding, failure and rollback");
})().catch(e=>{console.error(e);process.exitCode=1});
