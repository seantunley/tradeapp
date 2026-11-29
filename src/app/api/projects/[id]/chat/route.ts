import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { db } from "@/lib/db";
import { extractApp } from "@/lib/extract";

export const maxDuration = 300; // generations run for minutes; Vercel's default would cut them off

const client = new Anthropic(); // reads ANTHROPIC_API_KEY

const SYSTEM = `You are an expert app builder. The user describes a web app and you build it, then keep improving it as they ask for changes.

Output rules:
- Start with one to three short sentences saying what you built or changed.
- Then output the COMPLETE app as ONE self-contained HTML file in a single \`\`\`html code block.
- Inline all CSS and JS. No build step. Libraries only from https://cdn.jsdelivr.net or https://unpkg.com, with pinned versions.
- Always return the whole file, never a diff or a snippet.
- Use localStorage when the app needs to remember data.
- Make it polished, accessible and responsive on mobile.
- If the request is too vague to build anything sensible, ask one short question instead and output no code.`;

const Body = z.object({ prompt: z.string().trim().min(1).max(20000).optional() });

export async function POST(req: Request, ctx: RouteContext<"/api/projects/[id]/chat">) {
  const { id } = await ctx.params;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return new Response("Invalid request", { status: 400 });

  const project = await db.project.findUnique({ where: { id }, select: { id: true } });
  if (!project) return new Response("Project not found", { status: 404 });

  if (parsed.data.prompt) {
    await db.message.create({ data: { projectId: id, role: "user", content: parsed.data.prompt } });
  }
  const history = await db.message.findMany({
    where: { projectId: id },
    orderBy: { createdAt: "asc" },
    select: { role: true, content: true, html: true },
  });
  if (history.at(-1)?.role !== "user") return new Response("Nothing to reply to", { status: 400 });

  // Only the latest version's code goes back to the model; older versions shrink to their summary.
  // Sending every full file on every turn would grow cost with each change.
  const latestApp = history.findLastIndex((m) => m.html);
  const messages = history.map((m, i) => ({
    role: m.role,
    content: m.role === "assistant" && i !== latestApp ? extractApp(m.content).prose || "(updated the app)" : m.content,
  }));

  const stream = client.beta.messages.stream({
    model: "claude-opus-5-5",
    max_tokens: 64000,
    output_config: { effort: "medium" },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default", // if a safety classifier declines, the API retries on a suitable model
    system: SYSTEM,
    messages,
  });

  const encoder = new TextEncoder();
  let open = true;
  const body = new ReadableStream({
    async start(controller) {
      const send = (t: string) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(t));
        } catch {
          open = false;
        }
      };
      stream.on("text", send);
      try {
        // Saved even if the browser tab closed mid-generation: the work is not lost.
        const msg = await stream.finalMessage();
        let text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
        if (msg.stop_reason === "refusal") text += "\n\n[The model declined this request.]";
        if (msg.stop_reason === "max_tokens") text += "\n\n[The reply was cut off. Ask for a smaller app or a smaller change.]";
        await db.message.create({
          data: { projectId: id, role: "assistant", content: text.trim() || "(no reply)", html: extractApp(text).html },
        });
        await db.project.update({ where: { id }, data: { updatedAt: new Date() } });
      } catch (e) {
        send(`\n\n[Error: ${e instanceof Error ? e.message : String(e)}]`);
      }
      if (open) controller.close();
    },
    cancel() {
      open = false; // tab closed; generation keeps going and still saves
    },
  });

  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}
