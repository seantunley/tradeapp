import Link from "next/link";
import { db } from "@/lib/db";
import { createProject, deleteProject } from "./actions";

export const dynamic = "force-dynamic";

export default async function Home() {
  const projects = await db.project.findMany({ orderBy: { updatedAt: "desc" }, select: { id: true, name: true, updatedAt: true } });

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-16">
      <h1 className="text-center text-4xl font-semibold tracking-tight">What do you want to build?</h1>
      <p className="mt-3 text-center text-zinc-400">Describe an app. It gets built in front of you, then you keep chatting to change it.</p>

      <form action={createProject} className="mt-8 rounded-2xl border border-zinc-800 bg-zinc-900 p-3 focus-within:border-zinc-600">
        <textarea
          name="prompt"
          required
          rows={4}
          placeholder="e.g. A quoting tool for an electrician: labour, materials, VAT, and a printable quote"
          className="w-full resize-none bg-transparent p-2 outline-none placeholder:text-zinc-500"
        />
        <div className="flex justify-end">
          <button className="rounded-lg bg-white px-4 py-2 font-medium text-zinc-900 hover:bg-zinc-200">Build it</button>
        </div>
      </form>

      {projects.length > 0 && (
        <section className="mt-12">
          <h2 className="mb-3 text-sm font-medium text-zinc-400">Your apps</h2>
          <ul className="divide-y divide-zinc-800 rounded-xl border border-zinc-800">
            {projects.map((p) => (
              <li key={p.id} className="flex items-center gap-3 px-4 py-3">
                <Link href={`/p/${p.id}`} className="flex-1 truncate hover:underline">
                  {p.name}
                </Link>
                <span className="text-xs text-zinc-500">{p.updatedAt.toLocaleDateString()}</span>
                <form action={deleteProject}>
                  <input type="hidden" name="id" value={p.id} />
                  <button className="text-xs text-zinc-500 hover:text-red-400" aria-label={`Delete ${p.name}`}>
                    Delete
                  </button>
                </form>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
