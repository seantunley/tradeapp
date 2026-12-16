// Private scheduled Railway Function. No listener or inherited environment export.
import { createCipheriv, publicEncrypt, randomBytes, randomUUID, constants, createHash, createHmac } from "node:crypto"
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

// A single conditional PUT to a generated bucket. No package resolution in the writer.
export function signedUpload(e, run, body, now = new Date()) {
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(e.KIT_BUCKET ?? "") || !runPattern.test(run) ||
      !/^[a-zA-Z0-9]+$/.test(e.KIT_ACCESS_ID ?? "") || !e.KIT_ACCESS_SECRET) throw Error("invalid upload settings")
  const host = e.KIT_BUCKET + ".s3." + region + ".amazonaws.com"
  const path = "/sealed/" + run
  const time = now.toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z"
  const day = time.slice(0, 8)
  const scope = [day, region, "s3", "aws4_request"]
  const hash = text => createHash("sha256").update(text).digest()
  const digest = hash(body)
  const headers = {
    "if-none-match": "*",
    "x-amz-checksum-sha256": digest.toString("base64"),
    "x-amz-content-sha256": digest.toString("hex"),
    "x-amz-date": time,
    "x-amz-server-side-encryption": "AES256"
  }
  const signed = { host, ...headers }
  const names = Object.keys(signed).sort()
  const canonical = names.map(name => name + ":" + signed[name] + "\n").join("")
  const request = ["PUT", path, "", canonical, names.join(";"), digest.toString("hex")].join("\n")
  const algorithm = "AWS4-HMAC-SHA256"
  const message = [algorithm, time, scope.join("/"), hash(request).toString("hex")].join("\n")
  const hmac = (key, value) => createHmac("sha256", key).update(value).digest()
  const key = scope.reduce(hmac, "AWS4" + e.KIT_ACCESS_SECRET)
  const signature = hmac(key, message).toString("hex")
  headers.authorization = algorithm + " Credential=" + e.KIT_ACCESS_ID + "/" + scope.join("/") +
    ", SignedHeaders=" + names.join(";") + ", Signature=" + signature
  return { url: "https://" + host + path, headers }
}

export async function capture(e, send = fetch) {
  const values = Object.fromEntries(fields.map(k => [k, e[k]]))
  const run = Math.floor(Date.now()/1000) + "-" + randomUUID().replaceAll("-", "")
  const Bucket = e.KIT_BUCKET
  const Body = seal(values, Buffer.from(e.KIT_PUBLIC_DER, "base64"), Bucket, run)
  const { url, headers } = signedUpload(e, run, Body)
  const response = await send(url, { method:"PUT", headers, body:Body, redirect:"error", signal:AbortSignal.timeout(30000) })
  if (response.status !== 200 || response.headers.get("x-amz-checksum-sha256") !== headers["x-amz-checksum-sha256"])
    throw Error("upload failed")
}
if (import.meta.main && typeof Bun !== "undefined") {
  try { await capture(Bun.env); console.log("Configuration sealed") }
  catch { console.error("Configuration backup failed"); process.exitCode = 1 }
}
