import React from "react";
import { Text } from "react-native";

import { CHECK_SUBMISSION } from "./carStatus";
import { TYPE } from "./fonts";
import { C } from "./tokens";

export function SubmissionAttention() {
  return <Text style={[TYPE.textXs, { color: C.amber }]}>{CHECK_SUBMISSION}</Text>;
}
