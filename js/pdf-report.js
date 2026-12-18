/**
 * TestPro Official Scorecard PDF Generator (js/pdf-report.js)
 * ---------------------------------------------------------------------------
 * Renders an A4 Official Scorecard PDF matching the TestPro light-themed
 * ice-blue poster design: centered TestPro icon & brand, AIR circular gold
 * seal, Percentile box, 4 KPI cards, colorful subject breakdown table,
 * benchmark comparison bars, performance insight banner, and Telegram community
 * footer with a real QR code and clickable URI link annotations.
 *
 * Uses client-side jsPDF via CDN ESM when online, and falls back seamlessly to
 * an in-house vector PDF 1.4 writer with genuine /Subtype /Link annotations.
 */

import {
  buildQrMatrixForUrl,
  getSubjectVisualMeta,
  hasNoNegativeMarking,
  isUpPoliceTest
} from "./scorecard.js";

function normalizePdfReportMarking(rawData) {
  const d = rawData && typeof rawData === "object" ? { ...rawData } : {};
  const noNeg = hasNoNegativeMarking(d) || isUpPoliceTest(d);
  if (!noNeg) return d;

  const pos = Number(d.positiveMarks ?? 2);
  let totalScore = Number(d.totalScore ?? 0);
  const sections = Array.isArray(d.sections)
    ? d.sections.map((sec) => {
        const correctCount = Number(sec?.correct ?? 0);
        const recomputedScore = Number((correctCount * pos).toFixed(2));
        const currentScore = Number(sec?.score ?? recomputedScore);
        const nextScore = Number(sec?.incorrect ?? 0) > 0 && currentScore < recomputedScore
          ? recomputedScore
          : currentScore;
        return { ...sec, score: nextScore };
      })
    : [];

  if (sections.length > 0 && Number(d.incorrect ?? 0) > 0 && totalScore < Number((Number(d.correct ?? 0) * pos).toFixed(2))) {
    totalScore = Number(sections.reduce((sum, s) => sum + Number(s.score || 0), 0).toFixed(2));
  }
  const maxScore = Number(d.maxScore || 1);
  const scorePercent = maxScore > 0 ? Math.max(0, Math.min(100, Number(((totalScore / maxScore) * 100).toFixed(1)))) : 0;
  const benchmarks = d.benchmarks ? { ...d.benchmarks, studentScore: totalScore } : undefined;

  return {
    ...d,
    negative_marking: 0,
    negative_marking_enabled: false,
    negativeMarks: 0,
    positiveMarks: pos,
    totalScore,
    scorePercent,
    scoreText: `${totalScore} / ${d.maxScore}`,
    ...(benchmarks ? { benchmarks } : {}),
    sections,
    markingNote: `+${pos} | No Negative Marking (0)`
  };
}

const TELEGRAM_URL = "https://t.me/testproyourexampartner";
const TELEGRAM_SHORT = "t.me/testproyourexampartner";
const JSPDF_ESM_URL = "https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.es.min.js";
const OFFICIAL_ICON_PNG_PATH = "./icons/icon-192.png";
const OFFICIAL_ICON_SVG_PATH = "./icons/icon.svg";

let _jsPdfPromise = null;
let _iconDataUrlPromise = null;

function loadImageAsPngDataUrl(src, size = 192) {
  return new Promise((resolve) => {
    if (typeof Image === "undefined" || typeof document === "undefined") {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = "anonymous";
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const timer = typeof window !== "undefined" ? window.setTimeout(() => finish(null), 1800) : null;
    img.onload = () => {
      if (timer && typeof window !== "undefined") window.clearTimeout(timer);
      try {
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          finish(null);
          return;
        }
        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(img, 0, 0, size, size);
        finish(canvas.toDataURL("image/png"));
      } catch {
        finish(null);
      }
    };
    img.onerror = () => {
      if (timer && typeof window !== "undefined") window.clearTimeout(timer);
      finish(null);
    };
    img.src = src;
  });
}

async function fetchAssetAsDataUrl(src) {
  if (typeof fetch !== "function" || typeof FileReader === "undefined") return null;
  try {
    const res = await fetch(src, { mode: "cors", credentials: "same-origin" });
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export async function loadOfficialTestProIconDataUrl() {
  if (typeof window === "undefined") return null;
  if (!_iconDataUrlPromise) {
    _iconDataUrlPromise = (async () => {
      const fromPngImg = await loadImageAsPngDataUrl(OFFICIAL_ICON_PNG_PATH, 192);
      if (fromPngImg && fromPngImg.startsWith("data:image/png")) return fromPngImg;

      const fetchedPng = await fetchAssetAsDataUrl(OFFICIAL_ICON_PNG_PATH);
      if (fetchedPng && fetchedPng.startsWith("data:image/png")) return fetchedPng;

      const fromSvgImg = await loadImageAsPngDataUrl(OFFICIAL_ICON_SVG_PATH, 192);
      if (fromSvgImg && fromSvgImg.startsWith("data:image/png")) return fromSvgImg;

      return null;
    })();
  }
  const result = await _iconDataUrlPromise;
  if (!result) _iconDataUrlPromise = null;
  return result;
}

async function loadJsPdfConstructor() {
  if (typeof window === "undefined") return null;
  if (!_jsPdfPromise) {
    _jsPdfPromise = Promise.race([
      import(JSPDF_ESM_URL).then((mod) => mod?.jsPDF || mod?.default?.jsPDF || mod?.default || null),
      new Promise((resolve) => window.setTimeout(() => resolve(null), 3500))
    ]).catch(() => null);
  }
  const ctor = await _jsPdfPromise;
  if (!ctor) _jsPdfPromise = null;
  return ctor;
}

function pdfSafeText(str) {
  return String(str ?? "")
    .replace(/₹/g, "Rs.")
    .replace(/•/g, "|")
    .replace(/[–—]/g, "-")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function pdfEscapeLiteral(str) {
  return pdfSafeText(str).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function hexToRgb01(hex) {
  const clean = String(hex || "#0F172A").replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  return [Number((r / 255).toFixed(3)), Number((g / 255).toFixed(3)), Number((b / 255).toFixed(3))];
}

function hexToRgb255(hex) {
  const clean = String(hex || "#0F172A").replace("#", "");
  return [
    parseInt(clean.slice(0, 2), 16) || 0,
    parseInt(clean.slice(2, 4), 16) || 0,
    parseInt(clean.slice(4, 6), 16) || 0
  ];
}

function truncateToChars(str, maxChars) {
  const s = pdfSafeText(str);
  return s.length <= maxChars ? s : `${s.slice(0, Math.max(3, maxChars - 3))}...`;
}

function normalizeReportPayload(rawInput = {}) {
  const rawData = normalizePdfReportMarking(rawInput);
  const totalScore = Number(rawData.totalScore ?? rawData.score ?? 0) || 0;
  const maxScore = Math.max(1, Number(rawData.maxScore ?? 100) || 100);
  const rankNum = rawData.rankNum ?? (String(rawData.rankText || "1").replace(/[^\d]/g, "") || "1");
  const totalParticipants = Number(rawData.totalParticipants ?? 1) || 1;
  const percentile =
    rawData.percentile !== undefined && rawData.percentile !== null
      ? rawData.percentile
      : String(rawData.percentileText || "100").replace("%", "");
  const accuracyNum = Number(rawData.accuracy ?? String(rawData.accuracyText || "0").replace("%", "")) || 0;
  const attempted = Number(rawData.attempted ?? 0);
  const totalQuestions = Math.max(1, Number(rawData.totalQuestions ?? 1));
  const correct = Number(rawData.correct ?? 0);
  const incorrect = Number(rawData.incorrect ?? 0);
  const unattempted = Number(rawData.unattempted ?? Math.max(0, totalQuestions - attempted));
  const attemptRate =
    rawData.attemptRate !== undefined
      ? Number(rawData.attemptRate)
      : Number(((attempted / totalQuestions) * 100).toFixed(1));
  const status = rawData.status || (totalScore >= (Number(rawData.cutOffScore) || 0) ? "QUALIFIED" : "BELOW CUT-OFF");
  const statusTier = rawData.statusTier || status;
  const ratingStars = Number(rawData.ratingStars ?? 4);
  const cutOffScore = rawData.cutOffScore !== undefined ? rawData.cutOffScore : Number((maxScore * 0.4).toFixed(2));
  const benchmarks = rawData.benchmarks || {
    studentScore: totalScore,
    topperScore: totalScore,
    averageScore: totalScore,
    maxScore
  };

  return {
    filenameBase: rawData.filenameBase || "TestPro_Official_Scorecard",
    candidateName: pdfSafeText(rawData.candidateName || "Candidate").toUpperCase(),
    examLabel: pdfSafeText(rawData.examLabel || rawData.examSubtitle || "SSC & RAILWAY CBT"),
    testTitle: pdfSafeText(rawData.testTitle || "Mock Test"),
    attemptShortId: pdfSafeText(rawData.attemptShortId || rawData.attemptId || "TP01"),
    completedText: pdfSafeText(rawData.completedText || "DEC 2026"),
    timeTakenText: pdfSafeText(rawData.timeTakenText || rawData.timeText || "00:00"),
    totalScore,
    maxScore,
    scorePercent: Number(rawData.scorePercent ?? Math.round((totalScore / maxScore) * 100)) || 0,
    accuracyNum,
    accuracyText: `${accuracyNum}%`,
    rankNum: String(rankNum),
    totalParticipants: Number(totalParticipants).toLocaleString("en-US"),
    percentileBadge: `${percentile}%ile`,
    attempted,
    totalQuestions,
    attemptRate,
    correct,
    incorrect,
    unattempted,
    statusText: pdfSafeText(status),
    statusTier: pdfSafeText(statusTier),
    ratingStars: Math.max(1, Math.min(5, ratingStars)),
    cutOffText: `${cutOffScore}`,
    insightText: pdfSafeText(
      rawData.insightText || `PERFORMANCE INSIGHT: ${accuracyNum}% ACCURACY | ${attemptRate}% ATTEMPT RATE | ${percentile}%ILE RANKING`
    ),
    sections: Array.isArray(rawData.sections) ? rawData.sections.slice(0, 6) : [],
    benchmarks,
    negative_marking: rawData.negative_marking,
    negative_marking_enabled: rawData.negative_marking_enabled,
    markingNote: rawData.markingNote ? pdfSafeText(rawData.markingNote) : "",
    telegramUrl: TELEGRAM_URL,
    telegramShort: TELEGRAM_SHORT
  };
}

/**
 * Pure PDF 1.4 Vector Content Stream Builder (zero external dependency fallback)
 */
export function buildVectorScorecardPdfBlob(rawData) {
  const d = normalizeReportPayload(rawData);
  const W = 595.28;
  const H = 841.89;
  const M = 28;
  const CW = W - M * 2;
  const ops = [];

  const yPdf = (topY) => H - topY;
  const fillRgb = (hex) => {
    const [r, g, b] = hexToRgb01(hex);
    ops.push(`${r} ${g} ${b} rg`);
  };
  const strokeRgb = (hex) => {
    const [r, g, b] = hexToRgb01(hex);
    ops.push(`${r} ${g} ${b} RG`);
  };
  const roundedRect = (x, topY, w, h, r, fillHex, strokeHex = null, lw = 0.8) => {
    const rad = Math.min(r, w / 2, h / 2);
    const k = 0.5522847498 * rad;
    const yTop = H - topY;
    const yBot = H - (topY + h);
    if (fillHex) fillRgb(fillHex);
    if (strokeHex) {
      strokeRgb(strokeHex);
      ops.push(`${lw} w`);
    }
    ops.push(`${(x + rad).toFixed(2)} ${yTop.toFixed(2)} m`);
    ops.push(`${(x + w - rad).toFixed(2)} ${yTop.toFixed(2)} l`);
    ops.push(`${(x + w - rad + k).toFixed(2)} ${yTop.toFixed(2)} ${(x + w).toFixed(2)} ${(yTop - rad + k).toFixed(2)} ${(x + w).toFixed(2)} ${(yTop - rad).toFixed(2)} c`);
    ops.push(`${(x + w).toFixed(2)} ${(yBot + rad).toFixed(2)} l`);
    ops.push(`${(x + w).toFixed(2)} ${(yBot + rad - k).toFixed(2)} ${(x + w - rad + k).toFixed(2)} ${yBot.toFixed(2)} ${(x + w - rad).toFixed(2)} ${yBot.toFixed(2)} c`);
    ops.push(`${(x + rad).toFixed(2)} ${yBot.toFixed(2)} l`);
    ops.push(`${(x + rad - k).toFixed(2)} ${yBot.toFixed(2)} ${x.toFixed(2)} ${(yBot + rad - k).toFixed(2)} ${x.toFixed(2)} ${(yBot + rad).toFixed(2)} c`);
    ops.push(`${x.toFixed(2)} ${(yTop - rad).toFixed(2)} l`);
    ops.push(`${x.toFixed(2)} ${(yTop - rad + k).toFixed(2)} ${(x + rad - k).toFixed(2)} ${yTop.toFixed(2)} ${(x + rad).toFixed(2)} ${yTop.toFixed(2)} c`);
    ops.push(fillHex && strokeHex ? "B" : fillHex ? "f" : "S");
  };
  const rect = (x, topY, w, h, fillHex, strokeHex = null, lw = 0.8) => {
    const bottomY = H - (topY + h);
    if (fillHex) fillRgb(fillHex);
    if (strokeHex) {
      strokeRgb(strokeHex);
      ops.push(`${lw} w`);
    }
    ops.push(`${x.toFixed(2)} ${bottomY.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re ${fillHex && strokeHex ? "B" : fillHex ? "f" : "S"}`);
  };
  const circle = (cx, topCy, r, fillHex, strokeHex = null, lw = 1) => {
    const cy = H - topCy;
    const k = 0.5522847498 * r;
    if (fillHex) fillRgb(fillHex);
    if (strokeHex) {
      strokeRgb(strokeHex);
      ops.push(`${lw} w`);
    }
    ops.push(`${(cx + r).toFixed(2)} ${cy.toFixed(2)} m`);
    ops.push(`${(cx + r).toFixed(2)} ${(cy + k).toFixed(2)} ${(cx + k).toFixed(2)} ${(cy + r).toFixed(2)} ${cx.toFixed(2)} ${(cy + r).toFixed(2)} c`);
    ops.push(`${(cx - k).toFixed(2)} ${(cy + r).toFixed(2)} ${(cx - r).toFixed(2)} ${(cy + k).toFixed(2)} ${(cx - r).toFixed(2)} ${cy.toFixed(2)} c`);
    ops.push(`${(cx - r).toFixed(2)} ${(cy - k).toFixed(2)} ${(cx - k).toFixed(2)} ${(cy - r).toFixed(2)} ${cx.toFixed(2)} ${(cy - r).toFixed(2)} c`);
    ops.push(`${(cx + k).toFixed(2)} ${(cy - r).toFixed(2)} ${(cx + r).toFixed(2)} ${(cy - k).toFixed(2)} ${(cx + r).toFixed(2)} ${cy.toFixed(2)} c`);
    ops.push(fillHex && strokeHex ? "B" : fillHex ? "f" : "S");
  };
  const textAt = (txt, x, topY, size = 10, bold = false, hex = "#0F172A") => {
    fillRgb(hex);
    ops.push("BT");
    ops.push(`/${bold ? "F2" : "F1"} ${size} Tf`);
    ops.push(`1 0 0 1 ${x.toFixed(2)} ${yPdf(topY).toFixed(2)} Tm`);
    ops.push(`(${pdfEscapeLiteral(txt)}) Tj`);
    ops.push("ET");
  };
  const textCenter = (txt, cx, topY, size = 10, bold = false, hex = "#0F172A") => {
    const safe = pdfSafeText(txt);
    const estW = safe.length * size * (bold ? 0.54 : 0.49);
    textAt(safe, cx - estW / 2, topY, size, bold, hex);
  };

  // Light ice-blue sheet backdrop
  rect(0, 0, W, H, "#EDF4FD");
  rect(M - 4, 16, CW + 8, H - 32, "#F4F8FF", "#D5E4F7", 1);

  // 1. Centered Official TestPro Icon + Title + Pills + Exam Header
  const brandX = W / 2 - 68;
  roundedRect(brandX, 26, 32, 32, 7, "#0284C7");
  roundedRect(brandX + 2.75, 28.75, 26.5, 26.5, 5.25, null, "#38BDF8", 0.55);
  rect(brandX + 9.0, 36.38, 14.0, 3.0, "#FFFFFF");
  rect(brandX + 14.25, 39.38, 3.5, 9.25, "#FFFFFF");
  circle(brandX + 22.25, 47.0, 3.6, "#10B981");
  ops.push("q 1 J 1 j 1.05 w 1 1 1 RG");
  ops.push(`${(brandX + 20.69).toFixed(2)} ${yPdf(47.0).toFixed(2)} m`);
  ops.push(`${(brandX + 21.75).toFixed(2)} ${yPdf(48.06).toFixed(2)} l`);
  ops.push(`${(brandX + 23.94).toFixed(2)} ${yPdf(45.81).toFixed(2)} l S Q`);
  textAt("Test", brandX + 40, 48, 22, true, "#0F172A");
  textAt("Pro", brandX + 85, 48, 22, true, "#1D4ED8");

  textCenter("ALL INDIA MOCK TEST SERIES | CBT PORTAL", W / 2, 68, 7.5, true, "#475569");
  rect(W / 2 - 122, 76, 120, 17, "#0284C7");
  textCenter("ALL INDIA LIVE MOCK TEST", W / 2 - 62, 87.5, 7, true, "#FFFFFF");
  rect(W / 2 + 4, 76, 112, 17, "#0F172A", "#D97706", 1);
  textCenter("OFFICIAL SCORECARD", W / 2 + 60, 87.5, 7, true, "#FDE68A");

  textCenter(`EXAM: ${truncateToChars(d.testTitle, 44)}`, W / 2, 111, 13, true, "#0F172A");
  const subtitleLine = d.markingNote ? `${d.examLabel} | ${d.markingNote}` : `${d.examLabel} | FULL LENGTH CBT`;
  textCenter(subtitleLine, W / 2, 125, 8.5, true, "#334155");
  textCenter(`DATE: ${truncateToChars(d.completedText, 24)}`, W / 2, 138, 8, false, "#64748B");

  // 2. Candidate Card + Overlapping Gold Circular AIR Seal
  let cy = 152;
  rect(M + 6, cy, CW - 92, 64, "#FFFFFF", "#CBD5E1", 0.9);
  circle(M + 36, cy + 32, 18, "#E2E8F0", "#93C5FD", 1.2);
  textCenter(d.candidateName.slice(0, 2), M + 36, cy + 35, 10, true, "#1E3A8A");
  textAt(truncateToChars(d.candidateName, 34), M + 62, cy + 23, 12, true, "#0F172A");
  textAt(`Attempt ID: TP-${truncateToChars(d.attemptShortId, 12)}`, M + 62, cy + 37, 8, false, "#64748B");
  textAt("Verified Student | Official Result", M + 62, cy + 51, 8, true, "#059669");

  // Circular AIR Medal on Right
  const sealCx = W - M - 46;
  const sealCy = cy + 32;
  circle(sealCx, sealCy, 40, "#0F172A", "#F59E0B", 2.8);
  textCenter("ALL INDIA RANK", sealCx, sealCy - 17, 6.2, true, "#FDE68A");
  textCenter(`AIR ${d.rankNum}`, sealCx, sealCy + 4, 13, true, "#FFFFFF");
  textCenter(`/ ${d.totalParticipants}`, sealCx, sealCy + 19, 7.5, true, "#CBD5E1");

  // 3. Hero Total Marks Card + Cyan Percentile Box
  cy = 228;
  rect(M + 6, cy, CW - 12, 64, "#FFFFFF", "#CBD5E1", 0.9);
  textAt(String(d.totalScore), M + 20, cy + 33, 24, true, "#1D4ED8");
  const scoreOffset = Math.min(115, String(d.totalScore).length * 14 + 26);
  textAt(`/ ${d.maxScore} Total Marks`, M + scoreOffset, cy + 32, 11, true, "#475569");
  textAt(
    `CUT-OFF: ${d.cutOffText}   |   ${d.statusText}`,
    M + 20,
    cy + 52,
    8.5,
    true,
    d.statusText === "QUALIFIED" ? "#059669" : "#BE123C"
  );

  rect(W - M - 146, cy + 10, 130, 44, "#0EA5E9", "#0284C7", 0.8);
  textCenter("PERCENTILE:", W - M - 81, cy + 24, 7.5, true, "#E0F2FE");
  textCenter(d.percentileBadge, W - M - 81, cy + 44, 15, true, "#FFFFFF");

  // 4. 4 KPI Cards Row (ACCURACY, TIME SPENT, ATTEMPTED, STATUS)
  cy = 304;
  const kGap = 8;
  const kW = (CW - 12 - kGap * 3) / 4;
  const kpis = [
    { label: "ACCURACY", val: d.accuracyText, sub: `${d.correct} Right | ${d.incorrect} Wrong`, fg: "#0F172A" },
    { label: "TIME SPENT", val: truncateToChars(d.timeTakenText, 14), sub: "CBT Active Duration", fg: "#0F172A" },
    { label: "ATTEMPTED", val: `${d.attempted} / ${d.totalQuestions}`, sub: `${d.attemptRate}% Attempt Rate`, fg: "#0F172A" },
    { label: "STATUS", val: d.statusTier, sub: `${"*".repeat(d.ratingStars)} (${d.scorePercent}%)`, fg: d.statusText === "QUALIFIED" ? "#059669" : "#BE123C" }
  ];
  kpis.forEach((k, idx) => {
    const kx = M + 6 + idx * (kW + kGap);
    rect(kx, cy, kW, 60, "#FFFFFF", "#CBD5E1", 0.8);
    textAt(k.label, kx + 10, cy + 15, 7, true, "#64748B");
    textAt(truncateToChars(k.val, 15), kx + 10, cy + 35, 11.5, true, k.fg);
    textAt(truncateToChars(k.sub, 23), kx + 10, cy + 51, 7, false, "#64748B");
  });

  // 5. Section/Subject Breakdown Table
  cy = 376;
  const rows = d.sections;
  const tblH = 38 + Math.max(1, rows.length) * 32;
  rect(M + 6, cy, CW - 12, tblH, "#FFFFFF", "#CBD5E1", 0.9);
  rect(M + 6, cy, CW - 12, 26, "#EFF6FF", "#DBE7F6", 0.8);

  const thY = cy + 16.5;
  textAt("Section", M + 18, thY, 8, true, "#475569");
  textAt("Correct", M + 235, thY, 8, true, "#475569");
  textAt("Incorrect", M + 290, thY, 8, true, "#475569");
  textAt("Unattempted", M + 345, thY, 8, true, "#475569");
  textAt("Score / Marks", M + 412, thY, 8, true, "#475569");
  textAt("Accuracy", M + 492, thY, 8, true, "#475569");

  rows.forEach((sec, idx) => {
    const ry = cy + 44 + idx * 32;
    const meta = getSubjectVisualMeta(sec.label || sec.subject);
    if (idx > 0) {
      rect(M + 10, ry - 15, CW - 20, 0.5, "#E2E8F0");
    }
    rect(M + 16, ry - 8, 16, 16, meta.bg);
    textAt(truncateToChars(sec.label || sec.subject, 30), M + 38, ry + 3, 8.5, true, "#0F172A");
    textAt(String(sec.correct ?? 0), M + 247, ry + 3, 9, false, "#0F172A");
    textAt(String(sec.incorrect ?? 0), M + 306, ry + 3, 9, false, "#0F172A");
    textAt(String(sec.unattempted ?? 0), M + 368, ry + 3, 9, false, "#0F172A");
    textAt(`${sec.score ?? 0} / ${sec.maxScore ?? 0}`, M + 418, ry + 3, 9, true, "#059669");

    // Capsule Accuracy Progress Bar
    const accVal = Math.max(0, Math.min(100, Number(sec.accuracy ?? 0)));
    rect(M + 482, ry - 7, 54, 14, "#E2E8F0");
    if (accVal > 0) {
      rect(M + 482, ry - 7, Math.max(6, (54 * accVal) / 100), 14, meta.bar);
    }
    textCenter(`${sec.accuracy ?? 0}%`, M + 509, ry + 2.5, 7, true, accVal < 35 ? "#0F172A" : "#FFFFFF");
  });

  // 6. Benchmark Comparison Card + Performance Insight Strip
  cy = cy + tblH + 12;
  rect(M + 6, cy, CW - 12, 108, "#FFFFFF", "#CBD5E1", 0.9);
  const maxBench = Math.max(1, Number(d.benchmarks?.maxScore || 1));
  const bars = [
    { label: truncateToChars(d.candidateName, 20), val: Number(d.benchmarks?.studentScore ?? 0), color: "#10B981" },
    { label: "Topper (Highest)", val: Number(d.benchmarks?.topperScore ?? 0), color: "#0EA5E9" },
    { label: "Average Score", val: Number(d.benchmarks?.averageScore ?? 0), color: "#94A3B8" }
  ];
  bars.forEach((b, idx) => {
    const by = cy + 16 + idx * 21;
    textAt(b.label, M + 18, by + 9, 8.5, true, "#334155");
    rect(M + 135, by + 1, 340, 10, "#E2E8F0");
    const ratio = Math.max(0, Math.min(1, b.val / maxBench));
    if (ratio > 0) rect(M + 135, by + 1, Math.max(5, 340 * ratio), 10, b.color);
    textAt(String(b.val), M + 488, by + 9, 8.5, true, idx === 0 ? "#059669" : "#0F172A");
  });
  rect(M + 7, cy + 82, CW - 14, 25, "#FEFCE8", "#E2E8F0", 0.5);
  textCenter(truncateToChars(d.insightText, 78), W / 2, cy + 98, 7.5, true, "#334155");

  // 7. Share Your Scorecard Callout
  cy = cy + 118;
  rect(M + 6, cy, CW - 12, 26, "#F8FAFC", "#93C5FD", 1);
  textCenter("SHARE YOUR SCORECARD | CHALLENGE YOUR FRIENDS!", W / 2, cy + 16, 8.5, true, "#0F172A");

  // 8. Footer Community Banner + Vector QR Code & Clickable URI Link Annotations
  const fy = H - 96;
  rect(M + 6, fy, CW - 160, 56, "#FFFFFF", "#BFDBFE", 0.9);
  circle(M + 30, fy + 28, 13, "#229ED9");
  textCenter("TG", M + 30, fy + 31, 7.5, true, "#FFFFFF");
  textAt("Join Our Official Telegram Community for Mock Updates & PDF Notes:", M + 50, fy + 22, 7.5, false, "#334155");
  textAt(d.telegramShort, M + 50, fy + 37, 10, true, "#0284C7");
  textAt(d.telegramUrl, M + 50, fy + 48, 7, false, "#64748B");

  // QR Verification Box on Bottom-Right
  const qrBoxX = W - M - 142;
  rect(qrBoxX, fy, 136, 56, "#FFFFFF", "#CBD5E1", 0.8);
  textAt("Scan to Verify Rank", qrBoxX + 8, fy + 22, 7, true, "#475569");
  textAt("& Join Telegram", qrBoxX + 8, fy + 34, 7, true, "#475569");
  textAt("Click or Scan QR", qrBoxX + 8, fy + 46, 6.5, false, "#0284C7");

  const qrMat = buildQrMatrixForUrl(TELEGRAM_URL);
  const qrSizePt = 44;
  const qrX0 = qrBoxX + 84;
  const qrY0 = fy + 6;
  const cellPt = qrSizePt / qrMat.length;
  fillRgb("#0F172A");
  for (let r = 0; r < qrMat.length; r += 1) {
    for (let c = 0; c < qrMat.length; c += 1) {
      if (qrMat[r][c]) {
        const bx = qrX0 + c * cellPt;
        const by = H - (qrY0 + (r + 1) * cellPt);
        ops.push(`${bx.toFixed(2)} ${by.toFixed(2)} ${cellPt.toFixed(2)} ${cellPt.toFixed(2)} re f`);
      }
    }
  }

  const annot1Rect = [M + 6, H - (fy + 56), M + 6 + CW - 160, H - fy];
  const annot2Rect = [qrBoxX, H - (fy + 56), qrBoxX + 136, H - fy];

  const streamContent = ops.join("\n") + "\n";
  const enc = new TextEncoder();
  const chunks = [];
  let offset = 0;
  const offsets = [0];
  const writeStr = (s) => {
    const b = enc.encode(s);
    chunks.push(b);
    offset += b.length;
  };

  writeStr("%PDF-1.4\n");
  offsets.push(offset);
  writeStr("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  offsets.push(offset);
  writeStr("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");
  offsets.push(offset);
  writeStr(
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W.toFixed(2)} ${H.toFixed(2)}] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Annots [7 0 R 8 0 R] /Contents 4 0 R >>\nendobj\n`
  );
  const streamLen = enc.encode(streamContent).length;
  offsets.push(offset);
  writeStr(`4 0 obj\n<< /Length ${streamLen} >>\nstream\n${streamContent}endstream\nendobj\n`);
  offsets.push(offset);
  writeStr("5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n");
  offsets.push(offset);
  writeStr("6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n");
  offsets.push(offset);
  writeStr(
    `7 0 obj\n<< /Type /Annot /Subtype /Link /Rect [${annot1Rect.map((n) => n.toFixed(2)).join(" ")}] /Border [0 0 0] /A << /S /URI /URI (${TELEGRAM_URL}) >> >>\nendobj\n`
  );
  offsets.push(offset);
  writeStr(
    `8 0 obj\n<< /Type /Annot /Subtype /Link /Rect [${annot2Rect.map((n) => n.toFixed(2)).join(" ")}] /Border [0 0 0] /A << /S /URI /URI (${TELEGRAM_URL}) >> >>\nendobj\n`
  );

  const xrefStart = offset;
  writeStr(`xref\n0 ${offsets.length}\n`);
  writeStr("0000000000 65535 f \n");
  for (let i = 1; i < offsets.length; i += 1) {
    writeStr(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  writeStr(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`);

  return new Blob(chunks, { type: "application/pdf" });
}

function renderWithJsPdf(jsPDFCtor, rawData, iconDataUrl = null) {
  const d = normalizeReportPayload(rawData);
  const doc = new jsPDFCtor({ orientation: "portrait", unit: "pt", format: "a4" });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 28;
  const CW = W - M * 2;

  const setFill = (hex) => doc.setFillColor(...hexToRgb255(hex));
  const setDraw = (hex) => doc.setDrawColor(...hexToRgb255(hex));
  const setTxt = (hex) => doc.setTextColor(...hexToRgb255(hex));

  setFill("#EDF4FD");
  doc.rect(0, 0, W, H, "F");
  setFill("#F4F8FF");
  setDraw("#D5E4F7");
  doc.setLineWidth(1);
  doc.roundedRect(M - 4, 16, CW + 8, H - 32, 12, 12, "FD");

  // Brand Center Header (Official TestPro Icon Asset with exact vector fallback)
  const brandX = W / 2 - 68;
  let stampedImage = false;
  if (iconDataUrl) {
    try {
      doc.addImage(iconDataUrl, "PNG", brandX, 26, 32, 32, undefined, "FAST");
      stampedImage = true;
    } catch {
      stampedImage = false;
    }
  }
  if (!stampedImage) {
    setFill("#0284C7");
    doc.roundedRect(brandX, 26, 32, 32, 7, 7, "F");
    setDraw("#38BDF8");
    doc.setLineWidth(0.55);
    doc.roundedRect(brandX + 2.75, 28.75, 26.5, 26.5, 5.25, 5.25, "S");
    setFill("#FFFFFF");
    doc.rect(brandX + 9.0, 36.38, 14.0, 3.0, "F");
    doc.rect(brandX + 14.25, 39.38, 3.5, 9.25, "F");
    setFill("#10B981");
    doc.circle(brandX + 22.25, 47.0, 3.6, "F");
    doc.setDrawColor(255, 255, 255);
    doc.setLineWidth(1.05);
    doc.setLineCap?.("round");
    doc.setLineJoin?.("round");
    doc.line(brandX + 20.69, 47.0, brandX + 21.75, 48.06);
    doc.line(brandX + 21.75, 48.06, brandX + 23.94, 45.81);
    doc.setLineCap?.("butt");
    doc.setLineJoin?.("miter");
    doc.setLineWidth(1);
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(22);
  setTxt("#0F172A");
  doc.text("Test", brandX + 40, 48);
  const tw = doc.getTextWidth("Test");
  setTxt("#1D4ED8");
  doc.text("Pro", brandX + 40 + tw, 48);

  doc.setFontSize(7.5);
  setTxt("#475569");
  doc.text("ALL INDIA MOCK TEST SERIES | CBT PORTAL", W / 2, 68, { align: "center" });

  setFill("#0284C7");
  doc.roundedRect(W / 2 - 122, 76, 120, 17, 4, 4, "F");
  doc.setFontSize(7);
  setTxt("#FFFFFF");
  doc.text("ALL INDIA LIVE MOCK TEST", W / 2 - 62, 87.5, { align: "center" });

  setFill("#0F172A");
  setDraw("#D97706");
  doc.roundedRect(W / 2 + 4, 76, 112, 17, 4, 4, "FD");
  setTxt("#FDE68A");
  doc.text("OFFICIAL SCORECARD", W / 2 + 60, 87.5, { align: "center" });

  doc.setFontSize(13);
  setTxt("#0F172A");
  doc.text(`EXAM: ${truncateToChars(d.testTitle, 44)}`, W / 2, 111, { align: "center" });
  doc.setFontSize(8.5);
  setTxt("#334155");
  const subtitleLine = d.markingNote ? `${d.examLabel} | ${d.markingNote}` : `${d.examLabel} | FULL LENGTH CBT`;
  doc.text(subtitleLine, W / 2, 125, { align: "center" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  setTxt("#64748B");
  doc.text(`DATE: ${truncateToChars(d.completedText, 24)}`, W / 2, 138, { align: "center" });

  // Candidate Card + Gold Seal
  let cy = 152;
  setFill("#FFFFFF");
  setDraw("#CBD5E1");
  doc.roundedRect(M + 6, cy, CW - 92, 64, 9, 9, "FD");
  setFill("#E2E8F0");
  setDraw("#93C5FD");
  doc.circle(M + 36, cy + 32, 18, "FD");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  setTxt("#1E3A8A");
  doc.text(d.candidateName.slice(0, 2), M + 36, cy + 35, { align: "center" });

  doc.setFontSize(12);
  setTxt("#0F172A");
  doc.text(truncateToChars(d.candidateName, 34), M + 62, cy + 23);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  setTxt("#64748B");
  doc.text(`Attempt ID: TP-${truncateToChars(d.attemptShortId, 12)}`, M + 62, cy + 37);
  doc.setFont("helvetica", "bold");
  setTxt("#059669");
  doc.text("Verified Student | Official Result", M + 62, cy + 51);

  const sealCx = W - M - 46;
  const sealCy = cy + 32;
  setFill("#0F172A");
  setDraw("#F59E0B");
  doc.setLineWidth(2.8);
  doc.circle(sealCx, sealCy, 40, "FD");
  doc.setLineWidth(0.9);
  doc.setFontSize(6.2);
  setTxt("#FDE68A");
  doc.text("ALL INDIA RANK", sealCx, sealCy - 17, { align: "center" });
  doc.setFontSize(13);
  setTxt("#FFFFFF");
  doc.text(`AIR ${d.rankNum}`, sealCx, sealCy + 4, { align: "center" });
  doc.setFontSize(7.5);
  setTxt("#CBD5E1");
  doc.text(`/ ${d.totalParticipants}`, sealCx, sealCy + 19, { align: "center" });

  // Hero Marks + Percentile
  cy = 228;
  setFill("#FFFFFF");
  setDraw("#CBD5E1");
  doc.roundedRect(M + 6, cy, CW - 12, 64, 9, 9, "FD");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(24);
  setTxt("#1D4ED8");
  doc.text(String(d.totalScore), M + 20, cy + 33);
  const scoreOffset = doc.getTextWidth(String(d.totalScore)) + 26;
  doc.setFontSize(11);
  setTxt("#475569");
  doc.text(`/ ${d.maxScore} Total Marks`, M + scoreOffset, cy + 32);
  doc.setFontSize(8.5);
  setTxt(d.statusText === "QUALIFIED" ? "#059669" : "#BE123C");
  doc.text(`CUT-OFF: ${d.cutOffText}   |   ${d.statusText}`, M + 20, cy + 52);

  setFill("#0EA5E9");
  setDraw("#0284C7");
  doc.roundedRect(W - M - 146, cy + 10, 130, 44, 8, 8, "FD");
  doc.setFontSize(7.5);
  setTxt("#E0F2FE");
  doc.text("PERCENTILE:", W - M - 81, cy + 24, { align: "center" });
  doc.setFontSize(15);
  setTxt("#FFFFFF");
  doc.text(d.percentileBadge, W - M - 81, cy + 44, { align: "center" });

  // 4 KPI Cards
  cy = 304;
  const kGap = 8;
  const kW = (CW - 12 - kGap * 3) / 4;
  const kpis = [
    { label: "ACCURACY", val: d.accuracyText, sub: `${d.correct} Right | ${d.incorrect} Wrong`, fg: "#0F172A" },
    { label: "TIME SPENT", val: truncateToChars(d.timeTakenText, 14), sub: "CBT Active Duration", fg: "#0F172A" },
    { label: "ATTEMPTED", val: `${d.attempted} / ${d.totalQuestions}`, sub: `${d.attemptRate}% Attempt Rate`, fg: "#0F172A" },
    { label: "STATUS", val: d.statusTier, sub: `${"*".repeat(d.ratingStars)} (${d.scorePercent}%)`, fg: d.statusText === "QUALIFIED" ? "#059669" : "#BE123C" }
  ];
  kpis.forEach((k, idx) => {
    const kx = M + 6 + idx * (kW + kGap);
    setFill("#FFFFFF");
    setDraw("#CBD5E1");
    doc.roundedRect(kx, cy, kW, 60, 8, 8, "FD");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7);
    setTxt("#64748B");
    doc.text(k.label, kx + 10, cy + 15);
    doc.setFontSize(11.5);
    setTxt(k.fg);
    doc.text(truncateToChars(k.val, 15), kx + 10, cy + 35);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    setTxt("#64748B");
    doc.text(truncateToChars(k.sub, 23), kx + 10, cy + 51);
  });

  // Subject Table
  cy = 376;
  const rows = d.sections;
  const tblH = 38 + Math.max(1, rows.length) * 32;
  setFill("#FFFFFF");
  setDraw("#CBD5E1");
  doc.roundedRect(M + 6, cy, CW - 12, tblH, 9, 9, "FD");
  setFill("#EFF6FF");
  setDraw("#DBE7F6");
  doc.roundedRect(M + 6, cy, CW - 12, 26, 9, 9, "FD");

  const thY = cy + 16.5;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  setTxt("#475569");
  doc.text("Section", M + 18, thY);
  doc.text("Correct", M + 235, thY);
  doc.text("Incorrect", M + 290, thY);
  doc.text("Unattempted", M + 345, thY);
  doc.text("Score / Marks", M + 412, thY);
  doc.text("Accuracy", M + 492, thY);

  rows.forEach((sec, idx) => {
    const ry = cy + 44 + idx * 32;
    const meta = getSubjectVisualMeta(sec.label || sec.subject);
    if (idx > 0) {
      setDraw("#E2E8F0");
      doc.line(M + 12, ry - 15, W - M - 12, ry - 15);
    }
    setFill(meta.bg);
    doc.roundedRect(M + 16, ry - 8, 16, 16, 4, 4, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    setTxt("#0F172A");
    doc.text(truncateToChars(sec.label || sec.subject, 30), M + 38, ry + 3);
    doc.setFont("helvetica", "normal");
    doc.text(String(sec.correct ?? 0), M + 247, ry + 3);
    doc.text(String(sec.incorrect ?? 0), M + 306, ry + 3);
    doc.text(String(sec.unattempted ?? 0), M + 368, ry + 3);
    doc.setFont("helvetica", "bold");
    setTxt("#059669");
    doc.text(`${sec.score ?? 0} / ${sec.maxScore ?? 0}`, M + 418, ry + 3);

    const accVal = Math.max(0, Math.min(100, Number(sec.accuracy ?? 0)));
    setFill("#E2E8F0");
    doc.roundedRect(M + 482, ry - 7, 54, 14, 6, 6, "F");
    if (accVal > 0) {
      setFill(meta.bar);
      doc.roundedRect(M + 482, ry - 7, Math.max(6, (54 * accVal) / 100), 14, 6, 6, "F");
    }
    doc.setFontSize(7);
    setTxt(accVal < 35 ? "#0F172A" : "#FFFFFF");
    doc.text(`${sec.accuracy ?? 0}%`, M + 509, ry + 2.5, { align: "center" });
  });

  // Benchmark Card + Insight Strip
  cy = cy + tblH + 12;
  setFill("#FFFFFF");
  setDraw("#CBD5E1");
  doc.roundedRect(M + 6, cy, CW - 12, 108, 9, 9, "FD");
  const maxBench = Math.max(1, Number(d.benchmarks?.maxScore || 1));
  const bars = [
    { label: truncateToChars(d.candidateName, 20), val: Number(d.benchmarks?.studentScore ?? 0), color: "#10B981" },
    { label: "Topper (Highest)", val: Number(d.benchmarks?.topperScore ?? 0), color: "#0EA5E9" },
    { label: "Average Score", val: Number(d.benchmarks?.averageScore ?? 0), color: "#94A3B8" }
  ];
  bars.forEach((b, idx) => {
    const by = cy + 16 + idx * 21;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    setTxt("#334155");
    doc.text(b.label, M + 18, by + 9);
    setFill("#E2E8F0");
    doc.roundedRect(M + 135, by + 1, 340, 10, 4, 4, "F");
    const ratio = Math.max(0, Math.min(1, b.val / maxBench));
    if (ratio > 0) {
      setFill(b.color);
      doc.roundedRect(M + 135, by + 1, Math.max(5, 340 * ratio), 10, 4, 4, "F");
    }
    setTxt(idx === 0 ? "#059669" : "#0F172A");
    doc.text(String(b.val), M + 488, by + 9);
  });
  setFill("#FEFCE8");
  setDraw("#E2E8F0");
  doc.rect(M + 7, cy + 82, CW - 14, 25, "FD");
  doc.setFontSize(7.5);
  setTxt("#334155");
  doc.text(truncateToChars(d.insightText, 78), W / 2, cy + 98, { align: "center" });

  // Share Callout
  cy = cy + 118;
  setFill("#F8FAFC");
  setDraw("#93C5FD");
  doc.roundedRect(M + 6, cy, CW - 12, 26, 7, 7, "FD");
  doc.setFontSize(8.5);
  setTxt("#0F172A");
  doc.text("SHARE YOUR SCORECARD | CHALLENGE YOUR FRIENDS!", W / 2, cy + 16, { align: "center" });

  // Footer Telegram Banner & QR Code + Clickable Link Annotations
  const fy = H - 96;
  setFill("#FFFFFF");
  setDraw("#BFDBFE");
  doc.roundedRect(M + 6, fy, CW - 160, 56, 8, 8, "FD");
  setFill("#229ED9");
  doc.circle(M + 30, fy + 28, 13, "F");
  doc.setFontSize(7.5);
  setTxt("#FFFFFF");
  doc.text("TG", M + 30, fy + 31, { align: "center" });

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  setTxt("#334155");
  doc.text("Join Our Official Telegram Community for Mock Updates & PDF Notes:", M + 50, fy + 22);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  setTxt("#0284C7");
  doc.text(d.telegramShort, M + 50, fy + 37);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  setTxt("#64748B");
  doc.text(d.telegramUrl, M + 50, fy + 48);
  doc.link(M + 6, fy, CW - 160, 56, { url: TELEGRAM_URL });

  const qrBoxX = W - M - 142;
  setFill("#FFFFFF");
  setDraw("#CBD5E1");
  doc.roundedRect(qrBoxX, fy, 136, 56, 8, 8, "FD");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  setTxt("#475569");
  doc.text("Scan to Verify Rank", qrBoxX + 8, fy + 22);
  doc.text("& Join Telegram", qrBoxX + 8, fy + 34);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.5);
  setTxt("#0284C7");
  doc.text("Click or Scan QR", qrBoxX + 8, fy + 46);

  const qrMat = buildQrMatrixForUrl(TELEGRAM_URL);
  const qrSizePt = 44;
  const qrX0 = qrBoxX + 84;
  const qrY0 = fy + 6;
  const cellPt = qrSizePt / qrMat.length;
  setFill("#0F172A");
  for (let r = 0; r < qrMat.length; r += 1) {
    for (let c = 0; c < qrMat.length; c += 1) {
      if (qrMat[r][c]) {
        doc.rect(qrX0 + c * cellPt, qrY0 + r * cellPt, cellPt, cellPt, "F");
      }
    }
  }
  doc.link(qrBoxX, fy, 136, 56, { url: TELEGRAM_URL });

  return doc.output("blob");
}

export async function generatePerformanceReportPdfBlob(data) {
  const normalizedData = normalizePdfReportMarking(data);
  const [jsPDFCtor, iconDataUrl] = await Promise.all([
    loadJsPdfConstructor(),
    loadOfficialTestProIconDataUrl()
  ]);
  if (typeof jsPDFCtor === "function") {
    try {
      return renderWithJsPdf(jsPDFCtor, normalizedData, iconDataUrl);
    } catch (err) {
      console.warn("[TestPro PDF] jsPDF render fallback to built-in vector PDF:", err?.message || err);
    }
  }
  return buildVectorScorecardPdfBlob(normalizedData);
}

export async function downloadPerformanceReportPdf(data) {
  const pdfBlob = await generatePerformanceReportPdfBlob(data);
  const url = URL.createObjectURL(pdfBlob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${data.filenameBase || "TestPro_Official_Scorecard"}.pdf`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  return true;
}
