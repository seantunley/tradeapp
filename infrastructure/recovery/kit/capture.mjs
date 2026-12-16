// Private scheduled Railway Function. No listener or inherited environment export.
import { createCipheriv, publicEncrypt, randomBytes, randomUUID, constants, createHash } from "node:crypto"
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
function validate(values) {
  if (!values || Object.keys(values).length !== fields.length || values.APP_STAGE !== "development" ||
      fields.some(k => typeof values[k] !== "string" || !values[k].trim() || values[k].startsWith("$"+"{{")) ||
      !/^https:\/\/[a-f0-9]{32}\.eu\.r2\.cloudflarestorage\.com\/?$/.test(values.R2_ENDPOINT) ||
      !values.FIELD_ENCRYPTION_KEY.split(",").every(k => Buffer.from(k.trim(), "base64url").length === 32) ||
      Buffer.from(values.PDF_SEAL_P12_BASE64, "base64").length < 128) throw Error("invalid recovery settings")
}

export function seal(values, spki, bucket, run) {
  validate(values)
  if (!runPattern.test(run) || !bucket) throw Error("invalid destination")
  const body = Buffer.from(JSON.stringify(values))
  if (body.length > 256 * 1024) throw Error("oversize kit")
  const raw = randomBytes(32), iv = randomBytes(12)
  try {
    const key = publicEncrypt({ key: spki, format: "der", type: "spki",
      padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, raw)
    const cipher = createCipheriv("aes-256-gcm", raw, iv)
    cipher.setAAD(Buffer.from(["tradeapp", "development", bucket, run, "1"].join("/")))
    const data = Buffer.concat([cipher.update(body), cipher.final()])
    const b64 = b => b.toString("base64")
    return JSON.stringify({ v: 1, run, key: b64(key), iv: b64(iv), data: b64(data), tag: b64(cipher.getAuthTag()) })
  } finally { raw.fill(0); body.fill(0) }
}

async function capture(e) {
  const values = Object.fromEntries(fields.map(k => [k, e[k]]))
  const run = Math.floor(Date.now()/1000) + "-" + randomUUID().replaceAll("-", "")
  const Bucket = e.KIT_BUCKET
  const Body = seal(values, Buffer.from(e.KIT_PUBLIC_DER, "base64"), Bucket, run)
  const { S3Client, PutObjectCommand } = await import("@aws-sdk/client-s3@3.758.0")
  const client = new S3Client({ region, endpoint: "https://s3.af-south-1.amazonaws.com", maxAttempts: 2,
    credentials: { accessKeyId: e.KIT_ACCESS_ID, secretAccessKey: e.KIT_ACCESS_SECRET } })
  const ChecksumSHA256 = createHash("sha256").update(Body).digest("base64")
  const result = await client.send(new PutObjectCommand({ Bucket, Key: "sealed/"+run, Body,
    ServerSideEncryption: "AES256", IfNoneMatch: "*", ChecksumSHA256 }))
  if (result.ChecksumSHA256 !== ChecksumSHA256) throw Error("checksum")
  console.log("Configuration sealed")
}
if (import.meta.main && typeof Bun !== "undefined") {
  try { await capture(Bun.env) } catch { console.error("Configuration backup failed"); process.exitCode = 1 }
}
