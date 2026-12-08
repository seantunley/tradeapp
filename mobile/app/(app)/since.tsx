/** Since your last visit (#477): a dealer screen; anyone else goes to Home.
 *  It waits for the session to load first, so a link opened cold (a push, a bookmark) lands here, not on Home (#621). */
import React from "react";
import { Redirect } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { SinceRedesign } from "@/src/redesign/home/SinceRedesign";

export default function Since() {
  const { user, loading } = useAuth();
  if (loading && !user) return null;
  return user?.role === "dealer" ? <SinceRedesign /> : <Redirect href="/" />;
}
