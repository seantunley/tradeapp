/** Since your last visit (#477): a dealer screen; anyone else goes to Home. */
import React from "react";
import { Redirect } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { SinceRedesign } from "@/src/redesign/home/SinceRedesign";

export default function Since() {
  const { user } = useAuth();
  return user?.role === "dealer" ? <SinceRedesign /> : <Redirect href="/" />;
}
