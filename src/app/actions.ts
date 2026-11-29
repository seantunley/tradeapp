"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";

export async function createProject(formData: FormData) {
  const prompt = z.string().trim().min(1).max(20000).parse(formData.get("prompt"));
  const project = await db.project.create({
    data: { name: prompt.slice(0, 60), messages: { create: { role: "user", content: prompt } } },
  });
  redirect(`/p/${project.id}`);
}

export async function deleteProject(formData: FormData) {
  const id = z.string().min(1).parse(formData.get("id"));
  await db.project.delete({ where: { id } });
  revalidatePath("/");
}
