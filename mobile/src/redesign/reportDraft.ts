/** An unsent local draft for desktop mail clients. No recipient, access token or server link. */
export function reportDraft(filename: string, base64: string) {
  const safe = filename.replace(/[^A-Za-z0-9._-]+/g, "_");
  const boundary = "----tradeapp-report";
  return [
    "X-Unsent: 1",
    "Subject: TradeAPP Trust Report",
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="' + boundary + '"',
    "",
    "--" + boundary,
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Please find your vehicle Trust Report attached.",
    "",
    "--" + boundary,
    "Content-Type: application/pdf",
    'Content-Disposition: attachment; filename="' + safe + '"',
    "Content-Transfer-Encoding: base64",
    "",
    base64.replace(/.{76}/g, "$&\r\n"),
    "--" + boundary + "--",
    "",
  ].join("\r\n");
}
