/** Give cover: the Car Feed browse (#622: the only dealer UI; the classic list is retired). */
import { GivingSide } from "@/src/redesign/GivingSide";
import { GiveRedesign } from "@/src/redesign/give/GiveRedesign";

export default function GiveCoverScreen() {
  return <GivingSide><GiveRedesign /></GivingSide>;
}
