// AWS Lambda. A manual historical drill cannot publish or overwrite the current receipt.
const { createDecipheriv } = require("node:crypto")
const fields = ["APP_STAGE",
  "APP_ENV",
  "APP_BASE_URL",
  "APP_PUBLIC_URL",
  "CORS_ALLOWED_ORIGINS",
  "DB_NAME",
  "DB_SCHEMA_MODE",
  "MEDIA_STORE",
  "R2_ENDPOINT",
  "R2_BUCKET",
  "WEBAUTHN_ORIGINS",
  "WEBAUTHN_RP_ID",
  "FIELD_ENCRYPTION_KEY",
  "MFA_ENCRYPTION_KEY",
  "AI_TOKEN_ENCRYPTION_KEY",
  "AUDIT_SEAL_KEY",
  "PUBLIC_PDF_SECRET",
  "PDF_SEAL_P12_BASE64",
  "PDF_SEAL_PASSWORD"]
const runPattern = /^[0-9]{10}-[a-f0-9]{32}$/
const region = "af-south-1"
function validRing(value) {
  const keys = value.split(",").map(k => k.trim()).filter(Boolean)
  // core.keyrings.decode expects 32 bytes of padded standard or URL-safe base64.
  return keys.length > 0 && keys.every(k => /^[A-Za-z0-9+/_-]{43}=$/.test(k) && Buffer.from(k, "base64url").length === 32)
}
function validate(values) {
  if (!values || Object.keys(values).length !== fields.length || values.APP_STAGE !== "development" ||
      fields.some(k => typeof values[k] !== "string" || !values[k].trim() || values[k].startsWith("$"+"{{")) ||
      !/^https:\/\/[a-f0-9]{32}\.eu\.r2\.cloudflarestorage\.com\/?$/.test(values.R2_ENDPOINT) ||
      !validRing(values.FIELD_ENCRYPTION_KEY) ||
      Buffer.from(values.PDF_SEAL_P12_BASE64, "base64").length < 128) throw Error("invalid recovery settings")
}

async function check(text, bucket, run, unwrap) {
  if (!runPattern.test(run) || Buffer.byteLength(text) > 400000) throw Error("invalid kit")
  const box = JSON.parse(text)
  const bytes = k => Buffer.from(box[k], "base64")
  if (box.v !== 1 || box.run !== run || bytes("key").length !== 384 ||
      bytes("iv").length !== 12 || bytes("tag").length !== 16) throw Error("invalid envelope")
  const key = await unwrap(bytes("key"))
  let plain
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, bytes("iv"), { authTagLength: 16 })
    decipher.setAAD(Buffer.from(["tradeapp", "development", bucket, run, "1"].join("/")))
    decipher.setAuthTag(bytes("tag"))
    plain = Buffer.concat([decipher.update(bytes("data")), decipher.final()])
    validate(JSON.parse(plain.toString("utf8")))
    return { version: 1, kind: "kit", sealed: true, run, at: Number(run.slice(0,10)) }
  } finally { key.fill(0); if (plain) plain.fill(0) }
}
exports.check = check

async function verify(event, stage) {
  const { S3Client, ListObjectsV2Command, GetObjectCommand, PutObjectCommand } = require("@aws-sdk/client-s3")
  const { KMSClient, DecryptCommand } = require("@aws-sdk/client-kms")
  const s3 = new S3Client({ region }), kms = new KMSClient({ region })
  const { KIT_BUCKET: Bucket, RECOVERY_BUCKET: reports, KIT_KEY: KeyId, AWS_REGION } = process.env
  const historical = Object.hasOwn(event, "run")
  if (AWS_REGION !== region || !Bucket || Bucket === reports || !KeyId ||
      (!historical && event.action !== "latest")) throw Error("bad request")
  async function latest() {
    stage("inventory")
    const page = await s3.send(new ListObjectsV2Command({Bucket, Prefix:"sealed/", MaxKeys: 200}))
    if (page.IsTruncated || !page.Contents?.length) throw Error("inventory unavailable")
    const last = page.Contents.sort((a,b) => b.LastModified - a.LastModified || b.Key.localeCompare(a.Key))[0]
    return last.Key.slice(7)
  }
  const run = historical ? event.run : await latest()
  if (typeof run !== "string" || !runPattern.test(run)) throw Error("invalid point")
  stage("download")
  const item = await s3.send(new GetObjectCommand({Bucket,Key:"sealed/"+run,ChecksumMode:"ENABLED"}))
  if (!(item.ContentLength > 0 && item.ContentLength <= 400000) || !item.ChecksumSHA256) throw Error("invalid object")
  const text = await item.Body.transformToString()
  stage("envelope")
  const receipt = await check(text, Bucket, run, async CiphertextBlob => {
    stage("unwrap")
    const r = await kms.send(new DecryptCommand({ KeyId, CiphertextBlob, EncryptionAlgorithm:"RSAES_OAEP_SHA_256" }))
    stage("decrypt-and-validate")
    return r.Plaintext
  })
  stage("timestamp")
  const age = Date.now()/1000 - receipt.at
  if (age < -60 || Math.abs(receipt.at - item.LastModified.getTime()/1000) > 300) throw Error("invalid time")
  if (!historical) {
    if (age > 26*3600) throw Error("not current")
    const newest = await latest()
    stage("freshness")
    if (run !== newest) throw Error("not current")
    stage("receipt")
    await s3.send(new PutObjectCommand({Bucket:reports,Key:"state/kit.json",Body:JSON.stringify(receipt),
      ContentType:"application/json", CacheControl:"no-store",ServerSideEncryption:"AES256"}))
  }
  return { verified:true, historical, fields:fields.length, at:receipt.at }
}
exports.handler = async event => {
  let stage = "setup"
  try { return await verify(event, name => { stage = name }) } catch {
    console.error("Configuration verification failed", stage)
    throw Error("configuration verification failed")
  }
}
