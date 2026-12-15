/** The /share fragment is read by the browser only. No player, video fetch or third-party embed before a tap. */
import Play from "lucide-react-native/icons/play";
import React, { useEffect, useState } from "react";
import { Image, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { body, heading } from "../fonts";
import { Sheet } from "../Sheet";
import { C, vehicleColors as V } from "../tokens";
import { Btn } from "../ui";

export function IntroVideo({ desk }: { desk: boolean }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const { height, width } = useWindowDimensions();
  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const hide = () => { if (document.hidden) setOpen(false); };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, [open]);
  if (Platform.OS !== "web") return null;

  return <>
    <Pressable accessibilityRole="button" accessibilityLabel="What is TradeApp? Watch video, 1 minute 41 seconds"
      onPress={() => { setFailed(false); setOpen(true); }} style={[s.tile, desk && { padding: 22 }]} testID="share-intro">
      <Image source={{ uri: "/media/tradeapp-poster.ca6a7469.jpg" }} style={s.poster} accessible={false} />
      <Text style={[s.title, width < 350 && { fontSize: 20 }, desk && { fontSize: 27, lineHeight: 34 }]}>What is TradeApp?</Text>
      <Text style={[s.copy, { width: "62%" }, width < 350 && { fontSize: 12 }]}>Get cover on trade-ins.{"\n"}Find stock for your floor.</Text>
      <View style={s.row}>
        <View style={s.play}><Play size={15} color={C.ink} fill={C.ink} /></View>
        <Text style={s.watch}>Watch video</Text><Text style={s.duration}>·  1:41</Text>
      </View>
    </Pressable>
    <Sheet title="What is TradeApp?" open={open} onClose={() => setOpen(false)} width={470} testID="share-player">
      {open && (failed ? <View style={{ gap: 12 }}>
        <Text style={s.copy}>The video couldn’t load. You can still view the valuation details.</Text>
        <Btn label="Try again" onPress={() => setFailed(false)} />
      </View> : (
        <video aria-label="How dealers get and give cover on TradeApp" controls autoPlay playsInline
          controlsList="nodownload" disablePictureInPicture onError={() => setFailed(true)}
          style={{ width: "100%", height: Math.min(700, height * 0.68), backgroundColor: "black", borderRadius: 10 }}
          src="/media/tradeapp-intro.4c71da0f.mp4">
          <track kind="captions" src="/media/tradeapp-intro.01b54476.vtt" srcLang="en" label="English" />
        </video>
      ))}
    </Sheet>
  </>;
}

const s = StyleSheet.create({
  tile: { backgroundColor: "#172521", borderWidth: 1, borderColor: "#3c534a", borderRadius: 15, padding: 15, overflow: "hidden" },
  poster: { position: "absolute", height: "130%", width: "41%", right: "-4%", top: "-15%", transform: [{ rotate: "9deg" }] },
  title: { ...heading(600), textTransform: "none", fontSize: 23, lineHeight: 28, color: C.white, width: "64%" },
  copy: { ...body(), color: "#cdd6d2", fontSize: 13, lineHeight: 19, marginTop: 6, flexShrink: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 7, marginTop: 12 },
  play: { width: 29, height: 29, alignItems: "center", justifyContent: "center", borderRadius: 16, backgroundColor: V.badge.green },
  watch: { ...body(700), color: V.badge.green, fontSize: 13 },
  duration: { ...body(500), fontSize: 12, color: C.paper },
});
