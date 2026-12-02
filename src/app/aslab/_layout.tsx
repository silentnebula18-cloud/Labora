import { Stack } from "expo-router";

export default function AslabLayout() {
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        animation: "slide_from_right",
      }}
    >
      <Stack.Screen name="index" options={{ animation: "none" }} />
      <Stack.Screen
        name="laboratorium/index"
        options={{ animation: "none" }}
      />
      <Stack.Screen name="profil" options={{ animation: "none" }} />
    </Stack>
  );
}
