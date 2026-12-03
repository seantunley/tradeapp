/** The privacy policy's blocks (sub-headings, paragraphs, lists, tables) in the theme's colours. */
import React from "react";
import { Linking, Text, View } from "react-native";
import { useThemeColors } from "@/src/theme";
import { tokenizeInline, type Block } from "./privacyContent";

function Inline({ src }: { src: string }) {
  const c = useThemeColors();
  return (
    <Text style={{ color: c.text, fontSize: 15, lineHeight: 25 }}>
      {src.split("\n").map((line, li) => (
        <React.Fragment key={li}>
          {li > 0 ? "\n" : null}
          {tokenizeInline(line).map((t, i) =>
            t.kind === "bold" ? <Text key={i} style={{ fontWeight: "700" }}>{t.value}</Text>
              : t.kind === "code" ? <Text key={i} style={{ fontFamily: "monospace" }}>{t.value}</Text>
                : t.kind === "link" ? <Text key={i} style={{ textDecorationLine: "underline" }} onPress={() => Linking.openURL(t.value).catch(() => {})}>{t.value}</Text>
                  : <Text key={i}>{t.value}</Text>)}
        </React.Fragment>
      ))}
    </Text>
  );
}

export function PolicyBlocks({ blocks }: { blocks: Block[] }) {
  const c = useThemeColors();
  return (
    <View style={{ gap: 12 }}>
      {blocks.map((b, i) => {
        if (b.kind === "h3") return <Text key={i} style={{ color: c.text, fontSize: 17, fontWeight: "700", marginTop: 6 }}>{b.text}</Text>;
        if (b.kind === "p") return <Inline key={i} src={b.text} />;
        if (b.kind === "ul") return (
          <View key={i} style={{ gap: 6 }}>
            {b.items.map((it, j) => <View key={j} style={{ flexDirection: "row", gap: 8 }}><Text style={{ color: c.text }}>•</Text><View style={{ flex: 1 }}><Inline src={it} /></View></View>)}
          </View>
        );
        if (b.kind === "table") return (
          <View key={i} style={{ borderWidth: 1, borderColor: c.border, borderRadius: 8 }}>
            {[b.headers, ...b.rows].map((row, r) => (
              <View key={r} style={{ flexDirection: "row", borderTopWidth: r ? 1 : 0, borderTopColor: c.border }}>
                {row.map((cell, k) => <View key={k} style={{ flex: 1, padding: 8 }}>{r ? <Inline src={cell} /> : <Text style={{ color: c.text, fontWeight: "700" }}>{cell}</Text>}</View>)}
              </View>
            ))}
          </View>
        );
        return null;
      })}
    </View>
  );
}
