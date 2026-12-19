const assert=require("node:assert/strict");
global.window=global;require("./ui/automation.js");require("./ui/agent_engine.js");
const a=Automation;
assert.throws(()=>a.flow({name:"test",body:"?bad|x|y"}));
assert.throws(()=>a.flow({name:"test",body:"step\n?broken"}));
assert.throws(()=>a.job({at:10,period:8,text:"demo"}));
assert.throws(()=>a.role({name:"user",prompt:""}));
assert.deepEqual(a.role({name:"a",prompt:"b",key:"ignored"}),{name:"a",prompt:"b"});
assert.equal(a.job({at:1,period:0,text:"test",enabled:true}).enabled,undefined);
(async()=>{
  for (const sample of ['<h2><a href="https://example.org/">Result</a></h2>','<a href="https://example.org/"><h3>Result</h3></a>','<h3><a href="https://example.org/">Result</a></h3>','<a class="result__a" href="https://example.org/">Result</a>']){
    const r=await MC.executeTool("web_search",{query:"milk code"},{searchUrl:"https://example.org/search?q={q}",httpGet:async u=>{assert.ok(u.endsWith("milk%20code"));return {status:200,body:sample}}});
    assert.equal(JSON.parse(r.output)[0].title,"Result");
  }
  console.log("PASS workflow validation, imported fields, four search layouts");
})().catch(e=>{console.error(e);process.exitCode=1});