/** Keep the window in step with ADMIN_QUEUE_CAP in routes/admin_submissions.py. */
export const QUEUE_WINDOW = "the newest 4,000 cars";
export const QUEUE_SCOPE = `Submission counts cover only ${QUEUE_WINDOW}.`;

export function queueCount(n: number | undefined, partial = false) {
  return (n ?? 0).toLocaleString("en-US") + (partial ? "+" : "");
}

export function incomingTile(n: number | null, partial: boolean) {
  if (n == null) return { hint: "Incoming · priced · archived" };
  if (!partial && !n) return { hint: "No incoming submissions" };
  const badge = queueCount(n, partial);
  return { badge, hint: partial ? `${badge} incoming. ${QUEUE_SCOPE}` : `${badge} incoming · tap to review` };
}
