import * as LocalAuthentication from "expo-local-authentication";
import * as SecureStore from "expo-secure-store";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";

const ON_KEY = "mastore.unlock";
const ASKED_KEY = "mastore.unlock.asked";

/** Away longer than this, the app asks for Face ID (or fingerprint) again. */
const RELOCK_AFTER_MS = 5 * 60_000;

/**
 * When the seller was last in the unlocked app, for this run of the app. Kept outside React so a
 * remount (the app reloading after a dropped connection) does not ask again within the grace time.
 */
let lastUnlockedUse: number | null = null;

export type UnlockKind = "Face ID" | "Touch ID" | "fingerprint" | "face unlock" | null;

interface Unlock {
  /** What this phone can use, by its own name. Null: no biometrics set up, so nothing is offered. */
  kind: UnlockKind;
  on: boolean;
  /** Offered once after signing in; this records the answer. */
  asked: boolean;
  /** True until the saved choice is read, so app content never flashes before the lock. */
  loading: boolean;
  locked: boolean;
  /**
   * Content must be hidden: loading, locked, or (with the lock on) the app not in front, so the app
   * switcher's snapshot and the first frame back never show the seller's data.
   */
  covered: boolean;
  setOn(on: boolean): Promise<boolean>;
  dismissOffer(): Promise<void>;
  unlock(): Promise<void>;
}

const Ctx = createContext<Unlock | null>(null);

async function detect(): Promise<UnlockKind> {
  if (Platform.OS === "web") return null;
  if (!(await LocalAuthentication.hasHardwareAsync()) || !(await LocalAuthentication.isEnrolledAsync())) return null;
  const types = await LocalAuthentication.supportedAuthenticationTypesAsync();
  const face = types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION);
  if (Platform.OS === "ios") return face ? "Face ID" : "Touch ID";
  return types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT)
    ? "fingerprint"
    : face
      ? "face unlock"
      : null;
}

async function check(kind: UnlockKind): Promise<boolean> {
  const r = await LocalAuthentication.authenticateAsync({
    promptMessage: "Unlock Mastore",
    cancelLabel: "Cancel",
    // The phone's passcode is the fallback after failed tries, as in other apps.
    disableDeviceFallback: false,
    fallbackLabel: kind === "Face ID" ? "Use passcode" : undefined,
  });
  return r.success;
}

/**
 * Optional unlock with the phone's Face ID, Touch ID or fingerprint, for the signed-in app. Off
 * until the seller turns it on. Locks at launch and after RELOCK_AFTER_MS in the background.
 * It guards the screen only: the session itself is in the Keychain either way. Mounted with the
 * signed-in tabs, so each sign-in reads the saved choice afresh. Anything shown outside the tabs
 * (a root-level modal added later) must sit inside this provider too, or it is not covered.
 */
export function UnlockProvider({ children }: { children: ReactNode }) {
  const [kind, setKind] = useState<UnlockKind>(null);
  const [on, setOnState] = useState(false);
  const [asked, setAsked] = useState(true);
  const [locked, setLocked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [front, setFront] = useState(AppState.currentState === "active");
  const backgroundAt = useRef<number | null>(null);

  useEffect(() => {
    void (async () => {
      const k = await detect().catch(() => null);
      const isOn = k !== null && (await SecureStore.getItemAsync(ON_KEY).catch(() => null)) === "1";
      setKind(k);
      setOnState(isOn);
      setLocked(isOn && (lastUnlockedUse === null || Date.now() - lastUnlockedUse > RELOCK_AFTER_MS));
      setAsked((await SecureStore.getItemAsync(ASKED_KEY).catch(() => null)) === "1");
      setLoading(false);
    })();
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      setFront(s === "active");
      if (s === "background") {
        backgroundAt.current = Date.now();
        if (!locked) lastUnlockedUse = Date.now();
      }
      if (s === "active" && backgroundAt.current !== null) {
        if (on && Date.now() - backgroundAt.current > RELOCK_AFTER_MS) setLocked(true);
        backgroundAt.current = null;
      }
    });
    return () => sub.remove();
  }, [on, locked]);

  const setOn = useCallback(
    async (next: boolean) => {
      // Turning it on proves it works first, so nobody locks themselves out with a broken sensor.
      if (next && !(await check(kind))) return false;
      if (next) lastUnlockedUse = Date.now();
      await SecureStore.setItemAsync(ON_KEY, next ? "1" : "0");
      await SecureStore.setItemAsync(ASKED_KEY, "1");
      setOnState(next);
      setAsked(true);
      return true;
    },
    [kind],
  );

  const unlock = useCallback(async () => {
    if (await check(kind)) {
      lastUnlockedUse = Date.now();
      setLocked(false);
    }
  }, [kind]);

  const dismissOffer = useCallback(async () => {
    await SecureStore.setItemAsync(ASKED_KEY, "1");
    setAsked(true);
  }, []);

  const value: Unlock = {
    kind,
    on,
    asked,
    loading,
    locked: locked && on,
    covered: loading || (on && (locked || !front)),
    setOn,
    dismissOffer,
    unlock,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useUnlock(): Unlock {
  const v = useContext(Ctx);
  if (!v) throw new Error("useUnlock outside UnlockProvider");
  return v;
}

/** Forget the choice on sign-out, so the next person to sign in on this phone is asked afresh. */
export async function forgetUnlock(): Promise<void> {
  lastUnlockedUse = null;
  if (Platform.OS === "web") return;
  await SecureStore.deleteItemAsync(ON_KEY).catch(() => {});
  await SecureStore.deleteItemAsync(ASKED_KEY).catch(() => {});
}
