import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { useAction } from "../../../lib/action";
import { setFlash } from "../../../lib/flash";
import { Button } from "../../../ui/Button";
import { Notice } from "../../../ui/primitives";
import { Sheet } from "../../../ui/Sheet";
import { Text } from "../../../ui/Text";

/** Remove someone from the team, confirmed first. Owner only. */
export default function RemoveMember() {
  const { userId, email } = useLocalSearchParams<{ userId: string; email?: string }>();
  const action = useAction();
  const [error, setError] = useState<string | null>(null);
  const who = email || "this person";
  return (
    <Sheet title={`Remove ${who}?`}>
      <Text>
        Their access ends at once, including any AI assistant they connected. Everything they did stays. You can invite
        them again later.
      </Text>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <Button
        tone="danger"
        label="Remove"
        busy={action.busy}
        onPress={async () => {
          setError(null);
          const r = await action.run(`team/members/${userId}/remove`, { confirm: true });
          if (!r.ok) {
            setError(r.error);
            return;
          }
          setFlash("team", { kind: "ok", text: r.notice });
          router.back();
        }}
      />
      <Button tone="plain" label="Keep them" onPress={() => router.back()} />
    </Sheet>
  );
}
