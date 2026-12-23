import React from "react";
import { RowPhoto } from "@/src/redesign/ListPhoto";

/** A car's photo in an admin queue. The whole-queue reads send no photos (#1459), so a row asks for its own. */
export function QueuePhoto(props: Omit<React.ComponentProps<typeof RowPhoto>, "path">) {
  return <RowPhoto {...props} path="/api/admin/submissions/photos" />;
}
