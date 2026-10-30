import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/AuthShell";
import { grantFrom, MAX_PHOTOS, productSummary, uploadUrls } from "@/lib/mcp/photos";
import { AddPhotos } from "./AddPhotos";

export const metadata: Metadata = { title: "Add photos", robots: { index: false } };

/**
 * The link Claude or ChatGPT gives when it can't take a photo from the chat itself: add photos to one
 * product, from a phone or a computer, without signing in. The link is good for 30 minutes.
 */
export default async function AddPhotosPage(props: PageProps<"/add-photos/[token]">) {
  const { token } = await props.params;
  const grant = await grantFrom(token);
  const product = grant ? await productSummary(grant) : null;
  if (!product) {
    return (
      <AuthShell title="This link has expired">
        <p className="text-ink-2">
          Upload links last 30 minutes. Ask Claude or ChatGPT to add photos again and it will give you a new one.
        </p>
      </AuthShell>
    );
  }
  return (
    <AuthShell title="Add photos">
      <p className="text-ink-2">
        To <span className="font-semibold text-ink">{product.title}</span>. They go on every marketplace it's listed on.
      </p>
      <div className="mt-5">
        <AddPhotos api={uploadUrls(token).api} initial={product.photos} max={MAX_PHOTOS} />
      </div>
    </AuthShell>
  );
}
