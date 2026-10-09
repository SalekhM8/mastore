"use client";

import { Button, Card, PageHeader } from "@/components/ui";

/** Shown when a page under /app fails to load, for example a workspace lookup that failed twice. */
export default function AppError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="mx-auto max-w-md">
      <PageHeader eyebrow="Something went wrong" title="This page didn't load" />
      <Card>
        <p className="text-ink-2">
          Nothing has changed in your shops. Try again, and if it keeps happening, sign out and back in.
        </p>
        <Button type="button" onClick={reset} className="mt-4">
          Try again
        </Button>
      </Card>
    </div>
  );
}
