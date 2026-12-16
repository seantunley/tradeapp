import React from "react";
export const colors = {
  db: "#59d5ad",
  ops: "#ac93fc",
  r2: "#f6a248",
  bill: "#79adf4",
  redis: "#ff7277",
  web: "#fcad53",
  kit: "#ba99ff",
  aws: "#ffb85a",
  snap: "#63d2ab",
  rail: "#92a4c2",
  vault: "#8cafff",
  keys: "#b69cf7",
};
function database(color: string) {
  const highlight = "color-mix(in srgb," + color + " 60%,white)";
  return [36, 23, 10].map((y) => (
    <g key={y} transform={"translate(0 " + y + ")"}>
      <path d="M7 0v8a19 7 0 0 0 38 0v-8Z" fill={"color-mix(in srgb," + color + " 63%,#122132)"} />
      <path d="M26 0v15q19 0 19-7v-8Z" fill={"color-mix(in srgb," + color + " 39%,#122132)"} />
      <ellipse cx="26" cy="0" rx="19" ry="7" fill={color} />
      <ellipse cx="26" cy="0" rx="14" ry="4.4" fill={highlight} />
      <ellipse cx="15" cy="10" rx="1.8" ry="1.8" fill={highlight} />
    </g>
  ));
}

const art = {
  db: (
    <svg className="bm-art" viewBox="0 0 54 54" aria-hidden="true">
      {database(colors.db)}
    </svg>
  ),
  ops: (
    <svg className="bm-art" viewBox="0 0 54 54" aria-hidden="true">
      {database(colors.ops)}
    </svg>
  ),
  r2: (
    <svg className="bm-art" viewBox="0 0 54 54" aria-hidden="true">
      <ellipse cx="22" cy="20" rx="13" ry="13" fill="#f6a248" />
      <ellipse cx="36" cy="21" rx="10" ry="9" fill="color-mix(in srgb,#f6a248 60%,white)" />
      <rect x="3" y="20" width="48" height="13" rx="6" fill="#f6a248" />
      <path
        d="M7 29h38"
        fill="none"
        stroke="color-mix(in srgb,#f6a248 60%,white)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="15" y="22" width="31" height="24" rx="4" fill="color-mix(in srgb,#f6a248 39%,#122132)" />
      <rect x="17" y="24" width="27" height="20" rx="2" fill="color-mix(in srgb,#f6a248 60%,white)" />
      <path d="M18 43l9-11 5 6 4-4 7 9z" fill="color-mix(in srgb,#f6a248 63%,#122132)" />
      <ellipse cx="37" cy="29" rx="3" ry="3" fill="#fff" />
    </svg>
  ),
  bill: (
    <svg className="bm-art" viewBox="0 0 54 54" aria-hidden="true">
      {database(colors.bill)}
    </svg>
  ),
  redis: (
    <svg className="bm-art" viewBox="0 0 54 54" aria-hidden="true">
      <path d="M4 31l22-7 23 7v7l-23 9L4 38z" fill="#b74349" />
      <path d="M26 39l23-8v7l-23 9z" fill="#7a3039" />
      <path d="M4 31l22-7 23 7-23 9z" fill="#ff7277" />
      <path d="M4 20l22-7 23 7v7l-23 9L4 27z" fill="#b74349" />
      <path d="M26 28l23-8v7l-23 9z" fill="#7a3039" />
      <path d="M4 20l22-7 23 7-23 9z" fill="#ff7277" />
      <path d="M4 9l22-7 23 7v7l-23 9L4 16z" fill="#b74349" />
      <path d="M26 17l23-8v7l-23 9z" fill="#7a3039" />
      <path d="M4 9l22-7 23 7-23 9z" fill="#ff7277" />
      <ellipse cx="18" cy="10" rx="5" ry="2.6" fill="white" />
      <path d="M26 5l6 4-10-1zM29 12l8-4 4 4-8 2z" fill="#fff" />
    </svg>
  ),
  web: (
    <svg className="bm-art" viewBox="0 0 54 54" aria-hidden="true">
      <ellipse cx="22" cy="20" rx="13" ry="13" fill="#fcad53" />
      <ellipse cx="36" cy="21" rx="10" ry="9" fill="color-mix(in srgb,#fcad53 60%,white)" />
      <rect x="3" y="20" width="48" height="13" rx="6" fill="#fcad53" />
      <path
        d="M7 29h38"
        fill="none"
        stroke="color-mix(in srgb,#fcad53 60%,white)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="11" y="23" width="33" height="24" rx="4" fill="color-mix(in srgb,#fcad53 39%,#122132)" />
      <rect x="13" y="25" width="29" height="5" rx="1" fill="color-mix(in srgb,#fcad53 60%,white)" />
      <path
        d="m23 34-4 4 4 4m9-8 4 4-4 4m-3-9-3 10"
        fill="none"
        stroke="color-mix(in srgb,#fcad53 60%,white)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ),
  kit: (
    <svg className="bm-art" viewBox="0 0 54 54" aria-hidden="true">
      <path d="M6 12l21-9 21 9v29l-21 10-21-10z" fill="color-mix(in srgb,#ba99ff 63%,#122132)" />
      <path d="M6 12l21-9 21 9-21 9z" fill="color-mix(in srgb,#ba99ff 60%,white)" />
      <path d="M27 21l21-9v29l-21 10z" fill="color-mix(in srgb,#ba99ff 39%,#122132)" />
      <path d="M6 12l21 9v30L6 41z" fill="#ba99ff" />
      <path
        d="M22 28v-5a7 7 0 0 1 14 0v5"
        fill="none"
        stroke="#1a1832"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M22 28v-5a7 7 0 0 1 14 0v5"
        fill="none"
        stroke="#f4f0ff"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="16" y="27" width="26" height="17" rx="4" fill="#352750" />
      <path
        d="M29 33v5"
        fill="none"
        stroke="color-mix(in srgb,#ba99ff 60%,white)"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ),
  aws: (
    <svg className="bm-art" viewBox="0 0 54 54" aria-hidden="true">
      <path d="M6 10h42l-5 34q-15 10-32 0z" fill="color-mix(in srgb,#ffb85a 63%,#122132)" />
      <path d="M27 12h21l-5 32q-7 5-16 5z" fill="color-mix(in srgb,#ffb85a 39%,#122132)" />
      <ellipse cx="27" cy="11" rx="21" ry="8" fill="#ffb85a" />
      <ellipse cx="27" cy="11" rx="17" ry="5" fill="color-mix(in srgb,#ffb85a 39%,#122132)" />
      <path
        d="M11 23Q27 32 43 23"
        fill="none"
        stroke="color-mix(in srgb,#ffb85a 60%,white)"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M14 35q13 8 24 0m-4-1 5-1-1 5"
        fill="none"
        stroke="color-mix(in srgb,#ffb85a 60%,white)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ),
  snap: (
    <svg className="bm-art" viewBox="0 0 54 54" aria-hidden="true">
      {database(colors.snap)}
      <ellipse cx="40" cy="40" rx="12.3" ry="12.3" fill="#142b2e" />
      <ellipse cx="40" cy="40" rx="10" ry="10" fill="#63d2ab" />
      <path
        d="M40 34v7l4 2"
        fill="none"
        stroke="#10262d"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ),
  rail: (
    <svg className="bm-art" viewBox="0 0 54 54" aria-hidden="true">
      <path d="M6 12l21-9 21 9v29l-21 10-21-10z" fill="color-mix(in srgb,#92a4c2 63%,#122132)" />
      <path d="M6 12l21-9 21 9-21 9z" fill="color-mix(in srgb,#92a4c2 60%,white)" />
      <path d="M27 21l21-9v29l-21 10z" fill="color-mix(in srgb,#92a4c2 39%,#122132)" />
      <path d="M6 12l21 9v30L6 41z" fill="#92a4c2" />
      <rect x="10" y="21" width="34" height="21" rx="4" fill="color-mix(in srgb,#92a4c2 39%,#122132)" />
      <rect x="12" y="23" width="30" height="17" rx="3" fill="color-mix(in srgb,#92a4c2 60%,white)" />
      <path
        d="M17 29h19m-19 5h12"
        fill="none"
        stroke="color-mix(in srgb,#92a4c2 39%,#122132)"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <ellipse cx="36" cy="35" rx="2" ry="2" fill="color-mix(in srgb,#92a4c2 63%,#122132)" />
    </svg>
  ),
  vault: (
    <svg className="bm-art" viewBox="0 0 54 54" aria-hidden="true">
      <path d="M6 12l21-9 21 9v29l-21 10-21-10z" fill="color-mix(in srgb,#8cafff 63%,#122132)" />
      <path d="M6 12l21-9 21 9-21 9z" fill="color-mix(in srgb,#8cafff 60%,white)" />
      <path d="M27 21l21-9v29l-21 10z" fill="color-mix(in srgb,#8cafff 39%,#122132)" />
      <path d="M6 12l21 9v30L6 41z" fill="#8cafff" />
      <rect x="10" y="21" width="34" height="21" rx="4" fill="color-mix(in srgb,#8cafff 39%,#122132)" />
      <rect x="12" y="23" width="30" height="17" rx="3" fill="color-mix(in srgb,#8cafff 60%,white)" />
      <path
        d="M17 29h19m-19 5h12"
        fill="none"
        stroke="color-mix(in srgb,#8cafff 39%,#122132)"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <ellipse cx="36" cy="35" rx="2" ry="2" fill="color-mix(in srgb,#8cafff 63%,#122132)" />
    </svg>
  ),
  keys: (
    <svg className="bm-art" viewBox="0 0 54 54" aria-hidden="true">
      <path d="M6 12l21-9 21 9v29l-21 10-21-10z" fill="color-mix(in srgb,#b69cf7 63%,#122132)" />
      <path d="M6 12l21-9 21 9-21 9z" fill="color-mix(in srgb,#b69cf7 60%,white)" />
      <path d="M27 21l21-9v29l-21 10z" fill="color-mix(in srgb,#b69cf7 39%,#122132)" />
      <path d="M6 12l21 9v30L6 41z" fill="#b69cf7" />
      <path
        d="M22 28v-5a7 7 0 0 1 14 0v5"
        fill="none"
        stroke="#1a1832"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M22 28v-5a7 7 0 0 1 14 0v5"
        fill="none"
        stroke="#f4f0ff"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="16" y="27" width="26" height="17" rx="4" fill="#352750" />
      <path
        d="M29 33v5"
        fill="none"
        stroke="color-mix(in srgb,#b69cf7 60%,white)"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ),
};
export function RouteArt({ name }: { name: keyof typeof art }) {
  return art[name];
}
const paths = {
  map: "M5 4h5v5H5z M15 15h5v5h-5z M4 15h5v5H4z M7 9v3h11v3 M7 12v3",
  check: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M8 12l3 3 5-6",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 7v5l3 2",
  store: "M3 7V4h18v4H3V7 M5 9v11h14V9 M9 12h6",
  arrow: "M3 12h17m-7-7 7 7-7 7",
  right: "M9 5l7 7-7 7",
  down: "m5 9 7 7 7-7",
  bad: "M12 3 1.8 21h20.4L12 3z M12 9v5m0 3v.25",
  server: "M3 4h18v6H3zM3 14h18v6H3zM6 7h1m-1 10h1",
  calendar: "M3 5h18v16H3zM7 3v5m10-5v5M3 11h18m-14 4h2m2 0h2m2 0h2",
};
export function SymbolIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      className="bm-ic"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
