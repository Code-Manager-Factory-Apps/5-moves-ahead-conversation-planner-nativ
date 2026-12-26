/**
 * Deterministic, 100% offline pure-TypeScript PDF-1.4 one-page cheat sheet generator.
 *
 * Formats a ConversationPlan (header, main Level 1-5 path, top expected objections
 * with counter-moves, tactic legend, and honesty disclaimer) onto a single
 * print-ready A4 or US Letter page with zero external dependencies.
 */

import { getTacticById, isValidTacticId, PERSUASION_TACTICS } from "../domain/tactics.ts";
import type { ConversationPlan, DialogueNode, TacticId } from "../domain/types.ts";

export type PdfPageSize = "a4" | "letter";

export interface CheatSheetPdfOptions {
  pageSize?: PdfPageSize;
  maxObjections?: number;
}

export interface ObjectionCounterPair {
  objection: DialogueNode;
  counterMove: DialogueNode | null;
}

interface PageDimensions {
  width: number;
  height: number;
}

const PAGE_DIMENSIONS: Record<PdfPageSize, PageDimensions> = {
  a4: { width: 595.28, height: 841.89 },
  letter: { width: 612, height: 792 },
};

const MARGIN_X = 40;
const MARGIN_TOP = 36;
const MARGIN_BOTTOM = 32;
const FOOTER_HEIGHT = 30;

const DISCLAIMER_TEXT =
  "Honesty & Privacy Notice: Suggested lines come strictly from the built-in tactic library and your own inputs -- this app does not predict real human behavior. Plans stay on your device unless you explicitly share them.";

/**
 * Normalizes Unicode punctuation to ASCII/WinAnsi-safe characters so standard
 * Type1 Helvetica renders cleanly and byte length equals character length.
 */
export function normalizePdfText(input: string): string {
  const replaced = input
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/\u2014/g, " -- ")
    .replace(/[\u2013\u2212]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u2192/g, "->")
    .replace(/\u2190/g, "<-")
    .replace(/\u2022/g, "*")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();

  let out = "";
  for (let i = 0; i < replaced.length; i++) {
    const code = replaced.charCodeAt(i);
    if (code >= 32 && code <= 126) {
      out += replaced[i];
    } else if (code >= 160 && code <= 255) {
      // Replace Latin-1 supplement characters outside 7-bit ASCII with '?'
      // to guarantee strict single-byte ASCII compatibility across all PDF readers.
      out += "?";
    }
  }
  return out;
}

/**
 * Escapes PDF literal string delimiters.
 */
function escapePdfLiteral(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/**
 * Estimates the width in points of a normalized ASCII string in Helvetica / Helvetica-Bold.
 */
function estimateTextWidth(text: string, fontSize: number, bold: boolean): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if ("ilI|!.,:;'` ".includes(ch)) {
      units += 0.29;
    } else if ("fjrt()[]{}\\/-\"".includes(ch)) {
      units += 0.36;
    } else if ("mwMW@#%&".includes(ch)) {
      units += 0.84;
    } else if (ch >= "A" && ch <= "Z") {
      units += 0.68;
    } else if (ch >= "0" && ch <= "9") {
      units += 0.56;
    } else {
      units += 0.53;
    }
  }
  return units * fontSize * (bold ? 1.07 : 1.0);
}

/**
 * Wraps normalized text to fit within `maxWidth` points, capping at `maxLines`
 * with an ellipsis if truncated.
 */
function wrapText(
  rawText: string,
  maxWidth: number,
  fontSize: number,
  bold: boolean,
  maxLines: number
): string[] {
  const clean = normalizePdfText(rawText);
  if (!clean || maxLines <= 0) return [];

  const words = clean.split(" ");
  const lines: string[] = [];
  let current = "";

  const pushTruncated = (line: string): void => {
    let trimmed = line;
    while (
      trimmed.length > 3 &&
      estimateTextWidth(`${trimmed}...`, fontSize, bold) > maxWidth
    ) {
      trimmed = trimmed.slice(0, -1).trimEnd();
    }
    lines.push(`${trimmed}...`);
  };

  for (let w = 0; w < words.length; w++) {
    let word = words[w];

    // Break an extraordinarily long single token if it exceeds maxWidth by itself.
    while (estimateTextWidth(word, fontSize, bold) > maxWidth && word.length > 1) {
      let splitAt = word.length - 1;
      while (
        splitAt > 1 &&
        estimateTextWidth(word.slice(0, splitAt), fontSize, bold) > maxWidth
      ) {
        splitAt--;
      }
      const chunk = word.slice(0, splitAt);
      word = word.slice(splitAt);
      if (current) {
        if (lines.length + 1 >= maxLines) {
          pushTruncated(current);
          return lines;
        }
        lines.push(current);
        current = "";
      }
      if (lines.length + 1 >= maxLines) {
        pushTruncated(chunk);
        return lines;
      }
      lines.push(chunk);
    }

    const candidate = current ? `${current} ${word}` : word;
    if (estimateTextWidth(candidate, fontSize, bold) <= maxWidth) {
      current = candidate;
    } else {
      if (lines.length + 1 >= maxLines) {
        pushTruncated(current || word);
        return lines;
      }
      if (current) {
        lines.push(current);
      }
      current = word;
    }
  }

  if (current) {
    lines.push(current);
  }
  return lines.slice(0, maxLines);
}

function resolveTacticName(tacticId: TacticId): string {
  if (isValidTacticId(tacticId)) {
    return getTacticById(tacticId).name;
  }
  return tacticId;
}

function pickPrimaryChild(
  plan: ConversationPlan,
  node: DialogueNode
): DialogueNode | null {
  const children = node.childrenIds
    .map((id) => plan.tree.nodes[id])
    .filter((child): child is DialogueNode => Boolean(child));
  if (children.length === 0) return null;
  return children.find((child) => child.likelihood === "likely") ?? children[0];
}

/**
 * Extracts the primary Level 1 -> Level 5 path from a ConversationPlan.
 */
export function extractMainPath(plan: ConversationPlan): DialogueNode[] {
  const path: DialogueNode[] = [];
  let current: DialogueNode | null = plan.tree.nodes[plan.tree.rootId] ?? null;
  const seen = new Set<string>();

  while (current && !seen.has(current.id) && path.length < 5) {
    seen.add(current.id);
    path.push(current);
    current = pickPrimaryChild(plan, current);
  }
  return path;
}

/**
 * Extracts up to `maxCount` top Level-2 objections paired with their primary Level-3 counter-move.
 */
export function extractTopObjections(
  plan: ConversationPlan,
  maxCount = 3
): ObjectionCounterPair[] {
  const root = plan.tree.nodes[plan.tree.rootId];
  if (!root) return [];

  const level2 = root.childrenIds
    .map((id) => plan.tree.nodes[id])
    .filter((node): node is DialogueNode => Boolean(node));

  const ordered = [
    ...level2.filter((node) => node.likelihood === "likely"),
    ...level2.filter((node) => node.likelihood !== "likely"),
  ].slice(0, Math.max(1, maxCount));

  return ordered.map((objection) => ({
    objection,
    counterMove: pickPrimaryChild(plan, objection),
  }));
}

/**
 * Produces a safe `.pdf` filename from a plan title.
 */
export function sanitizePdfFilename(title: string): string {
  const ascii = normalizePdfText(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return `${ascii || "conversation-cheat-sheet"}.pdf`;
}

/**
 * Generates a deterministic, single-page PDF-1.4 cheat sheet for the given plan.
 */
export function generateCheatSheetPdf(
  plan: ConversationPlan,
  options: CheatSheetPdfOptions = {}
): Uint8Array {
  const pageSize: PdfPageSize = options.pageSize ?? "a4";
  const maxObjections = options.maxObjections ?? 3;
  const { width, height } = PAGE_DIMENSIONS[pageSize];
  const contentWidth = width - MARGIN_X * 2;
  const minContentY = MARGIN_BOTTOM + FOOTER_HEIGHT + 8;

  const commands: string[] = [];
  let cursorY = height - MARGIN_TOP;

  const drawTextLine = (
    text: string,
    x: number,
    y: number,
    fontSize: number,
    bold: boolean,
    gray = 0.08
  ): void => {
    const fontRef = bold ? "/F2" : "/F1";
    const safe = escapePdfLiteral(normalizePdfText(text));
    commands.push(
      `BT ${fontRef} ${fontSize.toFixed(1)} Tf ${gray.toFixed(2)} g 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm (${safe}) Tj ET`
    );
  };

  const drawRule = (y: number, gray = 0.78, lineWidth = 0.6): void => {
    commands.push(
      `q ${gray.toFixed(2)} G ${lineWidth.toFixed(2)} w ${MARGIN_X.toFixed(2)} ${y.toFixed(2)} m ${(width - MARGIN_X).toFixed(2)} ${y.toFixed(2)} l S Q`
    );
  };

  const drawWrappedBlock = (
    text: string,
    x: number,
    maxW: number,
    fontSize: number,
    lineHeight: number,
    bold: boolean,
    maxLines: number,
    gray = 0.1
  ): number => {
    const lines = wrapText(text, maxW, fontSize, bold, maxLines);
    let drawn = 0;
    for (const line of lines) {
      if (cursorY - lineHeight < minContentY) break;
      drawTextLine(line, x, cursorY, fontSize, bold, gray);
      cursorY -= lineHeight;
      drawn++;
    }
    return drawn;
  };

  // =========================================================================
  // 1. Plan Header
  // =========================================================================
  drawTextLine(
    "5-MOVES-AHEAD CONVERSATION PLANNER  |  ONE-PAGE CHEAT SHEET",
    MARGIN_X,
    cursorY,
    8.0,
    true,
    0.35
  );
  cursorY -= 16;

  drawWrappedBlock(plan.setup.title || "Untitled Plan", MARGIN_X, contentWidth, 14, 16, true, 2, 0.05);
  cursorY -= 2;

  drawWrappedBlock(
    `Goal: ${plan.setup.goal}`,
    MARGIN_X,
    contentWidth,
    9.5,
    12,
    true,
    2,
    0.1
  );

  const stakesLabel = plan.setup.stakesNote
    ? `${plan.setup.stakes} (${plan.setup.stakesNote})`
    : plan.setup.stakes;
  drawWrappedBlock(
    `Counterpart: ${plan.setup.counterpart}  |  Tone: ${plan.setup.tone}  |  Stakes: ${stakesLabel}`,
    MARGIN_X,
    contentWidth,
    8.5,
    11,
    false,
    1,
    0.25
  );

  if (plan.setup.context.trim()) {
    drawWrappedBlock(
      `Context: ${plan.setup.context}`,
      MARGIN_X,
      contentWidth,
      8.0,
      10.5,
      false,
      2,
      0.28
    );
  }

  cursorY -= 4;
  drawRule(cursorY, 0.72, 0.8);
  cursorY -= 14;

  // =========================================================================
  // 2. Main Level 1-5 Path
  // =========================================================================
  const mainPath = extractMainPath(plan);
  const usedTacticIds = new Set<TacticId>();

  if (cursorY - 14 >= minContentY) {
    drawTextLine("MAIN PATH (LEVELS 1-5)", MARGIN_X, cursorY, 9.5, true, 0.12);
    cursorY -= 13;
  }

  for (const node of mainPath) {
    if (cursorY - 22 < minContentY) break;
    usedTacticIds.add(node.tacticId);
    const speakerTag = node.speaker === "me" ? "YOU" : "THEM";
    const tacticName = resolveTacticName(node.tacticId);
    drawWrappedBlock(
      `L${node.level} ${speakerTag} [${tacticName}]: ${node.label}`,
      MARGIN_X,
      contentWidth,
      8.5,
      10.5,
      true,
      1,
      0.08
    );
    drawWrappedBlock(
      `"${node.line}"`,
      MARGIN_X + 10,
      contentWidth - 10,
      8.0,
      10.0,
      false,
      2,
      0.15
    );
    drawWrappedBlock(
      `Why: ${node.reason}`,
      MARGIN_X + 10,
      contentWidth - 10,
      7.5,
      9.5,
      false,
      1,
      0.35
    );
    cursorY -= 3;
  }

  if (cursorY - 16 >= minContentY) {
    cursorY -= 2;
    drawRule(cursorY, 0.78, 0.6);
    cursorY -= 13;
  }

  // =========================================================================
  // 3. Top Expected Objections & Counter-Moves
  // =========================================================================
  const topObjections = extractTopObjections(plan, maxObjections);

  if (cursorY - 14 >= minContentY) {
    drawTextLine(
      "TOP EXPECTED OBJECTIONS & COUNTER-MOVES",
      MARGIN_X,
      cursorY,
      9.5,
      true,
      0.12
    );
    cursorY -= 13;
  }

  for (let i = 0; i < topObjections.length; i++) {
    if (cursorY - 20 < minContentY) break;
    const { objection, counterMove } = topObjections[i];
    usedTacticIds.add(objection.tacticId);
    const objTactic = resolveTacticName(objection.tacticId);
    drawWrappedBlock(
      `${i + 1}. [${objTactic}] ${objection.label} -- "${objection.line}"`,
      MARGIN_X,
      contentWidth,
      8.0,
      10.0,
      true,
      2,
      0.12
    );
    if (counterMove) {
      usedTacticIds.add(counterMove.tacticId);
      const ctrTactic = resolveTacticName(counterMove.tacticId);
      drawWrappedBlock(
        `Counter [${ctrTactic}]: "${counterMove.line}"`,
        MARGIN_X + 10,
        contentWidth - 10,
        8.0,
        10.0,
        false,
        2,
        0.18
      );
    }
    cursorY -= 3;
  }

  // =========================================================================
  // 4. Tactic Legend (fills remaining vertical budget cleanly)
  // =========================================================================
  if (cursorY - 28 >= minContentY) {
    cursorY -= 2;
    drawRule(cursorY, 0.78, 0.6);
    cursorY -= 12;
    drawTextLine("TACTIC LEGEND", MARGIN_X, cursorY, 9.0, true, 0.12);
    cursorY -= 11;

    const legendIds: TacticId[] = Array.from(usedTacticIds);
    for (const fallback of PERSUASION_TACTICS) {
      if (legendIds.length >= 6) break;
      if (!legendIds.includes(fallback.id)) {
        legendIds.push(fallback.id);
      }
    }

    for (const id of legendIds) {
      if (cursorY - 10 < minContentY) break;
      if (!isValidTacticId(id)) continue;
      const tactic = getTacticById(id);
      drawWrappedBlock(
        `${tactic.name}: ${tactic.plainDefinition}`,
        MARGIN_X,
        contentWidth,
        7.5,
        9.2,
        false,
        1,
        0.25
      );
    }
  }

  // =========================================================================
  // 5. Honesty & Privacy Disclaimer (Pinned Footer)
  // =========================================================================
  const footerRuleY = MARGIN_BOTTOM + FOOTER_HEIGHT;
  commands.push(
    `q 0.75 G 0.50 w ${MARGIN_X.toFixed(2)} ${footerRuleY.toFixed(2)} m ${(width - MARGIN_X).toFixed(2)} ${footerRuleY.toFixed(2)} l S Q`
  );
  const disclaimerLines = wrapText(DISCLAIMER_TEXT, contentWidth, 7.5, false, 3);
  let footerY = footerRuleY - 10;
  for (const line of disclaimerLines) {
    drawTextLine(line, MARGIN_X, footerY, 7.5, false, 0.35);
    footerY -= 9;
  }

  // =========================================================================
  // Assemble PDF-1.4 Document with Exact Byte Offsets
  // =========================================================================
  const streamContent = commands.join("\n");
  const objects: string[] = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width.toFixed(2)} ${height.toFixed(2)}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n`,
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n",
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n",
    `6 0 obj\n<< /Length ${streamContent.length} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
  ];

  const header = "%PDF-1.4\n";
  let body = header;
  const offsets: number[] = [0];

  for (const obj of objects) {
    offsets.push(body.length);
    body += obj;
  }

  const xrefOffset = body.length;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }

  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  const pdfString = body + xref + trailer;

  const bytes = new Uint8Array(pdfString.length);
  for (let i = 0; i < pdfString.length; i++) {
    bytes[i] = pdfString.charCodeAt(i) & 0xff;
  }
  return bytes;
}
