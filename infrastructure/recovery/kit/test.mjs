import { test } from "node:test"
import assert from "node:assert/strict"
import { generateKeyPairSync, privateDecrypt, randomBytes } from "node:crypto"
import { seal } from "./capture.mjs"
import { check } from "./verify.cjs"
const {publicKey, privateKey} = generateKeyPairSync("rsa", { modulusLength: 3072 })
const spki = publicKey.export({type:"spki",format:"der"})
const run = "1797410000-"+"a".repeat(32)
const bucket = "test-recovery"
const values = Object.fromEntries(["APP_STAGE","APP_ENV","APP_BASE_URL","APP_PUBLIC_URL","CORS_ALLOWED_ORIGINS","DB_NAME","DB_SCHEMA_MODE","MEDIA_STORE","R2_ENDPOINT","R2_BUCKET","WEBAUTHN_ORIGINS","WEBAUTHN_RP_ID","FIELD_ENCRYPTION_KEY","MFA_ENCRYPTION_KEY","AI_TOKEN_ENCRYPTION_KEY","AUDIT_SEAL_KEY","PUBLIC_PDF_SECRET","PDF_SEAL_P12_BASE64","PDF_SEAL_PASSWORD"].map(k=>[k,"example"]))
Object.assign(values, {
  APP_STAGE:"development", R2_ENDPOINT:"https://"+"a".repeat(32)+".eu.r2.cloudflarestorage.com",
  FIELD_ENCRYPTION_KEY:randomBytes(32).toString("base64url"), PDF_SEAL_P12_BASE64:randomBytes(190).toString("base64")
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
