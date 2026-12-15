/** Cockpit > Accounts > Admins (#1081): the signed-in admin's own password and sign-in factors, which had no place in
 *  the cockpit before. Locking or signing out another admin stays in Operations > Security (two-person rule). */
import React, { useState } from "react";
import { View } from "react-native";
import { useThemeColors } from "@/src/theme/ThemeContext";
import SecuritySection from "@/src/features/profile/SecuritySection";
import { PasswordChange } from "@/src/redesign/profile/PasswordChange";
import { Button, PageHeader } from "../admin-shell/ui";

export function YourSignIn() {
  const colors = useThemeColors();
  const [password, setPassword] = useState(false);
  return (
    <View style={{ gap: 12 }}>
      <PageHeader title="Your sign-in"
        description="Your own password, passkeys and authenticator app. Changing your password signs you out everywhere."
        actions={<Button label="Change password" testID="admin-change-password" onPress={() => setPassword(true)} />} />
      <SecuritySection colors={colors} />
      <PasswordChange visible={password} onClose={() => setPassword(false)} />
    </View>
  );
}
