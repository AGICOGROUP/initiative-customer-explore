import assert from "node:assert/strict";
import test from "node:test";
import { migrate, openDB } from "../src/db";
import { runnerEventCursor, runnerEventsAfter } from "../src/runner-events";

test("runner event cursor resumes after remote acknowledgements without losing ID precision or crossing runs", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    await db.query("INSERT INTO runs(id,request_key,input) VALUES ('a','a','{}'),('b','b','{}')");
    await db.query(`INSERT INTO events(id,run_id,kind,message,payload) VALUES
      (9,'a','research','short ID','{}'),(9007199254740993,'a','research','first','{}'),
      (9007199254740994,'b','research','another run',null),
      (9007199254740995,'a','research','second',null),
      (9007199254740997,'a','finish','third',null)`);
    assert.equal(await runnerEventCursor(db,"a",0),"0");
    const cursor = await runnerEventCursor(db,"a",2);
    assert.equal(cursor,"9007199254740993");
    const events=await runnerEventsAfter(db,"a",cursor);
    assert.deepEqual(events.map(e=>[e.id,e.message]),[
      ["9007199254740995","second"],["9007199254740997","third"],
    ]);
    assert.deepEqual(await runnerEventsAfter(db,"a",events[1].id),[]);
    assert.deepEqual(await runnerEventsAfter(db,"a",await runnerEventCursor(db,"a",3)),events.slice(1));
    await assert.rejects(runnerEventCursor(db,"a",5),/少于网站已确认/u);
  } finally {
    await db.close();
  }
});
