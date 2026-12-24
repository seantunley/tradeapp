/** Submit (Car Feed, #622): a dealer screen. Anyone else goes Home: the server takes a car from a dealer only. */
import React from "react";
import { Redirect } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { SubmitRedesign } from "@/src/redesign/submit/SubmitRedesign";

export default function Submit() {
  const { user } = useAuth();
  if (!user) return null; // still loading after a reload: decide once the account is known
  return user.role === "dealer" ? <SubmitRedesign /> : <Redirect href="/" />;
}
