import { useState } from "react";
import { KeyboardAvoidingView, Platform, StyleSheet, View } from "react-native";
import { useSession } from "../lib/session";
import { Button } from "../ui/Button";
import { Field, Notice, Screen } from "../ui/primitives";
import { Text } from "../ui/Text";

/**
 * Sign-in only (founder decision 1): nothing about creating an account or where to do it. Password
 * for now; the email link joins it in stage 1, with universal links.
 */
export default function SignIn() {
  const { signInWithPassword } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!email.trim() || !password) {
      setError("Enter your email and password.");
      return;
    }
    setBusy(true);
    setError(null);
    setError(await signInWithPassword(email, password));
    setBusy(false);
  }

  return (
    <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <Screen>
        <View style={styles.head}>
          <Text variant="largeTitle" accessibilityRole="header">
            Sign in
          </Text>
          <Text tone="ink2">Sign in with the email you use for Mastore.</Text>
        </View>
        {error ? <Notice kind="error">{error}</Notice> : null}
        <Field
          label="Email"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          textContentType="username"
          returnKeyType="next"
        />
        <Field
          label="Password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete="current-password"
          textContentType="password"
          returnKeyType="go"
          onSubmitEditing={submit}
        />
        <Button label="Sign in" onPress={submit} busy={busy} />
      </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  head: { gap: 8, marginTop: 24, marginBottom: 8 },
});
