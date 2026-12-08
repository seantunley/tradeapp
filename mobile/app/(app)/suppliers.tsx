/**
 * Recon suppliers (#627): a dealer screen in the Car Feed look, opened from Profile (desktop) and More (phone). The
 * classic screen is retired. Admins go Home: they had no way in, and the server gives an admin an empty list.
 */
import React from "react";
import { Redirect } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { SuppliersRedesign } from "@/src/redesign/profile/Suppliers";

export default function Suppliers() {
  const { user } = useAuth();
  if (!user) return null; // still loading after a reload: decide once the account is known
  return user.role === "dealer" ? <SuppliersRedesign /> : <Redirect href="/" />;
}
