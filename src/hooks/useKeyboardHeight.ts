import { useEffect, useState } from "react";
import { Keyboard, Platform } from "react-native";

/**
 * Mengembalikan tinggi keyboard lunak (dalam dp) secara real-time agar form
 * di layar penuh maupun BottomSheetModal (Android Edge-to-Edge & iOS) selalu
 * dapat di-scroll tanpa tertutup keyboard.
 */
export function useKeyboardHeight(enabled = true): number {
  const [height, setHeight] = useState(0);

  useEffect(() => {
    if (!enabled) return;

    const showEvent =
      Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent =
      Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";

    const showSub = Keyboard.addListener(showEvent, (event) => {
      const nextHeight = Math.max(0, Math.round(event.endCoordinates?.height ?? 0));
      setHeight(nextHeight);
    });

    const hideSub = Keyboard.addListener(hideEvent, () => {
      setHeight(0);
    });

    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [enabled]);

  return enabled ? height : 0;
}
