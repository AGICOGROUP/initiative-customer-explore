import assert from "node:assert/strict";
import { test } from "node:test";
import { codexOutputSchema, SearchLimitError, type agent } from "../src/agent";
import { migrate, openDB } from "../src/db";
import { inputSchema, type Dossier } from "../src/domain";
import { coverageSources, proReceiptSchema, proRequestSchema, repairProReceipt, runProResearch } from "../src/pro-workflow";
import { customerSummaries } from "../src/customer-summary";
import { applyProCompanyChannels } from "../src/pro-company-channels";
import { researchProgress } from "../src/research-progress";
import { defaultResearchWorkflow } from "../src/research-workflow";
import { Store } from "../src/store";
import { Worker } from "../src/worker";

const input = inputSchema.parse({mode:"discover_contacts",country:"Fixture market",type:"Cement plants",product:"Cement manufacturing",target:1,minutes:2});

test("only eligible new cement discovery uses Pro; other targets and explicit strategies are preserved", () => {
  assert.equal(defaultResearchWorkflow(input).workflow,"customer-explore-pro");
  assert.equal(defaultResearchWorkflow({...input,type:"",product:"水泥设备",notes:"查当地实际经营的水泥厂"}).workflow,"customer-explore-pro");
  assert.equal(defaultResearchWorkflow({...input,type:"Cement Australia",product:"水泥生产线"}).workflow,"customer-explore-pro");
  assert.equal(defaultResearchWorkflow({...input,type:"熟料生产企业"}).workflow,"customer-explore-pro");
  assert.equal(defaultResearchWorkflow({...input,type:"Cement and clinker manufacturing plants"}).workflow,"customer-explore-pro");
  for (const type of ["混凝土搅拌站","混凝土与水泥厂","Construction contractors","Garden tools"]) {
    const fallback = defaultResearchWorkflow({...input,type});
    assert.equal(fallback.workflow,undefined);
    assert.equal(fallback.profileStrategy,"report_first_review");
  }
  assert.equal(defaultResearchWorkflow({...input,workflow:"customer-explore-plus"}).workflow,"customer-explore-plus");
  assert.equal(defaultResearchWorkflow({...input,profileStrategy:"report_first"}).profileStrategy,"report_first");
  assert.equal(defaultResearchWorkflow({...input,mode:"refresh"}).workflow,undefined);
  assert.deepEqual(coverageSources(["自报达标 50 家 [监管原文](https://fixture-manufacturer.example/report)",
    "https://fixture-manufacturer.example/report", "https://office.local/internal"]),
    ["https://fixture-manufacturer.example/report"]);
});

test("Pro claims one research receipt, stores multiple real plants under one operator and preserves unproven plants as pending", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const id = (await store.submitRun("pro-fixture",defaultResearchWorkflow(input))).id;
    const name = "Fixture Cement Manufacturing Ltd";
    const url = "https://fixturecementmanufacturing.example/plants";
    const site = (nameOfSite:string, action:string)=>({site:nameOfSite,address:"",process:"grinding",scope:"network",
      date:"",capacity:"",operatorQuote:"",sourceUrl:url,quote:`${name} ${action} the ${nameOfSite} cement grinding plant.`});
    const linked = (place:string)=>({...site(place,"operates"),
      operatorQuote:`Facility: ${place}. Permittee: ${name}.`,
      quote:`The ${place} cement grinding plant produces cement.`});
    const good = linked("Lakeview");
    const wrong = linked("Hilltop");
    const sites = [site("Eastport","operates"),site("Northport","operates"),site("Westport","plans to build"),good,wrong];
    const buyer = "Ari Example", title = "Procurement Manager", work = "+1 202 555 0128", office = "+1 202 555 0147";
    const workEmail = "ari.example@fixture-manufacturer.example";
    const workLine = `${name} · ${buyer} · ${title} · Work phone: ${work}`;
    const emailLine = `${name} · ${buyer} · ${title} · Work email: ${workEmail}`;
    const secondRole = `${name} · Mae Example · Plant Manager`;
    const firstAddress = "150 Forge Road, Fixture City";
    const secondAddress = "45 Park Road, Fixture City";
    const profile = `${name} operates several cement manufacturing and grinding facilities in Fixture City.`;
    const officeLine = `${name} company switchboard: ${office}`;
    const issuer = `Legal name: ${name}`;
    const exactSite = new URL("/",url).href;
    const officialMail = "contact@fixturecementmanufacturing.example";
    const siteProof = `Official website for ${name} is ${exactSite}.`;
    const mailProof = `Headquarters of ${name} contact office: ${officialMail}.`;
    const official = [issuer,siteProof,mailProof,...sites.slice(0,3).map(s=>s.quote),good.operatorQuote,good.quote,
      wrong.operatorQuote,"New operator: A Separate Cement Company Ltd.",wrong.quote,workLine,emailLine,officeLine,secondRole,
      `${name} registered office: ${firstAddress}`,`${name} business office: ${secondAddress}`,profile].join("\n");
    const field = (field:string,value:string,person:string,quote:string,purpose:string)=>({
      field,value,name:person,quote,purpose,sourceUrl:url,date:"",entityQuote:issuer,contextQuote:"",
    });
    const fields = [field("office",office,"",officeLine,"公司总机")];
    let invoked = 0;
    const invoke: typeof agent = async (_prompt,schema,_signal,_event,options) => {
      invoked++;
      assert.equal(schema,proRequestSchema);
      assert.equal(options?.requireSearch,true);
      assert.equal(options?.delegateCompany,undefined);
      assert.equal(options?.publicDiscoverySearch,true);
      assert.match(_prompt,/首批快速回执：最多 3 家/);
      assert.match(_prompt,/不等待补齐非硬条件字段/);
      const cite=(quote:string)=>({sourceUrl:url,quote,entityQuote:issuer,contextQuote:""});
      const envelope={companies:[{...candidate(name,"Eastport"),sites,fields,
        website:{value:exactSite,owner:name,sourceUrl:url,quote:siteProof,scope:"company"},
        company_email:{value:officialMail,owner:name,sourceUrl:url,quote:mailProof,scope:"company"},
        addresses:[{value:firstAddress,type:"registered",...cite(`${name} registered office: ${firstAddress}`)},
          {value:secondAddress,type:"office",...cite(`${name} business office: ${secondAddress}`)}],
        company_profile:{value:profile,...cite(profile)},
        contacts:[{name:buyer,title,evidence:cite(workLine),
          work_phone:{value:work,...cite(workLine)},work_email:{value:workEmail,...cite(emailLine)}},
          {name:"Mae Example",title:"Plant Manager",evidence:cite(secondRole),work_phone:null,work_email:null}]}],
        coverage:"围绕公开厂址经营资料",nextDirections:[]};
      await options?.observeOutput?.(envelope,"structured-fixture");
      return schema.parse(envelope);
    };
    const worker = new Worker(store,null,undefined,undefined,1,invoke,undefined,()=>async()=>({
      title:name,url,text:official,links:[],
    }));
    await worker.tick(id);
    assert.equal(invoked,1);
    const cards = await store.cards(id) as {dossier:Dossier}[];
    const events = await store.events(id) as {kind:string;payload:unknown}[];
    assert.equal(cards.length,1);
    assert.equal((await store.run(id))?.status,"completed");
    assert.deepEqual(cards[0].dossier.discoveryResult?.facilities?.map(s=>s.status),["operating","operating","pending","operating","pending"]);
    assert.equal(events.some(e=>["first_round_submitted","source_review","key_contact_started"].includes(e.kind)),false);
    const contacts = cards[0].dossier.keyContacts?.people;
    assert.deepEqual(contacts?.find(p=>p.name===buyer)?.channels.map(c=>c.channel).sort(),[work,workEmail].sort());
    assert.deepEqual(contacts?.find(p=>p.name==="Mae Example")?.channels,[]);
    assert.deepEqual(cards[0].dossier.addresses.map(a=>a.address).sort(),[firstAddress,secondAddress].sort());
    assert.equal(customerSummaries(cards.map(card=>({...card,id:"fixture"})))[0].profile,profile);
    assert.ok(cards[0].dossier.disclosures?.some(item=>item.field==="office" && item.value===office));
    const traced=events.find(e=>e.kind==="pro_company_saved")?.payload as {
      companyId:string;channels:{field:string;acceptedSource:string;reason:string}[];
    };
    assert.deepEqual(traced.channels.map(({field,acceptedSource})=>[field,acceptedSource]),
      [["website",url],["company_email",url]]);
    assert.equal(researchProgress(events,cards).workflow,"customer-explore-pro");
    assert.equal(researchProgress(events,cards).eligible,1);
    const stored=(await db.query<{ envelope:{companies:{company_id:unknown}[]}; companies:{company_id:string; contacts:unknown[]}[] }>(
      "SELECT envelope,companies FROM pro_batch_receipts WHERE run_id=$1",[id])).rows[0];
    assert.equal(stored.envelope.companies[0].company_id,null);
    assert.ok(stored.companies[0].company_id);
    assert.equal(stored.companies[0].contacts.length,2);
  } finally {
    await db.close();
  }
});

const stopInput = defaultResearchWorkflow({...input,target:50});
const candidate = (name: string, site: string) => ({
  name, city:"Fixture City", aliases:[], parent:"", registry:"", registration:"",
  company_id:null,website:null,company_email:null,company_profile:null,addresses:[],contacts:[],
  registrationProof:{sourceUrl:"",quote:""}, contactGap:"", facts:[], fields:[], projects:[],
  sites:[{site,address:"",process:"grinding",scope:"pending",date:"",capacity:"",operatorQuote:"",
    sourceUrl:"https://fixture.example/directory",quote:name+" lists "+site+" as a grinding facility."}],
});
const round = (n:number, companies: unknown[] = []) => ({
  companies, coverage:"Isolated receipt", nextDirections:["Remaining independent direction "+n],
});
const fixtureReader = () => async () => ({
  title:"Fixture public source",url:"https://fixture.example/directory",text:"Reference does not prove current operation.",links:[],
});
async function stopFixture(work:(store:Store,id:string)=>Promise<void>){
  const db=await openDB(":memory:");
  try {
    await migrate(db);
    const store=new Store(db);
    const id=(await store.submitRun("pro-stop-test",stopInput)).id;
    await work(store,id);
  } finally { await db.close(); }
}
const runWith = (store:Store, invoke:typeof agent, deadline?:number) =>
  new Worker(store,null,undefined,deadline,1,invoke,undefined,fixtureReader);

test("Pro reports the first saved company before the next one and keeps phase timings",async()=>{
  await stopFixture(async(store,id)=>{
    const names=["Alpha Cement Limited","Beta Cement Limited"];
    const companies=names.map(name=>candidate(name,name+" site"));
    const invoke:typeof agent=async(_prompt,schema)=>schema.parse({
      companies,coverage:"Public register fixture",nextDirections:[],
    });
    await runWith(store,invoke).tick(id);
    const events=await store.events(id) as {kind:string;payload:Record<string,unknown>|null}[];
    const saved=events.flatMap((event,index)=>event.kind==="pro_company_saved"?[index]:[]);
    assert.equal(saved.length,2);
    assert.ok(events.slice(saved[0]+1,saved[1]).some(event=>event.kind==="discovery" && event.payload?.count===1));
    assert.ok(events.some(event=>event.kind==="pro_batch_receipt_parsed" &&
      typeof event.payload?.discoveryMs==="number" && event.payload.discoveryMs>=0));
    assert.ok(events.some(event=>event.kind==="pro_batch_verified" &&
      typeof event.payload?.verificationMs==="number" && event.payload.verificationMs>=0));
  });
});

test("strict provider envelope requires the canonical company arrays and repairs historical rows",()=>{
  const wire=JSON.parse(codexOutputSchema(proRequestSchema));
  assert.equal(wire.type,"object");
  assert.equal(wire.properties.companies.type,"array");
  const requireAll = (schema:any) => {
    if (schema.properties) {
      assert.deepEqual(Object.keys(schema.properties).sort(),[...schema.required].sort());
      Object.values(schema.properties).forEach(requireAll);
    }
    if (schema.items) requireAll(schema.items);
    schema.anyOf?.forEach(requireAll);
  };
  requireAll(wire);
  assert.deepEqual(wire.properties.companies.items.required.slice(-6),
    ["company_id","website","company_email","addresses","company_profile","contacts"]);
  const report: string[]=[];
  const value=repairProReceipt({companies:[{name:"Broken extra fields LLC",website:{bad:1}},false,
    {...candidate("Legal Site Ltd","N"), facts:[{category:"not permitted"}]}],
    coverage:"coverage",nextDirections:[true,"next independent"]}, where=>report.push(where));
  const parsed=proReceiptSchema.parse(value);
  assert.equal(parsed.companies.length,2);
  assert.equal(parsed.companies[0].website,null);
  assert.equal(parsed.companies[1].sites.length,1);
  assert.deepEqual(parsed.nextDirections,["next independent"]);
  assert.deepEqual(report,["website","company","facts"]);
});

test("a timed-out verification preserves company evidence already read and does not count a complete batch",async()=>{
  await stopFixture(async(store,id)=>{
    const owner="Example Industrial Cement Ltd", url="https://exampleindustrialcement.example/contact";
    const office="contact@industrial-cement.example";
    const quote=owner+" registered office and corporate contact: "+office;
    const channel=(value:string)=>({owner,value,scope:"company",quote,sourceUrl:url});
    const record={...candidate(owner,"N"),website:channel("https://exampleindustrialcement.example/"),company_email:channel(office)};
    const reader: typeof import("../src/historical-research/evidence").createPublicReader = ()=>async (source,signal)=>{
      if (source===url) return {title:owner,text:quote,url,links:[]};
      return new Promise((_resolve,reject)=>signal.addEventListener("abort",()=>reject(signal.reason),{once:true}));
    };
    const invoke:typeof agent=async(_prompt,schema,_signal,_event,options)=>{
      const envelope=round(1,[record]);
      await options?.observeOutput?.(envelope,"fixture-sha");
      return schema.parse(envelope);
    };
    await new Worker(store,null,undefined,Date.now()+1200,1,invoke,undefined,reader).tick(id);
    const run = await store.run(id);
    assert.equal(run.status,"partial");
    assert.equal(run.checkpoint.pro.completedBatches??0,0);
    assert.equal(run.checkpoint.pro.done,0);
    assert.ok(run.checkpoint.pro.receipt);
    const projected=customerSummaries(await store.cards(id) as never);
    assert.equal(projected[0].contactFillWebsite,"https://exampleindustrialcement.example/");
    assert.deepEqual(projected[0].contactFillOfficeEmails,[office]);
    const stored=(await store.db.query<any>("SELECT envelope,companies FROM pro_batch_receipts WHERE run_id=$1",[id])).rows[0];
    assert.equal(stored.envelope.companies[0].name,owner);
    assert.equal(stored.companies[0].company_email.value,office);
  });
});

test("a parent or directory cannot declare its own website and email for the target legal entity",()=>{
  const name="Northern Kiln Cement Ltd";
  for (const [owner,host] of [["Global Kiln Group","global-kiln-group.example"],["Cement Depot Directory","cement-depot-directory.example"]]) {
    const url="https://"+host+"/", mail="office@"+host;
    const quote=owner+" official website: "+host+". "+name+" is listed. "+owner+" headquarters contact: "+mail;
    const channel=(value:string)=>({owner:name,value,scope:"company" as const,sourceUrl:url,quote});
    const d={name,website:"",contacts:[],disclosures:[]} as unknown as Dossier;
    const projected=applyProCompanyChannels(d,{website:channel(url),company_email:channel(mail)},
      new Map([[url,{url,title:owner,text:quote,links:["mailto:"+mail]}]]));
    assert.equal(projected.website,"");
    assert.equal(projected.disclosures?.some(item=>item.officialCompanyChannel),false);
  }
});

test("five completed empty batches stop with zero confirmed and directions left", async () => {
  await stopFixture(async (store,id)=>{
    let calls=0;
    const invoke:typeof agent=async (_prompt,schema)=>schema.parse(round(++calls));
    const worker=runWith(store,invoke);
    await worker.tick(id);
    const run=await store.run(id);
    assert.equal(calls,5);
    assert.equal(run.status,"partial");
    assert.equal(run.checkpoint.pro.completedBatches,5);
    assert.equal(run.checkpoint.pro.noNewBatches,5);
    assert.equal(run.checkpoint.pro.remaining.length,1);
    assert.match(run.summary,/0\/50 家.*连续 5 个已完成批次/);
    // A restart after writing the final checkpoint must not run batch six.
    await store.db.query("UPDATE runs SET status='queued' WHERE id=$1",[id]);
    await worker.tick(id);
    assert.equal(calls,5);

    // The usual explicit Continue creates a different task with the old
    // checkpoint. That new task may investigate the untried directions.
    const child=crypto.randomUUID();
    await store.ensureRun(child,stopInput,id);
    let childCalls=0;
    await runWith(store,async (_prompt,schema)=>{
      childCalls++;
      return schema.parse({companies:[],coverage:"",nextDirections:[]});
    }).tick(child);
    assert.equal(childCalls,1);
  });
});

test("same company and new plants do not reset the streak, but a new pending company does", async () => {
  await stopFixture(async (store,id)=>{
    let calls=0;
    const invoke:typeof agent=async (_prompt,schema)=>{
      const batch=++calls;
      const name=batch===6 ? "Second Fixture Cement Ltd" : "First Fixture Cement Ltd";
      return schema.parse(round(batch,[candidate(name,"New Facility "+batch)]));
    };
    await runWith(store,invoke).tick(id);
    const run=await store.run(id);
    assert.equal(calls,11);
    assert.equal(run.checkpoint.pro.noNewBatches,5);
    assert.equal(run.checkpoint.pro.completedBatches,11);
    const cards = await store.cards(id) as {dossier:Dossier}[];
    assert.equal(cards.length,2);
    assert.equal(cards.find(c=>c.dossier.name==="First Fixture Cement Ltd")?.dossier.discoveryResult?.facilities?.length,10);
    assert.match(run.summary,/0\/50 家.*连续 5 个已完成批次/);
  });
});

test("resuming a receipt counts using its original baseline, including IDs saved before restart", async () => {
  await stopFixture(async (store,id)=>{
    const first = candidate("First Fixture Cement Ltd","North");
    await runWith(store,async (_prompt,schema)=>
      schema.parse({companies:[first],coverage:"",nextDirections:[]})).tick(id);
    const previous=await store.run(id);
    // Recreate the checkpoint after the first item of batch four was saved.
    await store.checkpoint(id,{pro:{...previous.checkpoint.pro,
      batch:4,completedBatches:3,done:1,noNewBatches:4,streakRunId:id,
      receipt:round(4,[first]),batchStartIds:[],
    }});
    await store.db.query("UPDATE runs SET status='queued' WHERE id=$1",[id]);
    let calls=0;
    await runWith(store,async (_prompt,schema)=>schema.parse(round(4 + ++calls))).tick(id);
    assert.equal(calls,5);
    const recovered=await store.run(id);
    assert.equal(recovered.checkpoint.pro.completedBatches,9);
    assert.equal(recovered.checkpoint.pro.noNewBatches,5);
    assert.equal((await store.cards(id)).length,1);
  });
});

test("interrupted and budget-limited rounds do not consume the fifth completed batch", async () => {
  for (const cause of ["error","timeout","cancel","budget"] as const) {
    await stopFixture(async (store,id)=>{
      await store.checkpoint(id,{pro:{batch:4,completedBatches:4,done:0,noNewBatches:4,streakRunId:id,
        remaining:["Fifth eligible direction"],tried:[],coverage:[]}});
      let calls=0;
      const invoke:typeof agent=async (_prompt,_schema,signal)=>{
        calls++;
        if(cause==="budget") throw new SearchLimitError(40,round(5,[candidate("Partial Fixture Cement Ltd","West")]));
        if(cause==="cancel") await store.db.query("UPDATE runs SET cancel_requested=true WHERE id=$1",[id]);
        if(cause==="timeout" || cause==="cancel") {
          if(!signal.aborted) await new Promise<void>(resolve=>signal.addEventListener("abort",()=>resolve(),{once:true}));
          signal.throwIfAborted();
        }
        throw Error("isolated failure");
      };
      await runWith(store,invoke,cause==="timeout"?Date.now()+250:undefined).tick(id);
      assert.equal(calls,1);
      const run=await store.run(id);
      assert.equal(run.checkpoint.pro.completedBatches,4);
      assert.equal(run.checkpoint.pro.noNewBatches,4);
      assert.doesNotMatch(run.summary,/连续 5 个已完成批次/);
      if(cause==="budget") {
        assert.equal((await store.cards(id)).length,1);
        assert.match(run.summary,/达到工具预算/);
      }
      if(cause==="cancel") assert.equal(run.status,"cancelled");
      if(cause==="timeout") assert.match(run.summary,/时间已到/);
      if(cause==="error") assert.match(run.summary,/执行错误/);
    });
  }
});

test("cancel or timeout after the final company write keeps that receipt uncounted", async () => {
  for(const cause of ["cancel","timeout"] as const){
    await stopFixture(async(store,id)=>{
      const seed=candidate("Existing Fixture Cement Ltd","North");
      const worker=runWith(store,async(_prompt,schema)=>schema.parse({companies:[seed],coverage:"",nextDirections:[]}));
      await worker.tick(id);
      const old=await store.run(id);
      await store.checkpoint(id,{pro:{...old.checkpoint.pro,batch:5,completedBatches:5,done:0,
        noNewBatches:4,streakRunId:id,remaining:["Sixth independent direction"]}});
      const abort=new AbortController();
      const checkpoint=store.checkpoint.bind(store);
      store.checkpoint=async(taskId,data)=>{
        await checkpoint(taskId,data);
        const pro=(data as {pro?: {batch:number;done:number;receipt?:unknown}}).pro;
        if(pro?.batch!==6 || pro.done!==1 || !pro.receipt)return;
        if(cause==="cancel"){
          await store.db.query("UPDATE runs SET cancel_requested=true WHERE id=$1",[id]);
        }else abort.abort(new DOMException("Test timeout","TimeoutError"));
      };
      await runProResearch({store,run:await store.run(id),signal:abort.signal,stage:async()=>{},
        invoke:async(_prompt,schema)=>schema.parse(round(6,[candidate(seed.name,"South")])),read:fixtureReader()});
      const final=await store.run(id);
      assert.equal(final.checkpoint.pro.noNewBatches,4);
      assert.equal(final.checkpoint.pro.completedBatches,5);
      assert.equal(final.checkpoint.pro.done,1);
      assert.ok(final.checkpoint.pro.receipt);
      assert.doesNotMatch(final.summary,/连续 5 个已完成批次/);
      assert.equal(final.status,cause==="cancel"?"cancelled":"partial");
      const cards=await store.cards(id) as {dossier:Dossier}[];
      assert.equal(cards.length,1);
      assert.equal(cards[0].dossier.discoveryResult?.facilities?.length,2);
    });
  }
});
