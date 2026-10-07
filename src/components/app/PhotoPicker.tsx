"use client";

import { useRef, useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/browser";

const BUCKET = "product-photos";
const MAX_SIDE = 2000;
const MAX_PHOTOS = 24;

/** Downscale to at most 2000px on the long side and re-encode as JPEG. Handles iPhone HEIC in Safari. */
async function toJpeg(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no canvas");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode failed"))), "image/jpeg", 0.86),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Pick photos from the phone or computer. Each is resized, uploaded to the workspace's folder in
 * storage, and its public URL kept in a hidden field named "photos" (one per line), which the
 * product form saves. The first photo is the main one on every marketplace.
 */
export function PhotoPicker({
  workspaceId,
  folder,
  initial = [],
}: {
  workspaceId: string;
  folder: string;
  initial?: string[];
}) {
  const [urls, setUrls] = useState<string[]>(initial);
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  async function add(files: FileList | null) {
    if (!files?.length) return;
    setError(null);
    const room = MAX_PHOTOS - urls.length;
    const picked = Array.from(files).slice(0, room);
    if (picked.length < files.length) setError(`Up to ${MAX_PHOTOS} photos per product.`);
    setBusy((n) => n + picked.length);
    const supabase = supabaseBrowser();
    for (const file of picked) {
      try {
        const jpeg = await toJpeg(file);
        const path = `${workspaceId}/${folder}/${crypto.randomUUID()}.jpg`;
        const { error: upErr } = await supabase.storage.from(BUCKET).upload(path, jpeg, {
          contentType: "image/jpeg",
          cacheControl: "31536000",
          upsert: false,
        });
        if (upErr) throw upErr;
        const { data } = supabase.storage.from(BUCKET).getPublicUrl(path);
        setUrls((u) => [...u, data.publicUrl]);
      } catch {
        setError(`Could not upload ${file.name}. Try a JPEG or PNG.`);
      } finally {
        setBusy((n) => n - 1);
      }
    }
    if (input.current) input.current.value = "";
  }

  function move(i: number, by: number) {
    setUrls((u) => {
      const next = [...u];
      const j = i + by;
      if (j < 0 || j >= next.length) return u;
      [next[i], next[j]] = [next[j] as string, next[i] as string];
      return next;
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <input type="hidden" name="photos" value={urls.join("\n")} />
      {urls.length > 0 ? (
        <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4">
          {urls.map((u, i) => (
            <li key={u} className="relative overflow-hidden rounded-xl border border-concrete bg-white">
              {/* biome-ignore lint/performance/noImgElement: storage URLs, sizes vary */}
              <img
                src={u}
                alt={i === 0 ? "Main product view" : `Product view ${i + 1}`}
                className="aspect-square w-full object-cover"
              />
              {i === 0 ? (
                <span className="absolute left-1 top-1 rounded bg-naval px-1.5 py-0.5 text-[10px] font-semibold text-optical">
                  Main
                </span>
              ) : null}
              <div className="flex justify-between gap-1 p-1 text-xs">
                <button
                  type="button"
                  onClick={() => move(i, -1)}
                  className="px-1 text-ink-muted"
                  aria-label="Move left"
                >
                  ←
                </button>
                <button
                  type="button"
                  onClick={() => setUrls((x) => x.filter((_, k) => k !== i))}
                  className="px-1 text-bad"
                >
                  Remove
                </button>
                <button
                  type="button"
                  onClick={() => move(i, 1)}
                  className="px-1 text-ink-muted"
                  aria-label="Move right"
                >
                  →
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      <label className="inline-flex w-fit cursor-pointer items-center gap-2 rounded-xl border border-concrete bg-white px-4 py-2 text-sm font-semibold text-naval hover:bg-bone">
        <input
          ref={input}
          type="file"
          accept="image/*"
          multiple
          className="sr-only"
          onChange={(e) => add(e.target.files)}
        />
        {busy > 0 ? `Uploading ${busy}…` : urls.length ? "Add more photos" : "Add photos"}
      </label>
      <span className="text-xs text-ink-muted">
        From your phone or computer. The first photo is the main one. eBay, Etsy, TikTok and Depop need at least one.
      </span>
      {error ? <span className="text-xs text-bad">{error}</span> : null}
    </div>
  );
}
