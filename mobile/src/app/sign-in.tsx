import * as AppleAuthentication from "expo-apple-authentication";
import { Image } from "expo-image";
import { useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, StyleSheet, type TextInputInstance, View } from "react-native";
import { useSession } from "../lib/session";
import { appleSignInAvailable, signInWithApple, signInWithGoogle } from "../lib/social-sign-in";
import { supabase } from "../lib/supabase";
import { colour, radius, TOUCH } from "../theme/tokens";
import { Button } from "../ui/Button";
import { GoogleG } from "../ui/GoogleG";
import { Field, Notice, Screen } from "../ui/primitives";
import { Text } from "../ui/Text";

/**
 * Sign-in only (founder decision 1): nothing about creating an account or where to do it. The same
 * two ways as the web: an email (here, the code in it) or a password. "Forgot your password?" emails
 * a reset link, which sets the new password on mastorehq.com.
 */
export default function SignIn() {
  const session = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [busy, setBusy] = useState<"code" | "password" | "verify" | "forgot" | "google" | "apple" | null>(null);
  const [apple, setApple] = useState(false);
  useEffect(() => {
    appleSignInAvailable().then(setApple);
  }, []);
  // One email a minute, for every address alike (Supabase throttles real logins, and the screen must
  // not behave differently for addresses without one).
  const [waitUntil, setWaitUntil] = useState(0);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (waitUntil <= now) return;
    const t = setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(t);
  }, [waitUntil, now]);
  const wait = Math.max(0, Math.ceil((waitUntil - now) / 1000));
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const passwordRef = useRef<TextInputInstance>(null);

  function reset() {
    setError(null);
    setNotice(null);
  }

  async function sendCode() {
    reset();
    setBusy("code");
    const problem = await session.sendSignInCode(email);
    setBusy(null);
    if (problem) {
      setError(problem);
      return;
    }
    const again = step === "code";
    setWaitUntil(Date.now() + 60_000);
    setNow(Date.now());
    setCode("");
    setStep("code");
    if (again) setNotice("A new code is on its way. Use the newest email.");
  }

  async function verify() {
    reset();
    setBusy("verify");
    const problem = await session.verifySignInCode(email, code);
    // On success the button stays busy until the app opens.
    if (problem) {
      setError(problem);
      setBusy(null);
    }
  }

  async function withPassword() {
    reset();
    if (!email.trim() || !password) {
      setError("Enter your email and password.");
      return;
    }
    setBusy("password");
    const problem = await session.signInWithPassword(email, password);
    if (problem) {
      setError(problem);
      setBusy(null);
    }
  }

  /** Google or Apple: on success the button stays busy until the app opens. */
  async function social(which: "google" | "apple") {
    reset();
    setBusy(which);
    const problem = await (which === "google" ? signInWithGoogle() : signInWithApple());
    if (problem) setError(problem);
    // Cancelled or failed: free the screen. Signed in: the app opens over it.
    const { data } = await supabase.auth.getSession();
    if (problem || !data.session) setBusy(null);
  }

  async function forgot() {
    reset();
    setBusy("forgot");
    const problem = await session.sendPasswordReset(email);
    setBusy(null);
    if (problem) setError(problem);
    else setNotice(`If ${email.trim()} has a Mastore login, a link to set a new password is on its way.`);
  }

  if (step === "code") {
    return (
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <Screen>
          <View style={styles.head}>
            <Text variant="largeTitle" accessibilityRole="header">
              Check your email
            </Text>
            <Text tone="ink2">
              If {email.trim()} has a Mastore login, a sign-in email is on its way. Enter the code from the newest one
              here.
            </Text>
          </View>
          {error ? <Notice kind="error">{error}</Notice> : null}
          {notice ? <Notice kind="ok">{notice}</Notice> : null}
          <Field
            label="Code"
            value={code}
            onChangeText={setCode}
            keyboardType="number-pad"
            textContentType="oneTimeCode"
            autoComplete="one-time-code"
            autoFocus
            maxLength={12}
            returnKeyType="go"
            onSubmitEditing={verify}
          />
          <Button label="Sign in" onPress={verify} busy={busy === "verify"} />
          <Button
            tone="tertiary"
            label={wait > 0 ? `Send a new code in ${wait}s` : "Send a new code"}
            onPress={sendCode}
            busy={busy === "code"}
            disabled={wait > 0 || busy === "verify"}
          />
          <Button
            tone="plain"
            label="Use a different email"
            onPress={() => {
              reset();
              setStep("email");
            }}
          />
        </Screen>
      </KeyboardAvoidingView>
    );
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
          <Text tone="ink2">Sign in the way you do on mastorehq.com.</Text>
        </View>
        {error ? <Notice kind="error">{error}</Notice> : null}
        {notice ? <Notice kind="ok">{notice}</Notice> : null}
        {apple ? (
          <AppleAuthentication.AppleAuthenticationButton
            buttonType={AppleAuthentication.AppleAuthenticationButtonType.CONTINUE}
            buttonStyle={AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
            cornerRadius={radius.control}
            style={styles.apple}
            onPress={() => {
              if (busy === null) void social("apple");
            }}
          />
        ) : null}
        <Button
          tone="secondary"
          label="Continue with Google"
          icon={<GoogleG />}
          onPress={() => void social("google")}
          busy={busy === "google"}
          disabled={busy !== null && busy !== "google"}
        />

        <View style={styles.or}>
          <View style={styles.rule} />
          <Text variant="small" tone="ink2">
            or use your email
          </Text>
          <View style={styles.rule} />
        </View>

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
        <Button
          label="Email me a sign-in code"
          onPress={sendCode}
          busy={busy === "code"}
          disabled={busy !== null && busy !== "code"}
        />

        <View style={styles.or}>
          <View style={styles.rule} />
          <Text variant="small" tone="ink2">
            or use a password
          </Text>
          <View style={styles.rule} />
        </View>

        <Field
          ref={passwordRef}
          label="Password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete="current-password"
          textContentType="password"
          returnKeyType="go"
          onSubmitEditing={withPassword}
        />
        <Button
          tone="tertiary"
          label="Sign in with password"
          onPress={withPassword}
          busy={busy === "password"}
          disabled={busy !== null && busy !== "password"}
        />
        <Button
          tone="plain"
          label="Forgot your password?"
          onPress={forgot}
          busy={busy === "forgot"}
          disabled={busy !== null && busy !== "forgot"}
        />
      </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  head: { gap: 8, marginTop: 24, marginBottom: 8 },
  mark: { width: 56, height: 34, marginBottom: 16 },
  or: { flexDirection: "row", alignItems: "center", gap: 12, marginVertical: 8 },
  apple: { width: "100%", height: TOUCH },
  rule: { flex: 1, height: StyleSheet.hairlineWidth * 2, backgroundColor: colour.line },
});
