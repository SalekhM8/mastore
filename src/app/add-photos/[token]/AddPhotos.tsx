"use client";

import { useState } from "react";
import { toJpeg } from "@/components/app/PhotoPicker";
import { IconCloudUpload } from "@/components/ui/icons";

/** Pick or drop photos; each is made JPEG in the browser and sent on its own. */
export function AddPhotos({ api, initial, max }: { api: string; initial: string[]; max: number }) {
  const [photos, setPhotos] = useState<string[]>(initial);
  const [added, setAdded] = useState(0);
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);

  async function add(files: FileList | null) {
    if (!files?.length) return;
    setError(null);
    const picked = Array.from(files).slice(0, Math.max(0, max - photos.length));
    if (picked.length < files.length) setError(`Up to ${max} photos per product.`);
    setBusy((n) => n + picked.length);
    for (const file of picked) {
      try {
        const body = new FormData();
        body.set("photo", await toJpeg(file), "photo.jpg");
        const res = await fetch(api, { method: "POST", body });
        const data = (await res.json()) as { photos?: string[]; message?: string };
        if (!res.ok || !data.photos) throw new Error(data.message ?? `Could not add ${file.name}.`);
        setPhotos(data.photos);
        setAdded((n) => n + 1);
      } catch (e) {
        setError(e instanceof Error ? e.message : `Could not add ${file.name}. Try a JPEG or PNG.`);
      } finally {
        setBusy((n) => n - 1);
      }
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {photos.length ? (
        <ul className="grid grid-cols-3 gap-2">
          {photos.map((u, i) => (
            <li key={u} className="overflow-hidden rounded-[10px] border border-line bg-surface">
              {/* biome-ignore lint/performance/noImgElement: storage URLs, sizes vary */}
              <img
                src={u}
                alt={i === 0 ? "Main photo" : `Photo ${i + 1}`}
                className="aspect-square w-full object-cover"
              />
            </li>
          ))}
        </ul>
      ) : null}
      <label
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          add(e.dataTransfer.files);
        }}
        className={`flex cursor-pointer flex-col items-center rounded-[16px] border-[1.5px] border-dashed px-6 py-8 text-center transition-colors duration-200 ${over ? "border-orange-600 bg-orange-100" : "border-line-strong bg-page hover:border-orange-400"}`}
      >
        <input type="file" accept="image/*" multiple className="sr-only" onChange={(e) => add(e.target.files)} />
        <IconCloudUpload size={36} className="text-orange-600" />
        <span className="mt-3 font-medium text-ink">{busy > 0 ? `Adding ${busy}…` : "Choose photos"}</span>
        <span className="t-small text-ink-3">or drag them here</span>
      </label>
      {added > 0 && busy === 0 ? (
        <p className="t-small text-ink-2">
          Added {added} photo{added === 1 ? "" : "s"}. You can close this page and carry on in the chat.
        </p>
      ) : null}
      {error ? <p className="t-small text-bad-ink">{error}</p> : null}
    </div>
  );
}
