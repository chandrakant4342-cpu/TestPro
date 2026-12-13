#!/usr/bin/env node
/**
 * TestPro DI Mock Question Converter (scripts/convert-di-mocks.js)
 * ---------------------------------------------------------------------------
 * Scans mock test datasets under data/ and converts/normalizes Data
 * Interpretation (DI) questions strictly into structured `visual` objects
 * (`type: "table"` or `type: "pie_chart"`) using ONLY explicit numbers,
 * labels, columns, and rows already present in the question or visual data.
 *
 * Strict rule: Never computes percentages (value / total * 100), slice amounts,
 * or totals automatically.
 */

const fs = require("node:fs");
const path = require("node:path");

const ROOT_DIR = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT_DIR, "data");
const DEFAULT_COLORS = ["#2563eb", "#0ea5e9", "#10b981", "#f59e0b", "#8b5cf6", "#ef4444", "#14b8a6"];

function walkTestJsonFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTestJsonFiles(full, out);
    } else if (
      entry.isFile() &&
      entry.name.endsWith(".json") &&
      entry.name !== "index.json" &&
      entry.name !== "tests.json"
    ) {
      out.push(full);
    }
  }
  return out;
}

function toStrictTableVisual(raw) {
  if (!raw || typeof raw !== "object") return null;
  const src = raw.data && typeof raw.data === "object" ? { ...raw, ...raw.data } : raw;
  const colsEn = Array.isArray(src.columns_en)
    ? src.columns_en
    : Array.isArray(src.headers)
      ? src.headers
      : Array.isArray(src.columns)
        ? src.columns
        : [];
  const colsHi = Array.isArray(src.columns_hi)
    ? src.columns_hi
    : Array.isArray(src.headers_hi)
      ? src.headers_hi
      : [];
  const rows = Array.isArray(src.rows_en) ? src.rows_en : Array.isArray(src.rows) ? src.rows : [];
  const rowsHi = Array.isArray(src.rows_hi) ? src.rows_hi : [];

  if (!colsEn.length && !rows.length && !colsHi.length && !rowsHi.length) return null;

  const out = {
    type: "table",
    title_en: src.title_en ?? src.title ?? "",
    title_hi: src.title_hi ?? "",
    columns_en: colsEn,
    columns_hi: colsHi,
    rows
  };
  if (rowsHi.length) out.rows_hi = rowsHi;
  return out;
}

function toStrictPieVisual(raw) {
  if (!raw || typeof raw !== "object") return null;
  const src = raw.data && typeof raw.data === "object" && !Array.isArray(raw.data) ? { ...raw, ...raw.data } : raw;
  const rawSlices = Array.isArray(src.slices)
    ? src.slices
    : Array.isArray(src.segments)
      ? src.segments
      : Array.isArray(raw.data)
        ? raw.data
        : null;

  let slices = [];
  if (rawSlices) {
    slices = rawSlices
      .filter((item) => item && typeof item === "object")
      .map((item, idx) => {
        const slice = {
          label_en: item.label_en ?? item.label ?? item.name ?? item.title ?? "",
          label_hi: item.label_hi ?? item.name_hi ?? item.title_hi ?? ""
        };
        // Only copy explicit value/percentage if present — NEVER calculate one from the other
        if (item.value !== undefined && item.value !== null && item.value !== "") {
          slice.value = item.value;
        } else if (item.amount !== undefined && item.amount !== null && item.amount !== "") {
          slice.value = item.amount;
        }
        if (item.percentage !== undefined && item.percentage !== null && item.percentage !== "") {
          slice.percentage = item.percentage;
        } else if (item.percent !== undefined && item.percent !== null && item.percent !== "") {
          slice.percentage = item.percent;
        }
        slice.color = item.color || DEFAULT_COLORS[idx % DEFAULT_COLORS.length];
        return slice;
      });
  } else if (Array.isArray(src.labels)) {
    slices = src.labels.map((lbl, idx) => {
      const slice = {
        label_en: String(lbl ?? ""),
        label_hi: String(src.labels_hi?.[idx] ?? "")
      };
      if (Array.isArray(src.values) && src.values[idx] !== undefined && src.values[idx] !== null) {
        slice.value = src.values[idx];
      }
      if (Array.isArray(src.percentages) && src.percentages[idx] !== undefined && src.percentages[idx] !== null) {
        slice.percentage = src.percentages[idx];
      }
      slice.color = src.colors?.[idx] || DEFAULT_COLORS[idx % DEFAULT_COLORS.length];
      return slice;
    });
  }

  if (!slices.length) return null;

  const out = {
    type: "pie_chart",
    title_en: src.title_en ?? src.title ?? "",
    title_hi: src.title_hi ?? "",
    unit_en: src.unit_en ?? src.unit ?? "",
    unit_hi: src.unit_hi ?? src.unit_en ?? src.unit ?? ""
  };
  if (src.total !== undefined && src.total !== null && src.total !== "") {
    out.total = src.total;
  }
  if (src.totalAmount !== undefined && src.totalAmount !== null && src.totalAmount !== "") {
    out.totalAmount = src.totalAmount;
  }
  out.slices = slices;
  return out;
}

function extractInlineVisualStrict(q) {
  const prompt = String(q.en?.prompt ?? q.question_en ?? q.question ?? "").trim();
  const section = String(q.section || q.subject || "").toLowerCase();
  if (!prompt || /data\s*sufficiency/i.test(prompt)) return null;

  const isDiContext =
    /data\s*(interpretation|analysis)/i.test(section) ||
    /\b(pie\s*chart|following\s+table)\b/i.test(prompt);
  if (!isDiContext) return null;

  // Strict inline pie chart extraction (only explicit percentage tokens when prompt mentions pie chart)
  if (/pie\s*chart/i.test(prompt)) {
    const groupMatch = prompt.match(/\(([^()]*%[^()]*)\)/);
    if (groupMatch) {
      const slices = [];
      const parts = groupMatch[1].split(",").map((s) => s.trim()).filter(Boolean);
      parts.forEach((part, idx) => {
        const m = part.match(/^([A-Za-z][A-Za-z0-9\s&/-]{1,36}?)\s*(?:=|:)?\s*(\d+(?:\.\d+)?)\s*%$/);
        if (m) {
          slices.push({
            label_en: m[1].trim(),
            label_hi: m[1].trim(),
            percentage: Number(m[2]),
            color: DEFAULT_COLORS[idx % DEFAULT_COLORS.length]
          });
        }
      });
      if (slices.length >= 2) {
        const totalMatch = prompt.match(/₹\s*([\d,]+)/);
        const visual = {
          type: "pie_chart",
          title_en: "Distribution",
          title_hi: "वितरण",
          unit_en: totalMatch ? "₹" : "%",
          unit_hi: totalMatch ? "₹" : "%"
        };
        if (totalMatch) {
          visual.total = Number(totalMatch[1].replace(/,/g, ""));
        }
        visual.slices = slices;
        return visual;
      }
    }
  }

  // Strict inline semicolon-separated table extraction (only explicit row values, no derived sums)
  const tblMatch = prompt.match(/\(([^()]*;[^()]*)\)/);
  if (tblMatch) {
    const rows = [];
    for (const part of tblMatch[1].split(";").map((s) => s.trim()).filter(Boolean)) {
      const m = part.match(/^([A-Za-z0-9\s&.-]+?)[:\s]+([\d.,%\s]+)$/);
      if (!m) continue;
      const vals = m[2].split(/[\s,]+/).map((v) => v.trim()).filter(Boolean);
      if (vals.length >= 2) rows.push([m[1].trim(), ...vals]);
    }
    if (rows.length >= 2 && rows.every((r) => r.length === rows[0].length)) {
      const colCount = rows[0].length;
      return {
        type: "table",
        title_en: "Data Table",
        title_hi: "डेटा तालिका",
        columns_en: ["Category", ...Array.from({ length: colCount - 1 }, (_, i) => `Value ${i + 1}`)],
        columns_hi: ["श्रेणी", ...Array.from({ length: colCount - 1 }, (_, i) => `मान ${i + 1}`)],
        rows
      };
    }
  }

  return null;
}

function convertQuestion(q) {
  const next = { ...q };

  if (next.visual && typeof next.visual === "object") {
    const t = String(next.visual.type || next.visual.kind || "").trim().toLowerCase();
    if (t === "pie_chart" || t === "piechart" || t === "pie") {
      const convertedPie = toStrictPieVisual(next.visual);
      if (convertedPie) next.visual = convertedPie;
    } else if (t === "table" || t === "di_table" || t === "ditable") {
      const convertedTbl = toStrictTableVisual(next.visual);
      if (convertedTbl) next.visual = convertedTbl;
    }
  } else if (next.hasPieChart && next.pieChart) {
    const convertedPie = toStrictPieVisual(next.pieChart);
    if (convertedPie) {
      next.visual = convertedPie;
      delete next.hasPieChart;
      delete next.pieChart;
    }
  } else if (next.diTable) {
    const convertedTbl = toStrictTableVisual(next.diTable);
    if (convertedTbl) {
      next.visual = convertedTbl;
      delete next.diTable;
    }
  } else {
    const inlineVis = extractInlineVisualStrict(next);
    if (inlineVis) {
      next.visual = inlineVis;
    }
  }

  return next;
}

function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const files = walkTestJsonFiles(DATA_DIR);
  let filesUpdated = 0;
  let totalConverted = 0;

  for (const file of files) {
    const rawText = fs.readFileSync(file, "utf8");
    const parsed = JSON.parse(rawText);
    const list = Array.isArray(parsed.questions) ? parsed.questions : null;
    if (!list) continue;

    let changed = false;
    const nextQuestions = list.map((q) => {
      const updated = convertQuestion(q);
      if (JSON.stringify(updated) !== JSON.stringify(q)) {
        changed = true;
      }
      if (updated.visual) totalConverted += 1;
      return updated;
    });

    if (changed) {
      parsed.questions = nextQuestions;
      if (!dryRun) {
        fs.writeFileSync(file, JSON.stringify(parsed, null, 2) + "\n", "utf8");
      }
      filesUpdated += 1;
      console.log(`${dryRun ? "[DRY-RUN] " : ""}Converted DI visuals in ${path.relative(ROOT_DIR, file)}`);
    }
  }

  console.log(`DI conversion complete. Files updated: ${filesUpdated}, Questions with visual: ${totalConverted}.`);
}

main();
