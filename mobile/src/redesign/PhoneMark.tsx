import React, { useId } from "react";
import { move, phoneMotion } from "./phoneMotion";

type Mark = "cover" | "deal" | "sent" | "received" | "report" | "vin";
const mint = "#86edb7";
const ink = "#161c20";

function shield(node: SVGSVGElement | null) {
  if (!node) return;
  move(node, 260, "perspective(230px) rotateY(-44deg) scale(.84)");
  move(node.lastElementChild, 260, "translateY(-6px) scale(1.1)");
}
function keyFob(node: SVGSVGElement | null) {
  if (!node) return;
  move(node, 340, "perspective(260px) translateY(-9px) rotateY(40deg) rotate(-17deg) scale(.88)", "rotate(3deg)");
  move(node.lastElementChild, 340, "scale(.65)", "scale(.78)");
}
function sent(node: SVGSVGElement | null) {
  if (node) move(node, 320, "translateX(-18px)", "translateX(1px)");
}
function received(node: SVGSVGElement | null) {
  if (node) move(node.lastElementChild, 280, "perspective(90px) rotateX(155deg)");
}
function report(node: SVGSVGElement | null) {
  if (node) move(node.lastElementChild, 250, "perspective(90px) rotateY(-74deg)");
}
function vin(node: SVGSVGElement | null) {
  if (node) move(node, 200, "scaleY(.08) translateY(-6px)");
}
const mount = { cover: shield, deal: keyFob, sent, received, report, vin };

// These SVGs draw only on phone web. The adjacent label carries the full meaning.
// Stable ref functions run on insertion, never on an amount refresh or a clock tick.
export function PhoneMark({ kind, size, still = false }: { kind: Mark; size: number; still?: boolean }) {
  const id = useId();
  if (!phoneMotion()) return null;
  const steel = `url(#${id})`;
  return (
    <svg aria-hidden="true" focusable="false" data-phone-mark={kind} width={size} height={size} viewBox="0 0 80 80"
      style={{ flexShrink: 0, pointerEvents: "none", transformOrigin: kind === "deal" ? "65% 18%" : "center" }}
      ref={still ? undefined : mount[kind]}>
      {kind === "cover" || kind === "deal" ? (
        <defs>
          <linearGradient id={id} x2=".82" y2="1">
            <stop stopColor="#fff" /><stop offset=".2" stopColor="#abb6bf" /><stop offset=".36" stopColor="#fcfeff" />
            <stop offset=".58" stopColor="#737f89" /><stop offset=".8" stopColor="#e9edf2" /><stop offset="1" stopColor="#697580" />
          </linearGradient>
        </defs>
      ) : null}
      {kind === "cover" ? <>
        <path fill="#414b53" d="M40 6Q52 14 71 17V38Q71 62 40 78Q9 62 9 38V17Q28 14 40 6Z" />
        <path fill={steel} stroke="#89959d" d="M40 4Q52 12 71 15V35Q71 60 40 75Q9 60 9 35V15Q28 12 40 4Z" />
        <path fill={ink} d="M40 10Q54 18 66 19V35Q66 56 40 69Q14 56 14 35V19Q26 18 40 10Z" />
        <path fill="#394147" d="M40 11V68Q15 55 15 35V20Q26 19 40 11" />
        <path fill="none" stroke={mint} strokeWidth="7" strokeLinejoin="round" strokeLinecap="round"
          style={{ transformOrigin: "center" }} d="M26 38L36 48L55 27" />
      </> : kind === "deal" ? <>
        <g transform="translate(35 46) rotate(29)">
          <rect x="-18" y="-26" rx="9" width="36" height="56" fill="#070a0c" />
          <rect x="-19" y="-28" rx="9" width="36" height="56" fill={steel} />
          <rect x="-16" y="-25" rx="7" width="30" height="50" fill={ink} />
          <path d="M-15-12H13M-15 10H13" stroke="#596267" />
          <rect x="-7" y="-22" width="12" height="4" rx="2" fill="#000" stroke="#808990" />
          <path d="M-1-20C13-24 10-43-2-42C-13-41-13-30-10-27" fill="none" stroke={steel} strokeWidth="4" strokeLinecap="round" />
          <path d="M-5 16H3V21H-5ZM-3 16V14a2 2 0 014 0v2" fill="none" stroke="#bec7cc" strokeWidth="1.2" />
        </g>
        <g style={{ transformOrigin: "35px 45px" }}>
          <circle cx="35" cy="45" r="8" fill={mint} />
          <path d="M31 45l3 3 5-6" stroke={ink} fill="none" strokeWidth="2.2" strokeLinecap="round" />
        </g>
      </> : kind === "sent" ? <>
        <path fill={mint} d="M3 42L13 38 24 24Q27 21 32 21H46Q51 21 63 36L75 40 78 53H3Z" />
        <path fill={ink} d="M18 37L28 25H37V37ZM41 25H47L58 37H41Z" />
        <g fill={ink} stroke="#e1e7e8" strokeWidth="4"><circle cx="19" cy="52" r="8" /><circle cx="62" cy="52" r="8" /></g>
      </> : kind === "received" ? <>
        <path fill="#558e7d" d="M5 34L40 8 75 34V73H5Z" />
        <path fill="#fff" d="M15 30H65V60H15Z" />
        <path fill={mint} d="M5 34L40 55 75 34V73H5Z" />
        <path fill="#75cba1" style={{ transformOrigin: "40px 34px" }} d="M5 34L40 8 75 34Z" />
      </> : kind === "report" ? <>
        <path fill="#927249" d="M8 14H55V77H8Z" />
        <path fill="#e9c17b" d="M17 8H63V72H17Z" />
        <g style={{ transformOrigin: "24px 40px" }}>
          <path fill="#fff" d="M24 3H56L70 17V66H24Z" />
          <path stroke={ink} strokeWidth="4" d="M33 23H59M33 33H59M33 43H49" />
        </g>
      </> : <path stroke={mint} strokeWidth="9" fill="none" strokeLinecap="round" strokeLinejoin="round" d="M8 40L31 62L72 17" />}
    </svg>
  );
}
