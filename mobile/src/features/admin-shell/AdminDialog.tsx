/**
 * Every pop-up in the admin cockpit (#1536): one backdrop, one card, the title and Close at the top, the buttons at the
 * bottom right, and only the middle scrolls. A long form sits in two columns (`FormGrid`), one below the other on a
 * narrow screen. A click outside doesn't close it, so a half-filled form isn't lost by accident.
 */
import React from "react";
import { KeyboardAvoidingView, Platform, ScrollView, View } from "react-native";
import X from "lucide-react-native/icons/x";
import { PopupModal } from "@/src/components/PopupModal";
import { popupBackdrop, popupCard } from "@/src/theme/popup";
import { AdminText as Text } from "./AdminText";
import { Button, useAdminUi } from "./ui";

/** `small`: a question or a few fields. `form`: two columns. `wide`: a table or a picture beside its form. */
const WIDTH = { small: 520, form: 760, wide: 940 } as const;

export function AdminDialog({ visible = true, title, description, badge, size = "small", onClose, closeDisabled, footer, children, testID, closeTestID }: {
  visible?: boolean;
  title?: string;
  description?: React.ReactNode;
  badge?: React.ReactNode;
  size?: keyof typeof WIDTH;
  /** Left out for a pop-up that must be answered with its own button. */
  onClose?: () => void;
  closeDisabled?: boolean;
  footer?: React.ReactNode;
  children?: React.ReactNode;
  testID?: string;
  closeTestID?: string;
}) {
  const { c } = useAdminUi();
  return (
    <PopupModal visible={visible} transparent onRequestClose={() => { if (!closeDisabled) onClose?.(); }}>
      <KeyboardAvoidingView style={popupBackdrop} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View testID={testID} accessibilityViewIsModal accessibilityLabel={title} style={[popupCard(c), { maxWidth: WIDTH[size] }]}>
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 16, paddingLeft: 22, paddingRight: 14, paddingTop: 16, paddingBottom: 14,
            borderBottomWidth: 1, borderColor: c.border }}>
            <View style={{ flex: 1, gap: 4, paddingTop: 4 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <Text accessibilityRole="header" style={{ color: c.text, fontSize: 18, lineHeight: 24, fontWeight: "700" }}>{title}</Text>
                {badge}
              </View>
              {description ? <Text style={{ color: c.textSecondary, fontSize: 14, lineHeight: 20 }}>{description}</Text> : null}
            </View>
            {onClose ? <Button variant="ghost" icon={X} accessibilityLabel="Close" testID={closeTestID} disabled={closeDisabled} onPress={onClose} /> : null}
          </View>
          <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: 22, paddingVertical: 18, gap: 14 }}
            keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
          {footer ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, paddingHorizontal: 22, paddingVertical: 14,
              borderTopWidth: 1, borderColor: c.border }}>{footer}</View>
          ) : null}
        </View>
      </KeyboardAvoidingView>
    </PopupModal>
  );
}

/** Fields side by side where there is room for two. Wrap one in `FullRow` to give it the whole width. */
export function FormGrid({ children }: { children: React.ReactNode }) {
  return <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 14 }}>
    {React.Children.map(children, (child) => !child ? null
      : React.isValidElement(child) && child.type === FullRow ? child
        : <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 280, minWidth: 0 }}>{child}</View>)}
  </View>;
}

export function FullRow({ children }: { children: React.ReactNode }) {
  return <View style={{ width: "100%" }}>{children}</View>;
}

/** A heading between two groups of fields. */
export function FormHeading({ children }: { children: string }) {
  const { c } = useAdminUi();
  return <Text accessibilityRole="header" style={{ color: c.text, fontSize: 14, fontWeight: "700", paddingTop: 4 }}>{children}</Text>;
}
