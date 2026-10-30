"use client";

import { useRef, useState } from "react";
import { IconCloudUpload } from "@/components/ui/icons";
import { supabaseBrowser } from "@/lib/supabase/browser";

const BUCKET = "product-photos";
const MAX_SIDE = 2000;
const MAX_PHOTOS = 24;

/** Downscale to at most 2000px on the long side and re-encode as JPEG. Handles iPhone HEIC in Safari. */
export async function toJpeg(file: File): Promise<Blob> {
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
  const [over, setOver] = useState(false);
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
            <li key={u} className="relative overflow-hidden rounded-[12px] border border-line bg-surface">
              {/* biome-ignore lint/performance/noImgElement: storage URLs, sizes vary */}
              <img
                src={u}
                alt={i === 0 ? "Main product view" : `Product view ${i + 1}`}
                className="aspect-square w-full object-cover"
              />
              {i === 0 ? (
                <span className="absolute top-2 left-2 rounded-[6px] bg-orange-600 px-2 py-0.5 text-[12px] font-semibold text-white">
                  Main
                </span>
              ) : null}
              <div className="flex justify-between gap-1 border-t border-line p-1.5 t-small">
                <button type="button" onClick={() => move(i, -1)} className="px-1 text-ink-2" aria-label="Move left">
                  ←
                </button>
                <button
                  type="button"
                  onClick={() => setUrls((x) => x.filter((_, k) => k !== i))}
                  className="px-1 text-bad-ink"
                >
                  Remove
                </button>
                <button type="button" onClick={() => move(i, 1)} className="px-1 text-ink-2" aria-label="Move right">
                  →
                </button>
              </div>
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
        <input
          ref={input}
          type="file"
          accept="image/*"
          multiple
          className="sr-only"
          onChange={(e) => add(e.target.files)}
        />
        <IconCloudUpload size={36} className="text-orange-600" />
        <span className="mt-3 font-medium text-ink">
          {busy > 0 ? `Uploading ${busy}…` : urls.length ? "Drag more photos here" : "Drag and drop photos here"}
        </span>
        <span className="t-small text-ink-3">or click to browse</span>
        <span className="btn btn-primary btn-sm pointer-events-none mt-4">Upload files</span>
      </label>
      <span className="t-small text-ink-3">
        From your phone or computer. The first photo is the main one. eBay, Etsy and TikTok Shop need at least one.
      </span>
      {error ? <span className="t-small text-bad-ink">{error}</span> : null}
    </div>
  );
}
