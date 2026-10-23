import type { TeamResponse } from "@contract/app-v1";
import { router } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useAction } from "../../lib/action";
import { useFlash } from "../../lib/flash";
import { useSession } from "../../lib/session";
import { useScreen } from "../../lib/useScreen";
import { colour, space } from "../../theme/tokens";
import { Back } from "../../ui/Back";
import { Badge } from "../../ui/Badge";
import { Button } from "../../ui/Button";
import { Card, Field, Notice, Screen, Skeleton } from "../../ui/primitives";
import { Text } from "../../ui/Text";

/** Team: the web's /app/team. Seats are counts; nothing names a plan. */
export default function Team() {
  const screen = useScreen<TeamResponse>("team");
  const session = useSession();
  const [flash, clearFlash] = useFlash("team");
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const shown = message ?? flash;
  const done = async (r: { ok: true; notice: string } | { ok: false; error: string }) => {
    clearFlash();
    setMessage(r.ok ? { kind: "ok", text: r.notice } : { kind: "error", text: r.error });
    await screen.reload();
  };
  const t = screen.status === "ready" ? screen.data : null;
  const ownerEmail = t?.members.find((m) => m.owner)?.email ?? null;
  return (
    <Screen refreshing={screen.status === "ready" && screen.refreshing} onRefresh={t ? screen.refresh : undefined}>
      <Back label="More" fallback="/more" />
      <Text variant="largeTitle" accessibilityRole="header">
        Team
      </Text>
      <Text tone="ink2">
        Give the people who help run your shop their own login. Everyone sees the same products, stock and orders.
      </Text>
      {shown ? <Notice kind={shown.kind}>{shown.text}</Notice> : null}
      {screen.status === "loading" ? <Skeleton height={200} /> : null}
      {screen.status === "error" ? <Notice kind="error">{screen.error.message}</Notice> : null}
      {t ? (
        <>
          {t.isOwner ? (
            <Rename
              name={t.workspaceName}
              onDone={async (r) => {
                await done(r);
                // The name shows across the app: read it again.
                if (r.ok) await session.reload();
              }}
            />
          ) : null}
          {t.isOwner && t.canInvite && t.seats ? <Invite seats={t.seats} onDone={done} /> : null}
          {t.isOwner && !t.canInvite ? (
            <Card>
              <Text tone="ink2">Inviting people isn't available for this workspace.</Text>
            </Card>
          ) : null}
          {t.isOwner ? null : (
            <Card>
              <Text tone="ink2">
                Only the workspace owner{ownerEmail ? `, ${ownerEmail},` : ""} can invite, remove or rename.
              </Text>
            </Card>
          )}
          <Text variant="title" accessibilityRole="header" style={styles.top}>
            Members
          </Text>
          <Card style={styles.list}>
            {t.members.map((m, i) => (
              <View key={m.userId} style={[styles.row, i > 0 ? styles.divider : null]}>
                <View style={styles.head}>
                  <Text variant="bodyStrong" style={styles.flex}>
                    {m.email ?? "Unknown"}
                    {m.you ? " (you)" : ""}
                  </Text>
                  <Badge label={m.owner ? "Owner" : "Member"} tone={m.owner ? "orange" : "neutral"} />
                </View>
                {t.isOwner && !m.owner ? (
                  <Button
                    tone="tertiary"
                    label="Remove"
                    accessibilityHint={`Removes ${m.email ?? "this member"} from the team`}
                    onPress={() =>
                      router.push({
                        pathname: "/remove-member/[userId]",
                        params: { userId: m.userId, email: m.email ?? "" },
                      })
                    }
                  />
                ) : null}
              </View>
            ))}
            {t.invites.map((v) => (
              <InviteRow key={v.id} v={v} onDone={done} />
            ))}
          </Card>
        </>
      ) : null}
    </Screen>
  );
}

type Done = (r: { ok: true; notice: string } | { ok: false; error: string }) => Promise<void>;

function Rename({ name, onDone }: { name: string; onDone: Done }) {
  const action = useAction();
  const [value, setValue] = useState(name);
  // A name changed elsewhere (the web, another phone) replaces an untouched field.
  const [base, setBase] = useState(name);
  if (name !== base) {
    setBase(name);
    if (value === base) setValue(name);
  }
  return (
    <Card>
      <Field label="Workspace name" value={value} onChangeText={setValue} maxLength={80} />
      <Button
        tone="secondary"
        label="Save name"
        busy={action.busy}
        onPress={async () => onDone(await action.run("team/rename", { name: value }))}
      />
    </Card>
  );
}

function Invite({ seats, onDone }: { seats: { used: number; total: number }; onDone: Done }) {
  const action = useAction();
  const [email, setEmail] = useState("");
  const full = seats.used >= seats.total;
  return (
    <Card>
      <Field
        label="Invite by email"
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        autoCapitalize="none"
        autoComplete="email"
        placeholder="name@shop.co.uk"
      />
      <Button
        label="Send invite"
        disabled={full || !email.trim()}
        busy={action.busy}
        onPress={async () => {
          const r = await action.run("team/invite", { email });
          if (r.ok) setEmail("");
          await onDone(r);
        }}
      />
      {full ? (
        <Text variant="small" tone="ink2">
          Every login is in use. To invite someone new, remove a member or cancel an invite below first.
        </Text>
      ) : null}
      <Text variant="small" tone="ink2">
        {seats.used} of {seats.total} logins used, including invites waiting to be accepted. Members can do everything
        except the team, connecting, reconnecting or disconnecting marketplaces, pausing sync, AI assistants,
        downloading the data, closing the workspace and the weekly email setting.
      </Text>
    </Card>
  );
}

function InviteRow({ v, onDone }: { v: TeamResponse["invites"][number]; onDone: Done }) {
  const again = useAction();
  const cancel = useAction();
  return (
    <View style={[styles.row, styles.divider]}>
      <View style={styles.head}>
        <Text variant="bodyStrong" style={styles.flex}>
          {v.email}
        </Text>
        <Badge label="Invited" tone="muted" />
      </View>
      <Text variant="small" tone="ink2">
        Invited {v.invited} · link works until {v.until}
      </Text>
      <View style={styles.actions}>
        <View style={styles.flex}>
          <Button
            tone="tertiary"
            label="Send again"
            accessibilityHint={`Sends ${v.email} a new invite link`}
            busy={again.busy}
            onPress={async () => onDone(await again.run("team/invite", { email: v.email, resend: true }))}
          />
        </View>
        <View style={styles.flex}>
          <Button
            tone="tertiary"
            label="Cancel"
            accessibilityHint={`Cancels the invite to ${v.email}`}
            busy={cancel.busy}
            onPress={async () => onDone(await cancel.run(`team/invites/${v.id}/cancel`))}
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  top: { marginTop: space.s },
  list: { paddingVertical: 0, gap: 0 },
  row: { paddingVertical: space.m, gap: space.s },
  divider: { borderTopWidth: StyleSheet.hairlineWidth * 2, borderTopColor: colour.line },
  head: { flexDirection: "row", alignItems: "center", gap: space.s },
  flex: { flex: 1 },
  actions: { flexDirection: "row", gap: space.s },
});
