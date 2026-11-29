// A reply is a short explanation followed by the app in one ```html block.
// lastIndexOf tolerates backticks inside the app's own JS; an unclosed block (cut-off reply) yields no html.
export function extractApp(text: string): { prose: string; html: string | null } {
  const start = text.lastIndexOf("```html");
  const end = text.lastIndexOf("```");
  return {
    prose: (start >= 0 ? text.slice(0, start) : text).trim(),
    html: start >= 0 && end > start ? text.slice(start + 7, end).trim() || null : null,
  };
}
