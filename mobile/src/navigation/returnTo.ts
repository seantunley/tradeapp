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

/** A car's Give cover page, by its id (a UUID): where Give cover on a shared car's page leads (#1092). */
const COVER_PAGE = /^\/cover\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Remember a scan link, or a car's Give cover page, opened while signed out. False (and nothing kept) for anything
 *  else. The cover page checks again who may see the car. */
export function rememberReturn(pathname: string, params: Params = {}, now = Date.now()): boolean {
  const link = typeof params.link === "string" ? params.link : "";
  if (pathname === "/scan" && LINK_ID.test(link)) pending = { path: `/scan?link=${link}`, at: now };
  else if (COVER_PAGE.test(pathname)) pending = { path: pathname, at: now };
  else return false;
  return true;
}

/** Signing in now goes on to a car's Give cover page (the sign-in screen says so, #1092). */
export const returningToCover = (now = Date.now()): boolean => afterLogin(now).startsWith("/cover/");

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
  isAdmin?: boolean;
  pathname: string;
  params: Params;
};

const RECORD_ID = /^[\w-]{1,100}$/;

/** What an address on Home keeps through the splash: a refresh, a copied link, or My Covers chosen outside the app's
 *  tabs (#978). An admin keeps the section (#1505; the shell shows the Overview for a name it doesn't know) and the car
 *  or person open in it (#1536). Everything else is dropped. A regional manager's place keeps itself (regional/place). */
function homeSearch({ isAdmin, canCover, params }: RootState): string {
  const { view, car, person } = params;
  if (view === "worklist" || (view === "covers" && canCover)) return `?view=${view}`;
  if (!isAdmin || typeof view !== "string" || !/^[a-z-]{1,24}$/.test(view)) return "";
  const [key, id] = view === "submissions" ? ["car", car] : view === "dealers" ? ["person", person] : ["", ""];
  return `?view=${view}${typeof id === "string" && RECORD_ID.test(id) ? `&${key}=${id}` : ""}`;
}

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
    return to === HOME && s.pathname === "/" ? HOME + homeSearch(s) : to;
  }
  clearReturn(); // the signed-in app is showing
  return null;
}
