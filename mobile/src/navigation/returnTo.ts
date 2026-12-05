/**
 * Where to go after signing in (#337). A link opened while signed out (the texted scan link, /scan?link=…) is
 * remembered when the app sends the visitor to log in. Every step that finishes a login (the sign-in screens and the
 * root layout) goes there, so it doesn't matter which runs first. It is forgotten once the signed-in app is showing.
 * Only an in-app path is kept ("/x", never "//host" or a full URL).
 */
let pending: string | null = null;

export function rememberReturn(pathname: string, params: Record<string, string | string[] | undefined> = {}): void {
  if (!pathname.startsWith("/") || pathname.startsWith("//") || pathname === "/") return;
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (typeof v === "string") query.append(k, v);
  }
  const q = query.toString();
  pending = q ? `${pathname}?${q}` : pathname;
}

/** The remembered path, or home. */
export function afterLogin(): string {
  return pending ?? "/(app)";
}

/** The signed-in app is showing: nothing to go back to any more. */
export function clearReturn(): void {
  pending = null;
}
