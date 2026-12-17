/** Largest image the backend accepts (POST /api/wifi/assets). */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

export type PreparedImage = { mime: string; dataBase64: string; width: number; height: number; bytes: number };

/** Width and height scaled down (never up) so the longer side is at most `maxSide`. */
export function fitWithin(width: number, height: number, maxSide: number): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("Couldn't read the image"));
    reader.readAsDataURL(blob);
  });
}

/**
 * Resizes a photo or logo in the browser so any camera photo uploads, and guests (who aren't online
 * yet) get a page that loads fast. Logos keep transparency (PNG, or WebP if the PNG is too big);
 * photos become JPEG, lowering quality until they fit the upload limit.
 */
export async function prepareImage(file: File, kind: "photo" | "logo", maxSide: number): Promise<PreparedImage> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("This file isn't an image the browser can open. Use a JPEG, PNG or WebP.");
  }
  const { width, height } = fitWithin(bitmap.width, bitmap.height, maxSide);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Couldn't process the image");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const encode = (mime: string, quality?: number) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, quality));
  const attempts: [string, number | undefined][] =
    kind === "logo"
      ? [["image/png", undefined], ["image/webp", 0.92]]
      : [["image/jpeg", 0.86], ["image/jpeg", 0.76], ["image/jpeg", 0.64], ["image/jpeg", 0.5]];

  for (const [mime, quality] of attempts) {
    const blob = await encode(mime, quality);
    // toBlob silently falls back to PNG for types it can't write; only accept what we asked for.
    if (blob && blob.type === mime && blob.size <= MAX_UPLOAD_BYTES) {
      return { mime, dataBase64: await blobToBase64(blob), width, height, bytes: blob.size };
    }
  }
  throw new Error("This image is still too large after resizing. Try a smaller maximum size.");
}
