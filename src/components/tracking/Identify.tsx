"use client";

import { useEffect } from "react";
import { identifySeller } from "./posthog";

/** In the app: lets analytics follow one seller across visits, by account id only. */
export function Identify({ userId, workspaceId }: { userId: string; workspaceId: string | null }) {
  useEffect(() => {
    identifySeller(userId, workspaceId);
  }, [userId, workspaceId]);
  return null;
}
