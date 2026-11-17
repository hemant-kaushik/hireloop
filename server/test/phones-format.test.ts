// 021: HR phone extraction and **bold** email formatting (pure functions, no DB).

import assert from "node:assert/strict";
import { test } from "node:test";
import { balanceBold, toHtml, toPlainText } from "../src/lib/email-format.ts";
import { extractPhones } from "../src/lib/text.ts";

test("phones: Indian mobiles in any common form, international with +, never ids or dates", () => {
  assert.deepEqual(extractPhones("Call 98765 43210 or +91-98765-43210"), ["+91 98765 43210"]); // same number once
  assert.deepEqual(extractPhones("WhatsApp: 919876543211, office 09876543212"), ["+91 98765 43211", "+91 98765 43212"]);
  assert.deepEqual(extractPhones("Reach +91 (987) 654 3213 today"), ["+91 98765 43213"]);
  assert.deepEqual(extractPhones("US team: +1 415 555 0100"), ["+14155550100"]);
  for (const t of ["Order 1234567890", "Ref 5123456789 ok", "Call 9999999999", "Jobs posted 2024-11-17", "CTC 1200000-1800000", "id 123456789012345"])
    assert.deepEqual(extractPhones(t), [], t);
});

test("bold: plain text drops markers, HTML gets <strong>, links and line breaks, escaped", () => {
  const body = "Hi,\n\nI work on the **Backend Developer** role <x> & more.\n**Resume:** https://drive.google.com/file/d/X/view?usp=sharing";
  assert.equal(toPlainText(body), "Hi,\n\nI work on the Backend Developer role <x> & more.\nResume: https://drive.google.com/file/d/X/view?usp=sharing");
  const html = toHtml(body);
  assert.match(html, /<strong>Backend Developer<\/strong> role &lt;x&gt; &amp; more\.<br>/);
  assert.match(html, /<strong>Resume:<\/strong> <a href="https:\/\/drive\.google\.com\/file\/d\/X\/view\?usp=sharing">/);
  assert.equal(toPlainText("2 ** 3 and a ** b"), "2 ** 3 and a ** b"); // not a pair: left alone
});

test("balanceBold: LLM text with unpaired ** loses all markers", () => {
  assert.equal(balanceBold("I built **RAG** apps"), "I built **RAG** apps");
  assert.equal(balanceBold("I built **RAG apps"), "I built RAG apps");
  assert.equal(balanceBold("**a** and **b"), "a and b");
});
