import test from "node:test";
import assert from "node:assert/strict";
import { previewKey } from "./credential.mjs";
import { admissions, withCheckLease } from "./admission.mjs";

const sdp = "v=0\r\nm=audio 9\r\nm=application 9\r\n";
const host = "test.example";
const ip = "192.0.2.1";
function fixture(overrides={}, onClaim=()=>true) {
  let reads = 0;
  let time = 1800000000000;
  let state = {enabled:true,seed:"test",version:1,used:5,notBefore:0,active:null,recent:{},seen:[],checks:0,reset:0,...overrides};
  const f = admissions({now:()=>time,until:time+7200000,allowedHosts:[host],
    read:async()=>{ reads++; return structuredClone(state); }, replace:async(v,doc)=>{
      if (state.version !== v) return false;
      state = doc;
      return doc.active ? onClaim(doc) : true;
    }});
  function req(token,address=ip) {
    return {headers:{"x-ava-host":host,"x-ava-source":address,origin:"https://"+host,"content-type":"application/json"},
      requestContext:{http:{method:token?"POST":"GET"}},rawPath:token?"/ava/start":"/ava/available",
      body:token?JSON.stringify({token,sdp}):undefined};
  }
  return {...f,req,get reads(){return reads;},advance:n=>{time+=n;},get state(){return state;},
    ticket:async address=>(await f.handle(req(null,address))).ticket};
}

for (const outcome of ["timeout", "conditional failure"]) {
  test("recover only the committing invocation after a lost acknowledgement: " + outcome, async () => {
    const f = fixture({}, () => {
      if (outcome === "timeout") throw new Error("lost response");
      return false;
    });
    const req = f.req(await f.ticket());
    const results = await Promise.all([f.handle(req), f.handle(req)]);
    assert.deepEqual(results.map(r=>r.status).sort(), [200,429]);
    const [claim] = results.filter(r=>r.nonce);
    assert.equal(claim.nonce, f.state.active);
    assert.equal(claim.deadline, 1800000060000);
    assert.equal(f.state.used, 6);
    assert.equal(f.state.seen.length, 1);
    assert.ok(f.state.claimId);
    assert.equal((await f.handle(req)).status, 429);
    assert.equal((await f.release(claim.nonce)).status, 200);
    assert.equal(f.state.claimId, undefined);
    assert.equal((await f.handle(f.req(null, "192.0.2.2"))).status, 200);
  });
}

test("a normal start needs one read and uncertain ownership never starts a call", async () => {
  const f = fixture();
  const req = f.req(await f.ticket());
  const before = f.reads;
  assert.equal((await f.handle(req)).status, 200);
  assert.equal(f.reads, before + 1);
  const other = fixture({}, doc => {
    doc.claimId = "another invocation";
    throw new Error("uncertain write");
  });
  assert.deepEqual(await other.handle(other.req(await other.ticket())), {status:503});
  assert.ok(other.state.active);
});

test("an expiring lease cleanup failure cannot discard a paid call reservation", async t => {
  const f = fixture();
  const req = f.req(await f.ticket());
  const warn = t.mock.method(console, "warn", () => {});
  const failCleanup = async () => { throw new Error("temporary failure"); };
  const claim = await withCheckLease(() => f.handle(req), failCleanup);
  assert.equal(claim.status, 200);
  assert.ok(claim.nonce);
  assert.equal(f.state.active, claim.nonce);
  assert.equal(f.state.used, 6);
  assert.equal((await f.handle(f.req(null, "192.0.2.2"))).status, 429);
  assert.equal((await f.release(claim.nonce)).status, 200);
  assert.equal((await f.handle(f.req(null, "192.0.2.2"))).status, 200);
  assert.equal(warn.mock.callCount(), 1);
  await assert.rejects(withCheckLease(async () => { throw new Error("admission failed"); }, failCleanup), /admission failed/);
});

test("an unseeded or paused deployment cannot start a new trial",async()=>{
  const f=fixture({enabled:false});
  assert.equal((await f.handle(f.req())).status,503);
  const g=admissions({read:async()=>null,allowedHosts:[host]});
  assert.equal((await g.handle(f.req())).status,503);
  const cooling=fixture({notBefore:1800000600000});
  assert.equal((await cooling.handle(cooling.req())).status,503);
});
test("the last start can only be reserved once even under contention",async()=>{
  const f=fixture({used:19});
  const a=await f.ticket(), b=await f.ticket("192.0.2.2");
  const results=await Promise.all([f.handle(f.req(a)),f.handle(f.req(b,"192.0.2.2"))]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,429]);
  assert.equal(f.state.used,20);
  const win=results.find(r=>r.status===200);
  assert.equal(win.deadline,1800000060000);
  await f.release(win.nonce);
  assert.equal((await f.handle(f.req(null,"192.0.2.3"))).status,429);
});
test("only the owning reservation can release, a lost connection stays locked",async()=>{
  const f=fixture();
  const a=await f.ticket(), b=await f.ticket("192.0.2.2");
  const call=await f.handle(f.req(a));
  assert.equal((await f.release("unrelated")).status,409);
  assert.equal((await f.handle(f.req(b,"192.0.2.2"))).status,429);
  f.advance(610000);
  assert.equal((await f.handle(f.req())).status,429);
  assert.equal((await f.release(call.nonce)).status,200);
  assert.equal((await f.handle(f.req())).status,200);
});
test("short calls retain a ten-minute address cooldown",async()=>{
  const f=fixture(), call=await f.handle(f.req(await f.ticket()));
  await f.release(call.nonce);
  f.advance(599999);
  assert.equal((await f.handle(f.req())).status,429);
  f.advance(1);
  assert.equal((await f.handle(f.req())).status,200);
  assert.equal(f.state.used,6);
  assert(!JSON.stringify(f.state).includes(ip));
});
test("rejects altered, expired and wrong-address tickets, bad origins and video",async()=>{
  const f=fixture(), token=await f.ticket();
  assert.equal((await f.handle(f.req(token,"192.0.2.2"))).status,403);
  const event=f.req(token);
  event.headers.origin="https://another.example";
  assert.equal((await f.handle(event)).status,403);
  const video=f.req(token);video.body=JSON.stringify({token,sdp:sdp+"m=video 9\r\n"});
  assert.equal((await f.handle(video)).status,400);
  assert.equal((await f.handle(f.req(token.slice(0,-1)+(token.endsWith("0")?"1":"0")))).status,403);
  f.advance(120001);
  assert.equal((await f.handle(f.req(token))).status,403);
  assert.equal(f.state.used,5);
});
test("a full minute must fit and only 24 tickets are issued per minute",async()=>{
  const f=fixture();
  for(let i=0;i<24;i++)assert.ok(await f.ticket());
  assert.equal((await f.handle(f.req())).status,429);
  f.advance(60000);
  assert.ok(await f.ticket());
  f.advance(7080000);
  assert.equal((await f.handle(f.req())).status,503);
});

test("read a single preview key without treating arbitrary secret text as a credential", () => {
  const value = "sk-" + "x".repeat(30);
  for (const input of [value, JSON.stringify({OPENAI_API_KEY:value}), "{OPENAI_API_KEY:" + value + "}"]) {
    assert.equal(previewKey(input), value);
  }
  for (const input of [null, "bad", "{}", '{"other":"'+value+'"}', "{OPENAI_API_KEY:" + value + ",x:1}"]) {
    assert.equal(previewKey(input), "");
  }
});
