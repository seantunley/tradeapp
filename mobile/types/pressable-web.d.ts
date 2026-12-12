import "react-native";

declare module "react-native" {
  interface PressableStateCallbackType {
    /** Provided by react-native-web for Pressable style callbacks. */
    readonly hovered?: boolean;
  }
}
