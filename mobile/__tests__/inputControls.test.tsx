import { expect, test } from "@jest/globals";
import { render, screen } from "@testing-library/react-native";
import { createRef } from "react";
import { ScrollView, StyleSheet, TextInput } from "react-native";
import { GestureHandlerRootView, KeyboardAwareScrollView, KeyboardProvider } from "@/src/components/InputControls.web";

test("the web offer form keeps its scroll ref, tap behaviour and space below the focused input", async () => {
  const ref = createRef<ScrollView>();
  await render(
    <GestureHandlerRootView style={{ flex: 1 }}>
      <KeyboardProvider>
        <KeyboardAwareScrollView testID="offer-scroll" ref={ref} bottomOffset={24}
          keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 220 }}>
          <TextInput testID="amount" />
        </KeyboardAwareScrollView>
      </KeyboardProvider>
    </GestureHandlerRootView>,
  );
  const scroll = screen.getByTestId("offer-scroll");
  expect(StyleSheet.flatten(scroll.props.style)).toMatchObject({ scrollPaddingBottom: 24 });
  expect(scroll.props.keyboardShouldPersistTaps).toBe("handled");
  expect(screen.getByTestId("amount")).toBeTruthy();
  expect(typeof ref.current?.scrollTo).toBe("function");
});
