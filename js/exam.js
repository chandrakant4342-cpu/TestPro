/**
 * TestPro Exam Simulation & Analytics Engine (js/exam.js)
 * ---------------------------------------------------------------------------
 * Handles Module B (Instructions), Module C (Exam Simulation), and
 * Module D (Post-Test Analytics & Solution Review).
 */

import { CONFIG } from "./config.js";
import { authService, normalizeTestKey, sanitizePublicName } from "./auth.js";
import { isAppOnline, requireOnlineForTest } from "./online-only.js";
import {
  getCachedTranslation,
  isAutoTranslatableLang,
  translateQuestionRuntime
} from "./translator.js";

const OPTION_LETTERS = ["A", "B", "C", "D"];
const RING_CIRCUMFERENCE = 2 * Math.PI * 50; // r=50 -> 314.159
const DRAFT_STORAGE_PREFIX = "testpro_exam_draft_v1::";
const ACTIVE_DRAFT_PTR_PREFIX = "testpro_active_exam_v1::";
const TEST_SNAPSHOT_PREFIX = "testpro_active_test_snap_v1::";
const PALETTE_HIDDEN_KEY = "testpro_cbt_palette_hidden_v1";

export function calculateAttemptMetrics(attempt, test) {
  const safeQuestions = Array.isArray(test?.questions) ? test.questions : [];
  const rules = test ? getTestRules(test) : CONFIG.markingDefaults;
  const positiveMarks = Number(rules.positiveMarks ?? CONFIG.markingDefaults.positiveMarks ?? 2);
  const negativeMarks = Number(rules.negativeMarks ?? CONFIG.markingDefaults.negativeMarks ?? 0.5);
  const totalQuestions = safeQuestions.length || Math.max(0, Number(attempt?.totalQuestions) || 0);

  let correct = 0;
  let incorrect = 0;

  if (Array.isArray(attempt?.responses) && safeQuestions.length > 0) {
    const respByQId = new Map(attempt.responses.map((r) => [String(r.questionId), r]));
    safeQuestions.forEach((q, idx) => {
      const resp = respByQId.get(String(q.id)) || attempt.responses[idx];
      const sel = resp?.selectedIndex;
      if (sel === null || sel === undefined) return;
      if (Number(sel) === Number(q.correctIndex)) {
        correct += 1;
      } else {
        incorrect += 1;
      }
    });
  } else {
    correct = Math.max(0, Number(attempt?.correct) || 0);
    incorrect = Math.max(0, Number(attempt?.incorrect) || 0);
  }

  const totalAttempts = correct + incorrect;
  const notAttempted = Math.max(0, totalQuestions - totalAttempts);
  const maxScore = Number((totalQuestions * positiveMarks).toFixed(2));
  const rawScore = correct * positiveMarks - incorrect * negativeMarks;
  const score = Number(rawScore.toFixed(2));
  const accuracy = totalAttempts > 0 ? Number(((correct / totalAttempts) * 100).toFixed(1)) : 0;
  const scorePercent = maxScore > 0 ? Math.max(0, Math.min(100, Math.round((score / maxScore) * 100))) : 0;

  return {
    totalQuestions,
    correct,
    incorrect,
    totalAttempts,
    notAttempted,
    score,
    maxScore,
    accuracy,
    scorePercent
  };
}

export function computeLeaderboard(attempt, test, remoteSummary = null, { includeCurrentUser = true } = {}) {
  const authState = authService.getAuthState();
  const currentUid = authState.user?.uid || "current-user";
  const profileName = authService._profileFullName ? sanitizePublicName(authService._profileFullName) : "";
  const userName = profileName || sanitizePublicName(authState.user?.displayName || "Candidate");
  const testId = test?.id || attempt?.testId || "";
  const metrics = attempt ? calculateAttemptMetrics(attempt, test) : null;
  const userAttemptsForTest = testId
    ? authService.getAttempts().filter((a) => a.testId === testId).length || 1
    : 1;

  if (remoteSummary && Array.isArray(remoteSummary.topEntries)) {
    const topEntries = remoteSummary.topEntries.slice(0, 50).map((entry, idx) => ({
      uid: entry.uid,
      name: entry.isUser ? userName : sanitizePublicName(entry.name),
      score: Number(entry.score ?? 0),
      accuracy: Number(entry.accuracy ?? 0),
      timeTakenSeconds: Number(entry.timeTakenSeconds ?? 0),
      attempts: Number(entry.attempts ?? 1),
      rank: Number(entry.rank ?? idx + 1),
      isUser: Boolean(entry.isUser || entry.uid === currentUid)
    }));

    const userInTop = topEntries.find((e) => e.isUser) || null;
    const isBelowTop50 = Boolean(remoteSummary.isBelowTop50 && remoteSummary.currentUserEntry);
    const userRow = isBelowTop50
      ? {
        ...remoteSummary.currentUserEntry,
        name: userName,
        isUser: true
      }
      : userInTop || remoteSummary.currentUserEntry || null;

    if (!topEntries.length && includeCurrentUser && metrics) {
      const selfRow = {
        uid: currentUid,
        name: userName,
        score: metrics.score,
        accuracy: metrics.accuracy,
        timeTakenSeconds: attempt?.timeTakenSeconds ?? 0,
        attempts: userAttemptsForTest,
        rank: 1,
        isUser: true
      };
      return {
        rank: 1,
        totalParticipants: 1,
        percentile: 100,
        userRow: selfRow,
        isBelowTop50: false,
        displayRows: [selfRow]
      };
    }

    return {
      rank: remoteSummary.rank ?? userRow?.rank ?? null,
      totalParticipants: Number(remoteSummary.totalParticipants ?? topEntries.length),
      percentile: remoteSummary.percentile ?? (userRow ? 100 : null),
      userRow,
      isBelowTop50,
      displayRows: topEntries
    };
  }

  if (!includeCurrentUser || !metrics) {
    return {
      rank: null,
      totalParticipants: 0,
      percentile: null,
      userRow: null,
      isBelowTop50: false,
      displayRows: []
    };
  }

  const selfRow = {
    uid: currentUid,
    name: userName,
    score: metrics.score,
    accuracy: metrics.accuracy,
    timeTakenSeconds: attempt?.timeTakenSeconds ?? 0,
    attempts: userAttemptsForTest,
    rank: 1,
    isUser: true
  };

  return {
    rank: 1,
    totalParticipants: 1,
    percentile: 100,
    userRow: selfRow,
    isBelowTop50: false,
    displayRows: [selfRow]
  };
}

function createLeaderboardRowEl(entry, maxScore) {
  const row = document.createElement("div");
  row.className = `lb-row${entry.isUser ? " is-user" : ""}`;
  const rankClass = entry.rank <= 3 ? ` rank-${entry.rank}` : "";
  const youTag = entry.isUser ? `<span class="badge badge-blue">You</span>` : "";
  const attCount = Number(entry.attempts ?? 1);
  const attLabel = `${attCount} ${attCount === 1 ? "attempt" : "attempts"}`;

  row.innerHTML = `
    <span class="lb-rank-badge${rankClass}">#${entry.rank}</span>
    <div class="lb-user-cell">
      <span class="lb-user-name"></span>
      ${youTag}
    </div>
    <span class="lb-meta mono-num">${attLabel} • ${entry.accuracy}% acc • ${formatTimeMMSS(entry.timeTakenSeconds)}</span>
    <strong class="lb-score">${formatMarks(entry.score)} / ${formatMarks(maxScore)}</strong>
  `;
  row.querySelector(".lb-user-name").textContent = sanitizePublicName(entry.name);
  return row;
}

export function renderLeaderboardRows(container, lb, maxScore) {
  container.innerHTML = "";

  if (lb?.isBelowTop50 && lb?.userRow) {
    const yourCard = document.createElement("div");
    yourCard.className = "lb-your-rank-box";
    const pctText = lb.percentile !== null && lb.percentile !== undefined ? `${lb.percentile}%ile` : "";
    yourCard.innerHTML = `
      <div class="lb-your-rank-head">
        <span class="lb-your-rank-label">Your Rank</span>
        <span class="lb-your-rank-meta mono-num">#${lb.rank} of ${lb.totalParticipants}${pctText ? ` • ${pctText}` : ""}</span>
      </div>
    `;
    yourCard.appendChild(createLeaderboardRowEl(lb.userRow, maxScore));
    container.appendChild(yourCard);

    if (lb.displayRows?.length) {
      const topLabel = document.createElement("div");
      topLabel.className = "lb-top-divider";
      topLabel.textContent = "Top 50 Leaderboard";
      container.appendChild(topLabel);
    }
  }

  if (!lb?.displayRows?.length) {
    if (!lb?.isBelowTop50) {
      container.innerHTML = `<p class="muted-text" style="padding:10px 4px;">No real attempt records found yet.</p>`;
    }
    return;
  }

  lb.displayRows.slice(0, 50).forEach((entry) => {
    container.appendChild(createLeaderboardRowEl(entry, maxScore));
  });
}

export function formatTimeMMSS(totalSeconds) {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatMarks(num) {
  const safe = Number(num);
  if (!Number.isFinite(safe)) return "0";
  return Number.isInteger(safe) ? String(safe) : Number(safe.toFixed(2)).toString();
}

export function getSectionMeta(sectionOrCategory) {
  const key = String(sectionOrCategory || "").trim().toLowerCase();
  const sections = CONFIG.sections || [];
  return (
    sections.find((s) => s.id.toLowerCase() === key || s.label.toLowerCase() === key) ||
    sections[0] || {
      id: key || "ssc",
      label: sectionOrCategory || "SSC",
      fullTitle: sectionOrCategory || "SSC",
      subtitle: "",
      marking: CONFIG.markingDefaults,
      logoSvg: ""
    }
  );
}

export function getTestRules(test) {
  const section = getSectionMeta(test.section || test.category);
  const secMarking = section?.marking || {};
  return {
    durationMinutes: test.durationMinutes ?? secMarking.durationMinutes ?? CONFIG.markingDefaults.durationMinutes,
    positiveMarks: test.positiveMarks ?? secMarking.positiveMarks ?? CONFIG.markingDefaults.positiveMarks,
    negativeMarks: test.negativeMarks ?? secMarking.negativeMarks ?? CONFIG.markingDefaults.negativeMarks
  };
}

export function getSupportedLanguages() {
  return Array.isArray(CONFIG.languages) && CONFIG.languages.length
    ? CONFIG.languages
    : [
      { code: "en", label: "English", nativeLabel: "English", shortLabel: "EN" },
      { code: "hi", label: "Hindi", nativeLabel: "हिन्दी", shortLabel: "HI" },
      { code: "mr", label: "Marathi", nativeLabel: "मराठी", shortLabel: "MR" },
      { code: "gu", label: "Gujarati", nativeLabel: "ગુજરાતી", shortLabel: "GU" },
      { code: "bn", label: "Bengali", nativeLabel: "বাংলা", shortLabel: "BN" },
      { code: "ta", label: "Tamil", nativeLabel: "தமிழ்", shortLabel: "TA" },
      { code: "te", label: "Telugu", nativeLabel: "తెలుగు", shortLabel: "TE" },
      { code: "kn", label: "Kannada", nativeLabel: "ಕನ್ನಡ", shortLabel: "KN" },
      { code: "pa", label: "Punjabi", nativeLabel: "ਪੰਜਾਬੀ", shortLabel: "PA" }
    ];
}

export function normalizeLanguageCode(rawCode) {
  const clean = String(rawCode || "").trim().toLowerCase();
  const base = clean.split(/[-_]/)[0];
  const list = getSupportedLanguages();
  const match = list.find((l) => l.code === clean || (base && l.code === base));
  return match ? match.code : "en";
}

export function getLanguageMeta(rawCode) {
  const code = normalizeLanguageCode(rawCode);
  return getSupportedLanguages().find((l) => l.code === code) || getSupportedLanguages()[0];
}

export function populateLanguageSelect(selectEl, { selectedCode = "en", compact = false } = {}) {
  if (!selectEl) return;
  const normalized = normalizeLanguageCode(selectedCode);
  const langs = getSupportedLanguages();
  selectEl.innerHTML = "";
  langs.forEach((l) => {
    const opt = document.createElement("option");
    opt.value = l.code;
    if (compact) {
      opt.textContent = l.code === "en" ? "EN — English" : `${l.shortLabel} — ${l.nativeLabel}`;
    } else {
      opt.textContent =
        l.code === "en" ? `${l.nativeLabel} (${l.shortLabel})` : `${l.nativeLabel} — ${l.label} (${l.shortLabel})`;
    }
    selectEl.appendChild(opt);
  });
  selectEl.value = normalized;
}

function readRawTranslationForLang(question, code) {
  if (!question || !code) return null;
  const flatPrompt = question[`question_${code}`];
  const flatOpts = question[`options_${code}`];
  const flatExp = question[`explanation_${code}`];

  const nestedBlock = question[code] && typeof question[code] === "object" ? question[code] : null;
  const transBlock =
    question.translations && typeof question.translations === "object" && question.translations[code]
      ? question.translations[code]
      : null;

  const prompt = String(
    flatPrompt ??
    nestedBlock?.prompt ??
    nestedBlock?.question ??
    transBlock?.prompt ??
    transBlock?.question ??
    ""
  ).trim();

  const rawOpts = Array.isArray(flatOpts)
    ? flatOpts
    : Array.isArray(nestedBlock?.options)
      ? nestedBlock.options
      : Array.isArray(transBlock?.options)
        ? transBlock.options
        : [];
  const options = rawOpts.map((o) => String(o ?? "")).filter((o) => o.trim().length > 0);

  const expObj = question.explanation && typeof question.explanation === "object" ? question.explanation : null;
  const explanation = String(
    flatExp ??
    expObj?.[code] ??
    nestedBlock?.explanation ??
    transBlock?.explanation ??
    ""
  ).trim();

  if (!prompt && options.length === 0) {
    return null;
  }

  return {
    prompt,
    options: rawOpts.map((o) => String(o ?? "")),
    explanation
  };
}

export function getLocalizedQuestionData(question, requestedLang = "en", { testId = "" } = {}) {
  const reqCode = CONFIG.features.enableBilingual ? normalizeLanguageCode(requestedLang) : "en";
  const allCodes = getSupportedLanguages().map((l) => l.code);
  const directEntry = readRawTranslationForLang(question, reqCode);
  if (directEntry && (directEntry.prompt || directEntry.options.length > 0)) {
    const enEntry = readRawTranslationForLang(question, "en");
    const hiEntry = readRawTranslationForLang(question, "hi");
    const fallbackEntry = enEntry || hiEntry || directEntry;
    return {
      prompt: directEntry.prompt || fallbackEntry.prompt || "",
      options: directEntry.options.length ? directEntry.options : fallbackEntry.options || [],
      explanation: directEntry.explanation || fallbackEntry.explanation || "",
      requestedLang: reqCode,
      actualLang: reqCode,
      usedFallback: false,
      needsTranslation: false
    };
  }

  const enEntry = readRawTranslationForLang(question, "en");
  const hiEntry = readRawTranslationForLang(question, "hi");
  const fallbackEntry = enEntry || hiEntry;
  const fallbackCode = enEntry ? "en" : hiEntry ? "hi" : "en";

  if (testId && question?.id && isAutoTranslatableLang(reqCode)) {
    const cached = getCachedTranslation({
      testId,
      questionId: question.id,
      targetLang: reqCode,
      expectedOptionCount: fallbackEntry?.options?.length ?? null
    });
    if (cached) {
      return {
        prompt: cached.prompt || fallbackEntry?.prompt || "",
        options: cached.options?.length ? cached.options : fallbackEntry?.options || [],
        explanation: cached.explanation || fallbackEntry?.explanation || "",
        requestedLang: reqCode,
        actualLang: reqCode,
        usedFallback: false,
        needsTranslation: false,
        fromCache: true
      };
    }
  }

  const searchOrder = [reqCode, "en", "hi", ...allCodes.filter((c) => c !== reqCode && c !== "en" && c !== "hi")];
  let chosenCode = fallbackCode;
  let chosenEntry = null;
  for (const code of searchOrder) {
    const entry = readRawTranslationForLang(question, code);
    if (entry && (entry.prompt || entry.options.length > 0)) {
      chosenCode = code;
      chosenEntry = entry;
      break;
    }
  }

  if (!chosenEntry) {
    return {
      prompt: "",
      options: [],
      explanation: "",
      requestedLang: reqCode,
      actualLang: "en",
      usedFallback: reqCode !== "en",
      needsTranslation: false
    };
  }

  return {
    prompt: chosenEntry.prompt || fallbackEntry?.prompt || "",
    options: chosenEntry.options.length ? chosenEntry.options : fallbackEntry?.options || [],
    explanation: chosenEntry.explanation || fallbackEntry?.explanation || "",
    requestedLang: reqCode,
    actualLang: chosenCode,
    usedFallback: chosenCode !== reqCode,
    needsTranslation: chosenCode !== reqCode && isAutoTranslatableLang(reqCode)
  };
}

export function getLocalizedText(question, fieldBase, lang, opts = {}) {
  const resolved = getLocalizedQuestionData(question, lang, opts);
  if (fieldBase === "question" || fieldBase === "prompt") return resolved.prompt;
  if (fieldBase === "options") return resolved.options;
  if (fieldBase === "explanation") return resolved.explanation;
  return "";
}

const PURE_QUANT_RE = /^[\s\d.,+\-−×÷*/%=<>≤≥≈≠±√∑πθΔ^()[\]{}°₹$€£¥:?/|²³⁴⁵⁶⁷⁸⁹⁰]+$/;
const INLINE_MATH_TOKEN_RE = /(\([^()\n]*[×÷*/=+\-−^%][^()\n]*\)|[+\-−±₹$€£¥]?\d+(?:[.,:/×÷+\-−^]\d+)*%?(?:°|[²³⁴⁵⁶⁷⁸⁹⁰]+)?)/g;

export function renderMathAwareText(el, text) {
  if (!el) return;
  const raw = String(text ?? "");
  el.textContent = "";
  if (!raw) return;

  if (/\d/.test(raw) && PURE_QUANT_RE.test(raw)) {
    const span = document.createElement("span");
    span.className = "math-expr";
    span.textContent = raw;
    el.appendChild(span);
    return;
  }

  let lastIndex = 0;
  INLINE_MATH_TOKEN_RE.lastIndex = 0;
  let match;
  while ((match = INLINE_MATH_TOKEN_RE.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      el.appendChild(document.createTextNode(raw.slice(lastIndex, match.index)));
    }
    const span = document.createElement("span");
    span.className = "math-expr";
    span.textContent = match[0];
    el.appendChild(span);
    lastIndex = INLINE_MATH_TOKEN_RE.lastIndex;
  }

  if (lastIndex < raw.length) {
    el.appendChild(document.createTextNode(raw.slice(lastIndex)));
  }
}

function playFeedbackTone(freq = 540, durationMs = 45) {
  if (!CONFIG.features.enableSoundEffects) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.value = 0.04;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + durationMs / 1000);
  } catch {
    // Ignore audio context restrictions
  }
}

export function syncSegmentedSlider(container) {
  if (!container) return;
  const indicator = container.querySelector(".seg-indicator");
  const activeBtn = container.querySelector(".seg-btn.active");
  if (!indicator || !activeBtn) return;
  indicator.style.width = `${activeBtn.offsetWidth}px`;
  indicator.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
}

export class ExamEngine {
  constructor({ onNavigateView, onAttemptSaved, onNotify, onRequestGoogleLogin, onOverlayChange, onOpenInfoModal }) {
    this.onNavigateView = onNavigateView;
    this.onAttemptSaved = onAttemptSaved;
    this.onNotify = onNotify;
    this.onRequestGoogleLogin = onRequestGoogleLogin;
    this.onOverlayChange = onOverlayChange;
    this.onOpenInfoModal = onOpenInfoModal;

    this.pendingTest = null;
    this.selectedLang = CONFIG.features.defaultLanguage || "en";

    this.session = null;
    this.timerInterval = null;
    this._tickSaveCounter = 0;
    this.pendingAutoSubmit = false;
    this.activeAnalyticsAttempt = null;
    this.activeAnalyticsTest = null;
    this.solutionFilter = "all";
    this.analyticsLang = CONFIG.features.defaultLanguage || "en";
    this.sscZoom = 1;
    this._questionRenderToken = 0;
    this._questionTranslateAbort = null;
    this._solutionsRenderToken = 0;
    this._solutionsTranslateAbort = null;

    this._cacheDom();
    this._bindEvents();
    this._bindDraftLifecycleEvents();
  }

  _cacheDom() {
    this.dom = {
      // Instructions
      instrBackBtn: document.getElementById("instrBackBtn"),
      instrCategoryBadge: document.getElementById("instrCategoryBadge"),
      instrTitle: document.getElementById("instrTitle"),
      instrSpecs: document.getElementById("instrSpecs"),
      instrRulesList: document.getElementById("instrRulesList"),
      instrLangBlock: document.getElementById("instrLangBlock"),
      instrLangSelect: document.getElementById("instrLangSelect"),
      instrReadyCheck: document.getElementById("instrReadyCheck"),
      startFreshExamBtn: document.getElementById("startFreshExamBtn"),
      startExamBtn: document.getElementById("startExamBtn"),

      // Exam
      viewExam: document.getElementById("viewExam"),
      examBrandBadge: document.getElementById("examBrandBadge"),
      examTestTitle: document.getElementById("examTestTitle"),
      examLangSelect: document.getElementById("examLangSelect"),
      examTimerBox: document.getElementById("examTimerBox"),
      examTimerText: document.getElementById("examTimerText"),
      railTimerWrap: document.getElementById("railTimerWrap"),
      railTimerH: document.getElementById("railTimerH"),
      railTimerM: document.getElementById("railTimerM"),
      railTimerS: document.getElementById("railTimerS"),
      examFullscreenBtn: document.getElementById("examFullscreenBtn"),
      examFullscreenText: document.getElementById("examFullscreenText"),
      examPauseBtn: document.getElementById("examPauseBtn"),
      examPauseText: document.getElementById("examPauseText"),
      examWorkspace: document.getElementById("examWorkspace"),
      examPauseOverlay: document.getElementById("examPauseOverlay"),
      pauseAttemptedCount: document.getElementById("pauseAttemptedCount"),
      pauseUnattemptedCount: document.getElementById("pauseUnattemptedCount"),
      pauseTotalCount: document.getElementById("pauseTotalCount"),
      backToTestFromPauseBtn: document.getElementById("backToTestFromPauseBtn"),
      resumeFromOverlayBtn: document.getElementById("resumeFromOverlayBtn"),
      mobilePaletteToggle: document.getElementById("mobilePaletteToggle"),
      mobilePaletteToggleText: document.getElementById("mobilePaletteToggleText"),
      mobilePaletteBadge: document.getElementById("mobilePaletteBadge"),
      examSubmitBtn: document.getElementById("examSubmitBtn"),
      sscFooterSubmitBtn: document.getElementById("sscFooterSubmitBtn"),
      sscCenterTestTitle: document.getElementById("sscCenterTestTitle"),
      sscCenterCandidateName: document.getElementById("sscCenterCandidateName"),
      cbtHeaderCandidateSub: document.getElementById("cbtHeaderCandidateSub"),
      sscZoomOutBtn: document.getElementById("sscZoomOutBtn"),
      sscZoomInBtn: document.getElementById("sscZoomInBtn"),
      sscHeaderAvatar: document.getElementById("sscHeaderAvatar"),
      sscPartBadge: document.getElementById("sscPartBadge"),
      sscPartSectionName: document.getElementById("sscPartSectionName"),
      sscAnalysisTitle: document.getElementById("sscAnalysisTitle"),
      sscSymbolsBtn: document.getElementById("sscSymbolsBtn"),
      sscInstructionsBtn: document.getElementById("sscInstructionsBtn"),
      sscSummaryBtn: document.getElementById("sscSummaryBtn"),
      railSectionBar: document.getElementById("railSectionBar"),
      railActiveSectionTab: document.getElementById("railActiveSectionTab"),
      examQNumCircle: document.getElementById("examQNumCircle"),
      examQCounter: document.getElementById("examQCounter"),
      examQMarks: document.getElementById("examQMarks"),
      examMobileQHeading: document.getElementById("examMobileQHeading"),
      railMarkPos: document.getElementById("railMarkPos"),
      railMarkNeg: document.getElementById("railMarkNeg"),
      railQuestionTime: document.getElementById("railQuestionTime"),
      railLangLabel: document.getElementById("railLangLabel"),
      railLangSelect: document.getElementById("railLangSelect"),
      railReportBtn: document.getElementById("railReportBtn"),
      examBookmarkBtn: document.getElementById("examBookmarkBtn"),
      examQuestionStage: document.getElementById("examQuestionStage"),
      examLangFallbackNote: document.getElementById("examLangFallbackNote"),
      examQuestionStem: document.getElementById("examQuestionStem"),
      examOptionsList: document.getElementById("examOptionsList"),
      clearResponseBtn: document.getElementById("clearResponseBtn"),
      markReviewNextBtn: document.getElementById("markReviewNextBtn"),
      prevQuestionBtn: document.getElementById("prevQuestionBtn"),
      saveNextBtn: document.getElementById("saveNextBtn"),

      // Palette
      paletteBackdrop: document.getElementById("paletteBackdrop"),
      questionPaletteDrawer: document.getElementById("questionPaletteDrawer"),
      closePaletteBtn: document.getElementById("closePaletteBtn"),
      railHidePaletteBtn: document.getElementById("railHidePaletteBtn"),
      railPaletteAvatar: document.getElementById("railPaletteAvatar"),
      railPaletteName: document.getElementById("railPaletteName"),
      paletteSummary: document.getElementById("paletteSummary"),
      sscAnalysisBody: document.getElementById("sscAnalysisBody"),
      railPaletteSectionName: document.getElementById("railPaletteSectionName"),
      paletteGrid: document.getElementById("paletteGrid"),
      railQuestionPaperBtn: document.getElementById("railQuestionPaperBtn"),
      railInstructionsBtn: document.getElementById("railInstructionsBtn"),
      drawerSubmitBtn: document.getElementById("drawerSubmitBtn"),

      // Submit modal
      submitModal: document.getElementById("submitModal"),
      submitSummaryGrid: document.getElementById("submitSummaryGrid"),
      cancelSubmitBtn: document.getElementById("cancelSubmitBtn"),
      confirmSubmitBtn: document.getElementById("confirmSubmitBtn"),

      // Analytics
      analyticsBackBtn: document.getElementById("analyticsBackBtn"),
      analyticsTestTitle: document.getElementById("analyticsTestTitle"),
      analyticsTimestamp: document.getElementById("analyticsTimestamp"),
      analyticsLangSelect: document.getElementById("analyticsLangSelect"),
      reattemptBtn: document.getElementById("reattemptBtn"),
      guestSyncBanner: document.getElementById("guestSyncBanner"),
      analyticsGoogleBtn: document.getElementById("analyticsGoogleBtn"),
      scoreRingFill: document.getElementById("scoreRingFill"),
      ringScoreValue: document.getElementById("ringScoreValue"),
      ringScoreMax: document.getElementById("ringScoreMax"),
      ringScorePercent: document.getElementById("ringScorePercent"),
      accuracyRingFill: document.getElementById("accuracyRingFill"),
      ringAccuracyValue: document.getElementById("ringAccuracyValue"),
      ringAccuracySub: document.getElementById("ringAccuracySub"),
      stackedProgressBar: document.getElementById("stackedProgressBar"),
      breakdownStats: document.getElementById("breakdownStats"),
      analyticsRankPill: document.getElementById("analyticsRankPill"),
      leaderboardSubtitle: document.getElementById("leaderboardSubtitle"),
      leaderboardCohortBadge: document.getElementById("leaderboardCohortBadge"),
      analyticsLeaderboardList: document.getElementById("analyticsLeaderboardList"),
      solutionFilters: document.getElementById("solutionFilters"),
      solutionsList: document.getElementById("solutionsList")
    };
  }

  _bindEvents() {
    populateLanguageSelect(this.dom.instrLangSelect, { selectedCode: this.selectedLang, compact: false });
    populateLanguageSelect(this.dom.examLangSelect, { selectedCode: this.selectedLang, compact: true });
    populateLanguageSelect(this.dom.railLangSelect, { selectedCode: this.selectedLang, compact: false });
    populateLanguageSelect(this.dom.analyticsLangSelect, { selectedCode: this.analyticsLang, compact: true });

    this.dom.instrBackBtn.addEventListener("click", () =>
      this.onNavigateView("dashboard", { preferHistoryBack: true })
    );

    this.dom.instrLangSelect?.addEventListener("change", (e) => {
      this.selectedLang = normalizeLanguageCode(e.target.value);
    });

    this.dom.instrReadyCheck.addEventListener("change", () => {
      const blocked = !this.dom.instrReadyCheck.checked || !isAppOnline();
      this.dom.startExamBtn.disabled = blocked;
      if (this.dom.startFreshExamBtn) this.dom.startFreshExamBtn.disabled = blocked;
    });

    this.dom.startExamBtn.addEventListener("click", async () => {
      if (!this.pendingTest) return;
      const ok = await requireOnlineForTest("start the exam", { onNotify: this.onNotify });
      if (!ok) return;
      const draft = this.loadDraft(this.pendingTest.id);
      if (draft) {
        this.resumeExamFromDraft(this.pendingTest, draft);
        return;
      }
      this.startExam(this.pendingTest, this.selectedLang);
    });

    if (this.dom.startFreshExamBtn) {
      this.dom.startFreshExamBtn.addEventListener("click", async () => {
        if (!this.pendingTest) return;
        const ok = await requireOnlineForTest("start the exam", { onNotify: this.onNotify });
        if (!ok) return;
        this._clearDraft(this.pendingTest.id);
        this.startExam(this.pendingTest, this.selectedLang);
      });
    }

    // Exam controls
    this.dom.examPauseBtn.addEventListener("click", () => this._togglePause());
    this.dom.backToTestFromPauseBtn?.addEventListener("click", () => this._exitPausedToTestHub());
    this.dom.resumeFromOverlayBtn.addEventListener("click", () => this._togglePause(false));

    const handleExamLangChange = (nextVal) => {
      if (!this.session || this.session.isPaused || !CONFIG.features.enableBilingual) return;
      this.session.lang = normalizeLanguageCode(nextVal);
      this._renderExamQuestion(false);
      this._persistDraft();
    };

    this.dom.examLangSelect?.addEventListener("change", (e) => {
      handleExamLangChange(e.target.value);
    });

    this.dom.railLangSelect?.addEventListener("change", (e) => {
      handleExamLangChange(e.target.value);
    });

    this.dom.examFullscreenBtn?.addEventListener("click", async () => {
      try {
        if (!document.fullscreenElement) {
          await document.documentElement.requestFullscreen?.();
        } else {
          await document.exitFullscreen?.();
        }
      } catch {
        this.onNotify?.("Full Screen is not supported in this browser mode.");
      }
    });

    document.addEventListener("fullscreenchange", () => {
      const isFs = Boolean(document.fullscreenElement);
      document.body.classList.toggle("is-exam-fullscreen", isFs);
      if (this.dom.examFullscreenText) {
        this.dom.examFullscreenText.textContent = isFs ? "Exit Full Screen" : "Full Screen";
      }
    });

    this.dom.railQuestionPaperBtn?.addEventListener("click", () => this._openRailwayQuestionPaperModal());
    this.dom.railInstructionsBtn?.addEventListener("click", () => this._openRailwayInstructionsModal());
    this.dom.sscInstructionsBtn?.addEventListener("click", () => this._openRailwayInstructionsModal());
    this.dom.sscSymbolsBtn?.addEventListener("click", () => this._openSscSymbolsModal());
    this.dom.sscSummaryBtn?.addEventListener("click", () => this._openSscSummaryModal());
    this.dom.sscZoomOutBtn?.addEventListener("click", () => this._adjustSscZoom(-0.1));
    this.dom.sscZoomInBtn?.addEventListener("click", () => this._adjustSscZoom(0.1));
    this.dom.railReportBtn?.addEventListener("click", () => this._openRailwayReportModal());

    this.dom.examBookmarkBtn.addEventListener("click", async () => {
      if (!this.session || this.session.isPaused) return;
      const q = this.session.test.questions[this.session.currentIndex];
      const added = await authService.toggleBookmark(this.session.test.id, q.id);
      this._syncBookmarkButton(this.session.test.id, q.id);
      this.onNotify(added ? "Question bookmarked" : "Bookmark removed");
    });

    this.dom.clearResponseBtn.addEventListener("click", () => this._clearCurrentResponse());
    this.dom.markReviewNextBtn.addEventListener("click", () => this._markForReviewAndNext());
    this.dom.prevQuestionBtn.addEventListener("click", () => this._goToRelative(-1));
    this.dom.saveNextBtn.addEventListener("click", () => this._saveAndNext());

    // Mobile & tablet palette hide/show controls
    this.dom.mobilePaletteToggle.addEventListener("click", () => {
      const currentlyVisible = this._isPaletteCurrentlyVisible();
      this._togglePaletteDrawer(!currentlyVisible);
    });
    this.dom.closePaletteBtn.addEventListener("click", () => this._togglePaletteDrawer(false));
    this.dom.railHidePaletteBtn?.addEventListener("click", () => this._togglePaletteDrawer(false));
    this.dom.paletteBackdrop.addEventListener("click", () => this._togglePaletteDrawer(false));
    window.addEventListener("resize", () => this._syncPaletteToggleUI());

    // Submit confirmation
    const openSubmit = () => {
      const wasDrawerOpen = this.dom.questionPaletteDrawer.classList.contains("open");
      this._togglePaletteDrawer(false, { syncHistory: false, persistPref: false });
      this._openSubmitModal({ replaceOverlay: wasDrawerOpen });
    };
    this.dom.examSubmitBtn.addEventListener("click", openSubmit);
    this.dom.drawerSubmitBtn.addEventListener("click", openSubmit);
    this.dom.sscFooterSubmitBtn?.addEventListener("click", openSubmit);
    this.dom.cancelSubmitBtn.addEventListener("click", () => {
      if (this.onOverlayChange?.("submit", false)) return;
      this.dom.submitModal.hidden = true;
    });
    this.dom.confirmSubmitBtn.addEventListener("click", async () => {
      if (this.dom.confirmSubmitBtn.disabled) return;
      this.dom.confirmSubmitBtn.disabled = true;
      try {
        const ok = await requireOnlineForTest("submit your test", { onNotify: this.onNotify });
        if (!ok) return;
        this.dom.submitModal.hidden = true;
        await this.finishExam(false);
      } catch (err) {
        console.error("[TestPro Exam] Submit failed:", err);
        if (this.onNotify) this.onNotify("Could not submit test. Please try again.");
      } finally {
        this.dom.confirmSubmitBtn.disabled = false;
      }
    });

    // Analytics actions
    this.dom.analyticsBackBtn.addEventListener("click", () => {
      this._solutionsTranslateAbort?.abort();
      this.onNavigateView("dashboard");
    });
    this.dom.reattemptBtn.addEventListener("click", async () => {
      if (!this.activeAnalyticsTest) return;
      const ok = await requireOnlineForTest("re-attempt this test", { onNotify: this.onNotify });
      if (!ok) return;
      this._solutionsTranslateAbort?.abort();
      this.openInstructions(this.activeAnalyticsTest);
    });
    this.dom.analyticsLangSelect?.addEventListener("change", (e) => {
      if (!CONFIG.features.enableBilingual) return;
      this.analyticsLang = normalizeLanguageCode(e.target.value);
      this._renderSolutions();
    });
    this.dom.analyticsGoogleBtn.addEventListener("click", () => {
      if (this.onRequestGoogleLogin) this.onRequestGoogleLogin();
    });
  }

  /* -----------------------------------------------------------------------
   * Module B: Pre-Test Instructions & Language Setup
   * --------------------------------------------------------------------- */
  openInstructions(test, { historyMode = "push" } = {}) {
    this.pendingTest = test;
    const existingDraft = this.loadDraft(test.id);
    this.selectedLang = normalizeLanguageCode(existingDraft?.selectedLang || CONFIG.features.defaultLanguage || "en");
    const rules = getTestRules(test);
    const totalMarks = Number((test.questions.length * rules.positiveMarks).toFixed(2));

    const section = getSectionMeta(test.section || test.category);
    this.dom.instrCategoryBadge.innerHTML = `<span class="cat-badge-with-icon">${section.logoSvg}<span>${section.label}</span></span>`;
    this.dom.instrCategoryBadge.className = `badge ${section.id === "railway" ? "badge-railway" : "badge-soft"}`;
    this.dom.instrTitle.textContent = test.title;
    this.dom.instrSpecs.innerHTML = `
      <div class="instr-spec-box"><span>Questions</span><strong>${test.questions.length}</strong></div>
      <div class="instr-spec-box"><span>Duration</span><strong>${rules.durationMinutes} min</strong></div>
      <div class="instr-spec-box"><span>Languages</span><strong>9 Langs</strong></div>
      <div class="instr-spec-box"><span>Mode</span><strong>CBT Mock</strong></div>
    `;

    this.dom.instrRulesList.innerHTML = `
      <li>Select one option per question and click <strong>Save &amp; Next</strong> to record your response.</li>
      <li>Switch anytime between <strong>English, Hindi, Marathi, Gujarati, Bengali, Tamil, Telugu, Kannada, and Punjabi</strong> (regional sets fall back safely to English/Hindi when unavailable).</li>
      <li>The countdown timer runs continuously and automatically submits your test when it reaches <strong>00:00</strong>.</li>
      <li>Use <strong>Mark for Review &amp; Next</strong> to flag questions you want to revisit before final submission.</li>
    `;

    this.dom.instrLangBlock.hidden = !CONFIG.features.enableBilingual;
    this._syncInstructionLangButtons();
    this.dom.instrReadyCheck.checked = true;
    const blocked = !isAppOnline();
    this.dom.startExamBtn.disabled = blocked;
    if (this.dom.startFreshExamBtn) {
      this.dom.startFreshExamBtn.hidden = !existingDraft;
      this.dom.startFreshExamBtn.disabled = blocked;
    }
    this.dom.startExamBtn.textContent = existingDraft
      ? `Resume Saved Attempt (Q${(existingDraft.currentQuestionIndex || 0) + 1})`
      : "I am ready to begin";

    this.onNavigateView("instructions", { historyMode, testId: test.id });
    window.requestAnimationFrame(() => this._syncInstructionLangButtons());
  }

  _syncInstructionLangButtons() {
    if (this.dom.instrLangSelect) {
      this.dom.instrLangSelect.value = normalizeLanguageCode(this.selectedLang);
    }
  }

  /* -----------------------------------------------------------------------
   * In-Progress Draft Persistence (Survives Page Reloads)
   * --------------------------------------------------------------------- */
  _bindDraftLifecycleEvents() {
    const flush = () => {
      if (this.session) {
        this._recordElapsedForCurrent();
        this._persistDraft();
      }
    };
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        flush();
      }
    });
  }

  _getPersistedUidSync() {
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith("firebase:authUser:")) {
          const raw = localStorage.getItem(k);
          if (raw && raw !== "null") {
            const parsed = JSON.parse(raw);
            if (parsed && parsed.uid) return parsed.uid;
          }
        }
      }
    } catch {
      // Ignore storage access errors
    }
    return null;
  }

  _draftOwnerId() {
    return (
      this.session?.ownerId ||
      authService.getAuthState()?.user?.uid ||
      this._getPersistedUidSync() ||
      "guest"
    );
  }

  peekInitialResumeDraft(hashStr = "") {
    try {
      const ownerId = this._draftOwnerId();
      const clean = String(hashStr || "").replace(/^#\/?/, "").trim();
      if (clean.startsWith("exam/")) {
        const rawTid = decodeURIComponent(clean.slice(5).split("/")[0] || "");
        if (rawTid) {
          const directDraft = this.loadDraft(rawTid, ownerId);
          if (directDraft) {
            return { testId: rawTid, draft: directDraft, ownerId };
          }
        }
      }
      const ptr = this.getActiveDraftRef(ownerId);
      if (ptr?.testId) {
        const activeDraft = this.loadDraft(ptr.testId, ownerId);
        if (activeDraft) {
          return { testId: ptr.testId, draft: activeDraft, ownerId };
        }
      }
    } catch {
      // Ignore malformed draft data
    }
    return null;
  }

  _getDraftStorageKey(testId, ownerId = this._draftOwnerId()) {
    return `${DRAFT_STORAGE_PREFIX}${ownerId}::${normalizeTestKey(testId)}`;
  }

  _getActiveDraftPtrKey(ownerId = this._draftOwnerId()) {
    return `${ACTIVE_DRAFT_PTR_PREFIX}${ownerId}`;
  }

  loadDraft(testId, ownerOverride = null) {
    if (!testId) return null;
    try {
      const ownerId = ownerOverride || this._draftOwnerId();
      const raw = localStorage.getItem(this._getDraftStorageKey(testId, ownerId));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.submitted !== false || !Array.isArray(parsed.states)) return null;
      if (parsed.testKey !== normalizeTestKey(testId) && parsed.testId !== testId) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  getActiveDraftRef(ownerOverride = null) {
    try {
      const ownerId = ownerOverride || this._draftOwnerId();
      const raw = localStorage.getItem(this._getActiveDraftPtrKey(ownerId));
      if (!raw) return null;
      const ptr = JSON.parse(raw);
      if (!ptr || !ptr.testId) return null;
      const draft = this.loadDraft(ptr.testId, ownerId);
      if (!draft) {
        localStorage.removeItem(this._getActiveDraftPtrKey(ownerId));
        return null;
      }
      return ptr;
    } catch {
      return null;
    }
  }

  _persistDraft({ setActivePointer = true } = {}) {
    if (!this.session || !this.session.test?.id) return;
    try {
      const ownerId = this._draftOwnerId();
      const { test, currentIndex, lang, totalSeconds, remainingSeconds, isPaused, startedAt, states } = this.session;
      const sectionMeta = getSectionMeta(test.section || test.category);
      const testKey = normalizeTestKey(test.id);
      const savedAt = Date.now();
      const answers = {};

      test.questions.forEach((q, idx) => {
        const sel = states[idx]?.selectedIndex;
        if (sel !== null && sel !== undefined) {
          answers[String(q.id)] = sel;
        }
      });

      const payload = {
        version: 1,
        testId: test.id,
        testKey,
        uid: ownerId,
        section: sectionMeta.id,
        subSection: test.subSection || "sectional-test",
        currentQuestionIndex: currentIndex,
        selectedLang: lang,
        totalSeconds,
        remainingSeconds: Math.max(0, Math.floor(remainingSeconds)),
        isPaused: Boolean(isPaused),
        startedAt: startedAt || savedAt,
        savedAt,
        submitted: false,
        answers,
        states: states.map((st) => ({
          selectedIndex: st.selectedIndex ?? null,
          visited: Boolean(st.visited),
          marked: Boolean(st.marked),
          timeSpentSeconds: Number(st.timeSpentSeconds || 0)
        }))
      };

      localStorage.setItem(this._getDraftStorageKey(test.id, ownerId), JSON.stringify(payload));
      if (setActivePointer) {
        localStorage.setItem(
          this._getActiveDraftPtrKey(ownerId),
          JSON.stringify({
            testId: test.id,
            testKey,
            section: sectionMeta.id,
            subSection: test.subSection || "sectional-test",
            updatedAt: savedAt
          })
        );
      }
    } catch (err) {
      console.warn("[TestPro Draft] Failed to save in-progress draft:", err?.message || err);
    }
  }

  _clearActiveDraftPointer() {
    try {
      localStorage.removeItem(this._getActiveDraftPtrKey());
    } catch {
      // Ignore storage delete errors
    }
  }

  _getTestSnapshotKey(testId, ownerId = this._draftOwnerId()) {
    return `${TEST_SNAPSHOT_PREFIX}${ownerId}::${normalizeTestKey(testId)}`;
  }

  _saveTestSnapshot(test, ownerId = this._draftOwnerId()) {
    if (!test || !test.id) return;
    try {
      sessionStorage.setItem(this._getTestSnapshotKey(test.id, ownerId), JSON.stringify(test));
    } catch {
      // Ignore storage quota restrictions
    }
  }

  loadCachedTestSnapshot(testId, ownerOverride = null) {
    if (!testId) return null;
    try {
      const ownerId = ownerOverride || this._draftOwnerId();
      const raw = sessionStorage.getItem(this._getTestSnapshotKey(testId, ownerId));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && parsed.id === testId && Array.isArray(parsed.questions) ? parsed : null;
    } catch {
      return null;
    }
  }

  _clearDraft(testId) {
    if (!testId) return;
    try {
      const ownerId = this._draftOwnerId();
      localStorage.removeItem(this._getDraftStorageKey(testId, ownerId));
      sessionStorage.removeItem(this._getTestSnapshotKey(testId, ownerId));
      const ptrRaw = localStorage.getItem(this._getActiveDraftPtrKey(ownerId));
      if (ptrRaw) {
        const ptr = JSON.parse(ptrRaw);
        if (ptr && (ptr.testId === testId || ptr.testKey === normalizeTestKey(testId))) {
          localStorage.removeItem(this._getActiveDraftPtrKey(ownerId));
        }
      }
    } catch {
      // Ignore storage delete errors
    }
  }

  _isRailwayTest(test) {
    const raw = String(test?.section || test?.exam || test?.category || "").trim().toLowerCase();
    return raw === "railway";
  }

  _applySscZoom() {
    const clamped = Math.max(0.8125, Math.min(1.375, Number(this.sscZoom) || 1));
    this.sscZoom = Number(clamped.toFixed(4));
    if (this.dom.viewExam) {
      this.dom.viewExam.style.setProperty("--ssc-zoom-scale", String(this.sscZoom));
    }
    if (this.dom.sscZoomOutBtn) {
      this.dom.sscZoomOutBtn.disabled = this.sscZoom <= 0.82;
    }
    if (this.dom.sscZoomInBtn) {
      this.dom.sscZoomInBtn.disabled = this.sscZoom >= 1.37;
    }
  }

  _adjustSscZoom(delta) {
    this.sscZoom = (Number(this.sscZoom) || 1) + delta;
    this._applySscZoom();
  }

  _openSscSymbolsModal() {
    if (!this.onOpenInfoModal) return;
    this.onOpenInfoModal(
      "Question Palette Symbols",
      `<div class="palette-legend-grid" style="margin-top:4px;">
        <div class="legend-item"><span class="pal-swatch pal-answered">1</span><span><strong>Answered</strong> — Response recorded and will be evaluated.</span></div>
        <div class="legend-item"><span class="pal-swatch pal-not-answered">2</span><span><strong>Not Answered</strong> — Visited without saving an option.</span></div>
        <div class="legend-item"><span class="pal-swatch pal-marked">3</span><span><strong>Mark for Review</strong> — Flagged for revisit without saving an answer.</span></div>
        <div class="legend-item"><span class="pal-swatch pal-answered-marked">4</span><span><strong>Answered &amp; Marked</strong> — Saved and flagged for review.</span></div>
        <div class="legend-item"><span class="pal-swatch pal-not-visited">5</span><span><strong>Not Visited</strong> — Question has not been opened yet.</span></div>
      </div>`
    );
  }

  _openSscSummaryModal() {
    if (!this.session || !this.onOpenInfoModal) return;
    const counts = this._getPaletteCounts();
    const secName = String(this.session.test.subject || this.session.test.folder || "PART-A").trim();
    const total = this.session.test.questions.length;
    this.onOpenInfoModal(
      `${this.session.test.title} — Overall Test Summary`,
      `<div class="ssc-summary-modal">
        <p class="muted-text" style="margin:0 0 12px;">Candidate: <strong>${authService.getPublicDisplayName()}</strong> &bull; Total Questions: <strong class="mono-num">${total}</strong></p>
        <table class="ssc-analysis-table is-modal">
          <thead>
            <tr>
              <th>Section</th>
              <th>Answered</th>
              <th>Not Answered</th>
              <th>Marked</th>
              <th>Not Visited</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>${secName}</strong></td>
              <td class="mono-num">${counts.answered + counts["answered-marked"]}</td>
              <td class="mono-num">${counts["not-answered"]}</td>
              <td class="mono-num">${counts.marked + counts["answered-marked"]}</td>
              <td class="mono-num">${counts["not-visited"]}</td>
            </tr>
          </tbody>
        </table>
        <div style="margin-top:14px; display:flex; justify-content:flex-end;">
          <button type="button" data-ssc-summary-qp="true" class="btn btn-outline btn-sm">View Full Question Paper</button>
        </div>
      </div>`
    );
    document.querySelector('[data-ssc-summary-qp="true"]')?.addEventListener("click", () => {
      this._openRailwayQuestionPaperModal();
    });
  }

  _applyCbtLayoutMode(test) {
    const isRailway = this._isRailwayTest(test);
    const isSsc = !isRailway && Boolean(test);
    if (this.dom.viewExam) {
      this.dom.viewExam.dataset.cbtMode = isRailway ? "railway" : isSsc ? "ssc" : "standard";
    }
    document.body.classList.toggle("is-railway-cbt", isRailway);
    document.body.classList.toggle("is-ssc-cbt", isSsc);

    if (test) {
      const rules = getTestRules(test);
      const sectionLabel = String(test.subject || test.folder || test.title || "Test").trim();
      const userName = authService.getPublicDisplayName();
      if (this.dom.railActiveSectionTab) {
        this.dom.railActiveSectionTab.textContent = sectionLabel;
      }
      if (this.dom.railPaletteSectionName) {
        this.dom.railPaletteSectionName.textContent = sectionLabel;
      }
      if (this.dom.railMarkPos) {
        this.dom.railMarkPos.textContent = `+${Number(rules.positiveMarks).toFixed(1)}`;
      }
      if (this.dom.railMarkNeg) {
        this.dom.railMarkNeg.textContent = `-${Number(rules.negativeMarks).toFixed(2)}`;
      }
      if (this.dom.railLangLabel) {
        this.dom.railLangLabel.textContent = isSsc ? "Select Language" : "View in";
      }
      if (this.dom.railLangSelect) {
        this.dom.railLangSelect.disabled = !CONFIG.features.enableBilingual;
      }
      if (this.dom.markReviewNextBtn) {
        this.dom.markReviewNextBtn.textContent = isSsc ? "Mark for Review" : "Mark for Review & Next";
      }
      if (this.dom.sscCenterTestTitle) {
        this.dom.sscCenterTestTitle.textContent = test.title || "SSC Mock Test";
      }
      if (this.dom.sscCenterCandidateName) {
        this.dom.sscCenterCandidateName.textContent = userName;
      }
      if (this.dom.cbtHeaderCandidateSub) {
        this.dom.cbtHeaderCandidateSub.textContent = userName;
      }
      if (this.dom.sscPartBadge) {
        this.dom.sscPartBadge.textContent = test.part || "PART-A";
      }
      if (this.dom.sscAnalysisTitle) {
        this.dom.sscAnalysisTitle.textContent = `${test.part || "PART-A"} Analysis`;
      }
      if (this.dom.sscPartSectionName) {
        this.dom.sscPartSectionName.textContent = sectionLabel;
      }
      if (this.dom.railPaletteName && (!this.dom.railPaletteName.textContent || this.dom.railPaletteName.textContent === "Candidate")) {
        this.dom.railPaletteName.textContent = userName;
      }
      if (this.dom.railPaletteAvatar && !this.dom.railPaletteAvatar.querySelector("img") && !this.dom.railPaletteAvatar.textContent.trim()) {
        this.dom.railPaletteAvatar.textContent = userName.slice(0, 2).toUpperCase();
      }
      if (this.dom.sscHeaderAvatar && !this.dom.sscHeaderAvatar.querySelector("img") && !this.dom.sscHeaderAvatar.textContent.trim()) {
        this.dom.sscHeaderAvatar.textContent = userName.slice(0, 2).toUpperCase();
      }
      this.sscZoom = 1;
      this._applySscZoom();
    }
    return { isRailway, isSsc };
  }

  _openRailwayQuestionPaperModal() {
    if (!this.session || !this.onOpenInfoModal) return;
    this._togglePaletteDrawer(false, { syncHistory: false, persistPref: false });
    const lang = CONFIG.features.enableBilingual ? this.session.lang : "en";
    const itemsHtml = this.session.test.questions
      .map((q, idx) => {
        const loc = getLocalizedQuestionData(q, lang, { testId: this.session.test.id });
        const promptText = loc.prompt || "";
        const st = this.session.states[idx];
        const statusLabel = st?.selectedIndex !== null && st?.selectedIndex !== undefined ? "Answered" : st?.marked ? "Marked" : "Unattempted";
        const safePrompt = String(promptText).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        return `
          <div class="cbt-qp-item">
            <div class="cbt-qp-head">
              <strong>Question No. ${idx + 1}</strong>
              <div style="display:flex; align-items:center; gap:8px;">
                <span class="badge badge-neutral">${statusLabel}</span>
                <button type="button" class="btn btn-soft btn-sm" data-qp-jump="${idx}">Go to Q${idx + 1}</button>
              </div>
            </div>
            <p class="cbt-qp-stem" lang="${loc.actualLang}">${safePrompt}</p>
          </div>
        `;
      })
      .join("");
    this.onOpenInfoModal(
      `${this.session.test.title} — Question Paper`,
      `<div class="cbt-qp-list">${itemsHtml}</div>`
    );
    document.querySelectorAll("[data-qp-jump]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.qpJump);
        const modal = document.getElementById("infoModal");
        if (modal) modal.hidden = true;
        this.onOverlayChange?.("info", false);
        if (!this.session?.isPaused) {
          this._jumpToQuestion(idx);
        }
      });
    });
  }

  _openRailwayInstructionsModal() {
    if (!this.session || !this.onOpenInfoModal) return;
    this._togglePaletteDrawer(false, { syncHistory: false, persistPref: false });
    const { test, rules } = this.session;
    this.onOpenInfoModal(
      `${test.title} — Instructions`,
      `<ul class="rules-list">
        <li>Total Questions: <strong>${test.questions.length}</strong> &bull; Duration: <strong>${rules.durationMinutes} minutes</strong>.</li>
        <li>Marking Scheme: <strong>+${formatMarks(rules.positiveMarks)}</strong> for each correct answer and <strong>-${formatMarks(rules.negativeMarks)}</strong> for each wrong answer.</li>
        <li>Use <strong>Save &amp; Next</strong> to save your answer and advance to the next question.</li>
        <li>Use <strong>Mark for Review &amp; Next</strong> to flag questions you wish to revisit before submitting.</li>
        <li>Click <strong>Clear Response</strong> to remove the selected option for the current question.</li>
      </ul>`
    );
  }

  _openRailwayReportModal() {
    if (!this.session || !this.onOpenInfoModal) return;
    const qNum = this.session.currentIndex + 1;
    this.onOpenInfoModal(
      `Report Question No. ${qNum}`,
      `<div class="cbt-report-form">
        <p class="muted-text" style="margin-bottom:10px;">Select the issue with Question No. ${qNum}:</p>
        <select id="cbtReportReason" class="cbt-report-select">
          <option value="Wrong / Ambiguous Answer">Wrong / Ambiguous Answer</option>
          <option value="Translation / Hindi Typing Issue">Translation / Hindi Typing Issue</option>
          <option value="Incomplete Question or Missing Data">Incomplete Question or Missing Data</option>
          <option value="Formatting / Display Issue">Formatting / Display Issue</option>
        </select>
        <div style="margin-top:14px; display:flex; justify-content:flex-end;">
          <button type="button" data-cbt-submit-report="true" class="btn btn-primary btn-sm">Submit Report</button>
        </div>
      </div>`
    );
    document.querySelector('[data-cbt-submit-report="true"]')?.addEventListener("click", () => {
      const modal = document.getElementById("infoModal");
      if (modal) modal.hidden = true;
      this.onOverlayChange?.("info", false);
      this.onNotify?.(`Thank you! Report noted for Question No. ${qNum}.`);
    });
  }

  /* -----------------------------------------------------------------------
   * Module C: Exam Simulation Interface
   * --------------------------------------------------------------------- */
  startExam(test, lang = "en", { historyMode = "push" } = {}) {
    this._stopTimer();
    const rules = getTestRules(test);
    const totalSeconds = rules.durationMinutes * 60;
    const { isRailway, isSsc } = this._applyCbtLayoutMode(test);

    this.session = {
      ownerId: this._draftOwnerId(),
      isRailway,
      isSsc,
      test,
      rules,
      lang: CONFIG.features.enableBilingual ? normalizeLanguageCode(lang) : "en",
      currentIndex: 0,
      totalSeconds,
      remainingSeconds: totalSeconds,
      isPaused: false,
      startedAt: Date.now(),
      lastTickAt: Date.now(),
      states: test.questions.map((_, idx) => ({
        selectedIndex: null,
        visited: idx === 0,
        marked: false,
        timeSpentSeconds: 0
      }))
    };

    this._tickSaveCounter = 0;
    this.dom.examBrandBadge.textContent = CONFIG.branding.appName;
    this.dom.examTestTitle.textContent = test.title;
    if (this.dom.examLangSelect) {
      this.dom.examLangSelect.hidden = !CONFIG.features.enableBilingual;
    }
    this.dom.examBookmarkBtn.hidden = !CONFIG.features.enableBookmarks;

    const savedHidden = this._readInlinePalettePref();
    this.dom.examWorkspace?.classList.toggle(
      "is-palette-collapsed",
      Boolean((isRailway || isSsc) && this._isInlinePaletteViewport() && savedHidden)
    );
    this.dom.questionPaletteDrawer?.classList.remove("open");
    this.dom.paletteBackdrop?.classList.remove("open");
    this._setPausedState(false);
    this._updateTimerDisplay();
    this._renderExamQuestion(true);
    this._renderPalette();
    this._syncPaletteToggleUI();
    this._saveTestSnapshot(test, this.session.ownerId);
    this._persistDraft({ setActivePointer: true });
    this.onNavigateView("exam", { historyMode, testId: test.id });

    this.timerInterval = window.setInterval(() => this._tickTimer(), 1000);
  }

  resumeExamFromDraft(test, draft, { historyMode = "replace" } = {}) {
    if (!test || !draft || draft.submitted !== false) {
      this.startExam(test, this.selectedLang, { historyMode });
      return;
    }

    this._stopTimer();
    const rules = getTestRules(test);
    const totalSeconds = Number(draft.totalSeconds) > 0 ? Number(draft.totalSeconds) : rules.durationMinutes * 60;
    const qCount = test.questions.length;
    const currentIndex = Math.max(0, Math.min(qCount - 1, Number(draft.currentQuestionIndex) || 0));

    const states = test.questions.map((q, idx) => {
      const saved = draft.states?.[idx];
      const maxOpts = Array.isArray(q.options_en) ? q.options_en.length : 4;
      const rawSel = saved?.selectedIndex;
      const selectedIndex =
        typeof rawSel === "number" && Number.isInteger(rawSel) && rawSel >= 0 && rawSel < maxOpts ? rawSel : null;
      return {
        selectedIndex,
        visited: idx === currentIndex ? true : Boolean(saved?.visited),
        marked: Boolean(saved?.marked),
        timeSpentSeconds: Math.max(0, Number(saved?.timeSpentSeconds || 0))
      };
    });

    let remainingSeconds = Number(draft.remainingSeconds);
    if (!Number.isFinite(remainingSeconds)) remainingSeconds = totalSeconds;
    remainingSeconds = Math.max(0, Math.min(totalSeconds, Math.floor(remainingSeconds)));

    const isPaused = Boolean(draft.isPaused);
    if (!isPaused && Number.isFinite(Number(draft.savedAt))) {
      const elapsedWhileAway = Math.max(0, Math.floor((Date.now() - Number(draft.savedAt)) / 1000));
      if (elapsedWhileAway > 0) {
        const deducted = Math.min(remainingSeconds, elapsedWhileAway);
        remainingSeconds = Math.max(0, remainingSeconds - deducted);
        if (states[currentIndex]) {
          states[currentIndex].timeSpentSeconds += deducted;
        }
      }
    }

    const savedLang = normalizeLanguageCode(draft.selectedLang || CONFIG.features.defaultLanguage || "en");
    const { isRailway, isSsc } = this._applyCbtLayoutMode(test);
    this.session = {
      ownerId: draft.uid || this._draftOwnerId(),
      isRailway,
      isSsc,
      test,
      rules,
      lang: CONFIG.features.enableBilingual ? savedLang : "en",
      currentIndex,
      totalSeconds,
      remainingSeconds,
      isPaused,
      startedAt: Number(draft.startedAt) || Date.now(),
      lastTickAt: Date.now(),
      states
    };

    this._tickSaveCounter = 0;
    this.dom.examBrandBadge.textContent = CONFIG.branding.appName;
    this.dom.examTestTitle.textContent = test.title;
    if (this.dom.examLangSelect) {
      this.dom.examLangSelect.hidden = !CONFIG.features.enableBilingual;
    }
    this.dom.examBookmarkBtn.hidden = !CONFIG.features.enableBookmarks;

    const savedHidden = this._readInlinePalettePref();
    this.dom.examWorkspace?.classList.toggle(
      "is-palette-collapsed",
      Boolean((isRailway || isSsc) && this._isInlinePaletteViewport() && savedHidden)
    );
    this.dom.questionPaletteDrawer?.classList.remove("open");
    this.dom.paletteBackdrop?.classList.remove("open");
    this._setPausedState(isPaused);
    this._updateTimerDisplay();
    this._renderExamQuestion(false);
    this._renderPalette();
    this._syncPaletteToggleUI();
    this._saveTestSnapshot(test, this.session.ownerId);
    this._persistDraft({ setActivePointer: true });
    this.onNavigateView("exam", { historyMode, testId: test.id });
    document.documentElement.classList.remove("tp-resuming-exam");

    if (remainingSeconds <= 0) {
      window.setTimeout(() => this.finishExam(true), 60);
      return;
    }

    this.timerInterval = window.setInterval(() => this._tickTimer(), 1000);
  }

  abortSession({ clearActivePointer = true } = {}) {
    if (this.session) {
      this._recordElapsedForCurrent();
      this._persistDraft({ setActivePointer: false });
    }
    if (clearActivePointer) {
      this._clearActiveDraftPointer();
    }
    this._stopTimer();
    this.pendingAutoSubmit = false;
    this.session = null;
    document.body.classList.remove("is-railway-cbt", "is-ssc-cbt");
    if (this.dom.viewExam) {
      delete this.dom.viewExam.dataset.cbtMode;
      this.dom.viewExam.style.removeProperty("--ssc-zoom-scale");
    }
    this._setPausedState(false);
    this.dom.submitModal.hidden = true;
    this._togglePaletteDrawer(false, { syncHistory: false, persistPref: false });
    this.dom.examWorkspace?.classList.remove("is-palette-collapsed");
    document.body.classList.remove("is-railway-cbt", "is-ssc-cbt");
  }

  _stopTimer() {
    if (this.timerInterval) {
      window.clearInterval(this.timerInterval);
      this.timerInterval = null;
    }
  }

  _togglePause(forceState) {
    if (!this.session) return;
    const nextPaused = typeof forceState === "boolean" ? forceState : !this.session.isPaused;
    if (nextPaused === this.session.isPaused) return;

    if (nextPaused) {
      this._recordElapsedForCurrent();
      this.session.isPaused = true;
      this._togglePaletteDrawer(false, { persistPref: false });
    } else {
      this.session.isPaused = false;
      this.session.lastTickAt = Date.now();
    }

    this._setPausedState(nextPaused);
    this._persistDraft();
  }

  _updatePauseSummary() {
    if (!this.session) return;
    const total = Array.isArray(this.session.test?.questions) ? this.session.test.questions.length : 0;
    const counts = this._getPaletteCounts();
    const attempted = counts.answered + counts["answered-marked"];
    const unattempted = Math.max(0, total - attempted);
    if (this.dom.pauseAttemptedCount) this.dom.pauseAttemptedCount.textContent = String(attempted);
    if (this.dom.pauseUnattemptedCount) this.dom.pauseUnattemptedCount.textContent = String(unattempted);
    if (this.dom.pauseTotalCount) this.dom.pauseTotalCount.textContent = String(total);
  }

  _exitPausedToTestHub() {
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
    this.abortSession({ clearActivePointer: true });
    this.onNavigateView("dashboard", { preferHistoryBack: false });
    this.onNotify?.("Test paused & progress saved. You can resume anytime.");
  }

  _setPausedState(paused) {
    if (paused) {
      this._updatePauseSummary();
    }
    this.dom.examPauseBtn.classList.toggle("is-paused", paused);
    this.dom.examPauseBtn.setAttribute("aria-pressed", String(paused));
    this.dom.examPauseBtn.title = paused ? "Resume Exam" : "Pause Exam";
    this.dom.examPauseText.textContent = paused ? "Resume" : "Pause";
    this.dom.examTimerBox.classList.toggle("is-paused", paused);
    this.dom.railTimerWrap?.classList.toggle("is-paused", paused);
    this.dom.examWorkspace.classList.toggle("is-paused", paused);
    this.dom.examPauseOverlay.hidden = !paused;
    this.dom.mobilePaletteToggle.disabled = paused;
  }

  _tickTimer() {
    if (!this.session || this.session.isPaused) return;
    this.session.remainingSeconds -= 1;
    this._updateTimerDisplay();

    this._tickSaveCounter += 1;
    if (this._tickSaveCounter >= 2) {
      this._tickSaveCounter = 0;
      this._persistDraft();
    }

    if (this.session.remainingSeconds <= 0) {
      this.finishExam(true);
    }
  }

  _updateQuestionTimerDisplay() {
    if (!this.session || !this.dom.railQuestionTime) return;
    const st = this.session.states[this.session.currentIndex];
    const baseSec = Number(st?.timeSpentSeconds || 0);
    const liveDelta = this.session.isPaused
      ? 0
      : Math.max(0, Math.floor((Date.now() - Number(this.session.lastTickAt || Date.now())) / 1000));
    this.dom.railQuestionTime.textContent = formatTimeMMSS(baseSec + liveDelta);
  }

  _updateTimerDisplay() {
    if (!this.session) return;
    const rem = Math.max(0, Number(this.session.remainingSeconds || 0));
    this.dom.examTimerText.textContent = formatTimeMMSS(rem);

    const hours = Math.floor(rem / 3600);
    const mins = Math.floor((rem % 3600) / 60);
    const secs = rem % 60;
    if (this.dom.railTimerH) this.dom.railTimerH.textContent = String(hours).padStart(2, "0");
    if (this.dom.railTimerM) this.dom.railTimerM.textContent = String(mins).padStart(2, "0");
    if (this.dom.railTimerS) this.dom.railTimerS.textContent = String(secs).padStart(2, "0");

    const warnThreshold = CONFIG.markingDefaults.timerWarningSeconds ?? 60;
    const isDanger = rem > 0 && rem < warnThreshold;
    this.dom.examTimerBox.classList.toggle("timer-danger", isDanger);
    this.dom.railTimerWrap?.classList.toggle("timer-danger", isDanger);
    this._updateQuestionTimerDisplay();
  }

  _recordElapsedForCurrent() {
    if (!this.session || this.session.isPaused) return;
    const now = Date.now();
    const elapsed = Math.max(0, Math.round((now - this.session.lastTickAt) / 1000));
    this.session.states[this.session.currentIndex].timeSpentSeconds += elapsed;
    this.session.lastTickAt = now;
  }

  _classifyState(qState) {
    if (!qState.visited) return "not-visited";
    if (qState.marked && qState.selectedIndex !== null) return "answered-marked";
    if (qState.marked) return "marked";
    if (qState.selectedIndex !== null) return "answered";
    return "not-answered";
  }

  _getPaletteCounts() {
    const counts = {
      answered: 0,
      "not-answered": 0,
      marked: 0,
      "answered-marked": 0,
      "not-visited": 0
    };
    this.session.states.forEach((st) => {
      counts[this._classifyState(st)] += 1;
    });
    return counts;
  }

  _renderExamQuestion(animate = true) {
    const { test, currentIndex, lang, rules, states } = this.session;
    const question = test.questions[currentIndex];
    const qState = states[currentIndex];

    if (this.dom.examQNumCircle) {
      this.dom.examQNumCircle.textContent = String(currentIndex + 1);
    }
    if (this.dom.examMobileQHeading) {
      this.dom.examMobileQHeading.textContent = `Question No. ${currentIndex + 1}`;
    }
    this.dom.examQCounter.textContent = (this.session.isRailway || this.session.isSsc)
      ? `Question No. ${currentIndex + 1} of ${test.questions.length}`
      : `Question ${currentIndex + 1} of ${test.questions.length}`;
    this.dom.examQMarks.hidden = true;
    this.dom.examQMarks.textContent = "";

    const activeLang = CONFIG.features.enableBilingual ? normalizeLanguageCode(lang) : "en";
    if (this.dom.examLangSelect) {
      this.dom.examLangSelect.value = activeLang;
    }
    if (this.dom.railLangSelect) {
      this.dom.railLangSelect.value = activeLang;
    }
    this._updateQuestionTimerDisplay();

    this._syncBookmarkButton(test.id, question.id);

    const loc = getLocalizedQuestionData(question, activeLang, { testId: test.id });
    const renderLang = loc.actualLang;

    this._questionTranslateAbort?.abort();
    this._questionTranslateAbort = null;
    this._questionRenderToken = (this._questionRenderToken || 0) + 1;
    const renderToken = this._questionRenderToken;

    this.dom.examQuestionStem.classList.toggle("is-translating", Boolean(loc.needsTranslation));
    if (this.dom.examLangFallbackNote) {
      if (loc.needsTranslation) {
        const reqMeta = getLanguageMeta(loc.requestedLang);
        this.dom.examLangFallbackNote.classList.add("is-translating");
        this.dom.examLangFallbackNote.innerHTML = `<span class="tr-spinner" aria-hidden="true"></span><span>Translating to ${reqMeta.nativeLabel} (${reqMeta.label})...</span>`;
        this.dom.examLangFallbackNote.hidden = false;
      } else if (loc.usedFallback) {
        const reqMeta = getLanguageMeta(loc.requestedLang);
        const actMeta = getLanguageMeta(loc.actualLang);
        this.dom.examLangFallbackNote.classList.remove("is-translating");
        this.dom.examLangFallbackNote.textContent = `${reqMeta.label} (${reqMeta.nativeLabel}) translation isn't added to this question yet — showing ${actMeta.label}.`;
        this.dom.examLangFallbackNote.hidden = false;
      } else {
        this.dom.examLangFallbackNote.classList.remove("is-translating");
        this.dom.examLangFallbackNote.hidden = true;
        this.dom.examLangFallbackNote.textContent = "";
      }
    }

    this.dom.examQuestionStem.setAttribute("lang", renderLang);
    renderMathAwareText(this.dom.examQuestionStem, loc.prompt);
    const options = loc.options || [];

    this.dom.examOptionsList.innerHTML = "";
    options.forEach((optText, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `option-card${qState.selectedIndex === idx ? " selected" : ""}`;
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", String(qState.selectedIndex === idx));
      btn.innerHTML = `
        <span class="option-letter"><span class="opt-alpha">${OPTION_LETTERS[idx]}</span><span class="opt-num">${idx + 1}.</span></span>
        <span class="option-text"></span>
      `;
      const optLabel = btn.querySelector(".option-text");
      optLabel.setAttribute("lang", renderLang);
      renderMathAwareText(optLabel, optText);
      btn.addEventListener("click", () => {
        if (this.session?.isPaused) return;
        qState.selectedIndex = idx;
        playFeedbackTone(620, 35);
        this._updateOptionsSelectionUI();
        this._renderPalette();
        this._persistDraft();
      });
      this.dom.examOptionsList.appendChild(btn);
    });

    if (loc.needsTranslation) {
      const abortCtrl = new AbortController();
      this._questionTranslateAbort = abortCtrl;
      translateQuestionRuntime({
        testId: test.id,
        question,
        targetLang: activeLang,
        signal: abortCtrl.signal
      }).then((res) => {
        if (
          renderToken !== this._questionRenderToken ||
          !this.session ||
          this.session.test.id !== test.id ||
          this.session.currentIndex !== currentIndex ||
          this.session.lang !== activeLang
        ) {
          return;
        }
        this.dom.examQuestionStem.classList.remove("is-translating");

        if (res?.ok && res.prompt && Array.isArray(res.options)) {
          this.dom.examQuestionStem.setAttribute("lang", activeLang);
          renderMathAwareText(this.dom.examQuestionStem, res.prompt);
          const optLabels = this.dom.examOptionsList.querySelectorAll(".option-text");
          optLabels.forEach((lbl, idx) => {
            if (res.options[idx] !== undefined) {
              lbl.setAttribute("lang", activeLang);
              renderMathAwareText(lbl, res.options[idx]);
            }
          });
          if (this.dom.examLangFallbackNote) {
            this.dom.examLangFallbackNote.classList.remove("is-translating");
            this.dom.examLangFallbackNote.hidden = true;
            this.dom.examLangFallbackNote.textContent = "";
          }
          return;
        }

        if (res?.reason === "aborted") return;

        if (this.dom.examLangFallbackNote) {
          const reqMeta = getLanguageMeta(activeLang);
          const actMeta = getLanguageMeta(renderLang);
          this.dom.examLangFallbackNote.classList.remove("is-translating");
          if (res?.reason === "rate-limited") {
            this.dom.examLangFallbackNote.textContent = `${reqMeta.label} (${reqMeta.nativeLabel}) translation is temporarily rate-limited — showing ${actMeta.label}.`;
          } else if (res?.reason === "offline") {
            this.dom.examLangFallbackNote.textContent = `Offline: ${reqMeta.label} translation requires internet — showing ${actMeta.label}.`;
          } else {
            this.dom.examLangFallbackNote.textContent = `${reqMeta.label} (${reqMeta.nativeLabel}) translation unavailable right now — showing ${actMeta.label}.`;
          }
          this.dom.examLangFallbackNote.hidden = false;
        }
      });
    }

    this.dom.prevQuestionBtn.disabled = currentIndex === 0;
    const isLast = currentIndex === test.questions.length - 1;
    this.dom.saveNextBtn.textContent = isLast ? "Save Response" : "Save & Next";

    if (animate) {
      this.dom.examQuestionStage.classList.remove("slide-fade");
      void this.dom.examQuestionStage.offsetWidth;
      this.dom.examQuestionStage.classList.add("slide-fade");
    }
  }

  _updateOptionsSelectionUI() {
    const selected = this.session.states[this.session.currentIndex].selectedIndex;
    const cards = this.dom.examOptionsList.querySelectorAll(".option-card");
    cards.forEach((card, idx) => {
      const isSelected = idx === selected;
      card.classList.toggle("selected", isSelected);
      card.setAttribute("aria-checked", String(isSelected));
    });
  }

  _syncBookmarkButton(testId, questionId) {
    const bookmarked = authService.isBookmarked(testId, questionId);
    this.dom.examBookmarkBtn.setAttribute("aria-pressed", String(bookmarked));
    this.dom.examBookmarkBtn.querySelector("span").textContent = bookmarked ? "Bookmarked" : "Bookmark";
  }

  _renderPalette() {
    if (!this.session) return;
    const counts = this._getPaletteCounts();

    if (this.session.isRailway || this.session.isSsc) {
      this.dom.paletteSummary.innerHTML = `
        <div class="pal-stat-chip">
          <span class="pal-chip-label"><span class="pal-swatch pal-answered">${counts.answered}</span><span>Answered</span></span>
        </div>
        <div class="pal-stat-chip">
          <span class="pal-chip-label"><span class="pal-swatch pal-marked">${counts.marked}</span><span>Marked</span></span>
        </div>
        <div class="pal-stat-chip">
          <span class="pal-chip-label"><span class="pal-swatch pal-not-visited">${counts["not-visited"]}</span><span>Not Visited</span></span>
        </div>
        <div class="pal-stat-chip is-wide">
          <span class="pal-chip-label"><span class="pal-swatch pal-answered-marked">${counts["answered-marked"]}</span><span>Marked and answered</span></span>
        </div>
        <div class="pal-stat-chip is-wide">
          <span class="pal-chip-label"><span class="pal-swatch pal-not-answered">${counts["not-answered"]}</span><span>Not Answered</span></span>
        </div>
      `;
    } else {
      this.dom.paletteSummary.innerHTML = `
        <div class="pal-stat-chip"><span>Answered</span><strong class="mono-num">${counts.answered}</strong></div>
        <div class="pal-stat-chip"><span>Not Answered</span><strong class="mono-num">${counts["not-answered"]}</strong></div>
        <div class="pal-stat-chip"><span>Marked</span><strong class="mono-num">${counts.marked + counts["answered-marked"]}</strong></div>
        <div class="pal-stat-chip"><span>Not Visited</span><strong class="mono-num">${counts["not-visited"]}</strong></div>
      `;
    }

    if (this.dom.sscAnalysisBody && this.session.isSsc) {
      const secName = String(this.session.test.part || this.session.test.subject || this.session.test.folder || "PART-A").trim();
      const reviewTotal = counts.marked + counts["answered-marked"];
      const ansTotal = counts.answered + counts["answered-marked"];
      this.dom.sscAnalysisBody.innerHTML = `
        <tr>
          <td title="${secName}"><strong>${secName}</strong></td>
          <td class="mono-num ssc-td-ans">${ansTotal}</td>
          <td class="mono-num ssc-td-na">${counts["not-answered"]}</td>
          <td class="mono-num ssc-td-rev">${reviewTotal}</td>
          <td class="mono-num ssc-td-nv">${counts["not-visited"]}</td>
        </tr>
      `;
    }

    this.dom.paletteGrid.innerHTML = "";
    this.session.states.forEach((st, idx) => {
      const statusClass = `pal-${this._classifyState(st)}`;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `pal-btn ${statusClass}${idx === this.session.currentIndex ? " current" : ""}`;
      btn.textContent = String(idx + 1);
      btn.setAttribute("aria-label", `Question ${idx + 1}: ${this._classifyState(st)}`);
      btn.addEventListener("click", () => {
        this._jumpToQuestion(idx);
        if (!this._isInlinePaletteViewport()) {
          this._togglePaletteDrawer(false);
        }
      });
      this.dom.paletteGrid.appendChild(btn);
    });
    this._syncPaletteToggleUI();
  }

  _jumpToQuestion(index) {
    if (!this.session || this.session.isPaused) return;
    if (index < 0 || index >= this.session.test.questions.length) return;
    this._recordElapsedForCurrent();
    this.session.currentIndex = index;
    this.session.states[index].visited = true;
    this._renderExamQuestion(true);
    this._renderPalette();
    this._persistDraft();
  }

  _goToRelative(delta) {
    if (!this.session || this.session.isPaused) return;
    this._jumpToQuestion(this.session.currentIndex + delta);
  }

  _clearCurrentResponse() {
    if (!this.session || this.session.isPaused) return;
    const st = this.session.states[this.session.currentIndex];
    st.selectedIndex = null;
    st.marked = false;
    this._updateOptionsSelectionUI();
    this._renderPalette();
    this._persistDraft();
  }

  _saveAndNext() {
    if (!this.session || this.session.isPaused) return;
    const st = this.session.states[this.session.currentIndex];
    st.marked = false;
    playFeedbackTone(720, 40);
    if (this.session.currentIndex < this.session.test.questions.length - 1) {
      this._jumpToQuestion(this.session.currentIndex + 1);
    } else {
      this._renderPalette();
      this._persistDraft();
      this.onNotify("Response saved. Ready to submit when finished.");
    }
  }

  _markForReviewAndNext() {
    if (!this.session || this.session.isPaused) return;
    const st = this.session.states[this.session.currentIndex];
    st.marked = true;
    playFeedbackTone(480, 40);
    if (this.session.currentIndex < this.session.test.questions.length - 1) {
      this._jumpToQuestion(this.session.currentIndex + 1);
    } else {
      this._renderPalette();
      this._persistDraft();
    }
  }

  _readInlinePalettePref() {
    try {
      return sessionStorage.getItem(PALETTE_HIDDEN_KEY) === "1";
    } catch {
      return false;
    }
  }

  _writeInlinePalettePref(hidden) {
    try {
      sessionStorage.setItem(PALETTE_HIDDEN_KEY, hidden ? "1" : "0");
    } catch {
      // Ignore storage access errors
    }
  }

  _isInlinePaletteViewport() {
    if (typeof window === "undefined") return false;
    return Boolean((this.session?.isRailway || this.session?.isSsc) && window.innerWidth >= 1024);
  }

  _isPaletteCurrentlyVisible() {
    if (this._isInlinePaletteViewport()) {
      return !this.dom.examWorkspace?.classList.contains("is-palette-collapsed");
    }
    if (typeof window !== "undefined" && window.innerWidth >= 1024) {
      return true;
    }
    return Boolean(this.dom.questionPaletteDrawer?.classList.contains("open"));
  }

  _syncPaletteToggleUI() {
    if (this._isInlinePaletteViewport()) {
      const savedHidden = this._readInlinePalettePref();
      this.dom.examWorkspace?.classList.toggle("is-palette-collapsed", savedHidden);
    } else {
      this.dom.examWorkspace?.classList.remove("is-palette-collapsed");
    }

    const visible = this._isPaletteCurrentlyVisible();
    if (this.dom.mobilePaletteToggle) {
      this.dom.mobilePaletteToggle.setAttribute("aria-expanded", String(visible));
      this.dom.mobilePaletteToggle.classList.toggle("is-palette-open", visible);
    }
    if (this.dom.mobilePaletteToggleText) {
      if (!this._isInlinePaletteViewport() && (this.session?.isSsc || this.session?.isRailway)) {
        this.dom.mobilePaletteToggleText.textContent = visible ? "Hide" : "Palette";
      } else {
        this.dom.mobilePaletteToggleText.textContent = visible ? "Hide Palette" : "Show Palette";
      }
    }
    if (this.dom.markReviewNextBtn && this.session) {
      if (!this._isInlinePaletteViewport() && (this.session.isSsc || this.session.isRailway)) {
        this.dom.markReviewNextBtn.textContent = "Mark & Next";
      } else {
        this.dom.markReviewNextBtn.textContent = this.session.isSsc ? "Mark for Review" : "Mark for Review & Next";
      }
    }
    if (this.dom.mobilePaletteBadge && this.session) {
      const counts = this._getPaletteCounts();
      const answered = counts.answered + counts["answered-marked"];
      this.dom.mobilePaletteBadge.textContent = `${answered}/${this.session.test.questions.length}`;
    }
  }

  _togglePaletteDrawer(open, { syncHistory = true, persistPref = true } = {}) {
    if (this._isInlinePaletteViewport()) {
      this.dom.questionPaletteDrawer.classList.remove("open");
      this.dom.paletteBackdrop.classList.remove("open");
      const shouldCollapse = !open;
      if (persistPref) {
        this._writeInlinePalettePref(shouldCollapse);
      }
      this.dom.examWorkspace?.classList.toggle("is-palette-collapsed", shouldCollapse);
      this._syncPaletteToggleUI();
      return;
    }

    if (!open && syncHistory && this.onOverlayChange?.("palette", false)) {
      return;
    }
    this.dom.questionPaletteDrawer.classList.toggle("open", open);
    this.dom.paletteBackdrop.classList.toggle("open", open);
    this._syncPaletteToggleUI();
    if (open && syncHistory) {
      this.onOverlayChange?.("palette", true);
    }
  }

  _openSubmitModal({ syncHistory = true, replaceOverlay = false } = {}) {
    if (!this.session) return;
    const counts = this._getPaletteCounts();
    this.dom.submitSummaryGrid.innerHTML = `
      <div class="metric-box"><span>Answered</span><strong>${counts.answered + counts["answered-marked"]}</strong></div>
      <div class="metric-box"><span>Not Answered</span><strong>${counts["not-answered"]}</strong></div>
      <div class="metric-box"><span>Marked for Review</span><strong>${counts.marked + counts["answered-marked"]}</strong></div>
      <div class="metric-box"><span>Not Visited</span><strong>${counts["not-visited"]}</strong></div>
    `;
    this.dom.submitModal.hidden = false;
    if (syncHistory) {
      this.onOverlayChange?.("submit", true, { replaceOverlay });
    }
  }

  async finishExam(autoSubmitted = false) {
    if (!this.session) return;
    this._questionTranslateAbort?.abort();
    this._questionTranslateAbort = null;
    this._stopTimer();
    this._recordElapsedForCurrent();

    const ok = await requireOnlineForTest("submit your test", { onNotify: this.onNotify });
    if (!ok) {
      if (autoSubmitted) {
        this.pendingAutoSubmit = true;
      }
      return;
    }

    this.pendingAutoSubmit = false;
    this._setPausedState(false);
    this.dom.submitModal.hidden = true;
    this._togglePaletteDrawer(false, { persistPref: false });

    const { test, rules, states, totalSeconds, remainingSeconds, lang } = this.session;
    const totalTimeTaken = Math.max(1, totalSeconds - Math.max(0, remainingSeconds));

    const rawResponses = test.questions.map((q, idx) => {
      const st = states[idx];
      let outcome = "unattempted";
      if (st.selectedIndex !== null) {
        outcome = st.selectedIndex === q.correctIndex ? "correct" : "incorrect";
      }
      return {
        questionId: q.id,
        selectedIndex: st.selectedIndex,
        correctIndex: q.correctIndex,
        outcome,
        marked: st.marked,
        timeSpentSeconds: st.timeSpentSeconds
      };
    });

    const calc = calculateAttemptMetrics({ responses: rawResponses }, test);

    const sectionMeta = getSectionMeta(test.section || test.category);
    const attemptRecord = await authService.saveAttempt({
      testId: test.id,
      testTitle: test.title,
      section: sectionMeta.id,
      category: sectionMeta.id,
      totalQuestions: calc.totalQuestions,
      correct: calc.correct,
      incorrect: calc.incorrect,
      unattempted: calc.notAttempted,
      score: calc.score,
      maxScore: calc.maxScore,
      accuracy: calc.accuracy,
      timeTakenSeconds: totalTimeTaken,
      language: lang,
      autoSubmitted,
      responses: rawResponses
    });

    const completedTest = test;
    this._clearDraft(completedTest.id);
    this.session = null;
    document.body.classList.remove("is-railway-cbt", "is-ssc-cbt");
    if (this.dom.viewExam) {
      delete this.dom.viewExam.dataset.cbtMode;
      this.dom.viewExam.style.removeProperty("--ssc-zoom-scale");
    }
    this.analyticsLang = lang;
    if (this.onAttemptSaved) this.onAttemptSaved(attemptRecord);
    if (autoSubmitted) this.onNotify("Time is up! Test auto-submitted.");

    this.showAnalytics(attemptRecord, completedTest, { historyMode: "replace" });
  }

  /* -----------------------------------------------------------------------
   * Module D: Post-Test Analytics & Solution Review
   * --------------------------------------------------------------------- */
  showAnalytics(attempt, test, { historyMode = "push" } = {}) {
    if (!attempt || !test) {
      if (this.onNotify) this.onNotify("No analytics data available for this test yet.");
      this.onNavigateView("dashboard", { historyMode: "replace" });
      return;
    }

    this.activeAnalyticsAttempt = attempt;
    this.activeAnalyticsTest = test;
    this.solutionFilter = "all";
    this.analyticsLang = attempt.language || CONFIG.features.defaultLanguage || "en";

    const calc = calculateAttemptMetrics(attempt, test);
    const safeScore = calc.score;
    const safeMaxScore = calc.maxScore;
    const safeAccuracy = calc.accuracy;
    const safeCorrect = calc.correct;
    const safeIncorrect = calc.incorrect;
    const safeUnattempted = calc.notAttempted;
    const safeTotalQ = Math.max(1, calc.totalQuestions);

    try {
      this.dom.analyticsTestTitle.textContent = test.title || attempt.testTitle || "Mock Test";
      const dt = attempt.submittedAt ? new Date(attempt.submittedAt) : null;
      const dateStr = dt && !Number.isNaN(dt.getTime())
        ? dt.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })
        : "Just now";
      this.dom.analyticsTimestamp.textContent = `Completed ${dateStr} • Time taken: ${formatTimeMMSS(attempt.timeTakenSeconds)}`;
      if (this.dom.analyticsLangSelect) {
        this.dom.analyticsLangSelect.hidden = !CONFIG.features.enableBilingual;
        this.dom.analyticsLangSelect.value = normalizeLanguageCode(this.analyticsLang);
      }

      const authState = authService.getAuthState();
      this.dom.guestSyncBanner.hidden = !CONFIG.features.enableGoogleLogin || authState.isLoggedIn;

      // Score & Accuracy SVG Rings
      const scoreRatio = safeMaxScore > 0 ? Math.max(0, Math.min(1, safeScore / safeMaxScore)) : 0;
      const accRatio = Math.max(0, Math.min(1, safeAccuracy / 100));

      this.dom.ringScoreValue.textContent = formatMarks(safeScore);
      this.dom.ringScoreMax.textContent = `/ ${formatMarks(safeMaxScore)}`;
      this.dom.ringScorePercent.textContent = `${calc.scorePercent}% of max marks`;

      this.dom.ringAccuracyValue.textContent = `${formatMarks(safeAccuracy)}%`;
      this.dom.ringAccuracySub.textContent = `${safeCorrect} right of ${calc.totalAttempts} attempted`;

      this.dom.scoreRingFill.style.strokeDashoffset = String(RING_CIRCUMFERENCE);
      this.dom.accuracyRingFill.style.strokeDashoffset = String(RING_CIRCUMFERENCE);
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          if (this.dom.scoreRingFill) {
            this.dom.scoreRingFill.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - scoreRatio));
          }
          if (this.dom.accuracyRingFill) {
            this.dom.accuracyRingFill.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - accRatio));
          }
        });
      });

      const attemptedCount = calc.totalAttempts;
      const pctCorrect = (safeCorrect / safeTotalQ) * 100;
      const pctIncorrect = (safeIncorrect / safeTotalQ) * 100;
      const pctUnattempted = (safeUnattempted / safeTotalQ) * 100;

      this.dom.stackedProgressBar.innerHTML = `
        <div class="stacked-seg seg-correct" style="width:${pctCorrect}%" title="Correct: ${safeCorrect}"></div>
        <div class="stacked-seg seg-incorrect" style="width:${pctIncorrect}%" title="Incorrect: ${safeIncorrect}"></div>
        <div class="stacked-seg seg-unattempted" style="width:${pctUnattempted}%" title="Unattempted: ${safeUnattempted}"></div>
      `;

      this._applyLeaderboardUI = (lb) => {
        const pLabel = lb.totalParticipants === 1 ? "1 Participant" : `${lb.totalParticipants} Participants`;
        const topScope = lb.totalParticipants > 50 ? " • Showing Top 50" : "";
        this.dom.analyticsRankPill.textContent = `Rank #${lb.rank} • ${lb.percentile}%ile`;
        this.dom.breakdownStats.innerHTML = `
          <div class="metric-box tone-blue"><span>Score</span><strong>${formatMarks(safeScore)} / ${formatMarks(safeMaxScore)}</strong></div>
          <div class="metric-box tone-amber"><span>Rank</span><strong>#${lb.rank} / ${lb.totalParticipants}</strong></div>
          <div class="metric-box tone-violet"><span>Percentile</span><strong>${lb.percentile}%</strong></div>
          <div class="metric-box tone-emerald"><span>Accuracy</span><strong>${formatMarks(safeAccuracy)}%</strong></div>
          <div class="metric-box tone-sky"><span>Total Attempts</span><strong>${attemptedCount} / ${calc.totalQuestions}</strong></div>
          <div class="metric-box tone-emerald"><span>Total Correct</span><strong>${safeCorrect}</strong></div>
          <div class="metric-box tone-rose"><span>Total Incorrect</span><strong>${safeIncorrect}</strong></div>
          <div class="metric-box tone-neutral"><span>Not Attempted</span><strong>${safeUnattempted}</strong></div>
        `;
        this.dom.leaderboardSubtitle.textContent = `${test.title} • ${pLabel}${topScope}`;
        this.dom.leaderboardCohortBadge.textContent = `Your Rank: #${lb.rank} (${lb.percentile}%ile)`;
        renderLeaderboardRows(this.dom.analyticsLeaderboardList, lb, safeMaxScore);
      };

      this._applyLeaderboardUI(computeLeaderboard(attempt, test));

      const userAttemptsForTest = authService.getAttempts().filter((a) => a.testId === test.id).length || 1;
      this._analyticsLoadToken = (this._analyticsLoadToken || 0) + 1;
      const loadToken = this._analyticsLoadToken;
      authService
        .fetchLeaderboardSummary(test.id, {
          currentUserScore: safeScore,
          currentUserAccuracy: safeAccuracy,
          currentUserAttempts: userAttemptsForTest,
          currentUserTime: attempt.timeTakenSeconds ?? 0,
          includeCurrentUser: true
        })
        .then((remoteSummary) => {
          if (!remoteSummary || loadToken !== this._analyticsLoadToken || this.activeAnalyticsAttempt !== attempt) return;
          this._applyLeaderboardUI(computeLeaderboard(attempt, test, remoteSummary, { includeCurrentUser: true }));
        })
        .catch((err) => {
          console.warn("[TestPro Analytics] Leaderboard summary skipped:", err?.message || err);
        });

      this._renderSolutions();
    } catch (err) {
      console.error("[TestPro Analytics] Failed to render analytics:", err);
      if (this.dom.analyticsLeaderboardList) {
        this.dom.analyticsLeaderboardList.innerHTML = `<p class="muted-text" style="padding:10px 4px;">Unable to load detailed leaderboard right now.</p>`;
      }
      if (this.dom.solutionsList) {
        this.dom.solutionsList.innerHTML = `<div class="surface-card solution-card"><p class="muted-text">Unable to render solutions for this attempt.</p></div>`;
      }
    } finally {
      this.onNavigateView("analytics", { historyMode, testId: test.id });
    }
  }

  refreshLeaderboardIfActive() {
    if (!this.activeAnalyticsAttempt || !this.activeAnalyticsTest || !this._applyLeaderboardUI) return;
    const attempt = this.activeAnalyticsAttempt;
    const test = this.activeAnalyticsTest;
    const calc = calculateAttemptMetrics(attempt, test);
    const userAttemptsForTest = authService.getAttempts().filter((a) => a.testId === test.id).length || 1;
    this._analyticsLoadToken = (this._analyticsLoadToken || 0) + 1;
    const loadToken = this._analyticsLoadToken;
    authService
      .fetchLeaderboardSummary(test.id, {
        currentUserScore: calc.score,
        currentUserAccuracy: calc.accuracy,
        currentUserAttempts: userAttemptsForTest,
        currentUserTime: attempt.timeTakenSeconds ?? 0,
        includeCurrentUser: true
      })
      .then((remoteSummary) => {
        if (!remoteSummary || loadToken !== this._analyticsLoadToken || this.activeAnalyticsAttempt !== attempt) return;
        this._applyLeaderboardUI(computeLeaderboard(attempt, test, remoteSummary, { includeCurrentUser: true }));
      })
      .catch(() => { });
  }

  refreshAuthBanner() {
    if (!this.activeAnalyticsAttempt) return;
    const authState = authService.getAuthState();
    this.dom.guestSyncBanner.hidden = !CONFIG.features.enableGoogleLogin || authState.isLoggedIn;
  }

  _renderSolutions() {
    const attempt = this.activeAnalyticsAttempt;
    const test = this.activeAnalyticsTest;
    if (!attempt || !test) return;

    this.analyticsLang = normalizeLanguageCode(this.analyticsLang);
    if (this.dom.analyticsLangSelect) {
      this.dom.analyticsLangSelect.value = this.analyticsLang;
    }

    const safeResponses = Array.isArray(attempt.responses) ? attempt.responses : [];
    const safeQuestions = Array.isArray(test.questions) ? test.questions : [];
    const items = safeQuestions.map((q, idx) => {
      const resp = safeResponses.find((r) => String(r.questionId) === String(q.id)) || {
        selectedIndex: null,
        correctIndex: q.correctIndex,
        outcome: "unattempted",
        timeSpentSeconds: 0
      };
      return {
        index: idx + 1,
        question: q,
        response: resp,
        bookmarked: authService.isBookmarked(test.id, q.id)
      };
    });

    const counts = {
      all: items.length,
      correct: items.filter((i) => i.response.outcome === "correct").length,
      incorrect: items.filter((i) => i.response.outcome === "incorrect").length,
      unattempted: items.filter((i) => i.response.outcome === "unattempted").length,
      bookmarked: items.filter((i) => i.bookmarked).length
    };

    const filterDefs = [
      { key: "all", label: "All" },
      { key: "correct", label: "Correct" },
      { key: "incorrect", label: "Incorrect" },
      { key: "unattempted", label: "Unattempted" },
      { key: "bookmarked", label: "Bookmarked" }
    ];

    this.dom.solutionFilters.innerHTML = "";
    filterDefs.forEach((f) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `cat-tab${this.solutionFilter === f.key ? " active" : ""}`;
      btn.textContent = `${f.label} (${counts[f.key]})`;
      btn.addEventListener("click", () => {
        this.solutionFilter = f.key;
        this._renderSolutions();
      });
      this.dom.solutionFilters.appendChild(btn);
    });

    const filtered = items.filter((item) => {
      if (this.solutionFilter === "all") return true;
      if (this.solutionFilter === "bookmarked") return item.bookmarked;
      return item.response.outcome === this.solutionFilter;
    });

    this.dom.solutionsList.innerHTML = "";
    if (!filtered.length) {
      this.dom.solutionsList.innerHTML = `
        <div class="surface-card solution-card">
          <p class="muted-text">No questions match this filter.</p>
        </div>
      `;
      return;
    }

    this._solutionsTranslateAbort?.abort();
    this._solutionsTranslateAbort = null;
    this._solutionsRenderToken = (this._solutionsRenderToken || 0) + 1;
    const solToken = this._solutionsRenderToken;
    const solLang = this.analyticsLang;

    const pendingTranslations = [];

    filtered.forEach(({ index, question, response, bookmarked }) => {
      const card = document.createElement("article");
      card.className = "surface-card solution-card";

      const badgeMap = {
        correct: `<span class="badge badge-emerald">Correct</span>`,
        incorrect: `<span class="badge badge-rose">Incorrect</span>`,
        unattempted: `<span class="badge badge-neutral">Unattempted</span>`
      };

      const loc = getLocalizedQuestionData(question, solLang, { testId: test.id });
      const stemText = loc.prompt;
      const options = loc.options;
      const explanation = loc.explanation;
      const fallbackBadgeHtml = loc.needsTranslation
        ? `<span class="cbt-sol-fallback-note is-translating"><span class="tr-spinner" aria-hidden="true"></span>Translating...</span>`
        : loc.usedFallback
          ? `<span class="cbt-sol-fallback-note">Showing ${getLanguageMeta(loc.actualLang).label} (${getLanguageMeta(loc.requestedLang).label} unavailable)</span>`
          : "";

      card.innerHTML = `
        <div class="solution-card-head">
          <div class="q-meta-left">
            <strong class="mono-num">Q${index}</strong>
            ${badgeMap[response.outcome]}
            <span class="marks-pill mono-num">Time: ${response.timeSpentSeconds || 0}s</span>
            ${fallbackBadgeHtml}
          </div>
          <button type="button" class="bookmark-btn" aria-pressed="${bookmarked}" ${CONFIG.features.enableBookmarks ? "" : "hidden"}>
            <svg viewBox="0 0 20 20" fill="none" class="icon-18" aria-hidden="true">
              <path d="M5.5 3.5H14.5C15.05 3.5 15.5 3.95 15.5 4.5V16.8L10 13.4L4.5 16.8V4.5C4.5 3.95 4.95 3.5 5.5 3.5Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>
            </svg>
            <span>${bookmarked ? "Bookmarked" : "Bookmark"}</span>
          </button>
        </div>
        <p class="question-stem" style="margin:0; font-size:1.02rem;"></p>
        <div class="solution-options"></div>
        <div class="explanation-box">
          <strong>Explanation</strong>
          <div class="explanation-text"></div>
        </div>
      `;

      const solStem = card.querySelector(".question-stem");
      solStem.setAttribute("lang", loc.actualLang);
      renderMathAwareText(solStem, stemText);

      const solExp = card.querySelector(".explanation-text");
      solExp.setAttribute("lang", loc.actualLang);
      renderMathAwareText(solExp, explanation);

      const optGrid = card.querySelector(".solution-options");
      options.forEach((optText, optIdx) => {
        const div = document.createElement("div");
        const isCorrectOpt = optIdx === question.correctIndex;
        const isUserWrong = response.selectedIndex === optIdx && !isCorrectOpt;
        div.className = `sol-opt${isCorrectOpt ? " is-correct" : ""}${isUserWrong ? " is-wrong" : ""}`;
        div.innerHTML = `
          <strong class="mono-num">${OPTION_LETTERS[optIdx]}.</strong>
          <span class="sol-opt-label"></span>
        `;
        const optSpan = div.querySelector(".sol-opt-label");
        optSpan.setAttribute("lang", loc.actualLang);
        renderMathAwareText(optSpan, optText);
        optGrid.appendChild(div);
      });

      const bmBtn = card.querySelector(".bookmark-btn");
      bmBtn.addEventListener("click", async () => {
        await authService.toggleBookmark(test.id, question.id);
        this._renderSolutions();
      });

      this.dom.solutionsList.appendChild(card);

      if (loc.needsTranslation) {
        pendingTranslations.push({ card, question, actualLang: loc.actualLang });
      }
    });

    if (pendingTranslations.length) {
      const solAbort = new AbortController();
      this._solutionsTranslateAbort = solAbort;
      (async () => {
        for (const item of pendingTranslations) {
          if (solAbort.signal.aborted || solToken !== this._solutionsRenderToken || this.analyticsLang !== solLang) {
            break;
          }
          const res = await translateQuestionRuntime({
            testId: test.id,
            question: item.question,
            targetLang: solLang,
            signal: solAbort.signal
          });
          if (solAbort.signal.aborted || solToken !== this._solutionsRenderToken || this.analyticsLang !== solLang) {
            break;
          }
          const noteEl = item.card.querySelector(".cbt-sol-fallback-note");
          if (res?.ok && res.prompt && Array.isArray(res.options)) {
            const stemEl = item.card.querySelector(".question-stem");
            if (stemEl) {
              stemEl.setAttribute("lang", solLang);
              renderMathAwareText(stemEl, res.prompt);
            }
            const optEls = item.card.querySelectorAll(".sol-opt-label");
            optEls.forEach((lbl, optIdx) => {
              if (res.options[optIdx] !== undefined) {
                lbl.setAttribute("lang", solLang);
                renderMathAwareText(lbl, res.options[optIdx]);
              }
            });
            const expEl = item.card.querySelector(".explanation-text");
            if (expEl && res.explanation) {
              expEl.setAttribute("lang", solLang);
              renderMathAwareText(expEl, res.explanation);
            }
            noteEl?.remove();
          } else if (noteEl) {
            noteEl.classList.remove("is-translating");
            noteEl.textContent = `Showing ${getLanguageMeta(item.actualLang).label} (${getLanguageMeta(solLang).label} unavailable)`;
            if (res?.reason === "rate-limited" || res?.reason === "offline" || res?.reason === "network-or-cors") {
              // Avoid hammering further items in the list once rate-limited/offline
              const idx = pendingTranslations.indexOf(item);
              for (let j = idx + 1; j < pendingTranslations.length; j += 1) {
                const remNote = pendingTranslations[j].card.querySelector(".cbt-sol-fallback-note");
                if (remNote) {
                  remNote.classList.remove("is-translating");
                  remNote.textContent = `Showing ${getLanguageMeta(pendingTranslations[j].actualLang).label} (${getLanguageMeta(solLang).label} unavailable)`;
                }
              }
              break;
            }
          }
        }
      })();
    }
  }
}
