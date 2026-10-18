import { channelName } from "@/components/ui";

/** A marketplace that is on its way: same shape as a channel chip, quieter. */
export function ComingSoonChip({ channel }: { channel: string }) {
  return (
    <span className="tag border border-dashed border-line-strong bg-transparent text-ink-2">
      {channelName(channel)} · coming soon
    </span>
  );
}
