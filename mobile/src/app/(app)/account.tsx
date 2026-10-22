import type { AccountResponse } from "@contract/app-v1";
import { router } from "expo-router";
import { useState } from "react";
import { StyleSheet, Switch, View } from "react-native";
import { useAction } from "../../lib/action";
import { ApiError } from "../../lib/api";
import { setFlash } from "../../lib/flash";
import { useSession } from "../../lib/session";
import { shareExport } from "../../lib/share";
import { useScreen } from "../../lib/useScreen";
import { colour, space, TOUCH } from "../../theme/tokens";
import { Back } from "../../ui/Back";
import { Button } from "../../ui/Button";
import { Card, Field, Notice, Screen, Skeleton } from "../../ui/primitives";
import { Text } from "../../ui/Text";

const EXPORTS = [
  { file: "products", label: "Products", hint: "One row per SKU: title, SKU, barcode, price, cost and stock." },
  { file: "listings", label: "Listings", hint: "Every listing on each marketplace, with its SKU, price and quantity." },
  { file: "sales", label: "Sales", hint: "Every item sold in the last 12 months, by marketplace and order." },
] as const;

type Message = { kind: "ok" | "error"; text: string };

/** Account: the web's /app/account, with nothing about subscriptions (store rules). */
export default function Account() {
  const screen = useScreen<AccountResponse>("account");
  const session = useSession();
  const [message, setMessage] = useState<Message | null>(null);
  const a = screen.status === "ready" ? screen.data : null;
  const done = async (r: { ok: true; notice: string } | { ok: false; error: string }) => {
    setMessage(r.ok ? { kind: "ok", text: r.notice } : { kind: "error", text: r.error });
    await screen.reload();
  };
  return (
    <Screen>
      <Back label="More" fallback="/more" />
      <Text variant="largeTitle" accessibilityRole="header">
        Account
      </Text>
      {a ? (
        <Text tone="ink2">
          Signed in as {a.email ?? "you"}, in {a.workspaceName}.
        </Text>
      ) : null}
      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
      {screen.status === "loading" ? <Skeleton height={240} /> : null}
      {screen.status === "error" ? <Notice kind="error">{screen.error.message}</Notice> : null}
      {a?.closesOn ? (
        <Notice kind="error">
          {a.workspaceName} closes on {a.closesOn}. Until then everything works as normal
          {a.isOwner ? ", and you can cancel the closure below." : "."}
        </Notice>
      ) : null}
      {a ? (
        <>
          <Password email={a.email} onDone={setMessage} />
          {a.isOwner ? (
            <>
              <Weekly on={a.weeklyEmail} onDone={done} />
              <Exports name={a.workspaceName} onDone={setMessage} />
              <Close
                a={a}
                onDone={async (r) => {
                  await done(r);
                  // Closing or cancelling can change whether the workspace can be used: read it again.
                  await session.reload();
                }}
              />
            </>
          ) : (
            <>
              <Card>
                <Text tone="ink2">
                  The weekly email, downloading the data and closing the workspace are for the workspace owner
                  {a.ownerEmail ? `, ${a.ownerEmail}` : ""}.
                </Text>
              </Card>
              <Leave
                a={a}
                onDone={async (r) => {
                  if (!r.ok) {
                    setMessage({ kind: "error", text: r.error });
                    return;
                  }
                  // Out of this workspace: say so on Home of the next one (or the no-workspace screen).
                  setFlash("home", { kind: "ok", text: r.notice });
                  router.replace("/");
                  await session.reload();
                }}
              />
            </>
          )}
        </>
      ) : null}
    </Screen>
  );
}

type Done = (r: { ok: true; notice: string } | { ok: false; error: string }) => Promise<void>;

function Password({ email, onDone }: { email: string | null; onDone: (m: Message) => void }) {
  const session = useSession();
  const [busy, setBusy] = useState(false);
  if (!email) return null;
  return (
    <Card>
      <Text variant="bodyStrong">Password</Text>
      <Text variant="small" tone="ink2">
        We email you a link to set a new one. It opens in your browser.
      </Text>
      <Button
        tone="tertiary"
        label="Email me a link to set my password"
        busy={busy}
        onPress={async () => {
          setBusy(true);
          const problem = await session.sendPasswordReset(email);
          setBusy(false);
          onDone(
            problem
              ? { kind: "error", text: problem }
              : { kind: "ok", text: `A link to set your password is on its way to ${email}.` },
          );
        }}
      />
    </Card>
  );
}

function Weekly({ on, onDone }: { on: boolean; onDone: Done }) {
  const action = useAction();
  return (
    <Card>
      <View style={styles.switchRow}>
        <View style={styles.flex}>
          <Text variant="bodyStrong">Weekly sales email</Text>
          <Text variant="small" tone="ink2">
            Every Monday at 8am: last week's sales, best marketplace, oversells prevented and anything running low.
          </Text>
        </View>
        <Switch
          value={on}
          disabled={action.busy}
          accessibilityLabel="Weekly sales email"
          trackColor={{ true: colour.orange600, false: colour.lineStrong }}
          thumbColor={colour.white}
          ios_backgroundColor={colour.lineStrong}
          onValueChange={async (v) => onDone(await action.run("account/weekly", { on: v }))}
        />
      </View>
    </Card>
  );
}

function Exports({ name, onDone }: { name: string; onDone: (m: Message) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <Card>
      <Text variant="bodyStrong">Download your data</Text>
      <Text variant="small" tone="ink2">
        Spreadsheet files (CSV) of what Mastore holds for {name}. No buyer names or addresses are included.
      </Text>
      {EXPORTS.map((x) => (
        <View key={x.file} style={styles.gap}>
          <Button
            tone="tertiary"
            label={`Share ${x.label.toLowerCase()}`}
            busy={busy === x.file}
            disabled={busy !== null}
            onPress={async () => {
              setBusy(x.file);
              try {
                await shareExport(x.file);
              } catch (e) {
                onDone({
                  kind: "error",
                  text: e instanceof ApiError ? e.message : "That file couldn't be made just now.",
                });
              } finally {
                setBusy(null);
              }
            }}
          />
          <Text variant="small" tone="ink3">
            {x.hint}
          </Text>
        </View>
      ))}
    </Card>
  );
}

function Close({ a, onDone }: { a: AccountResponse; onDone: Done }) {
  const action = useAction();
  const [typed, setTyped] = useState("");
  if (a.closesOn) {
    return (
      <Card>
        <Text variant="bodyStrong">Close this workspace</Text>
        <Text tone="ink2">
          You asked to close {a.workspaceName}. On {a.closesOn} Mastore disconnects your marketplaces, deletes the
          access they gave it and closes the workspace for everyone in it.
        </Text>
        <Button
          label="Cancel the closure"
          busy={action.busy}
          onPress={async () => onDone(await action.run("account/cancel-closure"))}
        />
      </Card>
    );
  }
  return (
    <Card>
      <Text variant="bodyStrong">Close this workspace</Text>
      <Text tone="ink2">
        {a.closureDays} days from now Mastore disconnects your marketplaces, deletes the access they gave it and closes
        the workspace for everyone in it. You can cancel any time before then. Your listings on the marketplaces stay
        exactly as they are.
      </Text>
      <Field
        label={`Type ${a.workspaceName} to confirm`}
        value={typed}
        onChangeText={setTyped}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
      />
      <Button
        tone="danger"
        label="Close workspace"
        disabled={typed.trim() !== a.workspaceName.trim()}
        busy={action.busy}
        onPress={async () => onDone(await action.run("account/close", { confirm: typed }))}
      />
    </Card>
  );
}

function Leave({ a, onDone }: { a: AccountResponse; onDone: Done }) {
  const action = useAction();
  const [sure, setSure] = useState(false);
  return (
    <Card>
      <Text variant="bodyStrong">Leave this workspace</Text>
      <Text tone="ink2">
        Your login to {a.workspaceName} ends at once, including any AI assistant you use with it. To come back, ask{" "}
        {a.ownerEmail ?? "the workspace owner"} to invite you again.
      </Text>
      {sure ? (
        <Button
          tone="danger"
          label={`Leave ${a.workspaceName}`}
          busy={action.busy}
          onPress={async () => onDone(await action.run("account/leave"))}
        />
      ) : (
        <Button tone="tertiary" label={`Leave ${a.workspaceName}…`} onPress={() => setSure(true)} />
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  gap: { gap: space.xs },
  switchRow: { flexDirection: "row", alignItems: "center", gap: space.m, minHeight: TOUCH },
});
