import { randomUUID } from "node:crypto";
import { DynamoDBClient, GetItemCommand, PutItemCommand, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { SecretsManagerClient, GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";
import WebSocket from "ws";
import { previewKey } from "./credential.mjs";
import { admissions, withCheckLease } from "./admission.mjs";
import { voice } from "../../ava-demo/voice.mjs";
import { liveModel, guided } from "./guide.mjs";

const db = new DynamoDBClient({maxAttempts:2});
const secrets = new SecretsManagerClient({maxAttempts:2});
const TableName = process.env.ALLOWANCE;
const id = {S:"preview"};
const gate = admissions({
  allowedHosts: ["tradeapp.co.za", process.env.PREVIEW_HOST].filter(Boolean),
  async read() {
    const row = (await db.send(new GetItemCommand({TableName, Key:{id}, ConsistentRead:true}))).Item;
    if (!row) return null;
    return {...JSON.parse(row.payload.S), version:Number(row.version.N)};
  },
  async replace(version, doc) {
    try {
      await db.send(new PutItemCommand({
        TableName, Item:{id, version:{N:String(doc.version)}, payload:{S:JSON.stringify(doc)}},
        ConditionExpression:"#v = :before", ExpressionAttributeNames:{"#v":"version"},
        ExpressionAttributeValues:{":before":{N:String(version)}},
      }));
      return true;
    } catch (e) {
      if (e.name === "ConditionalCheckFailedException") return false;
      throw e;
    }
  },
});
// The three admission leases expire after the Lambda timeout. A stale owner cannot
// release a slot reclaimed by another invocation. Paid calls have a separate, non-expiring lock.
async function check(event) {
  const request = randomUUID();
  for (let i = 0; i < 3; i++) {
    const Key = {id:{S:"check-" + i}};
    const who = {S:request};
    try {
      await db.send(new UpdateItemCommand({TableName, Key,
        UpdateExpression:"SET holder = :who, leaseEnd = :end",
        ConditionExpression:"attribute_not_exists(holder) OR leaseEnd < :now",
        ExpressionAttributeValues:{":who":who,":end":{N:String(Date.now()+100000)},":now":{N:String(Date.now())}},
      }));
    } catch (error) {
      if (error.name === "ConditionalCheckFailedException") continue;
      throw error;
    }
    return withCheckLease(() => gate.handle(event), () =>
      db.send(new UpdateItemCommand({TableName, Key, UpdateExpression:"REMOVE holder, leaseEnd",
        ConditionExpression:"holder = :who", ExpressionAttributeValues:{":who":who}})));
  }
  return {status:429};
}
async function getKey() {
  const data = await secrets.send(new GetSecretValueCommand({SecretId:"tradeapp/website/ava-preview", VersionStage:"AWSCURRENT"}));
  return previewKey(data.SecretString);
}

export const handler = awslambda.streamifyResponse(async (event, stream) => {
  let sent = false;
  function send(statusCode, body = {}) {
    if (sent) return;
    sent = true;
    const response = awslambda.HttpResponseStream.from(stream, {statusCode, headers:{
      "Content-Type":"application/json", "Cache-Control":"private, no-store",
      "X-Content-Type-Options":"nosniff", "X-Robots-Tag":"noindex, nofollow",
    }});
    response.write(JSON.stringify(body));
    response.end();
  }
  try {
    // An IAM-only Lambda Invoke, never a URL route. No outbound model requests.
    if (event.operation === "readiness" && !event.requestContext) {
      let stage = "secret";
      try {
        const key = await getKey();
        stage = "counter";
        const row = await db.send(new GetItemCommand({TableName,Key:{id},ConsistentRead:true}));
        send(200,{configured:/^sk-\S{20,}$/.test(key), ledgerPresent:!!row.Item});
      } catch (error) {
        const kind = String(error?.name).replace(/[^A-Za-z]/g, "").slice(0, 50);
        send(503,{stage, kind});
      }
      return;
    }
    const claim = await check(event);
    if (claim.dailyLimit) return send(429, {dailyLimit:true});
    if (!claim.nonce) return send(claim.status, claim.ticket ? {ticket:claim.ticket} : {});
    let key;
    try { key = await getKey(); } catch { key = ""; }
    if (!key || Date.now() + 1000 >= claim.deadline) {
      await gate.release(claim.nonce);
      return send(503);
    }
    let closed;
    const released = new Promise(resolve => { closed = resolve; });
    const release = () => gate.release(claim.nonce).then(closed, () => closed(null));
    const open = voice({key, model:liveModel, instructions:guided,
      connect:(url,opts) => new WebSocket(url,{...opts,perMessageDeflate:false,maxPayload:262144})});
    // Lambda must keep executing past response.end() until the supervisor has closed the call.
    try {
      const sdp = await open(claim.sdp,claim.visitor,claim.deadline,release);
      const ms = claim.deadline - Date.now();
      if (sdp && ms > 1000) send(200,{sdp,ms});
      else send(503);
    } catch { send(503); }
    finally {
      let timer;
      const timeout = new Promise(resolve => { timer = setTimeout(resolve, Math.max(0,claim.deadline + 16000 - Date.now())); });
      await Promise.race([released,timeout]);
      clearTimeout(timer);
      // An ambiguous result retains the reservation for operator review.
    }
  } catch { send(503); }
});
