/**
 * TestPro PDF Report Card Generator (js/pdf-report.js)
 * ---------------------------------------------------------------------------
 * Renders a crisp high-DPI A4 Performance Report Card with the TestPro icon,
 * branding, candidate stats, attempt breakdown, and section-wise bars, then
 * packages it into a valid binary PDF 1.4 file download without external libs.
 */

function roundRectPath(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function fillRoundedRect(ctx, x, y, w, h, r, fill, stroke = null, lineWidth = 1) {
  roundRectPath(ctx, x, y, w, h, r);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }
}

function drawTestProBrandIcon(ctx, x, y, size) {
  ctx.save();
  // Blue square badge
  fillRoundedRect(ctx, x, y, size, size, size * 0.24, "#2563EB");

  // White 'T' letterform
  ctx.fillStyle = "#FFFFFF";
  const barTop = y + size * 0.26;
  const barLeft = x + size * 0.23;
  const barW = size * 0.54;
  const barH = size * 0.13;
  const stemW = size * 0.14;
  const stemH = size * 0.48;
  ctx.fillRect(barLeft, barTop, barW, barH);
  ctx.fillRect(x + (size - stemW) / 2, barTop, stemW, stemH);

  // Green verified checkmark circle
  const cx = x + size * 0.75;
  const cy = y + size * 0.72;
  const cr = size * 0.18;
  ctx.beginPath();
  ctx.arc(cx, cy, cr, 0, Math.PI * 2);
  ctx.fillStyle = "#10B981";
  ctx.fill();
  ctx.lineWidth = Math.max(1.5, size * 0.035);
  ctx.strokeStyle = "#FFFFFF";
  ctx.stroke();

  // Checkmark stroke
  ctx.beginPath();
  ctx.moveTo(cx - cr * 0.45, cy + cr * 0.04);
  ctx.lineTo(cx - cr * 0.1, cy + cr * 0.4);
  ctx.lineTo(cx + cr * 0.48, cy - cr * 0.34);
  ctx.strokeStyle = "#FFFFFF";
  ctx.lineWidth = Math.max(1.8, size * 0.045);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.restore();
}

function fitText(ctx, text, maxWidth) {
  const str = String(text || "");
  if (ctx.measureText(str).width <= maxWidth) return str;
  let clipped = str;
  while (clipped.length > 3 && ctx.measureText(`${clipped}...`).width > maxWidth) {
    clipped = clipped.slice(0, -1);
  }
  return `${clipped}...`;
}

function buildPdfFromJpeg(jpegBytes, imgWidth, imgHeight) {
  const pageW = 595.28; // A4 width in pt
  const pageH = 841.89; // A4 height in pt
  const contentStream = `q\n${pageW.toFixed(2)} 0 0 ${pageH.toFixed(2)} 0 0 cm\n/Im1 Do\nQ\n`;
  const encoder = new TextEncoder();

  const chunks = [];
  let byteOffset = 0;
  const pushStr = (str) => {
    const bytes = encoder.encode(str);
    chunks.push(bytes);
    byteOffset += bytes.length;
  };
  const pushBytes = (bytes) => {
    chunks.push(bytes);
    byteOffset += bytes.length;
  };

  const offsets = [0]; // obj 0 free head
  pushStr("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n");

  // 1: Catalog
  offsets.push(byteOffset);
  pushStr("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

  // 2: Pages
  offsets.push(byteOffset);
  pushStr("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");

  // 3: Page
  offsets.push(byteOffset);
  pushStr(
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}] /Resources << /XObject << /Im1 5 0 R >> >> /Contents 4 0 R >>\nendobj\n`
  );

  // 4: Contents
  offsets.push(byteOffset);
  pushStr(`4 0 obj\n<< /Length ${contentStream.length} >>\nstream\n${contentStream}endstream\nendobj\n`);

  // 5: Image XObject
  offsets.push(byteOffset);
  pushStr(
    `5 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imgWidth} /Height ${imgHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`
  );
  pushBytes(jpegBytes);
  pushStr("\nendstream\nendobj\n");

  const xrefStart = byteOffset;
  pushStr(`xref\n0 ${offsets.length}\n`);
  pushStr("0000000000 65535 f \n");
  for (let i = 1; i < offsets.length; i += 1) {
    pushStr(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`);

  return new Blob(chunks, { type: "application/pdf" });
}

export function downloadPerformanceReportPdf(data) {
  const W = 1240;
  const H = 1754;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable");

  const fontSans = "Inter, 'Segoe UI', Roboto, Arial, sans-serif";

  // Crisp white A4 sheet
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, W, H);

  // Top Header Band
  fillRoundedRect(ctx, 56, 48, W - 112, 148, 22, "#EFF6FF", "#BFDBFE", 2);
  drawTestProBrandIcon(ctx, 88, 82, 80);

  ctx.fillStyle = "#0F172A";
  ctx.font = `800 42px ${fontSans}`;
  ctx.fillText("Test", 188, 122);
  const testW = ctx.measureText("Test").width;
  ctx.fillStyle = "#0EA5E9";
  ctx.fillText("Pro", 188 + testW, 122);

  ctx.fillStyle = "#475569";
  ctx.font = `600 20px ${fontSans}`;
  ctx.fillText("SSC & Railway CBT Hub", 188, 156);

  // Right Pill Badge
  fillRoundedRect(ctx, W - 418, 92, 330, 54, 27, "#4F46E5");
  ctx.fillStyle = "#FFFFFF";
  ctx.font = `700 18px ${fontSans}`;
  ctx.textAlign = "center";
  ctx.fillText("PERFORMANCE REPORT CARD", W - 253, 125);
  ctx.textAlign = "left";

  // Test & Candidate Meta Card
  let y = 224;
  fillRoundedRect(ctx, 56, y, W - 112, 198, 20, "#F8FAFC", "#E2E8F0", 2);

  ctx.fillStyle = "#4F46E5";
  ctx.font = `700 18px ${fontSans}`;
  ctx.fillText(String(data.examSubtitle || "MOCK TEST ANALYTICS").toUpperCase(), 88, y + 42);

  ctx.fillStyle = "#0F172A";
  ctx.font = `800 34px ${fontSans}`;
  ctx.fillText(fitText(ctx, data.testTitle || "Mock Test", W - 200), 88, y + 88);

  ctx.fillStyle = "#334155";
  ctx.font = `600 21px ${fontSans}`;
  ctx.fillText(`Candidate: ${fitText(ctx, data.candidateName || "Candidate", 460)}`, 88, y + 132);

  ctx.fillStyle = "#64748B";
  ctx.font = `600 18px ${fontSans}`;
  ctx.fillText(
    `Completed: ${data.completedText || "-"}   •   Time Taken: ${data.timeTakenText || "-"}   •   Attempt ID: #${data.attemptShortId || "TP"}`,
    88,
    y + 168
  );

  // 4 Primary KPI Cards
  y = 452;
  const kpiGap = 18;
  const kpiW = (W - 112 - kpiGap * 3) / 4;
  const kpis = [
    { label: "TOTAL SCORE", val: `${data.scoreText}`, sub: `${data.scorePercent}% of max marks`, bg: "#EFF6FF", bd: "#BFDBFE", fg: "#1D4ED8" },
    { label: "ACCURACY", val: `${data.accuracyText}`, sub: `${data.correct} right answers`, bg: "#ECFDF5", bd: "#A7F3D0", fg: "#047857" },
    { label: "LIVE RANK", val: `${data.rankText}`, sub: `${data.participantsText}`, bg: "#FFFBEB", bd: "#FDE68A", fg: "#B45309" },
    { label: "PERCENTILE", val: `${data.percentileText}`, sub: "Relative standing", bg: "#F5F3FF", bd: "#DDD6FE", fg: "#6D28D9" }
  ];

  kpis.forEach((k, idx) => {
    const kx = 56 + idx * (kpiW + kpiGap);
    fillRoundedRect(ctx, kx, y, kpiW, 146, 18, k.bg, k.bd, 2);
    ctx.fillStyle = "#475569";
    ctx.font = `700 16px ${fontSans}`;
    ctx.fillText(k.label, kx + 22, y + 38);

    ctx.fillStyle = k.fg;
    ctx.font = `800 36px ${fontSans}`;
    ctx.fillText(fitText(ctx, k.val, kpiW - 40), kx + 22, y + 88);

    ctx.fillStyle = "#64748B";
    ctx.font = `600 16px ${fontSans}`;
    ctx.fillText(fitText(ctx, k.sub, kpiW - 40), kx + 22, y + 122);
  });

  // Attempt Distribution & Breakdown Box
  y = 628;
  fillRoundedRect(ctx, 56, y, W - 112, 232, 20, "#FFFFFF", "#E2E8F0", 2);

  ctx.fillStyle = "#0F172A";
  ctx.font = `800 24px ${fontSans}`;
  ctx.fillText("Attempt Distribution", 88, y + 46);

  const totalQ = Math.max(1, Number(data.totalQuestions || 1));
  const barX = 88;
  const barY = y + 70;
  const barW = W - 176;
  const barH = 20;
  fillRoundedRect(ctx, barX, barY, barW, barH, 10, "#E2E8F0");

  const wCorrect = (Number(data.correct || 0) / totalQ) * barW;
  const wIncorrect = (Number(data.incorrect || 0) / totalQ) * barW;
  if (wCorrect > 0) {
    fillRoundedRect(ctx, barX, barY, Math.max(10, wCorrect), barH, 10, "#10B981");
  }
  if (wIncorrect > 0) {
    fillRoundedRect(ctx, barX + wCorrect, barY, Math.max(8, wIncorrect), barH, 6, "#F43F5E");
  }

  const statY = y + 114;
  const statW = (W - 176 - kpiGap * 3) / 4;
  const attemptStats = [
    { label: "Total Attempts", val: `${data.attempted} / ${data.totalQuestions}`, bg: "#F0F9FF", bd: "#BAE6FD", fg: "#0369A1" },
    { label: "Total Correct", val: String(data.correct), bg: "#ECFDF5", bd: "#A7F3D0", fg: "#047857" },
    { label: "Total Incorrect", val: String(data.incorrect), bg: "#FFF1F2", bd: "#FECDD3", fg: "#BE123C" },
    { label: "Not Attempted", val: String(data.unattempted), bg: "#F1F5F9", bd: "#CBD5E1", fg: "#334155" }
  ];
  attemptStats.forEach((s, idx) => {
    const sx = 88 + idx * (statW + kpiGap);
    fillRoundedRect(ctx, sx, statY, statW, 92, 14, s.bg, s.bd, 1.5);
    ctx.fillStyle = "#475569";
    ctx.font = `700 15px ${fontSans}`;
    ctx.fillText(s.label, sx + 18, statY + 32);
    ctx.fillStyle = s.fg;
    ctx.font = `800 30px ${fontSans}`;
    ctx.fillText(s.val, sx + 18, statY + 72);
  });

  // Section-wise Breakdown Card
  y = 890;
  const sections = Array.isArray(data.sections) ? data.sections.slice(0, 6) : [];
  const secCardH = Math.max(250, 126 + Math.max(1, sections.length) * 92);
  fillRoundedRect(ctx, 56, y, W - 112, secCardH, 20, "#FFFFFF", "#E2E8F0", 2);

  ctx.fillStyle = "#0F172A";
  ctx.font = `800 24px ${fontSans}`;
  ctx.fillText("Section-wise Performance Breakdown", 88, y + 48);

  // Table column captions
  ctx.fillStyle = "#64748B";
  ctx.font = `700 16px ${fontSans}`;
  ctx.fillText("SECTION / SUBJECT", 88, y + 88);
  ctx.fillText("PROGRESS BAR", 500, y + 88);
  ctx.fillText("ACCURACY", 850, y + 88);
  ctx.fillText("SCORE RATIO", 995, y + 88);
  ctx.fillText("TIME", 1130, y + 88);

  ctx.strokeStyle = "#E2E8F0";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(88, y + 102);
  ctx.lineTo(W - 88, y + 102);
  ctx.stroke();

  const toneColors = {
    blue: "#3B82F6",
    amber: "#F59E0B",
    teal: "#14B8A6",
    indigo: "#6366F1",
    violet: "#8B5CF6",
    emerald: "#10B981"
  };

  if (!sections.length) {
    ctx.fillStyle = "#64748B";
    ctx.font = `600 19px ${fontSans}`;
    ctx.fillText("Section-wise question data not available for this attempt.", 88, y + 165);
  } else {
    sections.forEach((sec, idx) => {
      const sy = y + 132 + idx * 88;
      ctx.fillStyle = "#0F172A";
      ctx.font = `700 20px ${fontSans}`;
      ctx.fillText(fitText(ctx, sec.label || "General", 380), 88, sy + 20);

      // Bar
      fillRoundedRect(ctx, 500, sy + 6, 310, 14, 7, "#E2E8F0");
      const accClamped = Math.max(0, Math.min(100, Number(sec.accuracy || 0)));
      if (accClamped > 0) {
        fillRoundedRect(ctx, 500, sy + 6, Math.max(12, (310 * accClamped) / 100), 14, 7, toneColors[sec.tone] || "#3B82F6");
      }

      ctx.fillStyle = "#0F172A";
      ctx.font = `700 19px ${fontSans}`;
      ctx.fillText(`${sec.accuracy}%`, 850, sy + 20);
      ctx.fillText(`${sec.correct} / ${sec.total}`, 995, sy + 20);

      ctx.fillStyle = "#475569";
      ctx.fillText(sec.timeText || "00:00", 1130, sy + 20);

      if (idx < sections.length - 1) {
        ctx.strokeStyle = "#F1F5F9";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(88, sy + 52);
        ctx.lineTo(W - 88, sy + 52);
        ctx.stroke();
      }
    });
  }

  // Footer
  ctx.strokeStyle = "#E2E8F0";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(56, H - 108);
  ctx.lineTo(W - 56, H - 108);
  ctx.stroke();

  drawTestProBrandIcon(ctx, 56, H - 84, 34);
  ctx.fillStyle = "#475569";
  ctx.font = `600 17px ${fontSans}`;
  ctx.fillText("Generated by TestPro • SSC & Railway CBT Hub", 104, H - 61);

  ctx.textAlign = "right";
  ctx.fillStyle = "#64748B";
  ctx.fillText(`Telegram: https://t.me/testproyourexampartner`, W - 56, H - 61);
  ctx.textAlign = "left";

  const dataUrl = canvas.toDataURL("image/jpeg", 0.94);
  const base64 = dataUrl.split(",")[1];
  const raw = window.atob(base64);
  const jpegBytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    jpegBytes[i] = raw.charCodeAt(i);
  }

  const pdfBlob = buildPdfFromJpeg(jpegBytes, W, H);
  const url = URL.createObjectURL(pdfBlob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${data.filenameBase || "TestPro_Report"}.pdf`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}
