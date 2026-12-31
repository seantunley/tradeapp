/** Under details only TradeApp can change (#1613): who to ask, with the way to Support. */
import { useRouter } from "expo-router";
import React from "react";
import { Text } from "react-native";

import { useDealerDialog } from "../dealerDialogContext";
import { TYPE } from "../fonts";
import { C } from "../tokens";
import { TextLink } from "../ui";

/** `what`: "your name, mobile number or email". Support opens in the same dialog on a computer, on its page elsewhere. */
export function SupportNote({ what }: { what: string }) {
  const showDialog = useDealerDialog();
  const router = useRouter();
  return (
    <Text style={[TYPE.textSm, { color: C.sand }]}>
      {`To change ${what}, contact `}
      <TextLink inline size={14} label="TradeApp support" onPress={() => (showDialog ? showDialog("help") : router.push("/support" as never))} />.
    </Text>
  );
}
