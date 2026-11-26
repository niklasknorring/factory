/** Screenshots and files the owner attaches to a chat. The agent reads them from disk; agents that take image attachments get pictures as files too. */

/** The types Claude can look at, and the extension each is stored under. */
export const IMAGE_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** Files that are not pictures, by type, for a stored name when the file's own name has no usable extension. */
const FILE_EXTS: Record<string, string> = {
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/json": "json",
  "application/zip": "zip",
  "text/plain": "txt",
  "text/csv": "csv",
  "text/markdown": "md",
};

/** At most this many attachments (pictures and files) go with one message. */
export const MAX_IMAGES = 6;
/** Claude's own limit for one image. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Any other file. The owner's own machine is the only reader, so this only guards against a runaway request. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

export type PastedImage = { ext: string; data: Buffer; /** The file's own name without its extension, cleaned for a path; empty for a pasted screenshot. */ label: string };

/** A file name as one path-safe word: letters, digits, `_` and `-`. */
const cleanLabel = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

/** Split an uploaded file name into a clean label and a lower-case extension ("" when it has none). */
export function splitName(name: string): { label: string; ext: string } {
  const m = /^(.*?)(?:\.([A-Za-z0-9]{1,10}))?$/.exec(name.split(/[\\/]/).pop() ?? "");
  return { label: cleanLabel(m?.[1] ?? ""), ext: (m?.[2] ?? "").toLowerCase() };
}

/** The file name a stored attachment is kept under: a random id, the original name, its extension. */
export const storedName = (id: string, f: PastedImage) => `${id}${f.label ? `_${f.label}` : ""}.${f.ext}`;

/** Attachments as the UI sends them: data URLs, optionally `data:<type>;name=<file name>;base64,<data>`. */
export function parseImages(v: unknown): { ok: true; images: PastedImage[] } | { ok: false; error: string } {
  if (v === undefined) return { ok: true, images: [] };
  if (!Array.isArray(v)) return { ok: false, error: "images must be a list of data URLs" };
  if (v.length > MAX_IMAGES) return { ok: false, error: `attach at most ${MAX_IMAGES} files to one message` };
  const images: PastedImage[] = [];
  for (const [i, url] of v.entries()) {
    const m = typeof url === "string" ? /^data:([A-Za-z0-9.+-]+\/[A-Za-z0-9.+-]+)?(?:;name=([^;,]*))?;base64,([A-Za-z0-9+/=]+)$/.exec(url) : null;
    if (!m) return { ok: false, error: `attachment ${i + 1} is not a base64 data URL` };
    let name = "";
    try {
      name = decodeURIComponent(m[2] ?? "");
    } catch {
      // A name that does not decode is just not used.
    }
    const type = (m[1] ?? "").toLowerCase();
    const data = Buffer.from(m[3]!, "base64");
    const pic = IMAGE_TYPES[type];
    if (pic) {
      if (data.length > MAX_IMAGE_BYTES) return { ok: false, error: `image ${i + 1} is over ${MAX_IMAGE_BYTES / 1024 / 1024} MB; crop or shrink it` };
      images.push({ ext: pic, data, label: splitName(name).label });
      continue;
    }
    if (data.length > MAX_FILE_BYTES) return { ok: false, error: `file ${i + 1} is over ${MAX_FILE_BYTES / 1024 / 1024} MB` };
    const { label, ext } = splitName(name);
    images.push({ ext: ext || FILE_EXTS[type] || "bin", data, label });
  }
  return { ok: true, images };
}

/** A stored attachment's file name: a random id, the original name if any, and an extension. Anything else is refused when served. */
export const isImageName = (name: string) => /^[0-9a-f-]{36}(_[A-Za-z0-9_-]{1,60})?\.[a-z0-9]{1,10}$/.test(name);

/** The type of a stored picture, or undefined for any other file. */
export const imageType = (name: string) => Object.entries(IMAGE_TYPES).find(([, ext]) => name.endsWith(`.${ext}`))?.[0];

/** What the owner sees for a stored attachment: the file's own name, or its extension when it had none. */
export function attachmentLabel(name: string): string {
  const m = /^[0-9a-f-]{36}(?:_(.+))?\.([a-z0-9]+)$/.exec(name);
  return m ? (m[1] ? `${m[1]}.${m[2]}` : `file.${m[2]}`) : name;
}

/** The owner's text with the attachments pointed out, for the agent's prompt. */
export function withImages(text: string, paths: string[]): string {
  if (!paths.length) return text;
  const pictures = paths.filter((p) => imageType(p));
  const files = paths.filter((p) => !imageType(p));
  const notes: string[] = [];
  if (pictures.length) notes.push(`[The owner attached ${pictures.length === 1 ? "a screenshot" : `${pictures.length} screenshots`}. Look at ${pictures.length === 1 ? "it" : "each"} before answering:\n${pictures.map((p) => `- ${p}`).join("\n")}]`);
  if (files.length) notes.push(`[The owner attached ${files.length === 1 ? "a file" : `${files.length} files`}. Read ${files.length === 1 ? "it" : "each"} before answering:\n${files.map((p) => `- ${p}`).join("\n")}]`);
  const note = notes.join("\n\n");
  return text ? `${text}\n\n${note}` : note;
}
