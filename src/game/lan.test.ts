import assert from "node:assert/strict";
import test from "node:test";
import { absorbText, createAssembler, pack, splitCode, unpack } from "./lan.ts";

test("pack round-trips and split codes reassemble", async () => {
  const original = { kind: "offer", slot: 1, note: "x".repeat(1800) };
  const packed = await pack(original);
  const parts = splitCode(packed);
  assert.ok(parts.length >= 2);
  const asm = createAssembler();
  let full: string | null = null;
  for (const part of parts) full = absorbText(asm, part);
  assert.equal(full, packed);
  assert.deepEqual(await unpack(full ?? ""), original);
});
