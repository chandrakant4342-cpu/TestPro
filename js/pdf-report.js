/**
 * TestPro Official Scorecard PDF Generator (js/pdf-report.js)
 * ---------------------------------------------------------------------------
 * Generates a crisp multi-element A4 Official Scorecard PDF with vector shapes,
 * TestPro blue-and-green checkmark icon, AIR & Percentile badges, KPI summary,
 * SSC/Railway subject-wise breakdown table, Student vs Topper vs Average bars,
 * and clickable URI link annotations pointing to https://t.me/testproyourexampartner.
 *
 * Uses client-side jsPDF via CDN ESM when online, and falls back seamlessly to
 * an in-house vector PDF 1.4 writer with genuine /Subtype /Link annotations.
 */

const TELEGRAM_URL = "https://t.me/testproyourexampartner";
const TELEGRAM_SHORT = "t.me/testproyourexampartner";
const JSPDF_ESM_URL = "https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.es.min.js";

let _jsPdfPromise = null;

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

function normalizeReportPayload(rawData = {}) {
  const totalScore = Number(rawData.totalScore ?? rawData.score ?? 0) || 0;
  const maxScore = Math.max(1, Number(rawData.maxScore ?? 100) || 100);
  const rankNum = rawData.rankNum ?? String(rawData.rankText || "1").replace(/[^\d]/g, "") ?? "1";
  const totalParticipants = Number(rawData.totalParticipants ?? 1) || 1;
  const percentile = rawData.percentile !== undefined && rawData.percentile !== null
    ? rawData.percentile
    : String(rawData.percentileText || "100").replace("%", "");
  const scoreText = rawData.scoreText || `${totalScore} / ${maxScore}`;
  const accuracyText = rawData.accuracyText || `${rawData.accuracy ?? 0}%`;
  const timeTakenText = rawData.timeTakenText || rawData.timeText || "00:00";
  const attempted = Number(rawData.attempted ?? 0);
  const totalQuestions = Math.max(1, Number(rawData.totalQuestions ?? 1));
  const correct = Number(rawData.correct ?? 0);
  const incorrect = Number(rawData.incorrect ?? 0);
  const unattempted = Number(rawData.unattempted ?? Math.max(0, totalQuestions - attempted));
  const statusText = rawData.status || (totalScore >= (Number(rawData.cutOffScore) || 0) ? "QUALIFIED" : "BELOW CUT-OFF");
  const cutOffScore = rawData.cutOffScore !== undefined ? rawData.cutOffScore : Number((maxScore * 0.4).toFixed(2));
  const benchmarks = rawData.benchmarks || {
    studentScore: totalScore,
    topperScore: totalScore,
    averageScore: totalScore,
    maxScore
  };

  return {
    filenameBase: rawData.filenameBase || "TestPro_Official_Scorecard",
    candidateName: pdfSafeText(rawData.candidateName || "Candidate"),
    examSubtitle: pdfSafeText(rawData.examSubtitle || rawData.examLabel || "SSC & Railway CBT Official Scorecard"),
    testTitle: pdfSafeText(rawData.testTitle || "Mock Test"),
    attemptShortId: pdfSafeText(rawData.attemptShortId || rawData.attemptId || "TP01"),
    completedText: pdfSafeText(rawData.completedText || "Recent"),
    timeTakenText: pdfSafeText(timeTakenText),
    scoreText: pdfSafeText(scoreText),
    scorePercent: Number(rawData.scorePercent ?? Math.round((totalScore / maxScore) * 100)) || 0,
    accuracyText: pdfSafeText(accuracyText),
    rankBadge: `AIR #${rankNum} / ${totalParticipants}`,
    percentileBadge: `${percentile}%ile`,
    attemptedText: `${attempted} / ${totalQuestions}`,
    correct,
    incorrect,
    unattempted,
    statusText: pdfSafeText(statusText),
    cutOffText: `${cutOffScore} marks`,
    sections: Array.isArray(rawData.sections) ? rawData.sections.slice(0, 6) : [],
    benchmarks,
    telegramUrl: TELEGRAM_URL,
    telegramShort: TELEGRAM_SHORT
  };
}

/**
 * Pure PDF 1.4 Vector Content Stream Builder (zero external dependency fallback)
 * Renders crisp multi-element A4 graphics + Helvetica text + real URI /Subtype /Link annotations.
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
  const rect = (x, topY, w, h, fillHex, strokeHex = null, lw = 0.8) => {
    const bottomY = H - (topY + h);
    if (fillHex) fillRgb(fillHex);
    if (strokeHex) {
      strokeRgb(strokeHex);
      ops.push(`${lw} w`);
    }
    ops.push(`${x.toFixed(2)} ${bottomY.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re ${fillHex && strokeHex ? "B" : fillHex ? "f" : "S"}`);
  };
  const textAt = (txt, x, topY, size = 10, bold = false, hex = "#0F172A") => {
    fillRgb(hex);
    ops.push("BT");
    ops.push(`/${bold ? "F2" : "F1"} ${size} Tf`);
    ops.push(`1 0 0 1 ${x.toFixed(2)} ${yPdf(topY).toFixed(2)} Tm`);
    ops.push(`(${pdfEscapeLiteral(txt)}) Tj`);
    ops.push("ET");
  };

  // Page soft ice-blue outer background
  rect(0, 0, W, H, "#F4F8FF");
  // Main crisp white sheet frame
  rect(M - 4, 18, CW + 8, H - 36, "#FFFFFF", "#DCE6F5", 1);

  // Header band
  rect(M + 6, 28, CW - 12, 68, "#EFF6FF", "#BFDBFE", 0.9);
  // TestPro blue icon + white T + green checkmark badge
  rect(M + 18, 42, 40, 40, "#2563EB");
  rect(M + 26, 51, 24, 5, "#FFFFFF");
  rect(M + 35.5, 51, 5, 21, "#FFFFFF");
  rect(M + 46, 68, 13, 13, "#10B981", "#FFFFFF", 1);
  textAt("v", M + 50, 77.5, 8.5, true, "#FFFFFF");

  textAt("Test", M + 68, 59, 20, true, "#0F172A");
  textAt("Pro", M + 109, 59, 20, true, "#0EA5E9");
  textAt("SSC & Railway Official CBT Scorecard", M + 68, 76, 9, false, "#475569");

  // AIR & Percentile top-right badges
  rect(W - M - 188, 39, 98, 22, "#FEF3C7", "#FCD34D", 0.8);
  textAt(truncateToChars(d.rankBadge, 16), W - M - 180, 53.5, 8.5, true, "#92400E");
  rect(W - M - 84, 39, 68, 22, "#EDE9FE", "#C4B5FD", 0.8);
  textAt(truncateToChars(d.percentileBadge, 11), W - M - 76, 53.5, 8.5, true, "#5B21B6");
  textAt(`Attempt #${truncateToChars(d.attemptShortId, 10)}`, W - M - 188, 77, 8, false, "#64748B");

  // Candidate & Test Info Card
  let cy = 108;
  rect(M + 6, cy, CW - 12, 62, "#F8FAFC", "#E2E8F0", 0.8);
  textAt(d.examSubtitle.toUpperCase(), M + 18, cy + 16, 8, true, "#2563EB");
  textAt(truncateToChars(d.testTitle, 64), M + 18, cy + 34, 14, true, "#0F172A");
  textAt(`Candidate: ${truncateToChars(d.candidateName, 36)}   |   Completed: ${truncateToChars(d.completedText, 24)}`, M + 18, cy + 51, 8.5, false, "#475569");

  // 5 KPI Summary Cards Row
  cy = 182;
  const kpiGap = 7;
  const kpiW = (CW - 12 - kpiGap * 4) / 5;
  const kpis = [
    { label: "TOTAL SCORE", val: d.scoreText, bg: "#EFF6FF", bd: "#BFDBFE", fg: "#1D4ED8" },
    { label: "ACCURACY", val: d.accuracyText, bg: "#ECFDF5", bd: "#A7F3D0", fg: "#047857" },
    { label: "TIME SPENT", val: d.timeTakenText, bg: "#F0F9FF", bd: "#BAE6FD", fg: "#0369A1" },
    { label: "ATTEMPTED", val: d.attemptedText, bg: "#F8FAFC", bd: "#CBD5E1", fg: "#0F172A" },
    {
      label: "STATUS",
      val: d.statusText,
      bg: d.statusText === "QUALIFIED" ? "#ECFDF5" : "#FFF1F2",
      bd: d.statusText === "QUALIFIED" ? "#A7F3D0" : "#FECDD3",
      fg: d.statusText === "QUALIFIED" ? "#047857" : "#BE123C"
    }
  ];
  kpis.forEach((k, idx) => {
    const kx = M + 6 + idx * (kpiW + kpiGap);
    rect(kx, cy, kpiW, 54, k.bg, k.bd, 0.8);
    textAt(k.label, kx + 8, cy + 16, 7, true, "#64748B");
    textAt(truncateToChars(k.val, 14), kx + 8, cy + 37, 11, true, k.fg);
  });

  // Cut-off & Attempt Counts Strip
  cy = 246;
  rect(M + 6, cy, CW - 12, 26, "#F8FAFC", "#E2E8F0", 0.7);
  textAt(
    `Correct: ${d.correct}   |   Incorrect: ${d.incorrect}   |   Unattempted: ${d.unattempted}   |   Target Cut-off: ${d.cutOffText}`,
    M + 18,
    cy + 16,
    8.5,
    true,
    "#334155"
  );

  // Subject-wise Breakdown Table
  cy = 284;
  const rows = d.sections;
  const tableH = 54 + Math.max(1, rows.length) * 28;
  rect(M + 6, cy, CW - 12, tableH, "#FFFFFF", "#CBD5E1", 0.8);
  rect(M + 6, cy, CW - 12, 26, "#F1F5F9", "#CBD5E1", 0.8);
  textAt("Section-wise / Subject Performance Breakdown", M + 18, cy + 16.5, 10, true, "#0F172A");

  const colsY = cy + 42;
  textAt("SUBJECT", M + 18, colsY, 7.5, true, "#64748B");
  textAt("TOTAL", M + 235, colsY, 7.5, true, "#64748B");
  textAt("CORRECT", M + 280, colsY, 7.5, true, "#64748B");
  textAt("WRONG", M + 332, colsY, 7.5, true, "#64748B");
  textAt("SKIPPED", M + 380, colsY, 7.5, true, "#64748B");
  textAt("ACCURACY", M + 432, colsY, 7.5, true, "#64748B");
  textAt("SCORE", M + 490, colsY, 7.5, true, "#64748B");

  if (!rows.length) {
    textAt("No subject breakdown rows recorded.", M + 18, colsY + 24, 9, false, "#64748B");
  } else {
    rows.forEach((sec, idx) => {
      const ry = colsY + 22 + idx * 28;
      if (idx % 2 === 1) {
        rect(M + 8, ry - 12, CW - 16, 24, "#F8FAFC");
      }
      textAt(truncateToChars(sec.label || sec.subject || "Subject", 36), M + 18, ry + 3, 8.5, true, "#0F172A");
      textAt(String(sec.total ?? 0), M + 242, ry + 3, 8.5, false, "#334155");
      textAt(String(sec.correct ?? 0), M + 292, ry + 3, 8.5, true, "#047857");
      textAt(String(sec.incorrect ?? 0), M + 340, ry + 3, 8.5, true, "#BE123C");
      textAt(String(sec.unattempted ?? Math.max(0, (sec.total || 0) - (sec.attempted || 0))), M + 390, ry + 3, 8.5, false, "#64748B");
      textAt(`${sec.accuracy ?? 0}%`, M + 440, ry + 3, 8.5, true, "#1D4ED8");
      textAt(String(sec.score !== undefined ? sec.score : sec.correct ?? 0), M + 494, ry + 3, 8.5, true, "#0F172A");
    });
  }

  // Student vs Topper vs Average Benchmark Bars
  cy = cy + tableH + 14;
  rect(M + 6, cy, CW - 12, 114, "#FFFFFF", "#CBD5E1", 0.8);
  textAt("Benchmark Comparison (Student vs. Topper vs. Average)", M + 18, cy + 20, 10, true, "#0F172A");
  const maxBench = Math.max(1, Number(d.benchmarks?.maxScore || 100));
  const bars = [
    { label: "Your Score", val: Number(d.benchmarks?.studentScore ?? 0), color: "#2563EB" },
    { label: "Topper Score", val: Number(d.benchmarks?.topperScore ?? 0), color: "#10B981" },
    { label: "Cohort Average", val: Number(d.benchmarks?.averageScore ?? 0), color: "#F59E0B" }
  ];
  bars.forEach((b, idx) => {
    const by = cy + 38 + idx * 24;
    textAt(b.label, M + 18, by + 10, 8.5, true, "#334155");
    rect(M + 115, by + 1, 330, 10, "#E2E8F0");
    const ratio = Math.max(0, Math.min(1, b.val / maxBench));
    if (ratio > 0) {
      rect(M + 115, by + 1, Math.max(4, 330 * ratio), 10, b.color);
    }
    textAt(`${b.val} / ${maxBench}`, M + 456, by + 10, 8.5, true, "#0F172A");
  });

  // Footer Community & Verification Bar + Clickable URI Link Annotations
  const fy = H - 86;
  rect(M + 6, fy, CW - 12, 54, "#EFF6FF", "#93C5FD", 0.9);
  textAt("Official TestPro Community & Verification", M + 18, fy + 20, 9.5, true, "#0F172A");
  textAt(`Join Telegram: ${d.telegramUrl}`, M + 18, fy + 38, 9, true, "#1D4ED8");
  rect(W - M - 166, fy + 11, 148, 32, "#FFFFFF", "#93C5FD", 0.8);
  textAt("VERIFIED SCORECARD", W - M - 156, fy + 25, 7.5, true, "#047857");
  textAt(d.telegramShort, W - M - 156, fy + 37, 7.5, true, "#1D4ED8");

  // Clickable PDF link rectangles in PDF coordinates (origin bottom-left)
  const annot1Rect = [M + 16, H - (fy + 44), M + 295, H - (fy + 25)];
  const annot2Rect = [W - M - 166, H - (fy + 43), W - M - 18, H - (fy + 11)];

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

  // 1: Catalog
  offsets.push(offset);
  writeStr("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

  // 2: Pages
  offsets.push(offset);
  writeStr("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");

  // 3: Page with Helvetica fonts + /Annots link annotations
  offsets.push(offset);
  writeStr(
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W.toFixed(2)} ${H.toFixed(2)}] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Annots [7 0 R 8 0 R] /Contents 4 0 R >>\nendobj\n`
  );

  // 4: Contents vector stream
  const streamLen = enc.encode(streamContent).length;
  offsets.push(offset);
  writeStr(`4 0 obj\n<< /Length ${streamLen} >>\nstream\n${streamContent}endstream\nendobj\n`);

  // 5: Helvetica Regular
  offsets.push(offset);
  writeStr("5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n");

  // 6: Helvetica Bold
  offsets.push(offset);
  writeStr("6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n");

  // 7: Telegram Footer Link Annotation
  offsets.push(offset);
  writeStr(
    `7 0 obj\n<< /Type /Annot /Subtype /Link /Rect [${annot1Rect.map((n) => n.toFixed(2)).join(" ")}] /Border [0 0 0] /A << /S /URI /URI (${TELEGRAM_URL}) >> >>\nendobj\n`
  );

  // 8: Verification Seal Link Annotation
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

function renderWithJsPdf(jsPDFCtor, rawData) {
  const d = normalizeReportPayload(rawData);
  const doc = new jsPDFCtor({ orientation: "portrait", unit: "pt", format: "a4" });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 28;
  const CW = W - M * 2;

  const setFill = (hex) => doc.setFillColor(...hexToRgb255(hex));
  const setDraw = (hex) => doc.setDrawColor(...hexToRgb255(hex));
  const setTxt = (hex) => doc.setTextColor(...hexToRgb255(hex));

  // Soft ice-blue backdrop & crisp white card sheet
  setFill("#F4F8FF");
  doc.rect(0, 0, W, H, "F");
  setFill("#FFFFFF");
  setDraw("#DCE6F5");
  doc.setLineWidth(1);
  doc.roundedRect(M - 4, 18, CW + 8, H - 36, 10, 10, "FD");

  // Header band
  setFill("#EFF6FF");
  setDraw("#BFDBFE");
  doc.roundedRect(M + 6, 28, CW - 12, 68, 8, 8, "FD");

  // TestPro blue icon + white T + green checkmark
  setFill("#2563EB");
  doc.roundedRect(M + 18, 42, 40, 40, 9, 9, "F");
  setFill("#FFFFFF");
  doc.rect(M + 26, 51, 24, 5, "F");
  doc.rect(M + 35.5, 51, 5, 21, "F");
  setFill("#10B981");
  setDraw("#FFFFFF");
  doc.setLineWidth(1.2);
  doc.circle(M + 52, 74, 7.5, "FD");
  setDraw("#FFFFFF");
  doc.setLineWidth(1.5);
  doc.line(M + 48.5, 74, M + 51.2, 76.8);
  doc.line(M + 51.2, 76.8, M + 55.8, 71.2);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(20);
  setTxt("#0F172A");
  doc.text("Test", M + 68, 59);
  const tw = doc.getTextWidth("Test");
  setTxt("#0EA5E9");
  doc.text("Pro", M + 68 + tw, 59);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  setTxt("#475569");
  doc.text("SSC & Railway Official CBT Scorecard", M + 68, 76);

  // AIR & Percentile Badges
  setFill("#FEF3C7");
  setDraw("#FCD34D");
  doc.roundedRect(W - M - 188, 39, 98, 22, 6, 6, "FD");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  setTxt("#92400E");
  doc.text(truncateToChars(d.rankBadge, 16), W - M - 180, 53.5);

  setFill("#EDE9FE");
  setDraw("#C4B5FD");
  doc.roundedRect(W - M - 84, 39, 68, 22, 6, 6, "FD");
  setTxt("#5B21B6");
  doc.text(truncateToChars(d.percentileBadge, 11), W - M - 76, 53.5);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  setTxt("#64748B");
  doc.text(`Attempt #${truncateToChars(d.attemptShortId, 10)}`, W - M - 188, 77);

  // Student & Test Metadata
  let cy = 108;
  setFill("#F8FAFC");
  setDraw("#E2E8F0");
  doc.roundedRect(M + 6, cy, CW - 12, 62, 8, 8, "FD");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  setTxt("#2563EB");
  doc.text(d.examSubtitle.toUpperCase(), M + 18, cy + 16);
  doc.setFontSize(14);
  setTxt("#0F172A");
  doc.text(truncateToChars(d.testTitle, 64), M + 18, cy + 34);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  setTxt("#475569");
  doc.text(`Candidate: ${truncateToChars(d.candidateName, 36)}   |   Completed: ${truncateToChars(d.completedText, 24)}`, M + 18, cy + 51);

  // KPI Cards Row
  cy = 182;
  const kpiGap = 7;
  const kpiW = (CW - 12 - kpiGap * 4) / 5;
  const kpis = [
    { label: "TOTAL SCORE", val: d.scoreText, bg: "#EFF6FF", bd: "#BFDBFE", fg: "#1D4ED8" },
    { label: "ACCURACY", val: d.accuracyText, bg: "#ECFDF5", bd: "#A7F3D0", fg: "#047857" },
    { label: "TIME SPENT", val: d.timeTakenText, bg: "#F0F9FF", bd: "#BAE6FD", fg: "#0369A1" },
    { label: "ATTEMPTED", val: d.attemptedText, bg: "#F8FAFC", bd: "#CBD5E1", fg: "#0F172A" },
    {
      label: "STATUS",
      val: d.statusText,
      bg: d.statusText === "QUALIFIED" ? "#ECFDF5" : "#FFF1F2",
      bd: d.statusText === "QUALIFIED" ? "#A7F3D0" : "#FECDD3",
      fg: d.statusText === "QUALIFIED" ? "#047857" : "#BE123C"
    }
  ];
  kpis.forEach((k, idx) => {
    const kx = M + 6 + idx * (kpiW + kpiGap);
    setFill(k.bg);
    setDraw(k.bd);
    doc.roundedRect(kx, cy, kpiW, 54, 6, 6, "FD");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7);
    setTxt("#64748B");
    doc.text(k.label, kx + 8, cy + 16);
    doc.setFontSize(11);
    setTxt(k.fg);
    doc.text(truncateToChars(k.val, 14), kx + 8, cy + 37);
  });

  // Cut-off & Summary Row
  cy = 246;
  setFill("#F8FAFC");
  setDraw("#E2E8F0");
  doc.roundedRect(M + 6, cy, CW - 12, 26, 6, 6, "FD");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  setTxt("#334155");
  doc.text(
    `Correct: ${d.correct}   |   Incorrect: ${d.incorrect}   |   Unattempted: ${d.unattempted}   |   Target Cut-off: ${d.cutOffText}`,
    M + 18,
    cy + 16
  );

  // Subject Breakdown Table
  cy = 284;
  const rows = d.sections;
  const tableH = 54 + Math.max(1, rows.length) * 28;
  setFill("#FFFFFF");
  setDraw("#CBD5E1");
  doc.roundedRect(M + 6, cy, CW - 12, tableH, 8, 8, "FD");
  setFill("#F1F5F9");
  doc.roundedRect(M + 6, cy, CW - 12, 26, 8, 8, "FD");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  setTxt("#0F172A");
  doc.text("Section-wise / Subject Performance Breakdown", M + 18, cy + 16.5);

  const colsY = cy + 42;
  doc.setFontSize(7.5);
  setTxt("#64748B");
  doc.text("SUBJECT", M + 18, colsY);
  doc.text("TOTAL", M + 235, colsY);
  doc.text("CORRECT", M + 280, colsY);
  doc.text("WRONG", M + 332, colsY);
  doc.text("SKIPPED", M + 380, colsY);
  doc.text("ACCURACY", M + 432, colsY);
  doc.text("SCORE", M + 490, colsY);

  if (!rows.length) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    setTxt("#64748B");
    doc.text("No subject breakdown rows recorded.", M + 18, colsY + 24);
  } else {
    rows.forEach((sec, idx) => {
      const ry = colsY + 22 + idx * 28;
      if (idx % 2 === 1) {
        setFill("#F8FAFC");
        doc.rect(M + 8, ry - 12, CW - 16, 24, "F");
      }
      doc.setFont("helvetica", "bold");
      doc.setFontSize(8.5);
      setTxt("#0F172A");
      doc.text(truncateToChars(sec.label || sec.subject || "Subject", 36), M + 18, ry + 3);
      doc.setFont("helvetica", "normal");
      setTxt("#334155");
      doc.text(String(sec.total ?? 0), M + 242, ry + 3);
      doc.setFont("helvetica", "bold");
      setTxt("#047857");
      doc.text(String(sec.correct ?? 0), M + 292, ry + 3);
      setTxt("#BE123C");
      doc.text(String(sec.incorrect ?? 0), M + 340, ry + 3);
      doc.setFont("helvetica", "normal");
      setTxt("#64748B");
      doc.text(String(sec.unattempted ?? Math.max(0, (sec.total || 0) - (sec.attempted || 0))), M + 390, ry + 3);
      doc.setFont("helvetica", "bold");
      setTxt("#1D4ED8");
      doc.text(`${sec.accuracy ?? 0}%`, M + 440, ry + 3);
      setTxt("#0F172A");
      doc.text(String(sec.score !== undefined ? sec.score : sec.correct ?? 0), M + 494, ry + 3);
    });
  }

  // Benchmark Bars
  cy = cy + tableH + 14;
  setFill("#FFFFFF");
  setDraw("#CBD5E1");
  doc.roundedRect(M + 6, cy, CW - 12, 114, 8, 8, "FD");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  setTxt("#0F172A");
  doc.text("Benchmark Comparison (Student vs. Topper vs. Average)", M + 18, cy + 20);
  const maxBench = Math.max(1, Number(d.benchmarks?.maxScore || 100));
  const bars = [
    { label: "Your Score", val: Number(d.benchmarks?.studentScore ?? 0), color: "#2563EB" },
    { label: "Topper Score", val: Number(d.benchmarks?.topperScore ?? 0), color: "#10B981" },
    { label: "Cohort Average", val: Number(d.benchmarks?.averageScore ?? 0), color: "#F59E0B" }
  ];
  bars.forEach((b, idx) => {
    const by = cy + 38 + idx * 24;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    setTxt("#334155");
    doc.text(b.label, M + 18, by + 10);
    setFill("#E2E8F0");
    doc.roundedRect(M + 115, by + 1, 330, 10, 4, 4, "F");
    const ratio = Math.max(0, Math.min(1, b.val / maxBench));
    if (ratio > 0) {
      setFill(b.color);
      doc.roundedRect(M + 115, by + 1, Math.max(4, 330 * ratio), 10, 4, 4, "F");
    }
    setTxt("#0F172A");
    doc.text(`${b.val} / ${maxBench}`, M + 456, by + 10);
  });

  // Footer with Clickable Link Annotations
  const fy = H - 86;
  setFill("#EFF6FF");
  setDraw("#93C5FD");
  doc.roundedRect(M + 6, fy, CW - 12, 54, 8, 8, "FD");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  setTxt("#0F172A");
  doc.text("Official TestPro Community & Verification", M + 18, fy + 20);
  doc.setFontSize(9);
  setTxt("#1D4ED8");
  doc.text(`Join Telegram: ${d.telegramUrl}`, M + 18, fy + 38);
  doc.link(M + 16, fy + 25, 275, 19, { url: TELEGRAM_URL });

  setFill("#FFFFFF");
  setDraw("#93C5FD");
  doc.roundedRect(W - M - 166, fy + 11, 148, 32, 6, 6, "FD");
  doc.setFontSize(7.5);
  setTxt("#047857");
  doc.text("VERIFIED SCORECARD", W - M - 156, fy + 25);
  setTxt("#1D4ED8");
  doc.text(d.telegramShort, W - M - 156, fy + 37);
  doc.link(W - M - 166, fy + 11, 148, 32, { url: TELEGRAM_URL });

  return doc.output("blob");
}

export async function generatePerformanceReportPdfBlob(data) {
  const jsPDFCtor = await loadJsPdfConstructor();
  if (typeof jsPDFCtor === "function") {
    try {
      return renderWithJsPdf(jsPDFCtor, data);
    } catch (err) {
      console.warn("[TestPro PDF] jsPDF render fallback to built-in vector PDF:", err?.message || err);
    }
  }
  return buildVectorScorecardPdfBlob(data);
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
