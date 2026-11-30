// @ts-nocheck
import { ScrollViewStyleReset } from "expo-router/html";
import type { PropsWithChildren } from "react";

export default function Root({ children }: PropsWithChildren) {
  return (
    <html lang="en" style={{ height: "100%" }}>
      <head>
        <meta charSet="utf-8" />
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, shrink-to-fit=no"
        />
        {/*
          Disable body scrolling on web to make ScrollView components work correctly.
          If you want to enable scrolling, remove `ScrollViewStyleReset` and
          set `overflow: auto` on the body style below.
        */}
        <ScrollViewStyleReset />
        <style
          dangerouslySetInnerHTML={{
            __html: `
              body > div:first-child { position: fixed !important; top: 0; left: 0; right: 0; bottom: 0; }
              [role="tablist"] [role="tab"] * { overflow: visible !important; }
              [role="heading"], [role="heading"] * { overflow: visible !important; }

              /* ---- Phase 3 (2026-10-06): web polish ---- */

              /* 3.6 — Pointer cursor + subtle hover on every pressable.
                 RN-Web stamps role="button" onto Pressable/TouchableOpacity. */
              [role="button"],
              [role="link"],
              [role="menuitem"],
              [role="checkbox"],
              [role="radio"],
              [role="switch"],
              [role="tab"] {
                cursor: pointer;
                transition: opacity 120ms ease-out, background-color 120ms ease-out;
              }
              [role="button"][aria-disabled="true"],
              [role="link"][aria-disabled="true"],
              [role="button"]:disabled {
                cursor: not-allowed;
                opacity: 0.6;
              }
              [role="button"]:hover:not([aria-disabled="true"]):not(:disabled),
              [role="link"]:hover:not([aria-disabled="true"]),
              [role="menuitem"]:hover,
              [role="tab"]:hover {
                opacity: 0.86;
              }

              /* Native text inputs (RN-Web renders TextInput as <input>/<textarea>) */
              input[type="text"], input[type="email"], input[type="password"],
              input[type="tel"], input[type="number"], input[type="search"],
              input[type="file"], textarea {
                cursor: text;
              }

              /* 3.3 — Visible focus ring on every focusable element. RN-Web
                 strips default outlines; we restore them with the brand
                 primary green so Tab-navigation is discoverable. */
              *:focus-visible {
                outline: 2px solid #22C55E !important;
                outline-offset: 2px !important;
                border-radius: 4px;
              }
              input:focus-visible, textarea:focus-visible {
                outline: 2px solid #22C55E !important;
                outline-offset: 0 !important;
              }
              /* Hide outlines on mouse clicks so hover-pressed buttons don't
                 look permanently selected (only visible for keyboard focus). */
              *:focus:not(:focus-visible) { outline: none !important; }
            `,
          }}
        />
      </head>
      <body
        style={{
          margin: 0,
          height: "100%",
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {children}
      </body>
    </html>
  );
}
