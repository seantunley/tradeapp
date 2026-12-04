/**
 * What a failed sign-in says on the sign-in screen. The server's own reason when it gave one: details that don't
 * match (one answer for a wrong email or password, so nobody can test which addresses have an account), too many
 * attempts, a suspended, archived or locked account, a security hold. Otherwise what went wrong on the way: no
 * connection, or the server failing. Never "your session has ended": nobody is signed in yet.
 */
export function signInError(e: unknown, fallback = "Sign-in didn't work. Try again."): string {
  const err = e as { status?: number; message?: unknown } | null | undefined;
  const status = err?.status;
  const message = typeof err?.message === "string" && !/^HTTP \d+$/.test(err.message.trim()) ? err.message.trim() : "";
  if (!status) {
    return /network|failed to fetch|load failed|timeout|timed out|aborted/i.test(message)
      ? "TradeAPP couldn't be reached. Check your internet connection, then try again."
      : message || fallback;
  }
  if (status >= 500) {
    return "TradeAPP isn't answering properly right now. Try again in a minute; if it keeps happening, contact TradeAPP support.";
  }
  return message || fallback;
}
