import { LAYOUT } from "../tokens";
import { MINT } from "./SignInAction";

// Only mounted in the desktop login. Keep the form visible and interactive throughout.
// The web shell owns the focus ring and the default button hover opacity.
export const signInMotion = `
.signin-line { display: block }
@media (min-width: ${LAYOUT.deskFrom}px) and (prefers-reduced-motion: no-preference) {
  @keyframes signin-zoom { from { transform: scale(1) } }
  @keyframes signin-line { from { transform: translateY(10px); opacity: 0 } }
  @keyframes signin-draw { from { transform: scaleX(0) } }
  @keyframes signin-rise { from { transform: translateY(6px) } }

  /* Let the image paint at its natural scale. Start the zoom after the small elements settle. */
  .signin-vehicle[data-loaded] { transform: scale(1.03); animation: signin-zoom 8s ease-out 700ms backwards }
  .signin-line { animation: signin-line 450ms ease-out 120ms backwards }
  .signin-line + .signin-line { animation-delay: 210ms }
  #signin-accent { transform-origin: left; animation: signin-draw 350ms ease-out 120ms backwards }
  #signin-panel { animation: signin-rise 250ms ease-out 120ms backwards }

  #signin-panel [data-signin-primary] {
    transition: transform 150ms ease-out, opacity 120ms ease-out, background-color 120ms ease-out;
  }
  @media (hover: hover) and (pointer: fine) {
    #signin-panel [data-signin-primary]:hover { transform: translateY(-2px) }
  }
  #signin-panel [data-signin-primary]:active { transform: scale(.985) }

  #signin-panel input:not([aria-invalid="true"]) {
    transition: border-color 150ms ease-out, outline-color 150ms ease-out;
  }
  #signin-panel input:not([aria-invalid="true"]):focus {
    border-color: ${MINT} !important;
    outline-color: ${MINT} !important;
  }
}
`;
