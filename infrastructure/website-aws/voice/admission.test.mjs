import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate as flush } from "node:timers/promises";
import { voice } from "../../ava-demo/voice.mjs";
import { previewKey } from "./credential.mjs";
import { admissions, sastDay, superviseReservation, withCheckLease } from "./admission.mjs";

const sdp = "v=0\r\nm=audio 9\r\nm=application 9\r\n";
const host = "test.example";
const ip = "192.0.2.1";
function fixture(overrides={}, onClaim=()=>true, time=1800000000000) {
  let reads = 0;
  let state = {enabled:true,seed:"test",version:1,quotaDay:sastDay(time),used:5,notBefore:0,active:null,recent:{},seen:[],checks:0,reset:0,...overrides};
  const f = admissions({now:()=>time,allowedHosts:[host],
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

test("a normal start needs one read and uncertain ownership never starts a call", async t => {
  const warn = t.mock.method(console, "warn", () => {});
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
  assert.deepEqual(warn.mock.calls.map(c => c.arguments), [ [marker] ]);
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
test("only the owning reservation can release, a lost connection stays locked",async t=>{
  const warn = t.mock.method(console, "warn", () => {});
  const f=fixture();
  const a=await f.ticket(), b=await f.ticket("192.0.2.2");
  const call=await f.handle(f.req(a));
  assert.equal((await f.release("unrelated")).status,409);
  assert.equal((await f.handle(f.req(b,"192.0.2.2"))).status,429);
  f.advance(610000);
  assert.equal((await f.handle(f.req())).status,503);
  assert.deepEqual(warn.mock.calls.map(c => c.arguments), [ [marker] ]);
  assert.equal((await f.release(call.nonce)).status,200);
  assert.equal(f.state.reservedAt,undefined);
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
test("only 24 tickets are issued per minute, with no fixed trial expiry",async()=>{
  const f=fixture();
  for(let i=0;i<24;i++)assert.ok(await f.ticket());
  assert.equal((await f.handle(f.req())).status,429);
  f.advance(60000);
  assert.ok(await f.ticket());
  f.advance(60 * 86400000);
  assert.equal((await f.handle(f.req())).status,200);
});

const midnight = Date.parse("2027-01-31T22:00:00Z");
const marker = "AvaPreviewReservationUnconfirmed";
for (const problem of ["500", "timeout"]) {
  test("a provider " + problem + " alerts without another visitor and holds the slot across midnight", async t => {
    const now = midnight - 1000;
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
    const warnings = [];
    t.mock.method(console, "warn", (...args) => warnings.push(args));
    const f = fixture({}, undefined, now);
    const claim = await f.handle(f.req(await f.ticket()));
    const reserved = structuredClone(f.state);
    assert.equal(reserved.reservedAt, now);
    let starts = 0;
    const open = voice({ key:"test", request:async () => {
      starts++;
      if (problem === "timeout") throw new DOMException("private detail", "TimeoutError");
      return {ok:false, status:500};
    } });
    const waiting = superviseReservation(f, claim, async release => {
      const call = open(sdp, claim.visitor, claim.deadline, release);
      if (problem === "timeout") await assert.rejects(call, { name:"TimeoutError" });
      else assert.equal(await call, null);
    });
    await flush();
    f.advance(75999);
    t.mock.timers.tick(75999);
    assert.deepEqual(await f.handle(f.req()), {status:429});
    assert.equal(warnings.some(args => args.includes(marker)), false);
    f.advance(1);
    t.mock.timers.tick(1);
    await waiting;
    assert.deepEqual(warnings.at(-1), [marker]);
    assert.deepEqual(await f.handle(f.req()), {status:503});
    for (const days of [1, 6, 23]) {
      f.advance(days * 86400000);
      assert.deepEqual(await f.handle(f.req(null, "192.0.2.2")), {status:503});
      assert.deepEqual(f.state, reserved);
    }
    assert.equal(starts, 1);
    assert.equal((await f.release(claim.nonce)).status, 200);
    const next = await f.handle(f.req(await f.ticket()));
    assert.equal(next.status, 200);
    assert.equal(f.state.used, 1);
    assert.equal((await f.release(claim.nonce)).status, 409);
    assert.equal(f.state.active, next.nonce);
  });
}

test("a late confirmed close preserves the count, cooldown and replay records without an alert", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now:1800000000000 });
  const warn = t.mock.method(console, "warn", () => {});
  const f = fixture();
  const claim = await f.handle(f.req(await f.ticket()));
  let close;
  const waiting = superviseReservation(f, claim, async release => { close = release; });
  await flush();
  t.mock.timers.tick(70000);
  f.advance(70000);
  await close();
  await waiting;
  assert.equal(warn.mock.callCount(), 0);
  assert.equal(f.state.used, 6);
  assert.deepEqual(f.state.seen, [claim.nonce]);
  assert.equal(f.state.active, null);
  assert.equal(f.state.claimId, undefined);
  assert.equal(f.state.reservedAt, undefined);
  assert.equal((await f.handle(f.req())).status, 429);
  assert.ok(await f.ticket("192.0.2.2"));
});

test("failed release and legacy or invalid reservation times alert without revealing any details", async t => {
  const warnings = [];
  t.mock.method(console, "warn", (...args) => warnings.push(args));
  for (const release of [async () => { throw Error("private detail"); }, async () => ({status:409})]) {
    await superviseReservation({release}, {nonce:"private", deadline:Date.now()+60000}, close => close());
  }
  for (const reservedAt of [undefined, null, "invalid", 1800000000001]) {
    const f = fixture({active:"private", reservedAt});
    assert.deepEqual(await f.handle(f.req()), {status:503});
    assert.equal(f.state.active, "private");
  }
  assert.deepEqual(warnings, Array(6).fill([marker]));
});

test("a definite provider rejection releases the slot without a closure alarm or refund", async t => {
  const warn = t.mock.method(console, "warn", () => {});
  const f = fixture();
  const claim = await f.handle(f.req(await f.ticket()));
  const open = voice({key:"test", request:async () => ({ok:false, status:400})});
  await superviseReservation(f, claim, release => open(sdp, claim.visitor, claim.deadline, release));
  assert.equal(f.state.active, null);
  assert.equal(f.state.used, 6);
  assert.ok(await f.ticket("192.0.2.2"));
  assert.ok(!warn.mock.calls.some(c => c.arguments.includes(marker)));
});

test("the alarm template watches the supervisor marker and runtime failures and requires an operator topic", async () => {
  const spec = JSON.parse(await readFile(new URL("./runtime.json", import.meta.url), "utf8"));
  const filter = spec.Resources.UnconfirmedMetric.Properties;
  assert.equal(filter.FilterPattern, marker);
  assert.deepEqual(filter.LogGroupName, {Ref:"Logs"});
  const alarm = spec.Resources.ReservationAlarm.Properties;
  assert.deepEqual(alarm.AlarmActions, [{Ref:"OperatorTopicArn"}]);
  assert.equal(spec.Parameters.OperatorTopicArn.Default, undefined);
  const [count] = filter.MetricTransformations;
  const [unconfirmed, errors, sum] = alarm.Metrics;
  assert.deepEqual(unconfirmed.MetricStat.Metric, {Namespace:count.MetricNamespace, MetricName:count.MetricName});
  assert.deepEqual(errors.MetricStat.Metric, {Namespace:"AWS/Lambda", MetricName:"Errors",
    Dimensions:[{Name:"FunctionName", Value:{Ref:"Supervisor"}}]});
  assert.equal(sum.Expression, "SUM([" + unconfirmed.Id + "," + errors.Id + "])");
  assert.equal(alarm.Threshold, 1);
  assert.equal(alarm.EvaluationPeriods, 1);
});

test("twenty starts site-wide reset at midnight SAST, even with concurrent first starts",async()=>{
  const f = fixture({used:19}, undefined, midnight-1);
  const a = await f.ticket("192.0.2.2"), b = await f.ticket("192.0.2.3");
  const last = await f.handle(f.req(await f.ticket()));
  await f.release(last.nonce);
  assert.deepEqual(await f.handle(f.req(null,"192.0.2.2")),{status:429,dailyLimit:true});
  f.advance(1);
  const results = await Promise.all([f.handle(f.req(a,"192.0.2.2")), f.handle(f.req(b,"192.0.2.3"))]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,429]);
  assert.equal(f.state.used,1);
  assert.equal(f.state.quotaDay,sastDay(midnight));
  assert.equal(f.state.seen.length,1);
  assert.deepEqual(f.state.previousSeen,[last.nonce]);
  await f.release(f.state.active);
  assert.equal((await f.handle(f.req())).status,429);
  f.advance(600000);
  assert.equal((await f.handle(f.req())).status,200);
  assert.equal(f.state.used,1);
});

test("midnight preserves an active call and check limits, then the next day discards old nonces",async()=>{
  const f = fixture({},undefined,midnight-1000);
  for(let i=0;i<23;i++) await f.ticket();
  const call = await f.handle(f.req(await f.ticket()));
  f.advance(1000);
  assert.equal((await f.handle(f.req(null,"192.0.2.2"))).status,429);
  assert.equal(f.state.active,call.nonce);
  await f.release(call.nonce);
  assert.equal((await f.handle(f.req(null,"192.0.2.2"))).status,429);
  f.advance(60000);
  assert.ok(await f.ticket("192.0.2.2"));
  assert.equal(f.state.used,0);
  assert.deepEqual(f.state.previousSeen,[call.nonce]);
  f.advance(86400000);
  assert.ok(await f.ticket());
  assert.deepEqual(f.state.previousSeen,[]);
  assert.deepEqual(f.state.recent,{});
});

test("a missing or future quota date never grants a new allowance",async()=>{
  for (const quotaDay of [undefined, sastDay(midnight)+1]) {
    const f=fixture({quotaDay,used:20},undefined,midnight);
    assert.equal((await f.handle(f.req())).status,503);
    assert.equal(f.state.used,20);
  }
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
