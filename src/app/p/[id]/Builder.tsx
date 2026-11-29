"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, startTransition } from "react";
import { extractApp } from "@/lib/extract";

type Message = { id: string; role: "user" | "assistant"; content: string; html: string | null };

export default function Builder({ project }: { project: { id: string; name: string; messages: Message[] } }) {
  const { messages } = project;
  const router = useRouter();
  const [input, setInput] = useState("");
  const [pendingPrompt, setPendingPrompt] = useState<string | null>(null);
  const [streaming, setStreaming] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [versionId, setVersionId] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const started = useRef(false);

  const versions = messages.filter((m) => m.html);
  const current = versions.find((v) => v.id === versionId) ?? versions.at(-1);
  const busy = streaming !== null;
  const awaitingReply = messages.at(-1)?.role === "user";

  async function run(prompt?: string) {
    setError("");
    setVersionId(null);
    setPendingPrompt(prompt ?? null);
    setStreaming("");
    try {
      const res = await fetch(`/api/projects/${project.id}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(prompt ? { prompt } : {}),
      });
      if (!res.ok || !res.body) throw new Error(await res.text());
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let text = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        text += value;
        setStreaming(text);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    // Swap the streamed text for the saved messages in one commit, so nothing flickers.
    startTransition(() => {
      setStreaming(null);
      setPendingPrompt(null);
      router.refresh();
    });
  }

  // A brand-new project arrives with just the first prompt: start building straight away.
  useEffect(() => {
    if (!started.current && messages.length === 1 && awaitingReply) {
      started.current = true;
      run();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [messages.length, streaming]);

  function submit() {
    const text = input.trim();
    if (!text || busy) return;
    setInput("");
    run(text);
  }

  const open = () => current?.html && window.open(URL.createObjectURL(new Blob([current.html], { type: "text/html" })));
  const download = () => {
    if (!current?.html) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([current.html], { type: "text/html" }));
    a.download = `${project.name.replace(/[^\w-]+/g, "-").slice(0, 40) || "app"}.html`;
    a.click();
  };

  const streamView = streaming !== null && (() => {
    const { prose } = extractApp(streaming);
    const writing = streaming.includes("```html") ? `\n\nWriting code… ${streaming.split("\n").length} lines` : "";
    return (prose || "Thinking…") + writing;
  })();

  return (
    <div className="grid h-screen grid-rows-[45vh_1fr] md:grid-cols-[420px_1fr] md:grid-rows-1">
      <aside className="flex min-h-0 flex-col border-b border-zinc-800 bg-zinc-900 md:border-r md:border-b-0">
        <header className="flex items-center gap-3 border-b border-zinc-800 px-4 py-3">
          <Link href="/" className="text-zinc-400 hover:text-white" aria-label="All apps">
            ←
          </Link>
          <h1 className="truncate font-medium">{project.name}</h1>
        </header>

        <div ref={logRef} className="flex flex-1 flex-col gap-3 overflow-y-auto p-4">
          {messages.map((m) => (
            <Bubble key={m.id} role={m.role} text={m.role === "user" ? m.content : extractApp(m.content).prose || "(updated the app)"} />
          ))}
          {pendingPrompt && <Bubble role="user" text={pendingPrompt} />}
          {streamView && <Bubble role="assistant" text={streamView} />}
          {error && <p className="text-sm text-red-400">Error: {error}</p>}
          {!busy && awaitingReply && (
            <button onClick={() => run()} className="self-start rounded-lg border border-zinc-700 px-3 py-1.5 text-sm hover:bg-zinc-800">
              Retry
            </button>
          )}
        </div>

        <form
          className="flex gap-2 border-t border-zinc-800 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            rows={3}
            placeholder={busy ? "Building…" : "Ask for a change…"}
            aria-label="Message"
            className="flex-1 resize-none rounded-lg border border-zinc-700 bg-zinc-950 p-2 outline-none focus:border-zinc-500"
          />
          <button disabled={busy || !input.trim()} className="rounded-lg bg-white px-4 font-medium text-zinc-900 disabled:opacity-40">
            Send
          </button>
        </form>
      </aside>

      <main className="flex min-h-0 flex-col">
        <div className="flex items-center gap-2 border-b border-zinc-800 px-3 py-2 text-sm">
          {versions.length > 0 && (
            <select
              value={current?.id}
              onChange={(e) => setVersionId(e.target.value)}
              aria-label="Version"
              className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1"
            >
              {versions.map((v, i) => (
                <option key={v.id} value={v.id}>
                  Version {i + 1}
                  {i === versions.length - 1 ? " (latest)" : ""}
                </option>
              ))}
            </select>
          )}
          <span className="flex-1" />
          <button onClick={open} disabled={!current} className="rounded-md border border-zinc-700 px-3 py-1 hover:bg-zinc-800 disabled:opacity-40">
            Open in new tab
          </button>
          <button onClick={download} disabled={!current} className="rounded-md border border-zinc-700 px-3 py-1 hover:bg-zinc-800 disabled:opacity-40">
            Download
          </button>
        </div>
        {current?.html ? (
          // ponytail: preview shares this app's origin so generated apps can use localStorage. Fine while there
          // are no user accounts; move previews to a separate domain before adding auth.
          <iframe
            key={current.id}
            title="App preview"
            srcDoc={current.html}
            sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups"
            className="flex-1 bg-white"
          />
        ) : (
          <div className="flex flex-1 items-center justify-center text-zinc-500">{busy ? "Building your app…" : "No preview yet"}</div>
        )}
      </main>
    </div>
  );
}

function Bubble({ role, text }: { role: "user" | "assistant"; text: string }) {
  return (
    <div
      className={`whitespace-pre-wrap break-words rounded-xl px-3 py-2 ${
        role === "user" ? "max-w-[85%] self-end bg-white text-zinc-900" : "bg-zinc-800"
      }`}
    >
      {text}
    </div>
  );
}
