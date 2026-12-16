import { test } from "node:test"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { createRequire } from "node:module"
import assert from "node:assert/strict"
import { generateKeyPairSync, privateDecrypt, randomBytes } from "node:crypto"
import { seal, capture, signedUpload } from "./capture.mjs"
import { check } from "./verify.cjs"
const {publicKey, privateKey} = generateKeyPairSync("rsa", { modulusLength: 3072 })
const spki = publicKey.export({type:"spki",format:"der"})
const run = "1797410000-"+"a".repeat(32)
const bucket = "test-recovery"
const values = Object.fromEntries(["APP_STAGE","APP_ENV","APP_BASE_URL","APP_PUBLIC_URL","CORS_ALLOWED_ORIGINS","DB_NAME","DB_SCHEMA_MODE","MEDIA_STORE","R2_ENDPOINT","R2_BUCKET","WEBAUTHN_ORIGINS","WEBAUTHN_RP_ID","FIELD_ENCRYPTION_KEY","MFA_ENCRYPTION_KEY","AI_TOKEN_ENCRYPTION_KEY","AUDIT_SEAL_KEY","PUBLIC_PDF_SECRET","PDF_SEAL_P12_BASE64","PDF_SEAL_PASSWORD"].map(k=>[k,"example"]))
Object.assign(values, {
  APP_STAGE:"development", R2_ENDPOINT:"https://"+"a".repeat(32)+".eu.r2.cloudflarestorage.com",
  FIELD_ENCRYPTION_KEY:randomBytes(32).toString("base64"), PDF_SEAL_P12_BASE64:randomBytes(190).toString("base64")
})
const unwrap = buffer => privateDecrypt({key:privateKey,oaepHash:"sha256"},buffer)
const box = seal(values,spki,bucket,run)
test("restores in memory and returns only a receipt", async()=>{
  assert.ok(!box.includes(values.FIELD_ENCRYPTION_KEY))
  assert.notEqual(box,seal(values,spki,bucket,run))
  assert.deepEqual(await check(box,bucket,run,unwrap),{version:1,kind:"kit",sealed:true,run,at:1797410000})
})
test("rejects corrupt, misplaced and wrong-key points",async()=>{
  for(const k of ["data","tag","iv","key"]) {
    const b=JSON.parse(box)
    b[k]=(b[k].startsWith("a")?"b":"a")+b[k].slice(1)
    await assert.rejects(check(JSON.stringify(b),bucket,run,unwrap))
  }
  await assert.rejects(check(box,bucket+"x",run,unwrap))
  await assert.rejects(check(box,bucket,run.replace("a","b"),unwrap))
  await assert.rejects(check(box,bucket,run,async()=>randomBytes(32)))
})
test("rejects missing settings, inherited values, excess fields and other stages",()=>{
  for (const delta of [{APP_STAGE:"production"},{R2_BUCKET:""},{MFA_ENCRYPTION_KEY:"$"+"{{missing}}"},
      {FIELD_ENCRYPTION_KEY:"invalid"},{OTHER:"unauthorised"}])
    assert.throws(()=>seal({...values,...delta},spki,bucket,run))
})

test("both ends accept overlap keys and skip empty fields, without forgiving bad base64",async()=>{
  const first = values.FIELD_ENCRYPTION_KEY
  const ring = first + ", ,," + randomBytes(32).toString("base64url") + "=,"
  await check(seal({...values,FIELD_ENCRYPTION_KEY:ring},spki,bucket,run),bucket,run,unwrap)
  for(const key of [", ,",first.slice(0,-1),first + "!",first + ",!!" + first])
    assert.throws(()=>seal({...values,FIELD_ENCRYPTION_KEY:key},spki,bucket,run))
})

const writer = { ...values, KIT_ACCESS_ID:"exampleid", KIT_ACCESS_SECRET:"exampletest",
  KIT_BUCKET:bucket, KIT_PUBLIC_DER:spki.toString("base64") }
test("conditional PUT matches an independent botocore S3SigV4Auth fixture",()=>{
  const {url,headers} = signedUpload(writer,run,"sealed test object",new Date("2026-12-16T10:11:12Z"))
  assert.equal(url,"https://test-recovery.s3.af-south-1.amazonaws.com/sealed/"+run)
  assert.equal(headers.authorization.split("Signature=")[1],"325891d8b48440973ca8159f484756f79c522f74cb60efc98dfa315043d1cb2a")
  assert.throws(()=>signedUpload({...writer,KIT_BUCKET:"other.test/path"},run,"test"))
})

test("writes only sealed bytes, rejects refused writes and missing checksums",async()=>{
  for(const status of [200,403,412,500]) {
    const send = async (url,init) => {
      assert.equal(init.method,"PUT")
      assert.equal(init.redirect,"error")
      assert.equal(init.headers["if-none-match"],"*")
      assert.equal(init.headers["x-amz-server-side-encryption"],"AES256")
      await check(init.body,bucket,url.split("/").at(-1),unwrap)
      return new Response(null,{status,headers:{"x-amz-checksum-sha256":init.headers["x-amz-checksum-sha256"]}})
    }
    if(status===200) await capture(writer,send)
    else await assert.rejects(capture(writer,send),/upload failed/)
  }
  await assert.rejects(capture(writer,async()=>new Response()),/upload failed/)
})

test("inventory failures log only a fixed stage, never provider messages or restored data", async () => {
  const logs = [], exports = {}
  const local = createRequire(import.meta.url)
  class Client { async send() { throw Error("private provider details") } }
  runInNewContext(readFileSync(new URL("./verify.cjs",import.meta.url),"utf8"), {
    exports, Buffer, console:{ error:(...args)=>logs.push(args) },
    process:{ env:{ KIT_BUCKET:bucket, RECOVERY_BUCKET:"reports", KIT_KEY:"fixture", AWS_REGION:"af-south-1" } },
    require:name=>name==="node:crypto" ? local(name) : { S3Client:Client, KMSClient:Client, ListObjectsV2Command:class {} }
  })
  await assert.rejects(exports.handler({action:"latest"}), {message:"configuration verification failed"})
  assert.deepEqual(logs,[["Configuration verification failed","inventory"]])
})
