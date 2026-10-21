import { useMe } from "../../lib/session";
import { Placeholder } from "../../ui/Placeholder";

export default function Home() {
  return <Placeholder title={useMe().workspace.name} />;
}
