/** Since your last visit (#477): the redesign only; with the flag off (or for anyone but a dealer) it goes to Home. */
import React from "react";
import { Redirect } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { SinceRedesign } from "@/src/redesign/home/SinceRedesign";
import { REDESIGN } from "@/src/redesign/tokens";

export default function Since() {
  const { user } = useAuth();
  return REDESIGN && user?.role === "dealer" ? <SinceRedesign /> : <Redirect href="/" />;
}
