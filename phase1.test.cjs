const assert=require("node:assert/strict");
global.window=global;require("./ui/wire.js");
const {encode,decode,parser,compact}=MilkWire;
const img={type:"image_url",image_url:{url:"data:image/png;base64,AQID"}};
const body={model:"test",messages:[{role:"system",content:"s"},{role:"user",content:[img]},{role:"assistant",content:"",tool_calls:[{id:"t",function:{name:"test",arguments:"{}"}}]},{role:"tool",tool_call_id:"t",content:"ok"}],tools:[{function:{name:"test",parameters:{type:"object"}}}]};
assert.equal(encode(body,"anthropic").messages[0].content[0].source.data,"AQID");
assert.equal(encode(body,"responses").input[2].call_id,"t");
assert.equal(decode({output:[{type:"message",content:[{text:"ok"}]}]}).choices[0].message.content,"ok");
assert.equal(decode({content:[{type:"tool_use",id:"1",name:"a",input:{}}]}).choices[0].message.tool_calls[0].id,"1");
for(const packets of [[{type:"content_block_start",index:1,content_block:{type:"tool_use",id:"t",name:"test"}},{type:"content_block_delta",index:1,delta:{partial_json:"{}",type:"input_json_delta"}},{type:"message_stop"}],[{type:"response.output_item.added",output_index:2,item:{type:"function_call",call_id:"t",name:"test"}},{type:"response.function_call_arguments.done",output_index:2,arguments:"{}"},{type:"response.completed"}]]){
 const ev=[];const p=parser(x=>ev.push(x));for(const x of packets)p.packet(JSON.stringify(x));p.end();assert.equal(ev.at(-1).tool_calls[0].function.arguments,"{}");
}
assert.throws(()=>parser(()=>{}).end());
const long=Array.from({length:40},(_,i)=>({role:"user",content:i+"测".repeat(200)}));
const result=compact({messages:long},8192);assert.ok(result.removed>0);assert.equal(result.body.messages.at(-1),long.at(-1));assert.equal(long.length,40);
assert.throws(()=>compact({messages:[{role:"user",content:"长".repeat(9000)}]},8192));
console.log("protocols, tools, images, truncation and budget PASS");
// Migration must not remove the old profile before durable commit.
const vm=require("node:vm"),fs=require("node:fs");
function migrate(raw,accept){
  const old=new Map([["milkcode_state_v2",raw],["milkcode.MEMORY.md","保留"]]);
  let db="";const store={Load:()=>db,Save(v){if(accept)db=v;return accept}};
  const w={chrome:{webview:{hostObjects:{sync:{milkStore:store}}}}};
  vm.runInNewContext(fs.readFileSync(__dirname+"/ui/vault.js","utf8"),{window:w,location:{origin:"https://app.milkcode.local"},document:{addEventListener(){}},localStorage:{getItem:k=>old.get(k)??null,removeItem:k=>old.delete(k)}});
  return {old,db,failed:w.MilkVault.failed};
}
for(const [raw,accept] of [["{",true],["{}",false]]){
  const r=migrate(raw,accept);assert.ok(r.failed);assert.equal(r.old.size,2);assert.equal(r.db,"");
}
const migrated=migrate("{}",true);assert.equal(migrated.old.size,0);assert.equal(JSON.parse(migrated.db)["milkcode.MEMORY.md"],"保留");
console.log("migration rollback and commit PASS");

// Exercise actual image bytes and parallel calls rather than placeholder strings.
const png="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const picture={messages:[{role:"user",content:[{type:"image_url",image_url:{url:png}}]}],model:"fixture"};
assert.equal(encode(picture,"responses").input[0].content[0].image_url,png);
assert.equal(encode(picture,"anthropic").messages[0].content[0].source.data,png.split(",")[1]);
const frames=[],parallel=parser(x=>frames.push(x));
for(const i of [0,1])parallel.packet(JSON.stringify({type:"response.output_item.added",output_index:i,item:{type:"function_call",name:"mock",call_id:"id"+i}}));
for(const i of [1,0])parallel.packet(JSON.stringify({type:"response.function_call_arguments.done",output_index:i,arguments:JSON.stringify({i})}));
parallel.packet(JSON.stringify({type:"response.completed"}));parallel.end();
assert.deepEqual(frames.at(-1).tool_calls.map(c=>[c.id,JSON.parse(c.function.arguments).i]),[["id0",0],["id1",1]]);
console.log("PNG and out-of-order parallel tools PASS");
