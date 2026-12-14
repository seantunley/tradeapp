/** The team of one dealership, `?id=` (#972). `name` is the title; the server decides what may be read. */
import React from "react";
import { Redirect, useLocalSearchParams } from "expo-router";

import { RegionalRoute } from "@/src/redesign/regional/RegionalRoute";

export default function Team() {
  const { id, name } = useLocalSearchParams<{ id?: string; name?: string }>();
  return id ? <RegionalRoute tab="dealerships" site={{ id, name: name || "Dealership" }} /> : <Redirect href={"/regional" as never} />;
}
