// Only accept a single API key. Do not log the input or parser failures.
export function previewKey(input) {
  if (typeof input !== "string") return "";
  const value = input.trim();
  const valid = candidate => typeof candidate === "string" && /^sk-[\w-]{20,512}$/.test(candidate.trim()) ? candidate.trim() : "";
  if (valid(value)) return value;
  try {
    const obj = JSON.parse(value);
    if (typeof obj === "string") return valid(obj);
    return valid(obj?.OPENAI_API_KEY ?? obj?.OPENAI_INSPECTION_API_KEY ?? obj?.apiKey ?? obj?.api_key);
  } catch {
    // Some CLI writers strip JSON quotes. Accept just the known single-field form.
    const pair = /^\{\s*["']?(?:OPENAI_API_KEY|OPENAI_INSPECTION_API_KEY|apiKey|api_key)["']?\s*:\s*["']?(sk-[\w-]{20,512})["']?\s*\}$/.exec(value);
    return pair?.[1] || "";
  }
}
