import { redirect } from "next/navigation";
import { connectable } from "@/lib/launch";
import { firstWorkspace } from "@/lib/workspace";
import { Welcome } from "./Welcome";

export default async function OnboardingPage(props: PageProps<"/app/onboarding">) {
  // A seller who already has a workspace never names another one here.
  if (await firstWorkspace()) redirect("/app");
  const sp = await props.searchParams;
  const error = typeof sp.error === "string" ? sp.error : null;
  // A new workspace is never billing-exempt, so this is what any new seller can connect today.
  return <Welcome error={error} connectable={connectable(false)} />;
}
