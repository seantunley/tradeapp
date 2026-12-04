/**
 * The last line for a screen that throws while rendering (#290). Without it the app goes blank and nobody is told.
 * It reports the crash to the server's System log and shows a plain message with a way back in.
 */
import React from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { reportError } from "@/src/utils/reportError";

type Props = { children: React.ReactNode };
type State = { failed: boolean };

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    reportError("crash", error);
  }

  retry = () => {
    if (Platform.OS === "web" && typeof window !== "undefined") window.location.reload();
    else this.setState({ failed: false });
  };

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, backgroundColor: "#050505" }} testID="app-crashed">
        <Text style={{ color: "#F4F4F2", fontSize: 20, fontWeight: "600", marginBottom: 8 }}>Something went wrong</Text>
        <Text style={{ color: "#B9B9B4", fontSize: 15, textAlign: "center", marginBottom: 20 }}>
          This screen stopped working. TradeAPP has been told. Try again.
        </Text>
        <Pressable onPress={this.retry} accessibilityRole="button" testID="app-crashed-retry"
          style={{ paddingVertical: 12, paddingHorizontal: 20, borderRadius: 10, backgroundColor: "#C6F432" }}>
          <Text style={{ color: "#050505", fontSize: 16, fontWeight: "600" }}>Try again</Text>
        </Pressable>
      </View>
    );
  }
}
