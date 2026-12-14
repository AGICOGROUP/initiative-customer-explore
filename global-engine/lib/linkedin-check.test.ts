import test from "node:test";
import assert from "node:assert/strict";
import {linkedinCheck} from "./linkedin-check";
const check=(...queries:string[])=>linkedinCheck([JSON.stringify({type:"search",queries})],["Ana Melo"]);
test("领英企业与个人公开页分别查，泛词和混合检索不能冒充已覆盖",()=>{
 const a="site:linkedin.com/company Atlas",b="site:br.linkedin.com/in Atlas Diretor";
 assert.equal(check("linkedin",a+" "+b).complete,false);
 assert.equal(check(b).complete,false);
 assert.equal(check(a,b).complete,true);
 assert.equal(check(a,b,"Ana Melo").targeted,false);
 assert.equal(check(a,b,"Ana Melo email Atlas").targeted,true);
});
