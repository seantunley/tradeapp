/** Shared policy for the public page and the in-app Help dialog. */
import React from "react";
import { Linking, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { BLOCKS, type Block, tokenizeInline } from "@/src/features/legal/privacyPolicy";
import { body, heading, TYPE } from "../fonts";
import { C } from "../tokens";
import { reportCaughtWithoutDetail } from "@/src/utils/reportError";

type Section = { title: string; blocks: Block[] };

/** The policy cut at its numbered headings ("1. Who we are" → "Who we are"); the opening dates are shown above. */
export const SECTIONS: Section[] = BLOCKS.reduce<Section[]>((out, b) => {
  if (b.kind === "h2") out.push({ title: b.text.replace(/^\d+\.\s*/, ""), blocks: [] });
  else if (out.length) out[out.length - 1].blocks.push(b);
  return out;
}, []);

/** What comes before the first numbered heading (the effective and updated dates). */
const OPENING: Section = { title: "", blocks: BLOCKS.slice(0, Math.max(0, BLOCKS.findIndex((b) => b.kind === "h2"))) };

const P = [TYPE.textMd, { color: C.paper, maxWidth: 680 }];

function Inline({ src, style }: { src: string; style: any }) {
  return (
    <Text style={style}>
      {src.split("\n").map((line, li) => (
        <React.Fragment key={li}>
          {li ? "\n" : null}
          {tokenizeInline(line.replace(/\s+$/, "")).map((x, i) =>
            x.kind === "bold" ? <Text key={i} style={body(700)}>{x.value}</Text>
            : x.kind === "code" ? <Text key={i} style={{ fontFamily: heading(400).fontFamily, letterSpacing: 0.6 }}>{x.value}</Text>
            : x.kind === "link" ? (
              <Text key={i} accessibilityRole="link" style={{ color: C.white, textDecorationLine: "underline", textDecorationColor: C.fog }}
                onPress={() => Linking.openURL(x.value).catch(reportCaughtWithoutDetail("open a policy link"))}>{x.value}</Text>
            ) : <Text key={i}>{x.value}</Text>)}
        </React.Fragment>
      ))}
    </Text>
  );
}

function PolicyTable({ headers, rows }: Extract<Block, { kind: "table" }>) {
  const { width } = useWindowDimensions();
  // Keep the headings next to their values when four columns would split individual words.
  if (width < 640 && headers.length > 2) {
    return <View>{rows.map((row, r) => (
      <View key={r} style={s.entry}>
        {row.map((cell, c) => (
          <View key={c}>
            <Text style={[TYPE.textSm, body(600), { color: C.sand }]}>{headers[c]}</Text>
            <Inline src={cell} style={P} />
          </View>
        ))}
      </View>
    ))}</View>;
  }
  return (
    <View style={{ marginVertical: 4 }}>
      {[headers, ...rows].map((row, r) => (
        <View key={r} style={s.tr}>
          {row.map((cell, c) => (
            <View key={c} style={{ flex: 1, padding: 10 }}>
              <Inline src={cell} style={[r ? TYPE.textSm : [body(600), { fontSize: 14, lineHeight: 21 }], { color: r ? C.paper : C.sand }]} />
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

function SectionBody({ section, onLayout }: { section: Section; onLayout?: (y: number) => void }) {
  return (
    <View onLayout={onLayout ? e => onLayout(e.nativeEvent.layout.y) : undefined} style={{ gap: 8 }}>
      {section.title ? <Text accessibilityRole="header" style={[TYPE.displaySm, { color: C.white, marginTop: 24, marginBottom: 2 }]}>{section.title}</Text> : <View style={{ height: 6 }} />}
      {section.blocks.map((b, i) =>
        b.kind === "h3" ? <Text key={i} style={[TYPE.displaySm, { color: C.white, marginTop: 8 }]}>{b.text}</Text>
        : b.kind === "p" ? <Inline key={i} src={b.text} style={P} />
        : b.kind === "ul" ? (
          <View key={i} style={{ gap: 4, paddingLeft: 4 }}>
            {b.items.map((item, j) => (
              <View key={j} style={{ flexDirection: "row", gap: 10 }}>
                <Text style={P}>•</Text>
                <View style={{ flex: 1 }}><Inline src={item} style={P} /></View>
              </View>
            ))}
          </View>
        ) : b.kind === "table" ? <PolicyTable key={i} {...b} /> : null)}
    </View>
  );
}

export function PolicyArticle({ onSection }: { onSection?: (index: number, y: number) => void }) {
  return <>
    <SectionBody section={OPENING} />
    {SECTIONS.map((section, index) => <SectionBody key={section.title} section={section}
      onLayout={onSection ? y => onSection(index, y) : undefined} />)}
  </>;
}

const s = StyleSheet.create({
  entry: { gap: 8, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.mist },
  tr: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: C.mist },
});
