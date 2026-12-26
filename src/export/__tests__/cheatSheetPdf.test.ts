import assert from "node:assert/strict";
import { test } from "vitest";
import { SAMPLE_SCENARIO_PLAN } from "../../domain/sampleScenario.ts";
import type { ConversationPlan } from "../../domain/types.ts";
import {
  extractMainPath,
  extractTopObjections,
  generateCheatSheetPdf,
  normalizePdfText,
  sanitizePdfFilename,
} from "../cheatSheetPdf.ts";

function decodeAscii(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => String.fromCharCode(b)).join("");
}

test("PDF starts with %PDF-1.4, ends with %%EOF, and has exactly 1 page (/Count 1)", () => {
  const bytes = generateCheatSheetPdf(SAMPLE_SCENARIO_PLAN);
  const text = decodeAscii(bytes);

  assert.ok(text.startsWith("%PDF-1.4\n"), "PDF must start with %PDF-1.4");
  assert.ok(text.endsWith("%%EOF"), "PDF must end with %%EOF");
  assert.ok(text.includes("/Count 1"), "PDF must contain /Count 1");

  const pageObjectMatches = text.match(/\/Type \/Page\b/g) ?? [];
  assert.equal(pageObjectMatches.length, 1, "PDF must contain exactly 1 /Type /Page object");
});

test("PDF xref offsets and stream length are exact and deterministic", () => {
  const bytesA = generateCheatSheetPdf(SAMPLE_SCENARIO_PLAN, { pageSize: "a4" });
  const bytesB = generateCheatSheetPdf(SAMPLE_SCENARIO_PLAN, { pageSize: "a4" });
  assert.deepEqual(bytesA, bytesB, "PDF generation must be deterministic");

  const text = decodeAscii(bytesA);
  const xrefMatch = text.match(/startxref\n(\d+)\n%%EOF$/);
  assert.ok(xrefMatch, "PDF must have valid startxref trailer");
  const xrefOffset = Number(xrefMatch[1]);
  assert.equal(
    text.slice(xrefOffset, xrefOffset + 4),
    "xref",
    "startxref must point directly to xref table"
  );

  // Verify each object offset recorded in xref points to `<n> 0 obj`
  const xrefEntries = Array.from(text.matchAll(/^(\d{10}) 00000 n $/gm));
  assert.equal(xrefEntries.length, 6, "Expected 6 indirect objects in xref");
  xrefEntries.forEach((match, idx) => {
    const offset = Number(match[1]);
    const expectedPrefix = `${idx + 1} 0 obj`;
    assert.equal(
      text.slice(offset, offset + expectedPrefix.length),
      expectedPrefix,
      `Object ${idx + 1} offset must match xref entry`
    );
  });
});

test("PDF supports A4 and US Letter MediaBox dimensions", () => {
  const a4 = decodeAscii(generateCheatSheetPdf(SAMPLE_SCENARIO_PLAN, { pageSize: "a4" }));
  const letter = decodeAscii(
    generateCheatSheetPdf(SAMPLE_SCENARIO_PLAN, { pageSize: "letter" })
  );

  assert.ok(a4.includes("/MediaBox [0 0 595.28 841.89]"));
  assert.ok(letter.includes("/MediaBox [0 0 612.00 792.00]"));
});

test("PDF includes plan goal, main 5-level path, top objection branches, tactic legend, and disclaimer", () => {
  const text = decodeAscii(generateCheatSheetPdf(SAMPLE_SCENARIO_PLAN));

  assert.ok(
    text.includes("Annual Retainer Renewal"),
    "PDF should include plan title"
  );
  assert.ok(
    text.includes("Renew the quarterly product-ops retainer"),
    "PDF should include plan goal"
  );

  const mainPath = extractMainPath(SAMPLE_SCENARIO_PLAN);
  assert.equal(mainPath.length, 5, "Sample scenario main path should have 5 levels");
  for (const node of mainPath) {
    assert.ok(
      text.includes(`L${node.level}`),
      `PDF should include main path level L${node.level}`
    );
  }

  const topObjections = extractTopObjections(SAMPLE_SCENARIO_PLAN, 3);
  assert.equal(topObjections.length, 3);
  for (const { objection } of topObjections) {
    const normalizedLabel = normalizePdfText(objection.label).slice(0, 20);
    assert.ok(
      text.includes(normalizedLabel),
      `PDF should include objection branch '${normalizedLabel}'`
    );
  }

  assert.ok(text.includes("TACTIC LEGEND"), "PDF should include tactic legend");
  assert.ok(
    text.includes("Honesty & Privacy Notice") && text.includes("does not predict"),
    "PDF should include honesty disclaimer"
  );
});

test("PDF prevents vertical and horizontal text overflow on very long inputs and escapes special chars", () => {
  const longText =
    "Very long negotiation detail with (parentheses), backslashes \\ and Unicode — ’ “ ” → … ".repeat(
      12
    );

  const clonedNodes = structuredClone(SAMPLE_SCENARIO_PLAN.tree.nodes);
  for (const node of Object.values(clonedNodes)) {
    node.line = `${node.line} ${longText}`;
    node.reason = `${node.reason} ${longText}`;
  }

  const stressPlan: ConversationPlan = {
    ...SAMPLE_SCENARIO_PLAN,
    setup: {
      ...SAMPLE_SCENARIO_PLAN.setup,
      title: `Stress Test (Alpha) \\ ${longText}`,
      goal: `Goal: ${longText}`,
      context: `Context: ${longText}`,
    },
    tree: {
      ...SAMPLE_SCENARIO_PLAN.tree,
      nodes: clonedNodes,
    },
  };

  const bytes = generateCheatSheetPdf(stressPlan, { pageSize: "letter" });
  const text = decodeAscii(bytes);

  assert.ok(text.startsWith("%PDF-1.4\n"));
  assert.ok(text.endsWith("%%EOF"));
  assert.ok(text.includes("/Count 1"));

  // Every text matrix y-coordinate must stay strictly within page bounds [10, 780].
  const tmMatches = Array.from(
    text.matchAll(/1 0 0 1 (\d+\.\d+) (\d+\.\d+) Tm/g)
  );
  assert.ok(tmMatches.length > 10, "Expected rendered text lines");
  for (const match of tmMatches) {
    const x = Number(match[1]);
    const y = Number(match[2]);
    assert.ok(x >= 40 && x <= 572, `Text x=${x} must stay within horizontal margins`);
    assert.ok(y >= 10 && y <= 780, `Text y=${y} must stay within vertical page bounds`);
  }
});

test("sanitizePdfFilename creates safe lowercase .pdf filenames", () => {
  assert.equal(
    sanitizePdfFilename("Annual Retainer Renewal — Q2!"),
    "annual-retainer-renewal-q2.pdf"
  );
  assert.equal(sanitizePdfFilename("///..."), "conversation-cheat-sheet.pdf");
});
