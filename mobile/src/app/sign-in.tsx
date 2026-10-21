import { Image } from "expo-image";
import { useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, StyleSheet, type TextInputInstance, View } from "react-native";
import { useSession } from "../lib/session";
import { Button } from "../ui/Button";
import { Field, Notice, Screen } from "../ui/primitives";
import { Text } from "../ui/Text";

/**
 * Sign-in only (founder decision 1): nothing about creating an account or where to do it. Password
 * for now; the email link joins it in stage 1. "Forgot your password?" emails a reset link, which
 * sets the new password on mastorehq.com.
 */
export default function SignIn() {
  const { signInWithPassword, sendPasswordReset } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const passwordRef = useRef<TextInputInstance>(null);

  async function submit() {
    if (!email.trim() || !password) {
      setError("Enter your email and password.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const problem = await signInWithPassword(email, password);
    // On success the button stays busy until the app opens.
    if (problem) {
      setError(problem);
      setBusy(false);
    }
  }

  async function forgot() {
    setError(null);
    setNotice(null);
    const problem = await sendPasswordReset(email);
    if (problem) setError(problem);
    else setNotice(`If ${email.trim()} has a Mastore login, a link to set a new password is on its way.`);
  }

  return (
    <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <Screen>
        <View style={styles.head}>
          <Image
            source={require("../../assets/mark.png")}
            style={styles.mark}
            contentFit="contain"
            accessible={false}
          />
          <Text variant="largeTitle" accessibilityRole="header">
            Sign in
          </Text>
          <Text tone="ink2">Sign in with the email you use for Mastore.</Text>
        </View>
        {error ? <Notice kind="error">{error}</Notice> : null}
        {notice ? <Notice kind="ok">{notice}</Notice> : null}
        <Field
          label="Email"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          textContentType="username"
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => passwordRef.current?.focus()}
        />
        <Field
          ref={passwordRef}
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
        <Button tone="tertiary" label="Forgot your password?" onPress={forgot} disabled={busy} />
      </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  head: { gap: 8, marginTop: 24, marginBottom: 8 },
  mark: { width: 56, height: 34, marginBottom: 16 },
});
