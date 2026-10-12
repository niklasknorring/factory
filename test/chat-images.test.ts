import { test } from "node:test";
import assert from "node:assert/strict";
import { isImageName, MAX_IMAGE_BYTES, parseImages, withImages } from "../src/core/chat-images.ts";

const url = (type: string, bytes: Buffer) => `data:${type};base64,${bytes.toString("base64")}`;

test("pasted data URLs become typed images; anything else says what is wrong", () => {
  const ok = parseImages([url("image/png", Buffer.from("a")), url("image/jpeg", Buffer.from("b"))]);
  assert.ok(ok.ok);
  assert.deepEqual(ok.images.map((i) => [i.ext, i.data.toString()]), [["png", "a"], ["jpg", "b"]]);
  assert.deepEqual(parseImages(undefined), { ok: true, images: [] });
  assert.match((parseImages("x") as any).error, /list/);
  assert.match((parseImages(["nope"]) as any).error, /image 1 is not/);
  assert.match((parseImages([url("image/svg+xml", Buffer.from("<svg/>"))]) as any).error, /image\/svg\+xml; paste a PNG/);
  assert.match((parseImages([url("image/png", Buffer.alloc(MAX_IMAGE_BYTES + 1))]) as any).error, /over 5 MB/);
});

test("stored names are random ids with an image extension, nothing that walks out of the folder", () => {
  assert.ok(isImageName("0b4f3c1e-1f7a-4e8e-9b0c-1234567890ab.webp"));
  assert.equal(isImageName("../factory.sqlite"), false);
  assert.equal(isImageName("0b4f3c1e-1f7a-4e8e-9b0c-1234567890ab.svg"), false);
});

test("the prompt points the agent at each image", () => {
  assert.equal(withImages("hi", []), "hi");
  assert.match(withImages("", ["/d/a.png", "/d/b.png"]), /^\[The owner attached 2 screenshots\. Look at each[\s\S]*- \/d\/a\.png\n- \/d\/b\.png\]$/);
});
