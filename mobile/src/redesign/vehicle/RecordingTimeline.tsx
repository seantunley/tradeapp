import React, { useState, type RefObject } from "react";
import { Text, TextInput, View } from "react-native";
import { matchesTopic, MAX_MARKS, topicName, type Bookmark } from "@/src/features/submit/recordingTopics";
import { TYPE } from "../fonts";
import { C, CONTROL } from "../tokens";
import { Btn } from "../ui";

const clock = (s: number) => Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");

function playAt(audio: HTMLAudioElement, second: number) {
  audio.currentTime = second;
  return audio.play();
}

/** Only mounted for an open, authorised clip. Searches never leave the device. */
export function RecordingTimeline({ marks, player }: { marks: Bookmark[]; player: RefObject<HTMLAudioElement | null> }) {
  const [search, setSearch] = useState("");
  const [all, showAll] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const matches = marks.filter(m => matchesTopic(m, search));
  const jump = async (second: number) => {
    const audio = player.current;
    if (!audio) return;
    setBlocked(false);
    try {
      await playAt(audio, second);
    } catch {
      if (audio === player.current) setBlocked(true);
    }
  };
  return <View style={{ gap: 6 }}>
    <Text style={[TYPE.textSm, { color: C.sand }]}>
      Jump to a mention · Approximate times{marks.length === MAX_MARKS ? " · First 64 bookmarks" : ""}
    </Text>
    <TextInput accessibilityLabel="Search recording topics" placeholder="Search parts or topics"
      value={search} onChangeText={value => { setSearch(value); showAll(false); }}
      maxLength={60} autoComplete="off" autoCorrect={false} placeholderTextColor={C.sand}
      style={[TYPE.textMd, { color: C.white, borderWidth: 1, borderColor: CONTROL.edge,
        borderRadius: CONTROL.radius, paddingHorizontal: 12, minHeight: 44 }]} />
    {!matches.length ? <Text style={[TYPE.textSm, { color: C.sand }]}>No matching bookmarks in this recording.</Text> : null}
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {(all ? matches : matches.slice(0, 6)).map(m => <Btn key={m.second + ":" + m.topic} small
        label={clock(m.second) + " · " + topicName(m)} onPress={() => { void jump(m.second); }}
        accessibilityLabel={"Play " + topicName(m) + " at " + clock(m.second)} />)}
    </View>
    {matches.length > 6 ? <Btn kind="link" expanded={all} label={all ? "Show fewer" : "Show all " + matches.length}
      onPress={() => showAll(!all)} /> : null}
    {blocked ? <Text role="alert" style={[TYPE.textSm, { color: C.amber }]}>Use the audio controls to play from this time.</Text> : null}
  </View>;
}
