/**
 * The last line for a screen that throws while rendering (#290). Without it the app goes blank and nobody is told.
 * It reports the crash to the server's System log and shows a plain message with a way back in.
 *
 * The way back must not lead to the same crash. On the web "Try again" reloads the page. On a phone it first leaves
 * the screen that crashed (to the home screen) and then shows the app again; rendering the same screen again would
 * only throw again, and this boundary replaces the whole navigation, so there would be no way out. If the app
 * crashes again after that, the screen offers a full restart instead, and failing that says to close the app.
 */
import React from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { reportError } from "@/src/utils/reportError";

type Props = {
  children: React.ReactNode;
  /** Leave the screen that crashed. The root layout passes the router: `() => router.replace("/")`. */
  goHome?: () => void;
  /** Restart the whole app (expo-updates on a phone). */
  restart?: () => Promise<void>;
};
type State = { failed: boolean; round: number; retried: boolean; stuck: boolean };

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { failed: false, round: 0, retried: false, stuck: false };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    reportError("crash", error);
  }

  retry = () => {
    if (Platform.OS === "web" && typeof window !== "undefined") {
      window.location.reload();
      return;
    }
    try {
      this.props.goHome?.();
    } catch (why) {
      reportError("unhandled", why, { action: "leave the crashed screen" });
    }
    // a new round remounts everything under the boundary, so nothing half-built is reused
    this.setState((s) => ({ failed: false, round: s.round + 1, retried: true }));
  };

  restart = async () => {
    try {
      if (!this.props.restart) throw new Error("No restart available");
      await this.props.restart();
    } catch (why) {
      reportError("unhandled", why, { action: "restart after a crash" });
      this.setState({ stuck: true });
    }
  };

  render() {
    if (!this.state.failed) return <React.Fragment key={this.state.round}>{this.props.children}</React.Fragment>;
    const again = this.state.retried;  // it crashed again after "Try again": offer the restart
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, backgroundColor: "#050505" }} testID="app-crashed">
        <Text style={{ color: "#F4F4F2", fontSize: 20, fontWeight: "600", marginBottom: 8 }}>
          {again ? "Still not working" : "Something went wrong"}
        </Text>
        <Text style={{ color: "#B9B9B4", fontSize: 15, textAlign: "center", marginBottom: 20 }} testID="app-crashed-message">
          {this.state.stuck ? "TradeAPP could not restart itself. Close the app completely and open it again."
            : again ? "TradeAPP stopped again and has been told. Restart the app to carry on."
              : "This screen stopped working. TradeAPP has been told. Try again."}
        </Text>
        {this.state.stuck ? null : (
          <Pressable onPress={again ? this.restart : this.retry} accessibilityRole="button"
            testID={again ? "app-crashed-restart" : "app-crashed-retry"}
            style={{ paddingVertical: 12, paddingHorizontal: 20, borderRadius: 10, backgroundColor: "#C6F432" }}>
            <Text style={{ color: "#050505", fontSize: 16, fontWeight: "600" }}>{again ? "Restart TradeAPP" : "Try again"}</Text>
          </Pressable>
        )}
      </View>
    );
  }
}
