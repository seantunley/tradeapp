import { Asset } from "expo-asset";
import { useEffect, useRef } from "react";

// Play directly inside the tap event. A browser may block playback or cancel a rapid replay.
export function useBubblePop() {
  const sounds = useRef<HTMLAudioElement[]>([]);
  useEffect(() => {
    if (typeof Audio === "undefined") return;
    const clips = [require("@/assets/sounds/drop.wav"), require("@/assets/sounds/pop.wav"), require("@/assets/sounds/star.wav")];
    const players = clips.map(source => new Audio(Asset.fromModule(source).uri));
    sounds.current = players;
    return () => {
      sounds.current = [];
      players.forEach(player => player.pause());
    };
  }, []);
  return (vote: number | undefined) => {
    const player = sounds.current[vote === 2 ? 2 : vote === 1 ? 1 : 0];
    if (!player) return;
    player.currentTime = 0;
    void player.play().catch(() => {});  // silent-ok: a feedback sound that will not play (a browser blocking autoplay) changes nothing on screen
  };
}
