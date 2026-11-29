import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import Builder from "./Builder";

export const dynamic = "force-dynamic";

export default async function ProjectPage({ params }: PageProps<"/p/[id]">) {
  const { id } = await params;
  const project = await db.project.findUnique({
    where: { id },
    select: {
      id: true,
      name: true,
      messages: { orderBy: { createdAt: "asc" }, select: { id: true, role: true, content: true, html: true } },
    },
  });
  if (!project) notFound();
  return <Builder project={project} />;
}
