import React from "react";
import { Image } from "react-native";
import { SIGN_IN_PHOTO } from "./AccessLayout";

/** Native keeps the original image and never bundles the desktop rotation. */
export function SignInImage(_props: { desk: boolean }) {
  return <Image source={SIGN_IN_PHOTO} resizeMode="cover" accessibilityIgnoresInvertColors
    style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%" }} />;
}
