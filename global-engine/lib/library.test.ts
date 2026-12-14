import assert from "node:assert/strict";
import test from "node:test";
import { openWorkspace } from "../storage";
import { createLibrary } from "./library";
import type { Company } from "./types";

test("archives task rows with independent provenance, and combines all filters before pagination", () => {
  const store = openWorkspace(":memory:");
  try {
    const a = store.insert("discover", "巴西", "水泥厂", 100, 1);
    store.finish(a, "done", "");
    const b = store.insert("discover", "摩洛哥", "石灰厂", 100, 1);
    store.finish(b, "done", "");
    const c: Company = {
      id:"atlas", name:"Atlas", country:"", industry:"", countryCode:"",
      address:"", sites:["São Paulo"], website:"", phones:[], emails:[],
      developments:[], notes:[], sources:[], completeness:0,
      contacts:[{name:"Test Person",title:"CEO",phone:"",email:"",source:"https://api.deepseek.com"}],
    };
    store.save(a, c);
    store.save(b, { ...c, sites:["Casablanca"] });
    for (let i=0;i<33;i++) store.save(a, { ...c, id:"plant-"+i, name:"Plant "+i });
    const read = createLibrary(store.db);
    assert.equal(read(new URLSearchParams({countOnly:"1"})).total, 35);
    const all = read(new URLSearchParams({name:"atlas"}));
    assert.deepEqual(new Set(all.rows?.map(row => row.run)),new Set([a,b]));
    const match = read(new URLSearchParams({country:"巴西",industry:"水泥厂",city:"sao paulo",name:"aTlas"}));
    assert.equal(match.total,1);
    assert.equal(match.rows?.[0].run,a);
    assert.deepEqual(match.rows?.[0].company.contacts,[]);
    const page = read(new URLSearchParams({country:"巴西",offset:"30"}));
    assert.equal(page.total,34);
    assert.equal(page.rows?.length,4);
    assert.deepEqual(new Set(page.industries), new Set(["水泥厂","石灰厂"]));
  } finally {
    store.db.close();
  }
});
