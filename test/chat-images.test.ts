import { test } from "node:test";
import assert from "node:assert/strict";
import { attachmentLabel, isImageName, MAX_FILE_BYTES, MAX_IMAGE_BYTES, parseImages, storedName, withImages } from "../src/core/chat-images.ts";

const url = (type: string, bytes: Buffer) => `data:${type};base64,${bytes.toString("base64")}`;

test("pasted data URLs become typed images; anything else says what is wrong", () => {
  const ok = parseImages([url("image/png", Buffer.from("a")), url("image/jpeg", Buffer.from("b"))]);
  assert.ok(ok.ok);
  assert.deepEqual(ok.images.map((i) => [i.ext, i.data.toString()]), [["png", "a"], ["jpg", "b"]]);
  assert.deepEqual(parseImages(undefined), { ok: true, images: [] });
  assert.match((parseImages("x") as any).error, /list/);
  assert.match((parseImages(["nope"]) as any).error, /attachment 1 is not/);
  assert.match((parseImages([url("image/png", Buffer.alloc(MAX_IMAGE_BYTES + 1))]) as any).error, /over 5 MB/);
});

test("stored names are random ids with an extension, nothing that walks out of the folder", () => {
  assert.ok(isImageName("0b4f3c1e-1f7a-4e8e-9b0c-1234567890ab.webp"));
  assert.equal(isImageName("../factory.sqlite"), false);
  assert.equal(isImageName("0b4f3c1e-1f7a-4e8e-9b0c-1234567890ab.svg/x"), false);
});

test("the prompt points the agent at each image", () => {
  assert.equal(withImages("hi", []), "hi");
  assert.match(withImages("", ["/d/a.png", "/d/b.png"]), /^\[The owner attached 2 screenshots\. Look at each[\s\S]*- \/d\/a\.png\n- \/d\/b\.png\]$/);
});

test("any other file is kept under its own name and extension", () => {
  const named = (type: string, name: string, bytes = Buffer.from("x")) => `data:${type};name=${encodeURIComponent(name)};base64,${bytes.toString("base64")}`;
  const r = parseImages([
    named("application/pdf", "Q3 report (final).pdf"),
    named("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "../../etc/budget.XLSX"),
    url("application/vnd.openxmlformats-officedocument.wordprocessingml.document", Buffer.from("w")),
    url("application/octet-stream", Buffer.from("o")),
    named("", "notes.md"),
  ]);
  assert.ok(r.ok);
  assert.deepEqual(r.images.map((i) => [i.label, i.ext]), [["Q3-report-final", "pdf"], ["budget", "xlsx"], ["", "docx"], ["", "bin"], ["notes", "md"]]);
  const stored = storedName("0b4f3c1e-1f7a-4e8e-9b0c-1234567890ab", r.images[0]!);
  assert.equal(stored, "0b4f3c1e-1f7a-4e8e-9b0c-1234567890ab_Q3-report-final.pdf");
  assert.ok(isImageName(stored));
  assert.equal(attachmentLabel(stored), "Q3-report-final.pdf");
  assert.equal(isImageName("0b4f3c1e-1f7a-4e8e-9b0c-1234567890ab_../x.pdf"), false);
  assert.match((parseImages([url("application/pdf", Buffer.alloc(MAX_FILE_BYTES + 1))]) as any).error, /file 1 is over 25 MB/);
});

test("the prompt tells screenshots from files", () => {
  const p = withImages("", ["/d/a.png", "/d/b.pdf"]);
  assert.match(p, /attached a screenshot[\s\S]*- \/d\/a\.png[\s\S]*attached a file\. Read it[\s\S]*- \/d\/b\.pdf/);
});
