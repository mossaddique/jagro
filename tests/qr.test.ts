import assert from "node:assert/strict";
import { test } from "node:test";
import { renderQrMatrix, renderQrSvg } from "../packages/web/src/qr.ts";

test("QR matrix encodes short and 250-char URLs with valid finder patterns", () => {
  for (const url of [
    "https://jagro-demo.beam.cloud/u/abc.def",
    `https://jagro-demo.beam.cloud/u/${"a".repeat(210)}`,
  ]) {
    const m = renderQrMatrix(url);
    const n = m.length;
    assert.ok(n >= 21 && (n - 17) % 4 === 0, `Invalid QR dimension ${n}`);
    // Top-left, top-right, bottom-left 7x7 finder corners must be dark
    for (const [r0, c0] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
      assert.equal(m[r0][c0], true);
      assert.equal(m[r0][c0 + 6], true);
      assert.equal(m[r0 + 6][c0], true);
      assert.equal(m[r0 + 3][c0 + 3], true);
      assert.equal(m[r0 + 1][c0 + 1], false);
    }
  }
});

test("renderQrSvg outputs token-styled inline SVG without raw hex literals", () => {
  const svg = renderQrSvg("https://jagro.example/u/short.sig");
  assert.match(svg, /^<svg /);
  assert.match(svg, /viewBox="0 0 \d+ \d+"/);
  assert.match(svg, /fill="var\(--ink\)"/);
  assert.equal(/#[0-9a-fA-F]{3,6}/.test(svg), false);
});
