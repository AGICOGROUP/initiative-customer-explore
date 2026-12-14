import test from "node:test";
import assert from "node:assert/strict";
import {phaseStrip} from "./phase-strip";
test("并行回执乱序也只突出当前阶段",()=>{
 for(const [note,id] of [["正在定位","locate"],["发现渠道 11/13 · 分区补漏","search"],["正在交叉核对","review"],["发现渠道 14/14 · 完成覆盖复查","merge"]]){
 const {nodes}=phaseStrip({job:{note,phase:"discover",status:"running",progress:{}},cards:[]});
 assert.deepEqual(nodes.filter(n=>n.status==="running").map(n=>n.id),[id]);
 }
});
test("名单冻结后逐家找人，结束不留活动节点",()=>{
 const job={note:"",phase:"enrich",status:"running",progress:{}};
 const data={job,cards:[{}]};
 assert.equal(phaseStrip(data).nodes.find(n=>n.status==="running")?.id,"people");
 job.status="done";
 assert.ok(!phaseStrip(data).nodes.some(n=>n.status==="running"));
 assert.equal(phaseStrip(data).nodes[3].status,"skipped");
});
