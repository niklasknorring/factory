/** Images the owner pastes into a chat. The agent reads them from disk; agents that take attachments get them as files too. */

/** The types Claude can look at, and the extension each is stored under. */
export const IMAGE_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

export const MAX_IMAGES = 6;
/** Claude's own limit for one image. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export type PastedImage = { ext: string; data: Buffer };

/** Pasted images as the UI sends them: data URLs. */
export function parseImages(v: unknown): { ok: true; images: PastedImage[] } | { ok: false; error: string } {
  if (v === undefined) return { ok: true, images: [] };
  if (!Array.isArray(v)) return { ok: false, error: "images must be a list of data URLs" };
  if (v.length > MAX_IMAGES) return { ok: false, error: `attach at most ${MAX_IMAGES} images to one message` };
  const images: PastedImage[] = [];
  for (const [i, url] of v.entries()) {
    const m = typeof url === "string" ? /^data:([a-z/+.-]+);base64,([A-Za-z0-9+/=]+)$/.exec(url) : null;
    if (!m) return { ok: false, error: `image ${i + 1} is not a base64 data URL` };
    const ext = IMAGE_TYPES[m[1]!];
    if (!ext) return { ok: false, error: `image ${i + 1} is ${m[1]}; paste a PNG, JPEG, GIF or WebP` };
    const data = Buffer.from(m[2]!, "base64");
    if (data.length > MAX_IMAGE_BYTES) return { ok: false, error: `image ${i + 1} is over ${MAX_IMAGE_BYTES / 1024 / 1024} MB; crop or shrink it` };
    images.push({ ext, data });
  }
  return { ok: true, images };
}

/** A stored image's file name: a random id and its type. Anything else is refused when served. */
export const isImageName = (name: string) => /^[0-9a-f-]{36}\.(png|jpg|gif|webp)$/.test(name);

export const imageType = (name: string) => Object.entries(IMAGE_TYPES).find(([, ext]) => name.endsWith(`.${ext}`))?.[0];

/** The owner's text with the attached images pointed out, for the agent's prompt. */
export function withImages(text: string, paths: string[]): string {
  if (!paths.length) return text;
  const note = `[The owner attached ${paths.length === 1 ? "a screenshot" : `${paths.length} screenshots`}. Look at ${paths.length === 1 ? "it" : "each"} before answering:\n${paths.map((p) => `- ${p}`).join("\n")}]`;
  return text ? `${text}\n\n${note}` : note;
}
