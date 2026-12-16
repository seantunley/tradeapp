import { useAudioPlayer } from "expo-audio";

// Local one-shots, released with setup. Leave the phone's silent-mode policy alone.
export function useBubblePop() {
  const pop = useAudioPlayer(require("@/assets/sounds/pop.wav"));
  const star = useAudioPlayer(require("@/assets/sounds/star.wav"));
  const drop = useAudioPlayer(require("@/assets/sounds/drop.wav"));
  return (vote: number | undefined) => {
    const player = vote === 2 ? star : vote === 1 ? pop : drop;
    if (!player.isLoaded) return;
    void player.seekTo(0).then(() => player.play()).catch(() => {});  // silent-ok: a feedback sound that will not play changes nothing on screen
  };
}
