/**
 * Back to a texted scan link after signing in (#337). Only one destination is ever remembered: the scan screen with a
 * well-formed link id (/scan?link=<32 hex>), nothing else, so no route, role page or crafted path can be smuggled
 * through the login. It is remembered when a signed-out visitor opens it, cold (the app starting on it) or warm (the
 * app already open on the login screen), but never at a sign-out. It lasts as long as a scan link does (30 minutes,
 * backend routes/scan_links.LINK_MINUTES), and is forgotten once the signed-in app shows or at a sign-out.
 *
 * One navigation owner: the root layout (rootRedirect below) sends the signed-out visitor to log in and, once
 * signed in, to the remembered link or home. The sign-in screens don't navigate themselves.
 * The server still checks the link belongs to the signed-in dealer and dealership (another account gets "not found").
 */
const LINK_ID = /^[0-9a-f]{32}$/;
export const RETURN_TTL_MS = 30 * 60 * 1000;
export const HOME = "/(app)";
export const LOGIN = "/(auth)/login";

let pending: { path: string; at: number } | null = null;

type Params = Record<string, string | string[] | undefined>;

/** Remember a scan link opened while signed out. False (and nothing kept) for anything else. */
export function rememberReturn(pathname: string, params: Params = {}, now = Date.now()): boolean {
  const link = typeof params.link === "string" ? params.link : "";
  if (pathname !== "/scan" || !LINK_ID.test(link)) return false;
  pending = { path: `/scan?link=${link}`, at: now };
  return true;
}

/** Where signing in lands: the remembered scan link while it is fresh, else home. */
export function afterLogin(now = Date.now()): string {
  return pending && now - pending.at <= RETURN_TTL_MS ? pending.path : HOME;
}

export function clearReturn(): void {
  pending = null;
}

export type RootState = {
  signedIn: boolean;
  /** Signed in at the previous decision: losing the session now is a sign-out, not a link opened signed out. */
  wasSignedIn: boolean;
  inAuth: boolean;
  inApp: boolean;
  inPublic: boolean;
  /** The signed-in dealer gives covers: only then does My Covers exist for them. */
  canCover: boolean;
  pathname: string;
  params: Params;
};

/** The root layout's one decision: where to send the visitor now (null: stay). */
export function rootRedirect(s: RootState, now = Date.now()): string | null {
  if (s.inPublic) return null;
  if (!s.signedIn) {
    if (s.wasSignedIn) clearReturn(); // a sign-out: nothing to go back to
    if (s.inAuth) return null;
    if (!s.wasSignedIn) rememberReturn(s.pathname, s.params, now);
    return LOGIN;
  }
  if (!s.inApp) { // just signed in, or the bare "/" splash
    const to = afterLogin(now);
    // Home's own views survive the splash: a refresh, or My Covers chosen outside the app's tabs (#978).
    const { view } = s.params;
    const keep = s.pathname === "/" && (view === "worklist" || (view === "covers" && s.canCover));
    return to === HOME && keep ? `${HOME}?view=${view}` : to;
  }
  clearReturn(); // the signed-in app is showing
  return null;
}
