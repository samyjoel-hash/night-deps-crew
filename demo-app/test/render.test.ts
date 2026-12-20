import assert from "node:assert/strict";
import { test } from "node:test";
import { renderComment } from "../src/render.ts";

test("renders Markdown", () => {
  const html = renderComment("It is **urgent**:\n\n- one\n- two");
  assert.match(html, /<strong>urgent<\/strong>/);
  assert.match(html, /<li>one<\/li>\s*<li>two<\/li>/);
});

test("keeps single line breaks", () => {
  assert.match(renderComment("first\nsecond"), /first<br\s*\/?>\s*second/);
});

test("renders safe links", () => {
  assert.match(renderComment("[guide](https://example.com/guide)"), /<a href="https:\/\/example\.com\/guide"/);
});

test("escapes raw HTML instead of passing it through", () => {
  const html = renderComment("Hi <img src=x onerror=alert(1)>\n\n<script>alert(1)</script>");
  assert.doesNotMatch(html, /<(img|script)/i);
  assert.match(html, /&lt;script&gt;/);
});

test("never links to a script", () => {
  assert.doesNotMatch(renderComment("[click](javascript:alert(1))"), /href="javascript:/i);
});
