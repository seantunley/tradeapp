/** Get cover 4b / 4c (#193): accept a cover on one of your cars. Behind TRADE_FLOW_REDESIGN; without it, the vehicle. */
import React from "react";
import { Redirect, useLocalSearchParams } from "expo-router";
import { TRADE_FLOW_REDESIGN } from "@/src/features/flags";
import { useCoversReceived } from "@/src/features/getcover/useCoversReceived";
import { CoversReceivedScreen } from "@/src/features/getcover/CoversReceivedScreen";

export default function GetCoverReceived() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const g = useCoversReceived(TRADE_FLOW_REDESIGN ? id : undefined);
  if (!TRADE_FLOW_REDESIGN) return <Redirect href={`/vehicle/${id}` as never} />;
  return <CoversReceivedScreen g={g} id={String(id)} />;
}
