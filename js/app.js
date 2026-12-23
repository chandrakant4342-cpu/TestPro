/**
 * TestPro Core Application Orchestrator (js/app.js)
 * ---------------------------------------------------------------------------
 * Dynamically hydrates branding, Light/Dark CSS theme tokens, SSC & Railway
 * sections from js/config.js, loads data/tests.json, and coordinates views.
 */

import { CONFIG } from "./config.js";
import { authService, sanitizePublicName } from "./auth.js";
import { initGoogleAuthWithProfile, readCachedProfileForUid } from "./profile-auth.js";
import { initLandingGate } from "./landing-gate.js";
import {
  checkLiveConnectivity,
  initOnlineOnlyEnforcement,
  isAppOnline,
  refreshOnlineButtons,
  reportOffline,
  requireOnlineForTest
} from "./online-only.js";
import {
  ExamEngine,
  SCHEDULE_LOCK_ICON_SVG,
  calculateAttemptMetrics,
  computeLeaderboard,
  formatMarks,
  formatTimeMMSS,
  getLocalizedQuestionData,
  getLocalizedText,
  getSectionMeta,
  getSupportedLanguages,
  getTestRules,
  getTestScheduleLockState,
  hasNoNegativeMarking,
  normalizeLanguageCode,
  renderLeaderboardRows,
  renderMathAwareText,
  syncSegmentedSlider
} from "./exam.js";

const ATTEMPT_USERS_ICON_SVG = `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M7.5 9.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM13.5 8.5a2.5 2.5 0 1 0 0-5M2.5 16.5c0-2.5 2.2-4.2 5-4.2s5 1.7 5 4.2M13 12.6c2.1.3 4 1.6 4 3.9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

export function formatCompactAttemptCount(rawCount) {
  const n = Math.max(0, Math.floor(Number(rawCount) || 0));
  if (n >= 1000) {
    const kVal = n / 1000;
    const shortVal = kVal >= 100 ? Math.round(kVal).toString() : Number(kVal.toFixed(1)).toString();
    return `${shortVal}k attempts`;
  }
  const formatted = new Intl.NumberFormat("en-IN").format(n);
  return `${formatted} ${n === 1 ? "attempt" : "attempts"}`;
}

function deriveAutoDiVisual(promptEn = "", section = "") {
  const text = String(promptEn || "").trim();
  const sec = String(section || "").toLowerCase();
  if (!text || /data\s*sufficiency/i.test(text)) return null;
  const isDiContext =
    /data\s*(interpretation|analysis)/i.test(sec) ||
    /\b(pie\s*chart|following\s+table)\b/i.test(text);
  if (!isDiContext) return null;

  // Pattern 1: Explicit percentage share items in parentheses when prompt mentions pie chart (no derived values or summed totals)
  if (/pie\s*chart/i.test(text)) {
    const groupMatch = text.match(/\(([^()]*%[^()]*)\)/);
    if (groupMatch) {
      const slices = [];
      for (const part of groupMatch[1].split(",").map((s) => s.trim()).filter(Boolean)) {
        const m = part.match(/^([A-Za-z][A-Za-z0-9\s&/-]{1,34}?)\s*(?:=|:)?\s*(\d+(?:\.\d+)?)\s*%$/);
        if (m) {
          slices.push({
            label_en: m[1].trim(),
            label_hi: m[1].trim(),
            percentage: Number(m[2])
          });
        }
      }
      if (slices.length >= 2) {
        const totalMatch = text.match(/₹\s*([\d,]+)/);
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

  // Pattern 2: Semicolon-separated numeric series (e.g. "NR: 40,48,52,60; WR: 50,55,65,70")
  const blockMatch = text.match(/\(([^()]*;[^()]*)\)/);
  if (blockMatch) {
    const parts = blockMatch[1]
      .split(";")
      .map((p) => p.trim())
      .filter(Boolean);
    const parsedRows = [];
    for (const part of parts) {
      const rm = part.match(/^([A-Za-z0-9\s&.-]+?)[:\s]+([\d.,%\s]+)$/);
      if (!rm) continue;
      const vals = rm[2]
        .split(/[\s,]+/)
        .map((v) => v.trim())
        .filter(Boolean);
      if (vals.length >= 2) {
        parsedRows.push([rm[1].trim(), ...vals]);
      }
    }
    if (parsedRows.length >= 2 && parsedRows.every((r) => r.length === parsedRows[0].length)) {
      const colCount = parsedRows[0].length;
      const columnsEn = ["Category", ...Array.from({ length: colCount - 1 }, (_, i) => `Value ${i + 1}`)];
      const columnsHi = ["श्रेणी", ...Array.from({ length: colCount - 1 }, (_, i) => `मान ${i + 1}`)];
      return {
        type: "table",
        title_en: "Data Table",
        title_hi: "डेटा तालिका",
        columns_en: columnsEn,
        columns_hi: columnsHi,
        rows: parsedRows
      };
    }
  }

  return null;
}

export function normalizeModularTestSet(rawSet, defaults = {}) {
  if (!rawSet || (!rawSet.id && !rawSet.test_id)) return null;

  const sourcePath = String(defaults.sourcePath || rawSet._sourcePath || "").trim().toLowerCase();
  const pathSectionHint = sourcePath.includes("/state-exams/")
    ? "state-exams"
    : sourcePath.includes("/railway/")
      ? "railway"
      : sourcePath.includes("/ssc/")
        ? "ssc"
        : "";
  const stateFolderMatch = sourcePath.match(/\/state-exams\/([^/]+)\//i);
  const pathExamFolderHint = stateFolderMatch ? stateFolderMatch[1].toLowerCase() : "";
  const pathSubHint = sourcePath.includes("/ssc-cgl/")
    ? "ssc-cgl"
    : sourcePath.includes("/ssc-chsl/")
      ? "ssc-chsl"
      : sourcePath.includes("/ssc-mts/")
        ? "ssc-mts"
        : sourcePath.includes("/ssc-cpo/")
          ? "ssc-cpo"
          : sourcePath.includes("/ssc-gd/")
            ? "ssc-gd"
            : sourcePath.includes("/ssc-steno/")
              ? "ssc-steno"
              : sourcePath.includes("/ssc-je/")
                ? "ssc-je"
                : sourcePath.includes("/rrb-ntpc/")
                  ? "rrb-ntpc"
                  : sourcePath.includes("/rrb-alp/")
                    ? "rrb-alp"
                    : sourcePath.includes("/rpf-constable/")
                      ? "rpf-constable"
                      : sourcePath.includes("/group-d/")
                        ? "group-d"
                        : sourcePath.includes("/full-mock/")
                          ? "full-mock"
                          : sourcePath.includes("/sectional/")
                            ? "sectional-test"
                            : sourcePath.includes("/polity/")
                              ? "polity"
                              : sourcePath.includes("/science/")
                                ? "science"
                                : sourcePath.includes("/current-affairs/")
                                  ? "current-affairs"
                                  : "";

  const rawSec = String(rawSet.parent_category || rawSet.section || "").trim().toLowerCase();
  const rawExam = String(rawSet.exam || rawSet.examCategory || rawSet.examType || rawSet.category || "").trim().toLowerCase();
  const isRailwayByMeta = /\b(railway|rrb|rrc|ntpc|station\s*master|group\s*d|alp|technician)\b/i.test(`${rawSec} ${rawExam}`);
  const isStateByMeta = /\b(state[\s_-]*exams?|up[\s_-]*police|upsi|upprpb|upsssc)\b/i.test(`${rawSec} ${rawExam}`);
  const isSscByMeta = /\b(ssc|cgl|chsl|mts|cpo|steno)\b/i.test(`${rawSec} ${rawExam}`);
  const resolvedSecInput =
    defaults.section ||
    pathSectionHint ||
    (rawSec === "ssc" || rawSec === "railway" || rawSec === "state-exams" ? rawSec : "") ||
    (isRailwayByMeta ? "railway" : isStateByMeta ? "state-exams" : isSscByMeta ? "ssc" : "ssc");
  const sectionMeta = getSectionMeta(resolvedSecInput);
  const sectionId = sectionMeta.id;
  const examFolder = String(
    rawSet.examFolder ||
    rawSet.parentFolder ||
    defaults.examFolder ||
    pathExamFolderHint ||
    (sectionId === "state-exams" && /\b(up[\s_-]*police|upsi|upprpb)\b/i.test(`${rawExam} ${rawSet.folder || ""} ${rawSet.category || ""} ${rawSet.title || rawSet.test_title || ""}`)
      ? "up-police"
      : "")
  )
    .trim()
    .toLowerCase();

  const examWiseFullMockFolders = new Set([
    "ssc-cgl",
    "ssc-chsl",
    "ssc-mts",
    "ssc-cpo",
    "ssc-gd",
    "ssc-steno",
    "ssc-je",
    "rrb-ntpc",
    "rrb-alp",
    "rpf-constable",
    "group-d"
  ]);
  const rawSub = String(
    (examWiseFullMockFolders.has(pathSubHint) ? pathSubHint : "") ||
    rawSet.subSection || rawSet.subfolder || defaults.subSection || pathSubHint || rawSet.folder || rawSet.subject || "sectional-test"
  )
    .trim()
    .toLowerCase();
  const subSectionMap = {
    economy: "economics",
    "static-gk": "static",
    "static gk": "static",
    "current affairs": "current-affairs",
    "full mock": "full-mock",
    "full mocks": "full-mock",
    "full-length mock": "full-mock",
    "full length mock": "full-mock",
    fullmock: "full-mock",
    sectional: "sectional-test",
    "sectional test": "sectional-test",
    "railway sectional test": "sectional-test"
  };
  let subSection = subSectionMap[rawSub] || rawSub;
  if (subSection === "full-mock" && sectionId !== "state-exams") {
    const titleHay = `${rawExam} ${rawSet.title || rawSet.test_title || ""} ${rawSet.category || ""}`;
    if (sectionId === "ssc") {
      subSection = "ssc-cgl";
    } else if (sectionId === "railway") {
      if (/\balp\b/i.test(titleHay)) subSection = "rrb-alp";
      else if (/\brpf\b/i.test(titleHay)) subSection = "rpf-constable";
      else if (/\bgroup[\s_-]*d\b/i.test(titleHay)) subSection = "group-d";
      else subSection = "rrb-ntpc";
    }
  }
  const group =
    rawSet.group ||
    defaults.group ||
    (subSection === "science"
      ? "science"
      : subSection === "sectional-test"
        ? "sectional"
        : subSection === "full-mock" || examWiseFullMockFolders.has(subSection)
          ? "full-mock"
          : "gk");

  const noNegMarking = hasNoNegativeMarking({
    ...rawSet,
    section: sectionId,
    examFolder,
    sourcePath,
    negative_marking_enabled: rawSet.negative_marking_enabled ?? defaults.negative_marking_enabled,
    negative_marking: rawSet.negative_marking ?? defaults.negative_marking
  });
  const defaultPos = defaults.marking?.correct ?? defaults.positiveMarks ?? sectionMeta.marking?.positiveMarks ?? 2;
  const defaultNeg = noNegMarking
    ? 0
    : Math.abs(
      defaults.marking?.wrong ?? defaults.negativeMarks ?? sectionMeta.marking?.negativeMarks ?? 0.5
    );
  const positiveMarks = Number(rawSet.positiveMarks ?? rawSet.positive_marking ?? rawSet.marking?.correct ?? defaultPos);
  const negativeMarks = noNegMarking
    ? 0
    : Math.abs(Number(rawSet.negativeMarks ?? rawSet.negative_marking ?? rawSet.marking?.wrong ?? defaultNeg));
  const durationMinutes = Number(
    rawSet.durationMinutes ?? rawSet.duration_minutes ?? defaults.defaultDurationMinutes ?? sectionMeta.marking?.durationMinutes ?? 20
  );

  let rawQuestions = Array.isArray(rawSet.questions) ? rawSet.questions : [];
  let normalizedSections = null;
  if (Array.isArray(rawSet.sections) && rawSet.sections.length > 0) {
    let cursor = 0;
    const flattened = [];
    normalizedSections = rawSet.sections.map((sec, sIdx) => {
      const secQs = Array.isArray(sec.questions) ? sec.questions : [];
      const secLabel = String(sec.sectionName || sec.name || `Section ${sIdx + 1}`);
      const hasRange = Array.isArray(sec.question_range) && sec.question_range.length >= 2;
      const rangeStart = hasRange ? Math.max(0, Number(sec.question_range[0]) - 1) : null;
      const rangeEnd = hasRange ? Math.max(rangeStart, Number(sec.question_range[1]) - 1) : null;
      const count = Number.isFinite(Number(sec.questionCount ?? sec.question_count))
        ? Number(sec.questionCount ?? sec.question_count)
        : hasRange
          ? Math.max(0, rangeEnd - rangeStart + 1)
          : secQs.length;
      const startIndex = Number.isFinite(Number(sec.startIndex))
        ? Number(sec.startIndex)
        : hasRange
          ? rangeStart
          : Number.isFinite(Number(sec.startQuestion))
            ? Math.max(0, Number(sec.startQuestion) - 1)
            : cursor;
      const endIndex = Number.isFinite(Number(sec.endIndex))
        ? Number(sec.endIndex)
        : hasRange
          ? rangeEnd
          : Number.isFinite(Number(sec.endQuestion))
            ? Math.max(startIndex, Number(sec.endQuestion) - 1)
            : Math.max(startIndex, startIndex + count - 1);
      if (!rawQuestions.length && secQs.length) {
        secQs.forEach((sq) => {
          const optsList = Array.isArray(sq.options) ? sq.options : [];
          const resolvedIdx =
            sq.correctIndex ??
            sq.answer ??
            (sq.correctOption !== undefined && optsList.length
              ? Math.max(0, optsList.indexOf(String(sq.correctOption)))
              : 0);
          flattened.push({
            ...sq,
            id: sq.id ?? sq.qNo ?? flattened.length + 1,
            section: sq.section || secLabel,
            subject: sq.subject || secLabel,
            question_en: sq.question_en ?? sq.question ?? "",
            options_en: Array.isArray(sq.options_en) ? sq.options_en : optsList,
            explanation_en: sq.explanation_en ?? sq.explanation ?? "",
            correctIndex: resolvedIdx
          });
        });
      }
      cursor = endIndex + 1;
      return {
        sectionId: String(sec.sectionId || `SEC_${sIdx + 1}`),
        partLabel: String(sec.partLabel || `PART-${String.fromCharCode(65 + sIdx)}`),
        sectionName: secLabel,
        questionCount: count || Math.max(0, endIndex - startIndex + 1),
        maxMarks: Number(sec.maxMarks || (count || Math.max(0, endIndex - startIndex + 1)) * positiveMarks),
        timerSeconds: Number(sec.timerSeconds || rawSet.sectionalTimerRule?.durationSecondsPerSection || 900),
        strictTimer: sec.strictTimer !== false,
        lockAfterTimeout: sec.lockAfterTimeout !== false,
        allowRevisitAfterSubmit: Boolean(sec.allowRevisitAfterSubmit),
        startIndex,
        endIndex
      };
    });
    if (!rawQuestions.length && flattened.length) {
      rawQuestions = flattened;
    }
  }
  const langList = getSupportedLanguages();
  const questions = rawQuestions.map((q, idx) => {
    const qEn = q.question_en ?? q.question ?? q.en?.prompt ?? q.en?.question ?? "";
    const qHi = q.question_hi ?? q.hi?.prompt ?? q.hi?.question ?? qEn;
    const optMap =
      q.options && !Array.isArray(q.options) && typeof q.options === "object" ? q.options : null;
    const optKeys = optMap
      ? ["A", "B", "C", "D"].filter((k) => k in optMap).concat(
        Object.keys(optMap).filter((k) => !["A", "B", "C", "D"].includes(k))
      )
      : [];
    const mapLangOpts = (prefLang) =>
      optKeys.map((k) => {
        const entry = optMap[k];
        if (entry && typeof entry === "object") {
          return String(entry[prefLang] ?? entry.en ?? entry.hi ?? "");
        }
        return String(entry ?? "");
      });
    const optsEn = Array.isArray(q.options_en)
      ? q.options_en
      : Array.isArray(q.options)
        ? q.options
        : optMap
          ? mapLangOpts("en")
          : Array.isArray(q.en?.options)
            ? q.en.options
            : [];
    const optsHi = Array.isArray(q.options_hi)
      ? q.options_hi
      : optMap
        ? mapLangOpts("hi")
        : Array.isArray(q.hi?.options)
          ? q.hi.options
          : optsEn;
    const expEn = q.explanation_en ?? (typeof q.explanation === "string" ? q.explanation : q.explanation?.en) ?? "";
    const expHi = q.explanation_hi ?? (typeof q.explanation === "object" ? q.explanation?.hi : undefined) ?? expEn;
    const letterKey = String(q.correct_option ?? q.correctOptionKey ?? "").trim().toUpperCase();
    const letterIdx =
      letterKey && optKeys.length > 0
        ? optKeys.indexOf(letterKey)
        : ["A", "B", "C", "D"].indexOf(letterKey);
    const rawCorrectOpt = q.correctOption !== undefined ? optsEn.indexOf(String(q.correctOption)) : -1;
    const correctIdx = Number(
      q.correctIndex ?? q.answer ?? (letterIdx >= 0 ? letterIdx : rawCorrectOpt >= 0 ? rawCorrectOpt : 0)
    );

    const translations = {};
    const extraLangFields = {};
    langList.forEach(({ code }) => {
      const flatQ = q[`question_${code}`];
      const flatO = q[`options_${code}`];
      const flatE = q[`explanation_${code}`];
      const nested = q[code] && typeof q[code] === "object" ? q[code] : null;
      const trans = q.translations?.[code] && typeof q.translations[code] === "object" ? q.translations[code] : null;
      const expMapVal = q.explanation && typeof q.explanation === "object" ? q.explanation[code] : undefined;

      const resolvedPrompt = flatQ ?? nested?.prompt ?? nested?.question ?? trans?.prompt ?? trans?.question;
      const resolvedOpts = Array.isArray(flatO)
        ? flatO
        : optMap && (code === "en" || code === "hi")
          ? mapLangOpts(code)
          : Array.isArray(nested?.options)
            ? nested.options
            : Array.isArray(trans?.options)
              ? trans.options
              : null;
      const resolvedExp = flatE ?? expMapVal ?? nested?.explanation ?? trans?.explanation;

      if (resolvedPrompt !== undefined || (resolvedOpts && resolvedOpts.length) || resolvedExp !== undefined) {
        translations[code] = {
          prompt: resolvedPrompt !== undefined ? String(resolvedPrompt) : "",
          options: resolvedOpts ? resolvedOpts.map((o) => String(o)) : [],
          explanation: resolvedExp !== undefined ? String(resolvedExp) : ""
        };
        if (code !== "en" && code !== "hi") {
          extraLangFields[`question_${code}`] = translations[code].prompt;
          extraLangFields[`options_${code}`] = translations[code].options;
          extraLangFields[`explanation_${code}`] = translations[code].explanation;
        }
      }
    });

    const qSection = String(q.section || q.subject || q.topic || "").trim();
    const isEnglishOnly = Boolean(
      q.englishOnly ||
      (String(rawSet.id || "") === "ssc-cgl-tier-1-full-mock-2" && /english comprehension/i.test(qSection))
    );
    const secLangRule = String(rawSet.section_languages?.[qSection] || "").trim().toLowerCase();
    const isHindiOnly = Boolean(
      !isEnglishOnly &&
      (q.hindiOnly ||
        String(q.language_lock || "").trim().toLowerCase() === "hi" ||
        secLangRule === "hi" ||
        secLangRule === "hi_only" ||
        (rawSet.language_mode === "mixed_hi_section_lock" && /general hindi|सामान्य हिंदी/i.test(qSection)))
    );
    const normalizedQuestion = {
      id: q.id ?? idx + 1,
      section: qSection,
      ...(isEnglishOnly ? { englishOnly: true } : {}),
      ...(isHindiOnly ? { hindiOnly: true, language_lock: "hi" } : {}),
      question_en: isHindiOnly ? String(qHi) : String(qEn),
      question_hi: isEnglishOnly ? String(qEn) : String(qHi),
      options_en: (isHindiOnly ? optsHi : optsEn).map((o) => String(o)),
      options_hi: (isEnglishOnly ? optsEn : optsHi).map((o) => String(o)),
      correctIndex: Number.isFinite(correctIdx) ? correctIdx : 0,
      explanation_en: isHindiOnly ? String(expHi) : String(expEn),
      explanation_hi: isEnglishOnly ? String(expEn) : String(expHi),
      ...(isEnglishOnly || isHindiOnly ? {} : extraLangFields),
      translations: isEnglishOnly && translations.en
        ? { en: translations.en }
        : isHindiOnly && translations.hi
          ? { hi: translations.hi }
          : translations
    };
    if (q.diTable && typeof q.diTable === "object") {
      normalizedQuestion.diTable = q.diTable;
    }
    if (q.hasPieChart) {
      normalizedQuestion.hasPieChart = true;
    }
    if (q.pieChart && typeof q.pieChart === "object") {
      normalizedQuestion.pieChart = q.pieChart;
    }
    if (q.visual && typeof q.visual === "object") {
      normalizedQuestion.visual = q.visual;
    }
    if (Array.isArray(q.visuals) && q.visuals.length > 0) {
      normalizedQuestion.visuals = q.visuals;
    }
    if (!normalizedQuestion.visual && !normalizedQuestion.visuals && !normalizedQuestion.diTable && !normalizedQuestion.pieChart) {
      const autoVisual = deriveAutoDiVisual(qEn, normalizedQuestion.section);
      if (autoVisual) {
        normalizedQuestion.visual = autoVisual;
      }
    }
    return normalizedQuestion;
  });

  return {
    ...rawSet,
    id: String(rawSet.id || rawSet.test_id),
    title: String(rawSet.title || rawSet.test_title || rawSet.id || rawSet.test_id),
    section: sectionId,
    ...(examFolder ? { examFolder } : {}),
    category: rawSet.category || sectionMeta.label,
    group,
    subSection,
    durationMinutes: Number.isFinite(durationMinutes) && durationMinutes > 0 ? durationMinutes : 20,
    positiveMarks: Number.isFinite(positiveMarks) ? positiveMarks : defaultPos,
    negativeMarks: noNegMarking ? 0 : (Number.isFinite(negativeMarks) ? negativeMarks : defaultNeg),
    negative_marking: noNegMarking ? 0 : (Number.isFinite(negativeMarks) ? negativeMarks : defaultNeg),
    negative_marking_enabled: !noNegMarking,
    ...(normalizedSections ? { sections: normalizedSections } : {}),
    ...(rawSet.sectionalTimerRule ? { sectionalTimerRule: rawSet.sectionalTimerRule } : {}),
    questions
  };
}

export class TestProApp {
  constructor() {
    this.tests = [];
    this.sectionStructures = {};
    this.subjectIndexes = CONFIG.data?.subjectIndexPaths || {};
    this._subjectIndexCache = new Map();
    this._subjectIndexInFlight = new Map();
    this._loadedTestFilePaths = new Set();
    this.testsLoaded = false;
    this.activeSectionId = (CONFIG.sections && CONFIG.sections[0]?.id) || "ssc";
    this.activeExamFolderId = null;
    this.activeSubSectionId = "sectional-test";
    this.currentView = "dashboard";
    this.hubTab = "history";
    this.deferredInstallPrompt = null;
    this.profileMenuOpen = null;
    this.dashSearchQuery = "";
    this.currentTheme = this._resolveInitialTheme();
    this.displayedStats = null;
    this.profileAuth = null;
    this.currentProfile = null;
    this.landingGate = null;
    this.onlineGuard = null;
    this._isRestoringFromHistory = false;
    this._historyReady = false;
    this._initialAuthResolved = false;
    this.authLoading = true;
    this.attemptLoading = false;
    this._activeTestId = null;
    this._activeAttemptId = null;
    this._unlockTimerId = null;

    this._cacheDom();
    this._applyTheme(this.currentTheme, false);
    this._applyConfig();
    this._bindGlobalEvents();

    this.examEngine = new ExamEngine({
      onNavigateView: (view, options) => this.navigateView(view, options),
      onAttemptSaved: () => this._refreshDashboardData(),
      onNotify: (msg) => this.showToast(msg),
      onRequestGoogleLogin: () => this.handleGoogleSignIn(),
      onOverlayChange: (name, isOpen, options) => this._handleOverlayHistory(name, isOpen, options),
      onOpenInfoModal: (title, html) => this.openInfoModal(title, html)
    });
  }

  _cacheDom() {
    this.dom = {
      navbar: document.getElementById("appNavbar"),
      brandHomeBtn: document.getElementById("brandHomeBtn"),
      brandLogoIcon: document.getElementById("brandLogoIcon"),
      brandName: document.getElementById("brandName"),
      brandSubtext: document.getElementById("brandSubtext"),
      themeToggleBtn: document.getElementById("themeToggleBtn"),
      examThemeToggleBtn: document.getElementById("examThemeToggleBtn"),
      installAppBtn: document.getElementById("installAppBtn"),
      authSlot: document.getElementById("authSlot"),
      authUserContainer: document.getElementById("authUserContainer"),
      navbarProfileWrap: document.getElementById("navbarProfileWrap"),
      navbarProfileChip: document.getElementById("navbarProfileChip"),
      chipAvatar: document.getElementById("chipAvatar"),
      chipName: document.getElementById("chipName"),
      navbarProfileMenu: document.getElementById("navbarProfileMenu"),
      menuUpdateProfileBtn: document.getElementById("menuUpdateProfileBtn"),
      examCandidateBadge: document.getElementById("examCandidateBadge"),
      examCandidateBadgeBtn: document.getElementById("examCandidateBadgeBtn"),
      examBadgeAvatar: document.getElementById("examBadgeAvatar"),
      examBadgeName: document.getElementById("examBadgeName"),
      railPaletteAvatar: document.getElementById("railPaletteAvatar"),
      railPaletteName: document.getElementById("railPaletteName"),
      sscCenterCandidateName: document.getElementById("sscCenterCandidateName"),
      sscHeaderAvatar: document.getElementById("sscHeaderAvatar"),
      examProfileMenu: document.getElementById("examProfileMenu"),
      examMenuUpdateProfileBtn: document.getElementById("examMenuUpdateProfileBtn"),
      examMenuLogoutBtn: document.getElementById("examMenuLogoutBtn"),
      googleLoginBtn: document.getElementById("googleLoginBtn"),
      heroGoogleLoginBtn: document.getElementById("heroGoogleLoginBtn"),
      logoutBtn: document.getElementById("logoutBtn"),

      categoryTabs: document.getElementById("categoryTabs"),
      subSectionFolders: document.getElementById("subSectionFolders"),
      testsCountLabel: document.getElementById("testsCountLabel"),
      testsGrid: document.getElementById("testsGrid"),

      views: {
        dashboard: document.getElementById("viewDashboard"),
        instructions: document.getElementById("viewInstructions"),
        exam: document.getElementById("viewExam"),
        analytics: document.getElementById("viewAnalytics"),
        myAnalytics: document.getElementById("viewMyAnalytics")
      },

      myAnalyticsBackBtn: document.getElementById("myAnalyticsBackBtn"),
      myHubTabsWrap: document.querySelector(".my-hub-tabs"),
      myHubContent: document.getElementById("myHubContent"),

      anSidebar: document.getElementById("anSidebar"),
      anSidebarBackdrop: document.getElementById("anSidebarBackdrop"),
      anSidebarToggleBtn: document.getElementById("anSidebarToggleBtn"),
      anBrandBtn: document.getElementById("anBrandBtn"),
      anSettingsBtn: document.getElementById("anSettingsBtn"),
      anHelpBtn: document.getElementById("anHelpBtn"),
      anCollapseSidebarBtn: document.getElementById("anCollapseSidebarBtn"),
      analyticsThemeToggleBtn: document.getElementById("analyticsThemeToggleBtn"),
      anNotifyBtn: document.getElementById("anNotifyBtn"),
      anNotifyBadge: document.getElementById("anNotifyBadge"),
      anProfileWrap: document.getElementById("anProfileWrap"),
      anProfileBtn: document.getElementById("anProfileBtn"),
      anProfileAvatar: document.getElementById("anProfileAvatar"),
      anProfileName: document.getElementById("anProfileName"),
      anProfileMenu: document.getElementById("anProfileMenu"),
      anMenuProfileBtn: document.getElementById("anMenuProfileBtn"),
      anMenuLogoutBtn: document.getElementById("anMenuLogoutBtn"),
      anSearchInput: document.getElementById("anSearchInput"),

      dashUnlockedShell: document.getElementById("dashUnlockedShell"),
      dashSidebar: document.getElementById("dashSidebar"),
      dashSidebarBackdrop: document.getElementById("dashSidebarBackdrop"),
      dashSidebarToggleBtn: document.getElementById("dashSidebarToggleBtn"),
      dashBrandBtn: document.getElementById("dashBrandBtn"),
      dashBreadHomeBtn: document.getElementById("dashBreadHomeBtn"),
      dashBreadcrumbExam: document.getElementById("dashBreadcrumbExam"),
      dashSearchInput: document.getElementById("dashSearchInput"),
      dashNotifyBtn: document.getElementById("dashNotifyBtn"),
      dashNotifyBadge: document.getElementById("dashNotifyBadge"),
      dashThemeToggleBtn: document.getElementById("dashThemeToggleBtn"),
      dashProfileWrap: document.getElementById("dashProfileWrap"),
      dashProfileBtn: document.getElementById("dashProfileBtn"),
      dashProfileAvatar: document.getElementById("dashProfileAvatar"),
      dashProfileName: document.getElementById("dashProfileName"),
      dashProfileMenu: document.getElementById("dashProfileMenu"),
      dashMenuProfileBtn: document.getElementById("dashMenuProfileBtn"),
      dashMenuLogoutBtn: document.getElementById("dashMenuLogoutBtn"),
      dashSettingsBtn: document.getElementById("dashSettingsBtn"),
      dashHelpBtn: document.getElementById("dashHelpBtn"),
      dashCollapseSidebarBtn: document.getElementById("dashCollapseSidebarBtn"),
      dashSideUserBtn: document.getElementById("dashSideUserBtn"),
      dashSideAvatar: document.getElementById("dashSideAvatar"),
      dashSideUserName: document.getElementById("dashSideUserName"),

      infoModal: document.getElementById("infoModal"),
      infoModalTitle: document.getElementById("infoModalTitle"),
      infoModalBody: document.getElementById("infoModalBody"),
      infoModalCloseBtn: document.getElementById("infoModalCloseBtn"),
      noInternetScreen: document.getElementById("noInternetScreen"),
      noInternetRetryBtn: document.getElementById("noInternetRetryBtn"),
      toastContainer: document.getElementById("toastContainer")
    };
  }

  _resolveInitialTheme() {
    const key = CONFIG.features.themeStorageKey || "testpro_theme";
    try {
      const saved = localStorage.getItem(key);
      if (saved === "light" || saved === "dark") return saved;
    } catch {
      // Ignore storage access restrictions
    }
    if (CONFIG.features.defaultTheme === "dark" || CONFIG.features.defaultTheme === "light") {
      return CONFIG.features.defaultTheme;
    }
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    return prefersDark ? "dark" : "light";
  }

  _applyTheme(theme, persist = true) {
    this.currentTheme = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", this.currentTheme);

    if (persist) {
      try {
        localStorage.setItem(CONFIG.features.themeStorageKey || "testpro_theme", this.currentTheme);
      } catch {
        // Ignore storage write errors
      }
    }

    const palette = this.currentTheme === "dark" && CONFIG.themeDark ? CONFIG.themeDark : CONFIG.theme;
    const rootStyle = document.documentElement.style;
    const cssVarMap = {
      "--bg": palette.background,
      "--surface": palette.surface,
      "--well": palette.well || palette.neutral,
      "--border": palette.border,
      "--primary": palette.primary,
      "--primary-end": palette.primaryEnd,
      "--primary-hover": palette.primaryHover,
      "--soft-tint": palette.softTint,
      "--emerald": palette.emerald,
      "--rose": palette.rose,
      "--violet": palette.violet,
      "--amber": palette.amber,
      "--neutral": palette.neutral,
      "--text-primary": palette.textPrimary,
      "--text-secondary": palette.textSecondary,
      "--text-muted": palette.textMuted
    };
    Object.entries(cssVarMap).forEach(([k, v]) => {
      if (v) rootStyle.setProperty(k, v);
    });

    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute("content", this.currentTheme === "dark" ? palette.background : palette.primary);
    }

    [this.dom?.themeToggleBtn, this.dom?.examThemeToggleBtn, this.dom?.analyticsThemeToggleBtn, this.dom?.dashThemeToggleBtn].forEach((btn) => {
      if (btn) {
        btn.setAttribute("aria-pressed", String(this.currentTheme === "dark"));
        btn.title = this.currentTheme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode";
      }
    });
  }

  _toggleTheme() {
    const next = this.currentTheme === "dark" ? "light" : "dark";
    this._applyTheme(next, true);
  }

  _applyConfig() {
    const { branding, features } = CONFIG;
    document.title = `${branding.appName} — ${branding.tagline}`;

    this.dom.brandLogoIcon.innerHTML = branding.logoIconSvg;
    const rawName = branding.logoText || branding.appName || "TestPro";
    if (rawName === "TestPro") {
      this.dom.brandName.innerHTML = `<span class="brand-word-test">Test</span><span class="brand-word-pro">Pro</span>`;
    } else {
      this.dom.brandName.textContent = rawName;
    }
    this.dom.brandSubtext.textContent = branding.logoSubtext || "";
    CONFIG.features.defaultLanguage = normalizeLanguageCode(CONFIG.features.defaultLanguage || "en");

    if (!features.enablePWAInstall) {
      this.dom.installAppBtn.hidden = true;
    }
  }

  _bindGlobalEvents() {
    this.dom.brandHomeBtn.addEventListener("click", () => {
      this._closeTransientOverlays();
      if (!this._isUnlocked()) {
        this.navigateView("dashboard", { historyMode: "replace" });
        this.landingGate?.setGateUnlocked(false, { forceEntrance: true });
        return;
      }
      this.navigateView("dashboard");
    });

    this.dom.navbarProfileChip?.addEventListener("click", (e) => {
      e.stopPropagation();
      this._setProfileMenuOpen(this.profileMenuOpen === "navbar" ? null : "navbar");
    });

    this.dom.examCandidateBadgeBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this._setProfileMenuOpen(this.profileMenuOpen === "exam" ? null : "exam");
    });

    this.dom.anProfileBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this._setProfileMenuOpen(this.profileMenuOpen === "analytics" ? null : "analytics");
    });

    this.dom.dashProfileBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this._setProfileMenuOpen(this.profileMenuOpen === "dashboard" ? null : "dashboard");
    });

    const handleOpenUpdateProfile = () => {
      this._setProfileMenuOpen(null);
      this.profileAuth?.openProfileModal();
    };
    this.dom.menuUpdateProfileBtn?.addEventListener("click", handleOpenUpdateProfile);
    this.dom.examMenuUpdateProfileBtn?.addEventListener("click", handleOpenUpdateProfile);
    this.dom.anMenuProfileBtn?.addEventListener("click", handleOpenUpdateProfile);
    this.dom.dashMenuProfileBtn?.addEventListener("click", handleOpenUpdateProfile);
    this.dom.dashSideUserBtn?.addEventListener("click", handleOpenUpdateProfile);

    this.dom.logoutBtn?.addEventListener("click", () => {
      this._setProfileMenuOpen(null);
    });
    const handleDropdownLogout = async () => {
      this._setProfileMenuOpen(null);
      await this.profileAuth?.logout?.();
    };
    this.dom.examMenuLogoutBtn?.addEventListener("click", handleDropdownLogout);
    this.dom.anMenuLogoutBtn?.addEventListener("click", handleDropdownLogout);
    this.dom.dashMenuLogoutBtn?.addEventListener("click", handleDropdownLogout);

    // Home Dashboard Sidebar, Drawer & Topbar Controls
    const setDashDrawerOpen = (open) => {
      if (this.dom.dashSidebar) this.dom.dashSidebar.classList.toggle("open", Boolean(open));
      if (this.dom.dashSidebarBackdrop) this.dom.dashSidebarBackdrop.classList.toggle("open", Boolean(open));
      if (this.dom.dashSidebarToggleBtn) {
        this.dom.dashSidebarToggleBtn.setAttribute("aria-expanded", String(Boolean(open)));
      }
    };
    this._setDashDrawerOpen = setDashDrawerOpen;

    try {
      if (localStorage.getItem("testpro_dash_sidebar_collapsed") === "1") {
        this.dom.dashUnlockedShell?.classList.add("is-sidebar-collapsed");
      }
    } catch {
      // Ignore storage restrictions
    }

    this.dom.dashSidebarToggleBtn?.addEventListener("click", () => {
      const next = !this.dom.dashSidebar?.classList.contains("open");
      setDashDrawerOpen(next);
    });
    this.dom.dashSidebarBackdrop?.addEventListener("click", () => setDashDrawerOpen(false));
    this.dom.dashCollapseSidebarBtn?.addEventListener("click", () => {
      const collapsed = this.dom.dashUnlockedShell?.classList.toggle("is-sidebar-collapsed");
      try {
        localStorage.setItem("testpro_dash_sidebar_collapsed", collapsed ? "1" : "0");
      } catch {
        // Ignore storage restrictions
      }
    });
    this.dom.dashBrandBtn?.addEventListener("click", () => {
      setDashDrawerOpen(false);
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
    this.dom.dashBreadHomeBtn?.addEventListener("click", () => {
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
    this.dom.dashSettingsBtn?.addEventListener("click", () => {
      setDashDrawerOpen(false);
      this.profileAuth?.openProfileModal?.();
    });
    this.dom.dashNotifyBtn?.addEventListener("click", () => this._openNotificationsModal());
    this.dom.dashHelpBtn?.addEventListener("click", () => {
      setDashDrawerOpen(false);
      this.openInfoModal(
        "Help & Support",
        `<p>Welcome to <strong>TestPro — SSC &amp; Railway CBT Hub</strong>.</p>
         <ul class="rules-list" style="margin-top:8px;">
           <li>All mock tests and subject sets are completely free &amp; unlocked.</li>
           <li>Real exam marking applies automatically: <strong>+2 / -0.5</strong> for SSC and <strong>+1 / -0.33</strong> for Railway sets.</li>
           <li>Active tests auto-save progress in case of page refresh.</li>
           <li>Join Telegram updates at <strong>https://t.me/testproyourexampartner</strong>.</li>
         </ul>`
      );
    });
    this.dom.dashSearchInput?.addEventListener("input", (e) => {
      this.dashSearchQuery = String(e.target.value || "").trim().toLowerCase();
      this._renderTestsGrid(false);
    });

    document.querySelectorAll("[data-dash-nav]").forEach((navBtn) => {
      navBtn.addEventListener("click", () => {
        const key = navBtn.dataset.dashNav;
        document.querySelectorAll("[data-dash-nav]").forEach((b) =>
          b.classList.toggle("active", b.dataset.dashNav === key)
        );
        setDashDrawerOpen(false);
        if (key === "dashboard") {
          window.scrollTo({ top: 0, behavior: "smooth" });
        } else if (key === "tests") {
          this.dom.dashSearchInput && (this.dom.dashSearchInput.value = "");
          this.dashSearchQuery = "";
          this._renderTestsGrid(false);
          document.getElementById("testsCatalogSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
        } else if (key === "pyq") {
          this.selectSubSection("sectional-test");
          document.getElementById("testsCatalogSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
        } else if (key === "analytics") {
          const latestAttempt = authService.getAttempts()[0];
          const matchedTest = latestAttempt ? this.tests.find((t) => t.id === latestAttempt.testId) : null;
          if (latestAttempt && matchedTest) {
            this.examEngine.showAnalytics(latestAttempt, matchedTest);
          } else {
            this.openMyAnalytics("history");
          }
        } else if (key === "leaderboard") {
          this.openMyAnalytics("leaderboard");
        } else if (key === "bookmarks") {
          this.openMyAnalytics("bookmarks");
        }
      });
    });

    // Performance Analytics Sidebar, Drawer & Topbar Controls
    const setAnDrawerOpen = (open) => {
      if (this.dom.anSidebar) this.dom.anSidebar.classList.toggle("open", Boolean(open));
      if (this.dom.anSidebarBackdrop) this.dom.anSidebarBackdrop.classList.toggle("open", Boolean(open));
      if (this.dom.anSidebarToggleBtn) {
        this.dom.anSidebarToggleBtn.setAttribute("aria-expanded", String(Boolean(open)));
      }
    };
    this._setAnDrawerOpen = setAnDrawerOpen;

    try {
      if (localStorage.getItem("testpro_an_sidebar_collapsed") === "1") {
        this.dom.views.analytics?.classList.add("is-sidebar-collapsed");
      }
    } catch {
      // Ignore storage restrictions
    }

    this.dom.anSidebarToggleBtn?.addEventListener("click", () => {
      const next = !this.dom.anSidebar?.classList.contains("open");
      setAnDrawerOpen(next);
    });
    this.dom.anSidebarBackdrop?.addEventListener("click", () => setAnDrawerOpen(false));
    this.dom.anCollapseSidebarBtn?.addEventListener("click", () => {
      const collapsed = this.dom.views.analytics?.classList.toggle("is-sidebar-collapsed");
      try {
        localStorage.setItem("testpro_an_sidebar_collapsed", collapsed ? "1" : "0");
      } catch {
        // Ignore storage restrictions
      }
    });
    this.dom.anBrandBtn?.addEventListener("click", () => {
      setAnDrawerOpen(false);
      this.navigateView("dashboard");
    });
    this.dom.anSettingsBtn?.addEventListener("click", () => {
      setAnDrawerOpen(false);
      this.profileAuth?.openProfileModal?.();
    });
    this.dom.anHelpBtn?.addEventListener("click", () => {
      setAnDrawerOpen(false);
      this.openInfoModal(
        "Help & Support",
        `<p>Need help with a mock test or scorecard?</p>
         <ul class="rules-list" style="margin-top:8px;">
           <li>Scores reflect live exam rules: <strong>+2 / -0.5</strong> for SSC and <strong>+1 / -0.33</strong> for Railway sets.</li>
           <li>Public leaderboards display the Top 50 ranks alongside your own rank &amp; percentile.</li>
           <li>Reach us on Telegram at <strong>https://t.me/testproyourexampartner</strong> for test updates.</li>
         </ul>`
      );
    });
    this.dom.anNotifyBtn?.addEventListener("click", () => this._openNotificationsModal());

    document.querySelectorAll("[data-an-nav]").forEach((navBtn) => {
      navBtn.addEventListener("click", () => {
        const key = navBtn.dataset.anNav;
        document.querySelectorAll("[data-an-nav]").forEach((b) =>
          b.classList.toggle("active", b.dataset.anNav === key)
        );
        setAnDrawerOpen(false);
        if (key === "dashboard") {
          this.navigateView("dashboard");
        } else if (key === "tests") {
          this.navigateView("dashboard");
          window.requestAnimationFrame(() => {
            document.querySelector(".catalog-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
          });
        } else if (key === "leaderboard") {
          document.getElementById("analyticsLeaderboardCard")?.scrollIntoView({ behavior: "smooth", block: "start" });
        } else if (key === "analytics") {
          window.scrollTo({ top: 0, behavior: "smooth" });
        } else if (key === "solutions") {
          if (this.examEngine?.activeAnalyticsAttempt && this.examEngine?.activeAnalyticsTest) {
            this.examEngine.openSolutionViewer();
          } else {
            document.getElementById("analyticsSolutionsSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
          }
        } else if (key === "bookmarks") {
          this.openMyAnalytics("bookmarks");
        }
      });
    });

    document.querySelectorAll("[data-nav-action]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const action = btn.dataset.navAction;
        const authState = authService.getAuthState();
        if (!this._initialAuthResolved) {
          this.showToast("Checking your session...");
          return;
        }
        if (!authState.isLoggedIn) {
          this.showToast("Please sign in with Google to access your exam hub.");
          this.handleGoogleSignIn();
          return;
        }
        if (!this.currentProfile) {
          this.profileAuth?.openProfileModal?.();
          return;
        }
        if (action === "tests") this.navigateView("dashboard");
        else if (action === "leaderboard") this.openMyAnalytics("leaderboard");
        else if (action === "analytics") {
          const latestAttempt = authService.getAttempts()[0];
          const matchedTest = latestAttempt ? this.tests.find((t) => t.id === latestAttempt.testId) : null;
          if (latestAttempt && matchedTest) {
            this.examEngine.showAnalytics(latestAttempt, matchedTest);
          } else {
            this.openMyAnalytics("history");
          }
        }
      });
    });
    this.dom.myAnalyticsBackBtn.addEventListener("click", () =>
      this.navigateView("dashboard", { preferHistoryBack: true })
    );
    this.dom.infoModalCloseBtn.addEventListener("click", () => {
      if (this._handleOverlayHistory("info", false)) return;
      this.dom.infoModal.hidden = true;
    });

    this.dom.noInternetRetryBtn?.addEventListener("click", async () => {
      const btn = this.dom.noInternetRetryBtn;
      btn.disabled = true;
      btn.textContent = "Checking...";
      try {
        const ok = await checkLiveConnectivity();
        this._handleConnectivityChange(ok);
        this.showToast(ok ? "Connection restored!" : "Still no internet. Please check your connection and retry.");
      } finally {
        btn.disabled = false;
        btn.textContent = "Retry";
      }
    });

    this.dom.themeToggleBtn.addEventListener("click", () => this._toggleTheme());
    this.dom.examThemeToggleBtn.addEventListener("click", () => this._toggleTheme());
    this.dom.analyticsThemeToggleBtn?.addEventListener("click", () => this._toggleTheme());
    this.dom.dashThemeToggleBtn?.addEventListener("click", () => this._toggleTheme());

    if (window.matchMedia) {
      window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
        try {
          if (!localStorage.getItem(CONFIG.features.themeStorageKey || "testpro_theme")) {
            this._applyTheme(e.matches ? "dark" : "light", false);
          }
        } catch {
          // Ignore
        }
      });
    }

    document.querySelectorAll("[data-hub-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextTab = btn.dataset.hubTab;
        if (this.hubTab === nextTab) return;
        this.hubTab = nextTab;
        document.querySelectorAll("[data-hub-tab]").forEach((b) =>
          b.classList.toggle("active", b.dataset.hubTab === this.hubTab)
        );
        syncSegmentedSlider(this.dom.myHubTabsWrap);
        this._renderMyHubContent();
        this._syncHistory({ view: "myAnalytics", hubTab: this.hubTab }, "push");
      });
    });

    window.addEventListener("popstate", (e) => this._handlePopState(e));

    document.addEventListener("click", (e) => {
      if (
        this.profileMenuOpen &&
        !this.dom.navbarProfileWrap?.contains(e.target) &&
        !this.dom.examCandidateBadge?.contains(e.target) &&
        !this.dom.anProfileWrap?.contains(e.target) &&
        !this.dom.dashProfileWrap?.contains(e.target)
      ) {
        this._setProfileMenuOpen(null);
      }
    });

    document.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        if (this.currentView === "analytics") {
          e.preventDefault();
          this.dom.anSearchInput?.focus();
        } else if (this.currentView === "dashboard" && this._isUnlocked()) {
          e.preventDefault();
          this.dom.dashSearchInput?.focus();
        }
      }
      if (e.key === "Escape" && this.dom.anSidebar?.classList.contains("open")) {
        this._setAnDrawerOpen?.(false);
      }
      if (e.key === "Escape" && this.dom.dashSidebar?.classList.contains("open")) {
        this._setDashDrawerOpen?.(false);
      }
      if (e.key === "Escape" && this.profileMenuOpen) {
        const prev = this.profileMenuOpen;
        this._setProfileMenuOpen(null);
        if (prev === "navbar") this.dom.navbarProfileChip?.focus();
        else if (prev === "exam") this.dom.examCandidateBadgeBtn?.focus();
        else if (prev === "analytics") this.dom.anProfileBtn?.focus();
        else if (prev === "dashboard") this.dom.dashProfileBtn?.focus();
      }
    });

    window.addEventListener("resize", () => {
      this._positionSectionIndicator();
      syncSegmentedSlider(this.dom.myHubTabsWrap);
      syncSegmentedSlider(document.querySelector("#viewInstructions .segmented-control"));
    });

    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      this.deferredInstallPrompt = e;
      if (CONFIG.features.enablePWAInstall) {
        this.dom.installAppBtn.hidden = false;
      }
    });

    this.dom.installAppBtn.addEventListener("click", async () => {
      if (this.deferredInstallPrompt) {
        this.deferredInstallPrompt.prompt();
        const choice = await this.deferredInstallPrompt.userChoice;
        if (choice?.outcome === "accepted") {
          this.showToast(`${CONFIG.branding.appName} installed!`);
          this.dom.installAppBtn.hidden = true;
        }
        this.deferredInstallPrompt = null;
      } else {
        this.openInfoModal(
          `Install ${CONFIG.branding.appName}`,
          `<p>To install this app on your device, open your browser menu and choose <strong>Add to Home Screen</strong> or <strong>Install App</strong>.</p>`
        );
      }
    });
  }

  async bootstrap() {
    if (this.dom.infoModal) {
      this.dom.infoModal.hidden = true;
    }
    this._registerServiceWorker();
    this._renderSectionTabs();
    this._renderActiveSectionBanner();

    this.landingGate = initLandingGate({
      onAfterUnlock: () => this._positionSectionIndicator()
    });

    this.onlineGuard = initOnlineOnlyEnforcement({
      onStatusChange: (online) => this._handleConnectivityChange(online),
      onNotify: (msg) => this.showToast(msg)
    });

    authService.onAuthChange((authState) => {
      this._renderAuthSlot(authState);
      if (this._initialAuthResolved) {
        this._syncLandingGate();
      }
      this._refreshDashboardData();
      this.examEngine.refreshAuthBanner();
      if (this.currentView === "myAnalytics") {
        this._renderMyHubContent();
      } else if (this.currentView === "analytics") {
        this.examEngine.refreshLeaderboardIfActive?.();
      }
    });

    const initialRoutePre = this._parseHash(window.location.hash);
    const isReviewRouteOnBoot = initialRoutePre.view === "solutions" || initialRoutePre.view === "analytics";
    const initialResume = !isReviewRouteOnBoot
      ? this.examEngine?.peekInitialResumeDraft?.(window.location.hash) || null
      : null;
    if (initialResume || isReviewRouteOnBoot) {
      document.documentElement.classList.add("tp-resuming-exam");
    }

    const authInitPromise = authService.init();

    const attachProfileAuth = async () => {
      if (this.profileAuth) {
        this._initialAuthResolved = true;
        this.authLoading = false;
        this._renderAuthSlot(authService.getAuthState());
        this._syncLandingGate();
        return;
      }
      this.profileAuth = await initGoogleAuthWithProfile({
        onProfileReady: (
          profile,
          { wasEditingOverlay = false, keepModalOpen = false, silent = false, isInitialLoad = false, isBackgroundSync = false } = {}
        ) => {
          const wasUnlocked = this._isUnlocked();
          const prevSection = this.activeSectionId;
          this._applyCandidateProfile(profile);
          const initialHash = this._parseHash(window.location.hash);
          const hasExplicitHashSection = initialHash?.view === "dashboard" && Boolean(initialHash?.section);
          if (
            profile?.targetExam &&
            !isBackgroundSync &&
            this.currentView !== "exam" &&
            this.currentView !== "solutions" &&
            this.currentView !== "analytics" &&
            (wasEditingOverlay || (isInitialLoad && !hasExplicitHashSection) || (!silent && !hasExplicitHashSection))
          ) {
            this.selectSection(profile.targetExam, { historyMode: "none" });
          }
          if (wasEditingOverlay) {
            if (profile?.targetExam && profile.targetExam !== prevSection && window.history.state?.overlay === "profile") {
              this._syncHistory(
                {
                  view: this.currentView,
                  section: this.activeSectionId,
                  subSection: this.activeSubSectionId,
                  overlay: keepModalOpen ? "profile" : null
                },
                "replace"
              );
            } else if (!keepModalOpen && window.history.state?.overlay === "profile" && (window.history.state?.seq ?? 0) > 0) {
              window.history.back();
            }
          } else if (!wasUnlocked && this._historyReady && this.currentView === "dashboard") {
            this._syncHistory(
              { view: "dashboard", section: this.activeSectionId, subSection: this.activeSubSectionId, overlay: null },
              "replace"
            );
          }
          if (
            profile?.fullName &&
            !silent &&
            !isBackgroundSync &&
            this.currentView !== "exam" &&
            this.currentView !== "solutions" &&
            this.currentView !== "analytics"
          ) {
            const meta = getSectionMeta(profile.targetExam || this.activeSectionId);
            this.showToast(`Welcome, ${profile.fullName}! ${meta.label} section selected.`);
          }
        },
        onAuthUserChanged: (user, profile) => {
          this._applyCandidateProfile(profile);
          if (!user && !profile) {
            if (this.authLoading || this.attemptLoading) return;
            const authConfigured = Boolean(authService.getAuthState().isConfigured);
            if ((this.currentView === "exam" || this.currentView === "solutions") && !authConfigured) {
              return;
            }
            this._traceRedirect("onAuthUserChanged(null)", "Signed out or no profile resolved", { authConfigured });
            this.examEngine?.abortSession();
            this.examEngine?.closeSolutionViewer?.({ navigate: false });
            this.examEngine?.clearReviewContext?.();
            this.dom.infoModal.hidden = true;
            if (this.currentView !== "dashboard") {
              this.navigateView("dashboard", { historyMode: "none" });
            }
            if (this._historyReady) {
              this._syncHistory({ view: "landing", overlay: null }, "replace");
            }
          }
        },
        onNotify: (msg) => this.showToast(msg),
        onOverlayChange: (name, isOpen, opts) => this._handleOverlayHistory(name, isOpen, opts),
        onUnconfigured: () => {
          this.openInfoModal(
            "Google Sign-In Setup Required",
            `<p>Add your Firebase project credentials inside <code>js/config.js</code> under <code>firebase</code> to enable Google Sign-In and Firestore profile sync.</p>`
          );
        }
      });
      this._initialAuthResolved = true;
      this.authLoading = false;
      this._renderAuthSlot(authService.getAuthState());
      this._syncLandingGate();
      this._refreshDashboardData();
    };
    this._attachProfileAuthFn = attachProfileAuth;

    const mountResumedExam = (targetTest, resumeDraft) => {
      const lockState = getTestScheduleLockState(targetTest);
      if (lockState.isLocked) {
        try {
          const owner = resumeDraft?.uid || authService.getAuthState()?.user?.uid || "guest";
          localStorage.removeItem(`testpro_active_exam_v1::${owner}`);
        } catch {
          // Ignore storage cleanup error
        }
        this._handleLockedTestAccess(targetTest, lockState, {
          showModal: false,
          showToastMsg: false,
          preserveCurrentSection: true
        });
        return;
      }
      if (resumeDraft.section && resumeDraft.section !== this.activeSectionId) {
        this.selectSection(resumeDraft.section, { historyMode: "none" });
      }
      if (resumeDraft.subSection && resumeDraft.subSection !== this.activeSubSectionId) {
        this.selectSubSection(resumeDraft.subSection, { historyMode: "none" });
      }

      const hasAppHistory = Boolean(window.history.state?.tpRoute);
      const examHistoryMode = hasAppHistory ? "replace" : "push";
      this._historyReady = true;
      if (!hasAppHistory) {
        window.history.replaceState(
          this._buildRouteState({
            view: "dashboard",
            section: this.activeSectionId,
            subSection: this.activeSubSectionId,
            testId: null,
            overlay: null,
            seq: 0
          }),
          "",
          this._buildHash({
            view: "dashboard",
            section: this.activeSectionId,
            subSection: this.activeSubSectionId
          })
        );
      }

      this._isRestoringFromHistory = true;
      try {
        this.examEngine.resumeExamFromDraft(targetTest, resumeDraft, { historyMode: "none" });
      } finally {
        this._isRestoringFromHistory = false;
      }
      this._syncHistory({ view: "exam", testId: targetTest.id, overlay: null }, examHistoryMode);
    };

    const preAuthState = authService.getAuthState();
    const optimisticProfile = preAuthState.user?.uid ? readCachedProfileForUid(preAuthState.user.uid) : null;
    if (optimisticProfile) {
      this._applyCandidateProfile(optimisticProfile);
    }

    const reviewRouteCandidate =
      initialRoutePre.view === "solutions" || initialRoutePre.view === "analytics"
        ? initialRoutePre
        : (() => {
          if (initialRoutePre.view === "exam" || initialRoutePre.view === "instructions" || initialRoutePre.view === "myAnalytics") {
            return null;
          }
          const rawHash = String(window.location.hash || "").trim();
          if (rawHash && rawHash !== "#" && rawHash !== "#landing") return null;
          const ctx = this.examEngine?.readReviewContext?.();
          if (ctx && ctx.testId && (ctx.mode === "solutions" || ctx.mode === "analytics")) {
            return { view: ctx.mode, testId: ctx.testId, attemptId: ctx.attemptId || null };
          }
          return null;
        })();

    if (reviewRouteCandidate?.testId) {
      const reviewCtx =
        this.examEngine?.readReviewContext?.({
          testId: reviewRouteCandidate.testId,
          attemptId: reviewRouteCandidate.attemptId
        }) || null;
      const ownerId = preAuthState.user?.uid || reviewCtx?.uid || "guest";
      const cachedTestSnap =
        this.examEngine.loadCachedTestSnapshot(reviewRouteCandidate.testId, ownerId) ||
        this.examEngine.loadCachedTestSnapshot(reviewRouteCandidate.testId, "guest");
      const cachedAtt =
        reviewCtx?.attempt &&
          Array.isArray(reviewCtx.attempt.responses) &&
          (!reviewRouteCandidate.attemptId ||
            String(reviewCtx.attempt.attemptId || reviewCtx.attempt.id || "") === String(reviewRouteCandidate.attemptId))
          ? reviewCtx.attempt
          : authService.getAttemptByIdOrTest?.(reviewRouteCandidate.attemptId, reviewRouteCandidate.testId) || null;

      if (cachedTestSnap && cachedAtt && Array.isArray(cachedAtt.responses)) {
        // Hydrate Solution / Analytics view immediately from local cache BEFORE any auth/route guard runs
        this._historyReady = true;
        this._initialAuthResolved = Boolean(optimisticProfile);
        this.authLoading = !Boolean(optimisticProfile);
        this.landingGate?.setGateUnlocked?.(true);
        this._isRestoringFromHistory = true;
        try {
          if (reviewRouteCandidate.view === "solutions") {
            this.examEngine.openSolutionViewer(cachedAtt, cachedTestSnap, {
              historyMode: "none",
              initialIndex: Number(reviewCtx?.currentIndex || 0),
              initialSectionIndex: reviewCtx?.sectionIndex ?? null,
              initialLang: reviewCtx?.lang || null
            });
          } else {
            this.examEngine.showAnalytics(cachedAtt, cachedTestSnap, { historyMode: "none" });
          }
        } finally {
          this._isRestoringFromHistory = false;
        }
        const resolvedAttId = cachedAtt.attemptId || cachedAtt.id || reviewRouteCandidate.attemptId || null;
        this._syncHistory(
          {
            view: reviewRouteCandidate.view,
            testId: cachedTestSnap.id,
            attemptId: resolvedAttId,
            overlay: null
          },
          "replace"
        );
        document.documentElement.classList.remove("tp-resuming-exam");
        if (this._initialAuthResolved) {
          this._syncLandingGate();
        }
        this._syncOfflineScreenState(isAppOnline());
        this._loadTests().catch(() => { });
        authInitPromise
          .then(() => (authService.isReady ? attachProfileAuth() : null))
          .catch((err) => {
            console.warn("[TestPro] Background auth hydration warning:", err?.message || err);
          });
        return;
      }
    }

    if (initialResume?.testId && initialResume?.draft) {
      const cachedSnap = this.examEngine.loadCachedTestSnapshot(initialResume.testId, initialResume.ownerId);
      if (cachedSnap) {
        mountResumedExam(cachedSnap, initialResume.draft);
        // Load full test catalog + Firebase Auth/Profile cleanly in background
        this._loadTests().catch(() => { });
        authInitPromise
          .then(() => attachProfileAuth())
          .catch((err) => {
            console.warn("[TestPro] Background auth hydration warning:", err?.message || err);
          });
        return;
      }

      await this._loadTests();
      const targetTest = await this._resolveTestForResume(initialResume.testId, {
        section: initialResume.draft.section,
        subSection: initialResume.draft.subSection
      });

      if (targetTest) {
        mountResumedExam(targetTest, initialResume.draft);
        authInitPromise
          .then(() => attachProfileAuth())
          .catch((err) => {
            console.warn("[TestPro] Background auth hydration warning:", err?.message || err);
          });
        return;
      }

      document.documentElement.classList.remove("tp-resuming-exam");
    }

    const testsPromise = this._loadTests();

    if (isReviewRouteOnBoot) {
      // Explicit authLoading -> attemptLoading sequence before any fallback redirect
      this.authLoading = true;
      await Promise.all([authInitPromise, testsPromise]);
      if (authService.isReady) {
        await attachProfileAuth();
      } else {
        this._initialAuthResolved = true;
        this.authLoading = false;
      }
      await this._initRouteHistory();
      document.documentElement.classList.remove("tp-resuming-exam");
      this._syncLandingGate();
      this._syncOfflineScreenState(isAppOnline());
      this._refreshDashboardData();
      return;
    }

    if (optimisticProfile) {
      const initialHash = this._parseHash(window.location.hash);
      const hasExplicitHashSection = initialHash?.view === "dashboard" && Boolean(initialHash?.section);
      if (optimisticProfile.targetExam && !hasExplicitHashSection) {
        this.selectSection(optimisticProfile.targetExam, { historyMode: "none" });
      }
      this._initialAuthResolved = true;
      this.authLoading = false;
      this._renderAuthSlot(preAuthState);
      if (initialHash.view === "instructions" || initialHash.view === "analytics" || initialHash.view === "solutions") {
        await testsPromise;
      }
      await this._initRouteHistory();
      this._syncLandingGate();
      this._syncOfflineScreenState(isAppOnline());
      this._refreshDashboardData();

      // Hydrate Firebase Auth & cloud sync non-blockingly in the background
      authInitPromise
        .then(() => (authService.isReady ? attachProfileAuth() : null))
        .catch((err) => {
          console.warn("[TestPro] Background auth hydration warning:", err?.message || err);
        });
      return;
    }

    if (!preAuthState.user && !authService.isConfigured) {
      this._initialAuthResolved = true;
      this.authLoading = false;
      this._renderAuthSlot(preAuthState);
      this._syncLandingGate();
      this._syncOfflineScreenState(isAppOnline());
      await this._initRouteHistory();
      Promise.all([authInitPromise, testsPromise])
        .then(() => (authService.isReady ? attachProfileAuth() : null))
        .catch((err) => {
          console.warn("[TestPro] Background auth hydration notice:", err?.message || err);
        });
      return;
    }

    // Signed-in (or Firebase-configured device without localStorage auth mirror yet): wait for auth hydration before checking login/landing gate
    this.authLoading = true;
    await Promise.all([authInitPromise, testsPromise]);
    if (authService.isReady) {
      await attachProfileAuth();
    } else {
      this._initialAuthResolved = true;
      this.authLoading = false;
    }
    await this._initRouteHistory();
    this._syncLandingGate();
    this._syncOfflineScreenState(isAppOnline());
    this._refreshDashboardData();
  }

  _registerServiceWorker() {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch((err) => {
        console.warn("[TestPro SW] Registration skipped:", err?.message || err);
      });
    }
  }

  async _loadTests() {
    try {
      const response = await fetch(CONFIG.data.testsUrl, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      this.sectionStructures =
        payload.sectionStructures && typeof payload.sectionStructures === "object"
          ? payload.sectionStructures
          : {};
      if (payload.subjectIndexes && typeof payload.subjectIndexes === "object") {
        this.subjectIndexes = payload.subjectIndexes;
      }

      const loadedTests = [];
      const seenIds = new Set();
      const pushUniqueTest = (testObj, sourcePath = "") => {
        try {
          const normalized = normalizeModularTestSet(testObj, sourcePath ? { sourcePath } : {});
          if (!normalized || !normalized.id || seenIds.has(normalized.id)) return;
          seenIds.add(normalized.id);
          loadedTests.push(normalized);
        } catch (normErr) {
          console.warn("[TestPro] Skipped malformed test item:", normErr?.message || normErr);
        }
      };

      const canonicalPath = (p) => String(p || "").trim().replace(/^\.\//, "").toLowerCase();

      const testFiles = Array.isArray(payload.testFiles) ? payload.testFiles : [];
      if (testFiles.length > 0) {
        const results = await Promise.allSettled(
          testFiles.map(async (entry) => {
            const filePath = typeof entry === "string" ? entry : entry?.path || entry?.file;
            if (!filePath) return null;
            try {
              const res = await fetch(filePath, { cache: "no-store" });
              if (!res.ok) throw new Error(`HTTP ${res.status} for ${filePath}`);
              const modData = await res.json();
              this._loadedTestFilePaths.add(canonicalPath(filePath));
              const list = Array.isArray(modData?.tests) ? modData.tests : [modData];
              return list.map((item) => ({ item, filePath }));
            } catch (fileErr) {
              console.warn(`[TestPro] Failed to parse modular test file (${filePath}):`, fileErr?.message || fileErr);
              return null;
            }
          })
        );

        results.forEach((res) => {
          if (res.status === "fulfilled" && Array.isArray(res.value)) {
            res.value.forEach(({ item, filePath }) => pushUniqueTest(item, filePath));
          }
        });

        if (loadedTests.length === 0 && (!Array.isArray(payload.tests) || payload.tests.length === 0)) {
          throw new Error("No modular test sets could be loaded.");
        }
      }

      if (Array.isArray(payload.tests)) {
        payload.tests.forEach((t) => pushUniqueTest(t));
      }

      this.tests = loadedTests;
      this.testsLoaded = true;
      await Promise.allSettled([
        this._loadSubjectFolderSets("ssc", "ssc-cgl"),
        this._loadSubjectFolderSets("ssc", "ssc-chsl"),
        this._loadSubjectFolderSets("ssc", "ssc-mts"),
        this._loadSubjectFolderSets("ssc", "ssc-cpo"),
        this._loadSubjectFolderSets("ssc", "ssc-gd"),
        this._loadSubjectFolderSets("ssc", "ssc-steno"),
        this._loadSubjectFolderSets("ssc", "ssc-je"),
        this._loadSubjectFolderSets("railway", "rrb-ntpc"),
        this._loadSubjectFolderSets("railway", "rrb-alp"),
        this._loadSubjectFolderSets("railway", "rpf-constable"),
        this._loadSubjectFolderSets("railway", "group-d"),
        this._loadSubjectFolderSets("ssc", "sectional-test"),
        this._loadSubjectFolderSets("railway", "sectional-test"),
        this._loadSubjectFolderSets("state-exams", "sectional-test"),
        this._loadSubjectFolderSets("state-exams", "full-mock"),
        this._loadSubjectFolderSets(this.activeSectionId, this.activeSubSectionId)
      ]);
      if (!this.activeExamFolderId) {
        this.activeExamFolderId = this._defaultExamFolderForSection(this.activeSectionId);
      }
      const activeTestId = this.examEngine?.session?.test?.id;
      if (activeTestId) {
        const freshTest = this.tests.find((t) => t.id === activeTestId);
        if (freshTest) {
          this.examEngine.refreshActiveTestDefinition(freshTest);
        }
      }
      this._renderSectionTabs();
      this._renderSubSectionFolders();
      this._renderTestsGrid(true);
      this._scheduleUnlockRefresh();
      if (this.currentView === "myAnalytics") {
        this._renderMyHubContent();
      }
    } catch (err) {
      console.error("[TestPro] Failed to load tests.json:", err);
      this.dom.testsCountLabel.textContent = "Unable to load tests";
      this.dom.testsGrid.innerHTML = `
        <div class="surface-card" style="padding:24px; grid-column:1/-1;">
          <strong>Could not load test bank.</strong>
          <p class="muted-text" style="margin-top:6px;">Active internet connection is required to load tests from <code>${CONFIG.data.testsUrl}</code>.</p>
        </div>
      `;
      reportOffline();
    }
  }

  _syncOfflineScreenState(online = isAppOnline()) {
    const inActiveExam = this.currentView === "exam" && Boolean(this.examEngine?.session);
    const showNoInternet = !online && !inActiveExam;

    document.documentElement.classList.remove("tp-offline-screen");
    if (this.dom.noInternetScreen) {
      this.dom.noInternetScreen.hidden = !showNoInternet;
    }
    document.body.classList.toggle("is-no-internet-screen", showNoInternet);

    if (showNoInternet && this.dom.infoModal && !this.dom.infoModal.hidden) {
      this.dom.infoModal.hidden = true;
    }
  }

  _handleConnectivityChange(online) {
    this._syncOfflineScreenState(online);
    if (online) {
      if (!this.testsLoaded) {
        this._loadTests();
      }
      if (authService.isConfigured && !authService.isReady) {
        authService
          .init()
          .then(() => (authService.isReady ? this._attachProfileAuthFn?.() : null))
          .catch(() => { });
      }
      this._renderAuthSlot(authService.getAuthState());
      if (this._initialAuthResolved) {
        this._syncLandingGate();
      }
      if (this.examEngine?.pendingAutoSubmit) {
        this.examEngine.finishExam(true);
      }
    } else {
      this._renderAuthSlot(authService.getAuthState());
    }
  }

  _isUnlocked() {
    return Boolean(authService.getAuthState().isLoggedIn && this.currentProfile);
  }

  _buildRouteState({ view, section, subSection, testId, attemptId, hubTab, overlay, seq } = {}) {
    return {
      tpRoute: true,
      view: view || (this._isUnlocked() ? this.currentView : "landing"),
      section: section || this.activeSectionId || "ssc",
      subSection: subSection || this.activeSubSectionId || "sectional-test",
      testId: testId !== undefined ? testId : this._activeTestId,
      attemptId: attemptId !== undefined ? attemptId : this._activeAttemptId,
      hubTab: hubTab || this.hubTab || "history",
      overlay: overlay || null,
      seq: typeof seq === "number" ? seq : Math.max(0, Number(window.history.state?.seq) || 0)
    };
  }

  _buildHash(state) {
    if (!state || state.view === "landing") return "#landing";
    const sec = encodeURIComponent(state.section || this.activeSectionId || "ssc");
    const sub = encodeURIComponent(state.subSection || this.activeSubSectionId || "sectional-test");
    if (state.view === "instructions" && state.testId) {
      return `#instructions/${encodeURIComponent(state.testId)}`;
    }
    if (state.view === "exam" && state.testId) {
      return `#exam/${encodeURIComponent(state.testId)}`;
    }
    if (state.view === "solutions" && state.testId) {
      const attSeg = state.attemptId ? `/${encodeURIComponent(state.attemptId)}` : "";
      return `#solutions/${encodeURIComponent(state.testId)}${attSeg}`;
    }
    if (state.view === "analytics" && state.testId) {
      const attSeg = state.attemptId ? `/${encodeURIComponent(state.attemptId)}` : "";
      return `#analytics/${encodeURIComponent(state.testId)}${attSeg}`;
    }
    if (state.view === "myAnalytics") {
      return `#hub/${encodeURIComponent(state.hubTab || "history")}`;
    }
    return `#dashboard/${sec}/${sub}`;
  }

  _parseHash(hashStr) {
    let rawRoute = String(hashStr || "").replace(/^#\/?/, "").trim();
    if (!rawRoute && typeof window !== "undefined") {
      const cleanPath = String(window.location.pathname || "").replace(/^\/+|\/+$/g, "");
      if (cleanPath && cleanPath !== "index.html" && /^(solutions|analytics|exam|instructions|dashboard|hub)\b/i.test(cleanPath)) {
        rawRoute = cleanPath;
      }
    }
    const [seg, arg, arg2] = rawRoute.split("/");
    const searchParams =
      typeof window !== "undefined" ? new URLSearchParams(window.location.search || "") : new URLSearchParams();
    const qAttemptId = searchParams.get("attemptId") || searchParams.get("attempt_id") || null;
    const qTestId = searchParams.get("testId") || searchParams.get("test_id") || null;
    const qView = String(searchParams.get("view") || "").trim().toLowerCase();
    const decodedArg = arg ? decodeURIComponent(arg) : null;
    const decodedArg2 = arg2 ? decodeURIComponent(arg2) : null;

    if (!rawRoute && qTestId && (qView === "solutions" || qView === "solution" || qView === "analytics")) {
      return {
        view: qView === "analytics" ? "analytics" : "solutions",
        section: this.activeSectionId,
        testId: qTestId,
        attemptId: qAttemptId,
        hubTab: "history",
        overlay: null
      };
    }
    if ((!rawRoute || seg === "landing") && !qTestId) {
      return {
        view: "landing",
        section: this.activeSectionId,
        subSection: this.activeSubSectionId,
        testId: null,
        attemptId: null,
        hubTab: "history",
        overlay: null
      };
    }
    if (seg === "dashboard") {
      const validSec = (CONFIG.sections || []).find((s) => s.id.toLowerCase() === String(decodedArg || "").toLowerCase());
      const secId = validSec ? validSec.id : this.activeSectionId;
      const validSub = decodedArg2 ? this._findSubSectionMeta(secId, decodedArg2, true) : null;
      return {
        view: "dashboard",
        section: secId,
        subSection: validSub ? validSub.id : this.activeSubSectionId,
        testId: null,
        attemptId: null,
        hubTab: "history",
        overlay: null
      };
    }
    if (seg === "instructions" && (decodedArg || qTestId)) {
      return {
        view: "instructions",
        section: this.activeSectionId,
        testId: decodedArg || qTestId,
        attemptId: null,
        hubTab: "history",
        overlay: null
      };
    }
    if (seg === "exam" && (decodedArg || qTestId)) {
      return {
        view: "exam",
        section: this.activeSectionId,
        testId: decodedArg || qTestId,
        attemptId: decodedArg2 || qAttemptId,
        hubTab: "history",
        overlay: null
      };
    }
    if ((seg === "solutions" || seg === "solution") && (decodedArg || qTestId)) {
      return {
        view: "solutions",
        section: this.activeSectionId,
        testId: decodedArg || qTestId,
        attemptId: decodedArg2 || qAttemptId,
        hubTab: "history",
        overlay: null
      };
    }
    if (seg === "analytics" && (decodedArg || qTestId)) {
      return {
        view: "analytics",
        section: this.activeSectionId,
        testId: decodedArg || qTestId,
        attemptId: decodedArg2 || qAttemptId,
        hubTab: "history",
        overlay: null
      };
    }
    if (seg === "hub") {
      const allowedTabs = ["history", "leaderboard", "bookmarks"];
      const tab = allowedTabs.includes(decodedArg) ? decodedArg : "history";
      return { view: "myAnalytics", section: this.activeSectionId, testId: null, attemptId: null, hubTab: tab, overlay: null };
    }
    return { view: "dashboard", section: this.activeSectionId, testId: null, attemptId: null, hubTab: "history", overlay: null };
  }

  _traceRedirect(caller, reason, details = {}) {
    console.warn(`[TestPro RedirectTrace] ${caller}: ${reason}`, {
      fromView: this.currentView,
      hash: typeof window !== "undefined" ? window.location.hash : "",
      search: typeof window !== "undefined" ? window.location.search : "",
      authLoading: this.authLoading,
      attemptLoading: this.attemptLoading,
      ...details
    });
  }

  _syncHistory(partialState = {}, mode = "push") {
    if (mode === "none" || this._isRestoringFromHistory || !this._historyReady) return;

    const currentSeq = Math.max(0, Number(window.history.state?.seq) || 0);
    const nextSeq = mode === "push" ? currentSeq + 1 : currentSeq;
    const requestedView = partialState.view || this.currentView;
    const preserveHydratingRoute = Boolean(this.authLoading && (requestedView === "solutions" || requestedView === "analytics"));
    const clampedView = this._isUnlocked() || preserveHydratingRoute ? requestedView : "landing";

    const nextState = this._buildRouteState({
      ...partialState,
      view: clampedView,
      seq: nextSeq
    });

    const cur = window.history.state;
    if (
      mode === "push" &&
      cur?.tpRoute &&
      cur.view === nextState.view &&
      cur.section === nextState.section &&
      cur.subSection === nextState.subSection &&
      cur.testId === nextState.testId &&
      cur.attemptId === nextState.attemptId &&
      cur.hubTab === nextState.hubTab &&
      cur.overlay === nextState.overlay
    ) {
      return;
    }

    const nextHash = this._buildHash(nextState);
    let nextSearch = typeof window !== "undefined" ? String(window.location.search || "") : "";
    if (typeof window !== "undefined") {
      try {
        const sp = new URLSearchParams(nextSearch);
        if ((nextState.view === "solutions" || nextState.view === "analytics") && nextState.testId) {
          sp.set("view", nextState.view);
          sp.set("testId", nextState.testId);
          if (nextState.attemptId) {
            sp.set("attemptId", nextState.attemptId);
          } else {
            sp.delete("attemptId");
          }
          sp.delete("test_id");
          sp.delete("attempt_id");
        } else {
          sp.delete("view");
          sp.delete("testId");
          sp.delete("attemptId");
          sp.delete("test_id");
          sp.delete("attempt_id");
        }
        const qs = sp.toString();
        nextSearch = qs ? `?${qs}` : "";
      } catch {
        // Ignore query string mutation error
      }
    }
    const nextUrl =
      typeof window !== "undefined"
        ? `${window.location.pathname || "/"}${nextSearch}${nextHash}`
        : nextHash;
    if (nextState.view === "dashboard" || nextState.view === "landing") {
      this._traceRedirect("_syncHistory", `Setting route to ${nextState.view}`, { nextUrl });
    }
    if (mode === "replace") {
      window.history.replaceState(nextState, "", nextUrl);
    } else {
      window.history.pushState(nextState, "", nextUrl);
    }
  }

  _handleOverlayHistory(name, isOpen, { replaceOverlay = false } = {}) {
    if (this._isRestoringFromHistory || !this._historyReady) return false;

    if (isOpen) {
      const mode = replaceOverlay || Boolean(window.history.state?.overlay) ? "replace" : "push";
      this._syncHistory(
        {
          view: this._isUnlocked() ? this.currentView : "landing",
          section: this.activeSectionId,
          testId: this._activeTestId,
          hubTab: this.hubTab,
          overlay: name
        },
        mode
      );
      return true;
    }

    const cur = window.history.state;
    if (cur?.tpRoute && cur.overlay === name && (cur.seq ?? 0) > 0) {
      window.history.back();
      return true;
    }
    return false;
  }

  async _resolveTestForResume(testId, hint = null) {
    if (!testId) return null;
    let test = this.tests.find((t) => t.id === testId);
    if (test) return test;

    if (hint?.section && hint?.subSection) {
      await this._loadSubjectFolderSets(hint.section, hint.subSection);
      test = this.tests.find((t) => t.id === testId);
      if (test) return test;
    }

    const indexMap = this.subjectIndexes || {};
    for (const [secKey, subMap] of Object.entries(indexMap)) {
      for (const subKey of Object.keys(subMap || {})) {
        await this._loadSubjectFolderSets(secKey, subKey);
        test = this.tests.find((t) => t.id === testId);
        if (test) return test;
      }
    }
    return null;
  }

  async _initRouteHistory() {
    this._historyReady = true;
    const unlocked = this._isUnlocked();
    const initial = this._parseHash(window.location.hash);

    if (initial.testId && (initial.view === "exam" || initial.view === "instructions")) {
      const preResolved =
        this.tests.find((t) => String(t.id || t.test_id || "") === String(initial.testId)) ||
        (unlocked ? await this._resolveTestForResume(initial.testId) : null);
      const directLock = getTestScheduleLockState(preResolved || initial.testId);
      if (directLock.isLocked) {
        if (!unlocked) {
          this._syncHistory({ view: "landing", testId: null, attemptId: null, overlay: null }, "replace");
          return;
        }
        this._handleLockedTestAccess(preResolved || initial.testId, directLock, {
          showModal: false,
          showToastMsg: false,
          preserveCurrentSection: true
        });
        return;
      }
    }

    if (!unlocked) {
      this._traceRedirect("_initRouteHistory", "Locked / unauthenticated user redirected to landing", { initial });
      this._syncHistory({ view: "landing", testId: null, attemptId: null, overlay: null }, "replace");
      return;
    }

    if (initial.view === "solutions" || initial.view === "analytics") {
      const restored = await this._restoreReviewRoute(initial);
      if (restored) {
        return;
      }
      this._traceRedirect("_initRouteHistory", "Review attempt missing after load", { initial });
      this.showToast("Attempt not found for this test yet. Redirected to Dashboard.");
    }

    const activeRef = this.examEngine?.getActiveDraftRef?.() || null;
    const resumeTargetId =
      initial.view === "exam" && initial.testId ? initial.testId : activeRef?.testId || null;

    if (resumeTargetId && getTestScheduleLockState(resumeTargetId).isLocked) {
      const lockedObj = this.tests.find((t) => t.id === resumeTargetId) || resumeTargetId;
      this._handleLockedTestAccess(lockedObj, getTestScheduleLockState(lockedObj), {
        showModal: false,
        showToastMsg: false,
        preserveCurrentSection: true
      });
      return;
    }

    if (resumeTargetId && !getTestScheduleLockState(resumeTargetId).isLocked) {
      const resumeDraft = this.examEngine?.loadDraft?.(resumeTargetId);
      if (resumeDraft && resumeDraft.submitted === false) {
        const test = await this._resolveTestForResume(resumeTargetId, {
          section: resumeDraft.section || activeRef?.section,
          subSection: resumeDraft.subSection || activeRef?.subSection
        });
        if (test) {
          if (resumeDraft.section && resumeDraft.section !== this.activeSectionId) {
            this.selectSection(resumeDraft.section, { historyMode: "none" });
          }
          if (resumeDraft.subSection && resumeDraft.subSection !== this.activeSubSectionId) {
            this.selectSubSection(resumeDraft.subSection, { historyMode: "none" });
          }

          const hasAppHistory = Boolean(window.history.state?.tpRoute);
          const examHistoryMode = hasAppHistory ? "replace" : "push";
          if (!hasAppHistory) {
            window.history.replaceState(
              this._buildRouteState({
                view: "dashboard",
                section: this.activeSectionId,
                subSection: this.activeSubSectionId,
                testId: null,
                overlay: null,
                seq: 0
              }),
              "",
              this._buildHash({
                view: "dashboard",
                section: this.activeSectionId,
                subSection: this.activeSubSectionId
              })
            );
          }

          this._isRestoringFromHistory = true;
          try {
            this.examEngine.resumeExamFromDraft(test, resumeDraft, { historyMode: "none" });
          } finally {
            this._isRestoringFromHistory = false;
          }
          this._syncHistory({ view: "exam", testId: test.id, overlay: null }, examHistoryMode);
          return;
        }
      }
    }

    if (initial.view === "myAnalytics") {
      this._isRestoringFromHistory = true;
      try {
        this.openMyAnalytics(initial.hubTab || "history", { historyMode: "none" });
      } finally {
        this._isRestoringFromHistory = false;
      }
      this._syncHistory({ view: "myAnalytics", hubTab: this.hubTab, testId: null, overlay: null }, "replace");
      return;
    }

    if (initial.view === "instructions" && initial.testId) {
      const test =
        this.tests.find((t) => t.id === initial.testId) || (await this._resolveTestForResume(initial.testId));
      const instrLock = getTestScheduleLockState(test || initial.testId);
      if (instrLock.isLocked) {
        this._handleLockedTestAccess(test || initial.testId, instrLock, {
          showModal: false,
          showToastMsg: false,
          preserveCurrentSection: true
        });
        return;
      }
      if (test) {
        this._isRestoringFromHistory = true;
        try {
          this.examEngine.openInstructions(test, { historyMode: "none" });
        } finally {
          this._isRestoringFromHistory = false;
        }
        this._syncHistory({ view: "instructions", testId: test.id, overlay: null }, "replace");
        return;
      }
    }

    if (initial.view === "dashboard" && initial.section) {
      this.selectSection(initial.section, { historyMode: "none" });
      if (initial.subSection) {
        this.selectSubSection(initial.subSection, { historyMode: "none" });
      }
    }
    this._syncHistory(
      {
        view: "dashboard",
        section: this.activeSectionId,
        subSection: this.activeSubSectionId,
        testId: null,
        overlay: null
      },
      "replace"
    );
  }

  async _restoreReviewRoute(routeState, { pushBaseDashboard = true } = {}) {
    if (this.authLoading) return false;
    this.attemptLoading = true;
    try {
      const reqTestId = routeState?.testId || null;
      const reqAttemptId = routeState?.attemptId || null;
      const reviewCtx =
        this.examEngine?.readReviewContext?.({ testId: reqTestId, attemptId: reqAttemptId }) || null;
      const targetTestId = reqTestId || reviewCtx?.testId || null;
      const targetAttemptId = reqAttemptId || reviewCtx?.attemptId || null;
      if (!targetTestId) return false;

      if (!this.testsLoaded) {
        await this._loadTests();
      }
      const test = await this._resolveTestForResume(targetTestId);
      if (!test) return false;

      let attempt = null;
      if (
        reviewCtx?.attempt &&
        Array.isArray(reviewCtx.attempt.responses) &&
        (!targetAttemptId ||
          String(reviewCtx.attempt.attemptId || reviewCtx.attempt.id || "") === String(targetAttemptId))
      ) {
        attempt = reviewCtx.attempt;
      }
      if (!attempt || !Array.isArray(attempt.responses)) {
        attempt = (await authService.resolveAttempt({ attemptId: targetAttemptId, testId: test.id })) || attempt;
      }
      if (!attempt) return false;

      const resolvedAttId = attempt.attemptId || attempt.id || targetAttemptId || null;
      const isSameReviewCtx = Boolean(reviewCtx && String(reviewCtx.testId) === String(test.id));

      const hasAppHistory = Boolean(window.history.state?.tpRoute);
      if (pushBaseDashboard && !hasAppHistory) {
        const dashState = this._buildRouteState({
          view: "dashboard",
          section: this.activeSectionId,
          subSection: this.activeSubSectionId,
          testId: null,
          attemptId: null,
          overlay: null,
          seq: 0
        });
        window.history.replaceState(dashState, "", this._buildHash(dashState));
      }

      this._isRestoringFromHistory = true;
      try {
        if (routeState.view === "solutions") {
          this.examEngine.openSolutionViewer(attempt, test, {
            historyMode: "none",
            initialIndex: isSameReviewCtx ? Number(reviewCtx.currentIndex || 0) : 0,
            initialSectionIndex: isSameReviewCtx ? reviewCtx.sectionIndex : null,
            initialLang: isSameReviewCtx ? reviewCtx.lang : null
          });
        } else {
          this.examEngine.showAnalytics(attempt, test, { historyMode: "none" });
        }
      } finally {
        this._isRestoringFromHistory = false;
      }

      this._syncHistory(
        {
          view: routeState.view,
          testId: test.id,
          attemptId: resolvedAttId,
          overlay: null
        },
        hasAppHistory || !pushBaseDashboard ? "replace" : "push"
      );
      return true;
    } catch (err) {
      console.warn("[TestPro] Failed to hydrate review screen:", err?.message || err);
      return false;
    } finally {
      this.attemptLoading = false;
    }
  }

  _syncOverlayFromState(overlayName) {
    if (overlayName !== "info") {
      this.dom.infoModal.hidden = true;
    }
    if (overlayName !== "submit" && this.examEngine?.dom?.submitModal) {
      this.examEngine.dom.submitModal.hidden = true;
    }
    if (overlayName !== "palette" && this.examEngine) {
      this.examEngine._togglePaletteDrawer(false, { syncHistory: false });
    }
    if (overlayName !== "profile") {
      this.profileAuth?.closeProfileModalIfEditable?.();
    }

    if (overlayName === "palette" && this.currentView === "exam" && this.examEngine?.session) {
      this.examEngine._togglePaletteDrawer(true, { syncHistory: false });
    } else if (overlayName === "submit" && this.currentView === "exam" && this.examEngine?.session) {
      this.examEngine._openSubmitModal({ syncHistory: false });
    } else if (overlayName === "profile" && this._isUnlocked()) {
      this.profileAuth?.openProfileModal?.();
    }
  }

  _handlePopState(event) {
    const rawState = event.state;
    const parsed = rawState?.tpRoute ? rawState : this._parseHash(window.location.hash);

    this._isRestoringFromHistory = true;
    try {
      const unlocked = this._isUnlocked();

      if (!unlocked) {
        this._syncOverlayFromState(parsed?.overlay || null);
        if (parsed?.view && parsed.view !== "landing") {
          const landingState = this._buildRouteState({
            view: "landing",
            overlay: parsed?.overlay || null,
            seq: Math.max(0, Number(rawState?.seq) || 0)
          });
          window.history.replaceState(landingState, "", "#landing");
        }
        this._syncLandingGate();
        return;
      }

      // Guard against back-navigation loop onto #landing when already signed in
      if (parsed.view === "landing") {
        const dashState = this._buildRouteState({
          view: "dashboard",
          section: this.activeSectionId,
          testId: null,
          overlay: parsed.overlay || null,
          seq: Math.max(0, Number(rawState?.seq) || 0)
        });
        window.history.replaceState(dashState, "", this._buildHash(dashState));
        this._applyRestoredState(dashState);
        return;
      }

      // Prevent popping back into an already-submitted/empty exam session
      if (parsed.view === "exam" && !this.examEngine?.session) {
        if ((rawState?.seq ?? 0) > 0) {
          this._isRestoringFromHistory = false;
          window.history.back();
          return;
        }
        const matchedTest = parsed.testId ? this.tests.find((t) => t.id === parsed.testId) : null;
        const fallback = matchedTest
          ? this._buildRouteState({ view: "instructions", testId: matchedTest.id, attemptId: null, seq: 0 })
          : this._buildRouteState({ view: "dashboard", section: this.activeSectionId, testId: null, attemptId: null, seq: 0 });
        window.history.replaceState(fallback, "", this._buildHash(fallback));
        this._applyRestoredState(fallback);
        return;
      }

      if (parsed.view === "solutions" || parsed.view === "analytics") {
        this._restoreReviewRoute(parsed, { pushBaseDashboard: false }).then((ok) => {
          if (!ok && !this.authLoading && !this.attemptLoading) {
            this.navigateView("dashboard", { historyMode: "replace" });
          }
        });
        this._syncOverlayFromState(parsed?.overlay || null);
        return;
      }

      this._applyRestoredState(parsed);
    } finally {
      this._isRestoringFromHistory = false;
    }
  }

  _applyRestoredState(targetState) {
    const view = targetState?.view || "dashboard";

    if (view !== "exam" && this.currentView === "exam" && this.examEngine?.session) {
      this.examEngine.abortSession();
    }
    if (view !== "solutions" && view !== "exam" && this.examEngine?.solutionSession) {
      this.examEngine.closeSolutionViewer({ navigate: false });
    }

    if (view === "dashboard") {
      if (targetState.section && targetState.section !== this.activeSectionId) {
        this.selectSection(targetState.section, { historyMode: "none" });
      }
      if (targetState.subSection && targetState.subSection !== this.activeSubSectionId) {
        this.selectSubSection(targetState.subSection, { historyMode: "none" });
      }
      this.navigateView("dashboard", { historyMode: "none" });
    } else if (view === "instructions") {
      const test = targetState.testId ? this.tests.find((t) => t.id === targetState.testId) : null;
      const instrLock = targetState.testId ? getTestScheduleLockState(test || targetState.testId) : null;
      if (instrLock?.isLocked) {
        this._handleLockedTestAccess(test || targetState.testId, instrLock, {
          showModal: false,
          showToastMsg: false,
          preserveCurrentSection: true
        });
        return;
      }
      if (test) {
        this.examEngine.openInstructions(test, { historyMode: "none" });
      } else {
        this.navigateView("dashboard", { historyMode: "replace" });
      }
    } else if (view === "exam") {
      const test = targetState.testId ? this.tests.find((t) => t.id === targetState.testId) : null;
      const examLock = targetState.testId ? getTestScheduleLockState(test || targetState.testId) : null;
      if (examLock?.isLocked) {
        this._handleLockedTestAccess(test || targetState.testId, examLock, {
          showModal: false,
          showToastMsg: false,
          preserveCurrentSection: true
        });
        return;
      }
      this.navigateView("exam", { historyMode: "none", testId: targetState.testId });
    } else if (view === "solutions" || view === "analytics") {
      const test = targetState.testId ? this.tests.find((t) => t.id === targetState.testId) : null;
      const attempt =
        this.examEngine.activeAnalyticsAttempt &&
          this.examEngine.activeAnalyticsAttempt.testId === targetState.testId &&
          (!targetState.attemptId ||
            String(this.examEngine.activeAnalyticsAttempt.attemptId || "") === String(targetState.attemptId))
          ? this.examEngine.activeAnalyticsAttempt
          : authService.getAttemptByIdOrTest?.(targetState.attemptId, targetState.testId) || null;
      if (test && attempt) {
        if (view === "solutions") {
          this.examEngine.openSolutionViewer(attempt, test, { historyMode: "none" });
        } else {
          this.examEngine.showAnalytics(attempt, test, { historyMode: "none" });
        }
      } else {
        this._restoreReviewRoute(targetState, { pushBaseDashboard: false }).then((ok) => {
          if (!ok && !this.authLoading && !this.attemptLoading) {
            this.navigateView("dashboard", { historyMode: "replace" });
          }
        });
      }
    } else if (view === "myAnalytics") {
      this.openMyAnalytics(targetState.hubTab || "history", { historyMode: "none" });
    }

    this._syncOverlayFromState(targetState?.overlay || null);
  }

  navigateView(
    viewName,
    { historyMode = "push", testId = undefined, attemptId = undefined, hubTab = undefined, preferHistoryBack = false } = {}
  ) {
    if (preferHistoryBack && !this._isRestoringFromHistory && (window.history.state?.seq ?? 0) > 0) {
      window.history.back();
      return;
    }

    this._setProfileMenuOpen(null);
    this.currentView = viewName;
    if (testId !== undefined) {
      this._activeTestId = testId;
    } else if (viewName === "dashboard" || viewName === "myAnalytics") {
      this._activeTestId = null;
    }
    if (attemptId !== undefined) {
      this._activeAttemptId = attemptId;
    } else if (viewName === "dashboard" || viewName === "myAnalytics" || viewName === "instructions" || viewName === "exam") {
      this._activeAttemptId = null;
    }

    const domViewKey = viewName === "solutions" ? "exam" : viewName;
    Object.entries(this.dom.views).forEach(([key, el]) => {
      const active = key === domViewKey;
      el.hidden = !active;
      el.classList.toggle("view-active", active);
    });

    this.dom.navbar.hidden =
      viewName === "exam" ||
      viewName === "solutions" ||
      viewName === "analytics" ||
      (viewName === "dashboard" && this._isUnlocked());

    if (viewName !== "analytics") {
      this._setAnDrawerOpen?.(false);
    }
    if (viewName !== "dashboard") {
      this._setDashDrawerOpen?.(false);
    } else {
      document.querySelectorAll("[data-dash-nav]").forEach((b) =>
        b.classList.toggle("active", b.dataset.dashNav === "dashboard")
      );
    }
    if (viewName === "analytics") {
      document.querySelectorAll("[data-an-nav]").forEach((b) =>
        b.classList.toggle("active", b.dataset.anNav === "analytics")
      );
    }
    this._syncNotificationBadges();
    this._syncExamCandidateBadge();
    this._syncOfflineScreenState(isAppOnline());
    if (viewName === "dashboard") {
      this._traceRedirect("navigateView", "Explicit navigation to dashboard", { historyMode });
      this.examEngine?.clearReviewContext?.();
      if (this.testsLoaded) {
        this._renderTestsGrid(false);
      }
      window.requestAnimationFrame(() => this._positionSectionIndicator());
    }
    window.scrollTo({ top: 0, behavior: "smooth" });

    if (historyMode !== "none") {
      this._syncHistory(
        {
          view: viewName,
          section: this.activeSectionId,
          testId: this._activeTestId,
          hubTab: hubTab || this.hubTab,
          overlay: null
        },
        historyMode
      );
    }
  }

  _getInitials(name) {
    return (name || "TP")
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0])
      .join("")
      .toUpperCase();
  }

  _renderAvatarInto(container, profile) {
    if (!container) return;
    container.innerHTML = "";
    if (profile.photoURL) {
      const img = document.createElement("img");
      img.src = profile.photoURL;
      img.alt = profile.fullName || "Candidate";
      img.referrerPolicy = "no-referrer";
      container.appendChild(img);
    } else {
      container.textContent = this._getInitials(profile.fullName);
    }
  }

  _closeTransientOverlays() {
    this._setProfileMenuOpen(null);
    if (this.dom.infoModal) this.dom.infoModal.hidden = true;
    this.profileAuth?.closeProfileModalIfEditable?.();
  }

  _setProfileMenuOpen(target) {
    this.profileMenuOpen = target || null;

    const navOpen = this.profileMenuOpen === "navbar";
    if (this.dom.navbarProfileMenu) this.dom.navbarProfileMenu.hidden = !navOpen;
    if (this.dom.navbarProfileChip) {
      this.dom.navbarProfileChip.setAttribute("aria-expanded", String(navOpen));
      this.dom.navbarProfileChip.classList.toggle("is-open", navOpen);
    }

    const examOpen = this.profileMenuOpen === "exam";
    if (this.dom.examProfileMenu) this.dom.examProfileMenu.hidden = !examOpen;
    if (this.dom.examCandidateBadgeBtn) {
      this.dom.examCandidateBadgeBtn.setAttribute("aria-expanded", String(examOpen));
      this.dom.examCandidateBadgeBtn.classList.toggle("is-open", examOpen);
    }

    const anOpen = this.profileMenuOpen === "analytics";
    if (this.dom.anProfileMenu) this.dom.anProfileMenu.hidden = !anOpen;
    if (this.dom.anProfileBtn) {
      this.dom.anProfileBtn.setAttribute("aria-expanded", String(anOpen));
      this.dom.anProfileBtn.classList.toggle("is-open", anOpen);
    }

    const dashOpen = this.profileMenuOpen === "dashboard";
    if (this.dom.dashProfileMenu) this.dom.dashProfileMenu.hidden = !dashOpen;
    if (this.dom.dashProfileBtn) {
      this.dom.dashProfileBtn.setAttribute("aria-expanded", String(dashOpen));
      this.dom.dashProfileBtn.classList.toggle("is-open", dashOpen);
    }
  }

  _applyCandidateProfile(profile) {
    this.currentProfile = profile || null;
    this._setProfileMenuOpen(null);

    if (!this.currentProfile) {
      if (this.dom.navbarProfileWrap) this.dom.navbarProfileWrap.hidden = true;
      if (this.dom.anProfileName) this.dom.anProfileName.textContent = "Candidate";
      if (this.dom.anProfileAvatar) this.dom.anProfileAvatar.textContent = "TP";
      if (this.dom.dashProfileName) this.dom.dashProfileName.textContent = "Candidate";
      if (this.dom.dashProfileAvatar) this.dom.dashProfileAvatar.textContent = "TP";
      if (this.dom.dashSideUserName) this.dom.dashSideUserName.textContent = "Candidate";
      if (this.dom.dashSideAvatar) this.dom.dashSideAvatar.textContent = "TP";
      this._syncExamCandidateBadge();
      this._renderAuthSlot(authService.getAuthState());
      return;
    }

    if (this.dom.navbarProfileWrap) {
      this._renderAvatarInto(this.dom.chipAvatar, this.currentProfile);
      this.dom.chipName.textContent = sanitizePublicName(this.currentProfile.fullName);
      this.dom.navbarProfileWrap.hidden = false;
    }

    if (this.dom.examCandidateBadge) {
      this._renderAvatarInto(this.dom.examBadgeAvatar, this.currentProfile);
      this.dom.examBadgeName.textContent = sanitizePublicName(this.currentProfile.fullName);
    }
    if (this.dom.railPaletteAvatar) {
      this._renderAvatarInto(this.dom.railPaletteAvatar, this.currentProfile);
    }
    if (this.dom.railPaletteName) {
      this.dom.railPaletteName.textContent = sanitizePublicName(this.currentProfile.fullName);
    }
    if (this.dom.sscCenterCandidateName) {
      this.dom.sscCenterCandidateName.textContent = sanitizePublicName(this.currentProfile.fullName);
    }
    if (this.dom.sscHeaderAvatar) {
      this._renderAvatarInto(this.dom.sscHeaderAvatar, this.currentProfile);
    }
    if (this.dom.anProfileAvatar) {
      this._renderAvatarInto(this.dom.anProfileAvatar, this.currentProfile);
    }
    if (this.dom.anProfileName) {
      this.dom.anProfileName.textContent = sanitizePublicName(this.currentProfile.fullName);
    }
    if (this.dom.dashProfileAvatar) {
      this._renderAvatarInto(this.dom.dashProfileAvatar, this.currentProfile);
    }
    if (this.dom.dashProfileName) {
      this.dom.dashProfileName.textContent = sanitizePublicName(this.currentProfile.fullName);
    }
    if (this.dom.dashSideAvatar) {
      this._renderAvatarInto(this.dom.dashSideAvatar, this.currentProfile);
    }
    if (this.dom.dashSideUserName) {
      this.dom.dashSideUserName.textContent = sanitizePublicName(this.currentProfile.fullName);
    }

    this._syncExamCandidateBadge();
    this._syncLandingGate();
    this._renderAuthSlot(authService.getAuthState());
  }

  _syncLandingGate() {
    if (!this.landingGate) return;
    if (!this._initialAuthResolved) return;
    const inActiveExam = this.currentView === "exam" && Boolean(this.examEngine?.session);
    if (!isAppOnline() && !inActiveExam) {
      this.landingGate.setGateUnlocked(false);
      this._syncOfflineScreenState(false);
      return;
    }
    const authState = authService.getAuthState();
    const isUnlocked = Boolean(authState.isLoggedIn && this.currentProfile);
    this.landingGate.setGateUnlocked(isUnlocked);
    this.dom.navbar.hidden =
      this.currentView === "exam" ||
      this.currentView === "solutions" ||
      this.currentView === "analytics" ||
      (this.currentView === "dashboard" && isUnlocked);
    this._syncOfflineScreenState(isAppOnline());
  }

  _syncExamCandidateBadge() {
    const show = (this.currentView === "exam" || this.currentView === "solutions") && Boolean(this.currentProfile);
    if (this.dom.examCandidateBadge) {
      this.dom.examCandidateBadge.hidden = !show;
    }
    document.body.classList.toggle("exam-candidate-visible", show);
  }

  _renderSectionTabs() {
    const sections = CONFIG.sections || [];
    if (!this.dom.categoryTabs) return;
    this.dom.categoryTabs.dataset.activeSection = this.activeSectionId;
    this.dom.categoryTabs.innerHTML = "";

    const tagPresets = {
      ssc: ["CGL", "CHSL", "MTS", "CPO", "GD", "Steno", "JE"],
      railway: ["RRB NTPC", "Group D", "ALP", "JE", "RPF"],
      "state-exams": ["UP Police", "UPSI", "Constable", "UPSSSC"]
    };

    sections.forEach((sec) => {
      const isActive = sec.id === this.activeSectionId;
      const secCount = this._getTestsForSection(sec.id).length;
      const tags = tagPresets[sec.id] || String(sec.subtitle || "").split("•").map((s) => s.trim()).filter(Boolean);
      const countText = this.testsLoaded
        ? `${secCount} Mock ${secCount === 1 ? "Test" : "Tests"} Available`
        : "Loading mock tests...";

      const card = document.createElement("button");
      card.type = "button";
      card.className = `exam-cat-card${isActive ? " active" : ""}`;
      card.dataset.sectionId = sec.id;
      card.setAttribute("role", "tab");
      card.setAttribute("aria-selected", String(isActive));
      const emblemHtml = sec.iconPng
        ? `<img src="${sec.iconPng}" alt="${sec.fullTitle || `${sec.label} Exams`}" class="exam-cat-emblem-img" />`
        : sec.logoSvg;
      const emblemToneClass =
        sec.id === "railway"
          ? "is-railway"
          : sec.id === "state-exams"
            ? "is-state-exams"
            : "is-ssc";
      card.innerHTML = `
        <span class="exam-cat-emblem ${emblemToneClass}">${emblemHtml}</span>
        <span class="exam-cat-body">
          <strong class="exam-cat-title"></strong>
          <span class="exam-cat-tags">${tags.map((t, idx) => `<span class="exam-tag tone-${idx % 6}">${t}</span>`).join("")}</span>
          <span class="exam-cat-foot">
            <span class="exam-cat-count mono-num">${countText}</span>
            <span class="exam-cat-status ${isActive ? "is-selected" : ""}">${isActive ? "Active Selected" : "Explore Tests"}</span>
          </span>
        </span>
      `;
      card.querySelector(".exam-cat-title").textContent = sec.fullTitle || `${sec.label} Exams`;

      card.addEventListener("click", () => {
        this.selectSection(sec.id);
      });

      this.dom.categoryTabs.appendChild(card);
    });

    const activeSec = getSectionMeta(this.activeSectionId);
    if (this.dom.dashBreadcrumbExam) {
      this.dom.dashBreadcrumbExam.textContent = activeSec.fullTitle || `${activeSec.label} Exams`;
    }
  }

  selectSection(sectionId, { historyMode = "push" } = {}) {
    const normalized = String(sectionId || "").trim().toLowerCase();
    const sections = CONFIG.sections || [];
    const target = sections.find((s) => s.id.toLowerCase() === normalized);
    if (!target || this.activeSectionId === target.id) return;

    this.activeSectionId = target.id;
    this.activeExamFolderId = this._defaultExamFolderForSection(target.id);
    if (!this._findSubSectionMeta(target.id, this.activeSubSectionId, true)) {
      const fallbackSub = this._findSubSectionMeta(target.id, "sectional-test", true) || this._findSubSectionMeta(target.id, "", false);
      this.activeSubSectionId = fallbackSub?.id || "sectional-test";
    }
    this._renderSectionTabs();
    this._renderActiveSectionBanner();
    this._renderSubSectionFolders();
    this._renderTestsGrid(true);
    const extraPreloads =
      this.activeSectionId === "ssc"
        ? ["ssc-cgl", "ssc-chsl", "ssc-mts", "ssc-cpo", "ssc-gd", "ssc-steno", "ssc-je"]
        : this.activeSectionId === "railway"
          ? ["rrb-ntpc", "rrb-alp", "rpf-constable", "group-d"]
          : ["full-mock"];
    Promise.allSettled([
      this._loadSubjectFolderSets(this.activeSectionId, "sectional-test"),
      ...extraPreloads.map((subId) => this._loadSubjectFolderSets(this.activeSectionId, subId)),
      this._loadSubjectFolderSets(this.activeSectionId, this.activeSubSectionId)
    ]);

    if (historyMode !== "none" && this.currentView === "dashboard" && this._isUnlocked()) {
      this._syncHistory(
        { view: "dashboard", section: this.activeSectionId, subSection: this.activeSubSectionId, testId: null, overlay: null },
        historyMode
      );
    }
  }

  _getExamFoldersForSection(sectionId) {
    const rows = this._getSectionFoldersStructure(sectionId);
    const folders = [];
    rows.forEach((row) => {
      if (String(row.group || "").toLowerCase() === "exam-folder" && Array.isArray(row.folders)) {
        folders.push(...row.folders);
      }
    });
    return folders;
  }

  _defaultExamFolderForSection(sectionId) {
    const folders = this._getExamFoldersForSection(sectionId);
    return folders.length > 0 ? folders[0].id : null;
  }

  selectExamFolder(examFolderId) {
    const folders = this._getExamFoldersForSection(this.activeSectionId);
    const match = folders.find((f) => f.id.toLowerCase() === String(examFolderId || "").trim().toLowerCase());
    if (!match) return;
    this.activeExamFolderId = match.id;
    this._renderSubSectionFolders();
    this._renderTestsGrid(true);
  }

  _getSectionFoldersStructure(sectionId) {
    const fromData = this.sectionStructures?.[String(sectionId || "").toLowerCase()];
    if (Array.isArray(fromData) && fromData.length) return fromData;
    if (String(sectionId || "").toLowerCase() === "state-exams") {
      return [
        {
          rowLabel: "State Exam Folders",
          group: "exam-folder",
          folders: [
            {
              id: "up-police",
              label: "UP Police",
              parent: "state-exams",
              group: "exam-folder",
              iconPng: "./icons/up-police.png"
            }
          ]
        },
        {
          rowLabel: null,
          group: "sectional",
          folders: [{ id: "sectional-test", label: "Sectional Test", parent: "up-police", group: "sectional" }]
        },
        {
          rowLabel: null,
          group: "full-mock",
          folders: [{ id: "full-mock", label: "FULL MOCK", parent: "up-police", group: "full-mock" }]
        }
      ];
    }
    return Array.isArray(CONFIG.sectionFolders) ? CONFIG.sectionFolders : [];
  }

  _findSubSectionMeta(sectionId, subId, strict = false) {
    const rows = this._getSectionFoldersStructure(sectionId).filter(
      (r) => String(r.group || "").toLowerCase() !== "exam-folder"
    );
    const rawNorm = String(subId || "").trim().toLowerCase();
    const secNorm = String(sectionId || "").trim().toLowerCase();
    const normalized =
      rawNorm === "full-mock" && secNorm === "ssc"
        ? "ssc-cgl"
        : rawNorm === "full-mock" && secNorm === "railway"
          ? "rrb-ntpc"
          : rawNorm;
    for (const row of rows) {
      const match = (row.folders || []).find((f) => f.id.toLowerCase() === normalized);
      if (match) return match;
      for (const f of row.folders || []) {
        if (Array.isArray(f.subFolders)) {
          const subMatch = f.subFolders.find((sf) => sf.id.toLowerCase() === normalized);
          if (subMatch) return subMatch;
        }
      }
    }
    if (strict) return null;
    for (const row of rows) {
      if (row.folders?.length) return row.folders[0];
    }
    return { id: "sectional-test", label: "Sectional Test", group: "sectional" };
  }

  _getSubjectIndexUrl(sectionId, subSectionId, examFolderId = this.activeExamFolderId) {
    const sec = String(sectionId || "").trim().toLowerCase();
    const sub = String(subSectionId || "sectional-test").trim().toLowerCase();
    const folder = String(examFolderId || this._defaultExamFolderForSection(sec) || "").trim().toLowerCase();
    const scopedKey = folder ? `${folder}::${sub}` : "";
    return (
      (scopedKey && (this.subjectIndexes?.[sec]?.[scopedKey] || CONFIG.data?.subjectIndexPaths?.[sec]?.[scopedKey])) ||
      this.subjectIndexes?.[sec]?.[sub] ||
      CONFIG.data?.subjectIndexPaths?.[sec]?.[sub] ||
      null
    );
  }

  _mergeTestsIntoCatalog(incomingTests) {
    if (!Array.isArray(incomingTests) || !incomingTests.length) return 0;
    const existingIds = new Set(this.tests.map((t) => t?.id).filter(Boolean));
    let added = 0;
    incomingTests.forEach((testObj) => {
      if (!testObj || !testObj.id || existingIds.has(testObj.id)) return;
      existingIds.add(testObj.id);
      this.tests.push(testObj);
      added += 1;
    });
    return added;
  }

  async _loadSubjectFolderSets(sectionId, subSectionId) {
    const secKey = String(sectionId || "").trim().toLowerCase();
    const subKey = String(subSectionId || "sectional-test").trim().toLowerCase();
    const cacheKey = `${secKey}::${subKey}`;

    if (this._subjectIndexCache.has(cacheKey)) {
      const cached = this._subjectIndexCache.get(cacheKey);
      if (this._mergeTestsIntoCatalog(cached) > 0 && this.testsLoaded) {
        this._renderSubSectionFolders();
        this._renderTestsGrid(false);
      }
      return cached;
    }

    if (this._subjectIndexInFlight.has(cacheKey)) {
      return this._subjectIndexInFlight.get(cacheKey);
    }

    const indexUrl = this._getSubjectIndexUrl(secKey, subKey);
    if (!indexUrl) {
      this._subjectIndexCache.set(cacheKey, []);
      return [];
    }

    const folderMeta = this._findSubSectionMeta(secKey, subKey, true);
    const loadPromise = (async () => {
      try {
        const res = await fetch(indexUrl, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const payload = await res.json();

        const defaults = {
          section: secKey,
          ...(folderMeta?.parent ? { examFolder: folderMeta.parent } : this._defaultExamFolderForSection(secKey) ? { examFolder: this._defaultExamFolderForSection(secKey) } : {}),
          group: payload.group || folderMeta?.group,
          subSection: subKey,
          marking: payload.marking,
          defaultDurationMinutes: payload.defaultDurationMinutes,
          sourcePath: indexUrl
        };

        const rawSets = [];
        if (Array.isArray(payload.sets)) rawSets.push(...payload.sets);
        if (Array.isArray(payload.tests)) rawSets.push(...payload.tests);

        if (Array.isArray(payload.setFiles) && payload.setFiles.length > 0) {
          const canonicalPath = (p) => String(p || "").trim().replace(/^\.\//, "").toLowerCase();
          const pendingFiles = payload.setFiles.filter((entry) => {
            const p = typeof entry === "string" ? entry : entry?.path || entry?.file;
            return Boolean(p && !this._loadedTestFilePaths.has(canonicalPath(p)));
          });
          if (pendingFiles.length > 0) {
            const fileResults = await Promise.allSettled(
              pendingFiles.map(async (entry) => {
                const p = typeof entry === "string" ? entry : entry?.path || entry?.file;
                const fRes = await fetch(p, { cache: "no-store" });
                if (!fRes.ok) throw new Error(`HTTP ${fRes.status}`);
                const parsed = await fRes.json();
                this._loadedTestFilePaths.add(canonicalPath(p));
                return parsed;
              })
            );
            fileResults.forEach((r) => {
              if (r.status === "fulfilled" && r.value) {
                if (Array.isArray(r.value.sets)) rawSets.push(...r.value.sets);
                else if (Array.isArray(r.value.tests)) rawSets.push(...r.value.tests);
                else rawSets.push(r.value);
              }
            });
          }
        }

        const normalizedSets = rawSets
          .map((item) => {
            try {
              return normalizeModularTestSet(item, defaults);
            } catch (itemErr) {
              console.warn(`[TestPro] Skipped malformed set in ${indexUrl}:`, itemErr?.message || itemErr);
              return null;
            }
          })
          .filter(Boolean);

        this._subjectIndexCache.set(cacheKey, normalizedSets);
        const added = this._mergeTestsIntoCatalog(normalizedSets);
        if (added > 0) {
          this._renderSectionTabs();
          this._renderSubSectionFolders();
          if (this.activeSectionId === secKey && this.activeSubSectionId === subKey) {
            this._renderTestsGrid(true);
          }
        }
        return normalizedSets;
      } catch (err) {
        console.warn(`[TestPro] Subject folder index load skipped (${indexUrl}):`, err?.message || err);
        return [];
      } finally {
        this._subjectIndexInFlight.delete(cacheKey);
      }
    })();

    this._subjectIndexInFlight.set(cacheKey, loadPromise);
    return loadPromise;
  }

  _getTestsForSection(sectionId) {
    const activeKey = String(sectionId || "").toLowerCase();
    return this.tests.filter(
      (t) => String(t.section || t.category || "").trim().toLowerCase() === activeKey
    );
  }

  _getTestsForExamFolder(sectionId, examFolderId) {
    const folderKey = String(examFolderId || "").trim().toLowerCase();
    const secTests = this._getTestsForSection(sectionId);
    if (!folderKey) return secTests;
    return secTests.filter(
      (t) => String(t.examFolder || t.parentFolder || "").trim().toLowerCase() === folderKey
    );
  }

  _getTestsForFolder(sectionId, subSectionId, examFolderId = this.activeExamFolderId) {
    const folderKey = String(subSectionId || "sectional-test").trim().toLowerCase();
    const hasExamFolders = this._getExamFoldersForSection(sectionId).length > 0;
    const pool = hasExamFolders
      ? this._getTestsForExamFolder(sectionId, examFolderId || this._defaultExamFolderForSection(sectionId))
      : this._getTestsForSection(sectionId);
    return pool.filter(
      (t) => String(t.subSection || "sectional-test").trim().toLowerCase() === folderKey
    );
  }

  selectSubSection(subSectionId, { historyMode = "push" } = {}) {
    const target = this._findSubSectionMeta(this.activeSectionId, subSectionId, true);
    if (!target || this.activeSubSectionId === target.id) return;

    this.activeSubSectionId = target.id;
    this._renderSubSectionFolders();
    this._renderTestsGrid(true);
    this._loadSubjectFolderSets(this.activeSectionId, this.activeSubSectionId);

    if (historyMode !== "none" && this.currentView === "dashboard" && this._isUnlocked()) {
      this._syncHistory(
        { view: "dashboard", section: this.activeSectionId, subSection: this.activeSubSectionId, testId: null, overlay: null },
        historyMode
      );
    }
  }

  _folderIconForId(folderId) {
    const key = String(folderId || "").toLowerCase();
    const icons = {
      polity: `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 3L16 6.2H4L10 3ZM5 8V14M10 8V14M15 8V14M3.5 16H16.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
      history: `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4.5 4.5H13.5C14.6 4.5 15.5 5.4 15.5 6.5V15.5H6C4.9 15.5 4 14.6 4 13.5V4.5Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M7 8H12.5M7 11H11" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
      economics: `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4 14.5L8 10.5L11 12.8L16 6.8M13 6.8H16V9.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
      static: `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M6.5 4H13.5V8C13.5 9.9 11.9 11.5 10 11.5C8.1 11.5 6.5 9.9 6.5 8V4Z" stroke="currentColor" stroke-width="1.5"/><path d="M10 11.5V15.5M7 15.5H13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
      geography: `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="6.5" stroke="currentColor" stroke-width="1.5"/><path d="M3.8 10H16.2M10 3.5C11.8 5.4 12.6 7.6 12.6 10C12.6 12.4 11.8 14.6 10 16.5M10 3.5C8.2 5.4 7.4 7.6 7.4 10C7.4 12.4 8.2 14.6 10 16.5" stroke="currentColor" stroke-width="1.3"/></svg>`,
      science: `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M8 3.5H12M9 3.5V7.5L5 14.8C4.6 15.5 5.1 16.3 5.9 16.3H14.1C14.9 16.3 15.4 15.5 15 14.8L11 7.5V3.5" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>`,
      "full-mock": `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="4" y="3.5" width="12" height="13" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M7 8H13M7 11.2H13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
      "ssc-cgl": `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="4" y="3.5" width="12" height="13" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M7 8H13M7 11.2H13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
      "ssc-chsl": `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="4" y="3.5" width="12" height="13" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M7 8H13M7 11.2H13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
      "ssc-mts": `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="4" y="3.5" width="12" height="13" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M7 8H13M7 11.2H13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
      "ssc-cpo": `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="4" y="3.5" width="12" height="13" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M7 8H13M7 11.2H13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
      "ssc-gd": `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="4" y="3.5" width="12" height="13" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M7 8H13M7 11.2H13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
      "ssc-steno": `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="4" y="3.5" width="12" height="13" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M7 8H13M7 11.2H13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
      "ssc-je": `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="4" y="3.5" width="12" height="13" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M7 8H13M7 11.2H13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
      "rrb-ntpc": `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="4" y="3.5" width="12" height="13" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M7 8H13M7 11.2H13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
      "rrb-alp": `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="4" y="3.5" width="12" height="13" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M7 8H13M7 11.2H13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
      "rpf-constable": `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="4" y="3.5" width="12" height="13" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M7 8H13M7 11.2H13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
      "group-d": `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="4" y="3.5" width="12" height="13" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M7 8H13M7 11.2H13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`
    };
    return (
      icons[key] ||
      `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M2.5 5.5C2.5 4.67 3.17 4 4 4H7.6L9.2 5.6H16C16.83 5.6 17.5 6.27 17.5 7.1V14.5C17.5 15.33 16.83 16 16 16H4C3.17 16 2.5 15.33 2.5 14.5V5.5Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>`
    );
  }

  _renderSubSectionFolders() {
    const container = this.dom.subSectionFolders;
    if (!container) return;

    const rows = this._getSectionFoldersStructure(this.activeSectionId);
    const examFolders = this._getExamFoldersForSection(this.activeSectionId);
    if (examFolders.length > 0 && !examFolders.some((f) => f.id === this.activeExamFolderId)) {
      this.activeExamFolderId = examFolders[0].id;
    } else if (examFolders.length === 0) {
      this.activeExamFolderId = null;
    }
    const sectionTests = this._getTestsForSection(this.activeSectionId);
    const scopedSectionTests = examFolders.length > 0
      ? this._getTestsForExamFolder(this.activeSectionId, this.activeExamFolderId)
      : sectionTests;
    container.dataset.section = this.activeSectionId;
    container.innerHTML = "";

    const subjectRowEl = document.createElement("div");
    subjectRowEl.className = "folder-row folder-row-subjects";
    const subjectHeader = document.createElement("span");
    subjectHeader.className = "folder-section-title";
    subjectHeader.textContent = "GK / General Knowledge & Science Subjects";
    subjectRowEl.appendChild(subjectHeader);

    const examFolderRowEl = document.createElement("div");
    examFolderRowEl.className = "folder-row folder-row-exam-folders";
    const examFolderHeader = document.createElement("span");
    examFolderHeader.className = "folder-section-title";
    const examFolderHeaderText = rows.find((r) => String(r.group || "").toLowerCase() === "exam-folder")?.rowLabel || "State Exam Folders";
    examFolderHeader.textContent = examFolderHeaderText;
    examFolderRowEl.appendChild(examFolderHeader);
    const examFolderChips = document.createElement("div");
    examFolderChips.className = "folder-chips";
    examFolderChips.setAttribute("role", "tablist");

    const subjectChips = document.createElement("div");
    subjectChips.className = "folder-chips";
    subjectChips.setAttribute("role", "tablist");

    const formatChips = document.createElement("div");
    formatChips.className = "folder-chips folder-format-chips";
    formatChips.setAttribute("role", "tablist");

    const toneMap = {
      polity: "tone-indigo",
      history: "tone-amber",
      economics: "tone-emerald",
      static: "tone-teal",
      geography: "tone-sky",
      science: "tone-violet",
      "current-affairs": "tone-rose",
      "sectional-test": "tone-format-blue",
      "full-mock": "tone-format-indigo",
      "ssc-cgl": "tone-format-indigo",
      "ssc-chsl": "tone-format-indigo",
      "ssc-mts": "tone-format-indigo",
      "ssc-cpo": "tone-format-indigo",
      "ssc-gd": "tone-format-indigo",
      "ssc-steno": "tone-format-indigo",
      "ssc-je": "tone-format-indigo",
      "rrb-ntpc": "tone-format-indigo",
      "rrb-alp": "tone-format-indigo",
      "rpf-constable": "tone-format-indigo",
      "group-d": "tone-format-indigo"
    };

    rows.forEach((row) => {
      const grp = String(row.group || "gk").toLowerCase();
      if (grp === "exam-folder") {
        (row.folders || []).forEach((folder) => {
          const count = this._getTestsForExamFolder(this.activeSectionId, folder.id).length;
          const isActive = folder.id === this.activeExamFolderId;
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `folder-chip is-exam-folder tone-exam-folder${isActive ? " active" : ""}`;
          btn.dataset.examFolderId = folder.id;
          btn.dataset.parentSection = folder.parent || this.activeSectionId;
          btn.setAttribute("role", "tab");
          btn.setAttribute("aria-selected", String(isActive));
          const iconHtml = folder.iconPng
            ? `<img src="${folder.iconPng}" alt="${folder.label}" class="folder-chip-icon-img" />`
            : this._folderIconForId(folder.id);
          btn.innerHTML = `${iconHtml}<span class="folder-chip-title"></span><span class="folder-chip-count mono-num">${count}</span>`;
          btn.querySelector(".folder-chip-title").textContent = folder.label;
          btn.addEventListener("click", () => {
            this.selectExamFolder(folder.id);
          });
          examFolderChips.appendChild(btn);
        });
        return;
      }

      const targetChips = grp === "sectional" || grp === "full-mock" ? formatChips : subjectChips;

      (row.folders || []).forEach((folder) => {
        const subFolderIds = Array.isArray(folder.subFolders) ? folder.subFolders.map((sf) => sf.id.toLowerCase()) : [];
        const count = scopedSectionTests.filter((t) => {
          const tid = String(t.subSection || "sectional-test").trim().toLowerCase();
          return tid === folder.id.toLowerCase() || subFolderIds.includes(tid);
        }).length;
        const isActive = folder.id === this.activeSubSectionId || subFolderIds.includes(String(this.activeSubSectionId || "").toLowerCase());
        const toneCls = toneMap[folder.id.toLowerCase()] || "tone-indigo";

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `folder-chip ${toneCls}${isActive ? " active" : ""}`;
        btn.dataset.subSectionId = folder.id;
        btn.setAttribute("role", "tab");
        btn.setAttribute("aria-selected", String(isActive));
        btn.innerHTML = `${this._folderIconForId(folder.id)}<span class="folder-chip-title"></span><span class="folder-chip-count mono-num">${count}</span>`;
        btn.querySelector(".folder-chip-title").textContent = folder.label;

        btn.addEventListener("click", () => {
          this.selectSubSection(folder.id);
        });
        targetChips.appendChild(btn);
      });
    });

    if (examFolderChips.childElementCount > 0) {
      examFolderRowEl.appendChild(examFolderChips);
      container.appendChild(examFolderRowEl);
    }
    if (subjectChips.childElementCount > 0) {
      subjectRowEl.appendChild(subjectChips);
      container.appendChild(subjectRowEl);
    }
    if (formatChips.childElementCount > 0) {
      const formatRowEl = document.createElement("div");
      formatRowEl.className = "folder-row folder-row-formats";
      formatRowEl.appendChild(formatChips);
      container.appendChild(formatRowEl);

      // Render nested sub-folders (e.g. Group D inside Railway -> FULL MOCK) when active
      let activeParentFolder = null;
      for (const row of rows) {
        for (const f of row.folders || []) {
          if (Array.isArray(f.subFolders) && f.subFolders.length) {
            const subIds = f.subFolders.map((sf) => sf.id.toLowerCase());
            if (f.id === this.activeSubSectionId || subIds.includes(String(this.activeSubSectionId || "").toLowerCase())) {
              activeParentFolder = f;
              break;
            }
          }
        }
        if (activeParentFolder) break;
      }

      if (activeParentFolder) {
        const subRowEl = document.createElement("div");
        subRowEl.className = "folder-row folder-row-subfolders";
        const subHeader = document.createElement("span");
        subHeader.className = "folder-section-title";
        subHeader.textContent = `${activeParentFolder.label} Folders`;
        subRowEl.appendChild(subHeader);

        const subChips = document.createElement("div");
        subChips.className = "folder-chips";
        subChips.setAttribute("role", "tablist");

        const allParentCount = scopedSectionTests.filter(
          (t) => String(t.subSection || "sectional-test").trim().toLowerCase() === activeParentFolder.id.toLowerCase()
        ).length;
        const parentBtn = document.createElement("button");
        parentBtn.type = "button";
        const parentActive = this.activeSubSectionId === activeParentFolder.id;
        parentBtn.className = `folder-chip tone-format-indigo${parentActive ? " active" : ""}`;
        parentBtn.dataset.subSectionId = activeParentFolder.id;
        parentBtn.setAttribute("role", "tab");
        parentBtn.setAttribute("aria-selected", String(parentActive));
        parentBtn.innerHTML = `${this._folderIconForId(activeParentFolder.id)}<span class="folder-chip-title"></span><span class="folder-chip-count mono-num">${allParentCount}</span>`;
        parentBtn.querySelector(".folder-chip-title").textContent = `All ${activeParentFolder.label}`;
        parentBtn.addEventListener("click", () => this.selectSubSection(activeParentFolder.id));
        subChips.appendChild(parentBtn);

        activeParentFolder.subFolders.forEach((sf) => {
          const sfCount = scopedSectionTests.filter(
            (t) => String(t.subSection || "sectional-test").trim().toLowerCase() === sf.id.toLowerCase()
          ).length;
          const sfActive = this.activeSubSectionId === sf.id;
          const sfBtn = document.createElement("button");
          sfBtn.type = "button";
          sfBtn.className = `folder-chip tone-format-blue${sfActive ? " active" : ""}`;
          sfBtn.dataset.subSectionId = sf.id;
          sfBtn.setAttribute("role", "tab");
          sfBtn.setAttribute("aria-selected", String(sfActive));
          sfBtn.innerHTML = `${this._folderIconForId(sf.id)}<span class="folder-chip-title"></span><span class="folder-chip-count mono-num">${sfCount}</span>`;
          sfBtn.querySelector(".folder-chip-title").textContent = sf.label;
          sfBtn.addEventListener("click", () => this.selectSubSection(sf.id));
          subChips.appendChild(sfBtn);
        });

        subRowEl.appendChild(subChips);
        container.appendChild(subRowEl);
      }
    }
  }

  _renderActiveSectionBanner() {
    const sec = getSectionMeta(this.activeSectionId);
    if (this.dom.dashBreadcrumbExam) {
      this.dom.dashBreadcrumbExam.textContent = sec.fullTitle || `${sec.label} Exams`;
    }
  }

  _positionSectionIndicator() {
    // Rich card-based exam selector uses card borders instead of sliding underline
  }

  _animateCountUp(el, fromVal, toVal, suffix = "") {
    if (!el) return;
    const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || fromVal === toVal) {
      el.textContent = `${toVal}${suffix}`;
      return;
    }

    const start = performance.now();
    const duration = 460;
    const step = (now) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      const current = Math.round(fromVal + (toVal - fromVal) * eased);
      el.textContent = `${current}${suffix}`;
      if (progress < 1) window.requestAnimationFrame(step);
    };
    window.requestAnimationFrame(step);
  }

  _notifSeenKey() {
    const uid = authService.getAuthState().user?.uid || "guest";
    return `testpro_notif_seen_at_v1::${uid}`;
  }

  _getRealNotifications() {
    const attempts = authService.getAttempts();
    const bookmarks = authService.getBookmarks();
    const items = [];

    attempts.slice(0, 6).forEach((att) => {
      const ts = Date.parse(att.submittedAt || "");
      const matchedTest = this.tests.find((t) => t.id === att.testId) || null;
      const calc = calculateAttemptMetrics(att, matchedTest);
      const dt = !Number.isNaN(ts)
        ? new Date(ts).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })
        : "Completed";
      items.push({
        id: `att_${att.attemptId}`,
        kind: "attempt",
        timestamp: Number.isFinite(ts) ? ts : 0,
        title: `${att.testTitle || att.testId || "Mock Test"} completed`,
        detail: `Score ${formatMarks(calc.score)}/${formatMarks(calc.maxScore)} • ${formatMarks(calc.accuracy)}% accuracy • ${dt}`,
        attempt: att,
        test: matchedTest
      });
    });

    if (bookmarks.length > 0) {
      items.push({
        id: "bookmarks_summary",
        kind: "bookmark",
        timestamp: 0,
        title: `${bookmarks.length} bookmarked question${bookmarks.length === 1 ? "" : "s"} saved`,
        detail: "Available under Bookmarks for quick GK & formula revision."
      });
    }

    return items;
  }

  _syncNotificationBadges() {
    const items = this._getRealNotifications();
    const key = this._notifSeenKey();
    let seenAt = null;
    try {
      const raw = localStorage.getItem(key);
      if (raw !== null) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) seenAt = parsed;
      } else {
        const latestTs = items.reduce((mx, item) => Math.max(mx, Number(item.timestamp || 0)), 0);
        seenAt = latestTs || Date.now();
        localStorage.setItem(key, String(seenAt));
      }
    } catch {
      seenAt = Date.now();
    }

    const unreadCount = items.filter((n) => Number(n.timestamp || 0) > (seenAt ?? 0)).length;
    [this.dom.dashNotifyBadge, this.dom.anNotifyBadge].forEach((badgeEl) => {
      if (!badgeEl) return;
      badgeEl.textContent = unreadCount > 9 ? "9+" : String(unreadCount);
      badgeEl.hidden = unreadCount <= 0;
    });
  }

  _openNotificationsModal() {
    const items = this._getRealNotifications();
    const maxTs = Math.max(Date.now(), ...items.map((i) => Number(i.timestamp || 0)));
    try {
      localStorage.setItem(this._notifSeenKey(), String(maxTs));
    } catch {
      // Ignore storage write errors
    }
    this._syncNotificationBadges();

    if (!items.length) {
      this.openInfoModal(
        "Notifications",
        `<div class="notif-empty">
           <strong>No new notifications</strong>
           <p class="muted-text" style="margin-top:6px;">Real test completion results, rank standings, and saved bookmark updates will appear here.</p>
         </div>`
      );
      return;
    }

    const listHtml = items
      .map(
        (n, idx) => `
          <div class="notif-item" data-notif-idx="${idx}">
            <div class="notif-copy">
              <strong></strong>
              <p class="muted-text"></p>
            </div>
            ${n.kind === "attempt" && n.test ? `<button type="button" class="btn btn-outline btn-sm" data-notif-open="${idx}">View</button>` : ""}
          </div>
        `
      )
      .join("");

    this.openInfoModal("Notifications & Activity", `<div class="notif-list">${listHtml}</div>`);
    this.dom.infoModalBody?.querySelectorAll(".notif-item").forEach((el) => {
      const idx = Number(el.dataset.notifIdx);
      const item = items[idx];
      if (!item) return;
      el.querySelector("strong").textContent = item.title;
      el.querySelector("p").textContent = item.detail;
      const openBtn = el.querySelector("[data-notif-open]");
      if (openBtn && item.attempt && item.test) {
        openBtn.addEventListener("click", () => {
          this.dom.infoModal.hidden = true;
          this.examEngine.showAnalytics(item.attempt, item.test);
        });
      }
    });
  }

  _refreshDashboardData() {
    this._renderSubSectionFolders();
    this._renderTestsGrid(false);
    this._syncNotificationBadges();
  }

  _formatLockedTestRedirectToast(testOrId, lockState = null) {
    const rawId =
      typeof testOrId === "string"
        ? testOrId
        : String(testOrId?.id || testOrId?.test_id || "").trim();
    const resolvedTitle =
      (typeof testOrId === "object" && testOrId?.title) ||
      (rawId === "up-police-selection-mock-1" ? "UP POLICE SELECTION MOCK-1" : rawId || "This mock test");
    const msg = String(lockState?.message || "Will live on 21 December 8:00 AM").trim();
    if (/^will\s+/i.test(msg)) {
      return `${resolvedTitle} will be ${msg.replace(/^will\s+/i, "")}`;
    }
    return `${resolvedTitle}: ${msg}`;
  }

  _handleLockedTestAccess(
    testOrId,
    existingLockState = null,
    { showModal = false, showToastMsg = false, preserveCurrentSection = false } = {}
  ) {
    const testId =
      typeof testOrId === "string"
        ? testOrId
        : String(testOrId?.id || testOrId?.test_id || "").trim();
    const resolvedTest =
      (typeof testOrId === "object" && testOrId) ||
      this.tests.find((t) => t.id === testId) ||
      null;
    const lockState = existingLockState || getTestScheduleLockState(resolvedTest || testId);
    if (resolvedTest && !preserveCurrentSection) {
      if (resolvedTest.section && resolvedTest.section !== this.activeSectionId) {
        this.selectSection(resolvedTest.section, { historyMode: "none" });
      }
      if (resolvedTest.examFolder && resolvedTest.examFolder !== this.activeExamFolderId) {
        this.selectExamFolder(resolvedTest.examFolder);
      }
      if (resolvedTest.subSection && resolvedTest.subSection !== this.activeSubSectionId) {
        this.selectSubSection(resolvedTest.subSection, { historyMode: "none" });
      }
    }
    this.navigateView("dashboard", { historyMode: "replace" });
    this._syncHistory(
      {
        view: "dashboard",
        section: this.activeSectionId,
        subSection: this.activeSubSectionId,
        testId: null,
        attemptId: null,
        overlay: null
      },
      "replace"
    );
    if (showToastMsg) {
      const toastMessage = this._formatLockedTestRedirectToast(resolvedTest || testId, lockState);
      this.showToast(toastMessage);
    }
    if (showModal) {
      this.openInfoModal(
        "Scheduled Mock Locked",
        `<div class="scheduled-lock-dialog">
          <span class="scheduled-lock-dialog-icon" aria-hidden="true">${SCHEDULE_LOCK_ICON_SVG}</span>
          <div>
            <strong>${resolvedTest?.title || "UP POLICE SELECTION MOCK-1"}</strong>
            <p class="muted-text" style="margin:4px 0 0;">${lockState.message}</p>
          </div>
        </div>`
      );
    }
  }

  _scheduleUnlockRefresh() {
    if (this._unlockTimerId) {
      window.clearTimeout(this._unlockTimerId);
      this._unlockTimerId = null;
    }
    const nowMs = Date.now();
    const candidateMs = [];
    Object.keys(CONFIG.scheduledTests || {}).forEach((id) => {
      const st = getTestScheduleLockState(id, nowMs);
      if (st.isLocked && st.unlockMs > nowMs) {
        candidateMs.push(st.unlockMs);
      }
    });
    (this.tests || []).forEach((t) => {
      const st = getTestScheduleLockState(t, nowMs);
      if (st.isLocked && st.unlockMs > nowMs) {
        candidateMs.push(st.unlockMs);
      }
    });
    if (!candidateMs.length) return;
    const nextUnlockMs = Math.min(...candidateMs);
    const delayMs = Math.min(Math.max(100, nextUnlockMs - nowMs + 60), 2147483000);
    this._unlockTimerId = window.setTimeout(() => {
      this._unlockTimerId = null;
      this._renderTestsGrid(false);
      this._scheduleUnlockRefresh();
    }, delayMs);
    if (typeof this._unlockTimerId === "object" && typeof this._unlockTimerId?.unref === "function") {
      this._unlockTimerId.unref();
    }
  }

  _renderTestsGrid(animateCards = false) {
    if (!this.testsLoaded) return;
    const queryNorm = String(this.dashSearchQuery || "").trim().toLowerCase();
    const basePool = queryNorm
      ? this._getTestsForSection(this.activeSectionId)
      : this._getTestsForFolder(this.activeSectionId, this.activeSubSectionId);
    const filtered = queryNorm
      ? basePool.filter((t) => {
        const hay = `${t.title} ${t.subject || ""} ${t.subSection || ""} ${t.category || ""}`.toLowerCase();
        return hay.includes(queryNorm);
      })
      : basePool;

    const activeMeta = getSectionMeta(this.activeSectionId);
    const activeExamFolder = this._getExamFoldersForSection(this.activeSectionId).find(
      (f) => f.id === this.activeExamFolderId
    );
    const activeSubMeta = this._findSubSectionMeta(this.activeSectionId, this.activeSubSectionId);
    const folderLabelChain = activeExamFolder
      ? `${activeMeta.label} • ${activeExamFolder.label} • ${activeSubMeta.label}`
      : `${activeMeta.label} • ${activeSubMeta.label}`;
    if (this.dom.testsCountLabel) {
      this.dom.testsCountLabel.textContent = queryNorm
        ? `${filtered.length} matching ${activeMeta.label} ${filtered.length === 1 ? "Test" : "Tests"}`
        : `${filtered.length} ${folderLabelChain} ${filtered.length === 1 ? "Test" : "Tests"}`;
    }
    this.dom.testsGrid.innerHTML = "";
    const pendingAttemptBadges = [];

    if (!filtered.length) {
      this.dom.testsGrid.innerHTML = queryNorm
        ? `
          <div class="surface-card folder-empty-state" style="padding:28px; grid-column:1/-1; text-align:center;">
            <strong>No mock tests match "${queryNorm}".</strong>
            <p class="muted-text" style="margin-top:6px;">Try another keyword or clear your search filter.</p>
          </div>
        `
        : `
          <div class="surface-card folder-empty-state" style="padding:32px; grid-column:1/-1; text-align:center;">
            <strong>No mock tests in "${activeExamFolder ? `${activeMeta.label} — ${activeExamFolder.label} (${activeSubMeta.label})` : `${activeMeta.label} — ${activeSubMeta.label}`}" yet.</strong>
            <p class="muted-text" style="margin-top:6px;">This folder is ready and currently empty. Select another subject filter above or add test sets to show them here.</p>
          </div>
        `;
      return;
    }

    filtered.forEach((test, idx) => {
      const rules = getTestRules(test);
      const qCount = test.questions.length;
      const latestAttempt = authService.getLatestAttempt(test.id);
      const bestAttempt = authService.getBestAttempt(test.id);
      const activeDraft = this.examEngine?.loadDraft?.(test.id);
      const section = getSectionMeta(test.section || test.category);
      const subMeta = this._findSubSectionMeta(section.id, test.subSection || "sectional-test");
      const subLabel = String(test.subject || subMeta?.label || "Mock Test").trim();

      const card = document.createElement("article");
      card.className = `test-card${animateCards ? " animate-enter" : ""}`;
      card.dataset.cat = section.id;
      card.style.setProperty("--stagger", String(idx));

      const primaryBtnClass =
        section.id === "railway"
          ? "btn-railway"
          : section.id === "state-exams"
            ? "btn-state-exams"
            : "btn-primary";
      const latestMetrics = latestAttempt ? calculateAttemptMetrics(latestAttempt, test) : null;
      const bestMetrics = bestAttempt ? calculateAttemptMetrics(bestAttempt, test) : null;
      const lockState = getTestScheduleLockState(test);
      const initialAttemptCount = authService.getCachedTestAttemptCount(test);
      const attemptBadgeLabel = formatCompactAttemptCount(initialAttemptCount);

      let statusPillHtml = `<span class="badge badge-sky">Free Test</span><span class="badge badge-amber">Unattempted</span>`;
      let statusMetaHtml = `<span>All tests free &amp; unlocked &bull; 9 Languages</span>`;
      if (lockState.isLocked) {
        card.classList.add("is-scheduled-locked");
        card.dataset.locked = "true";
        statusPillHtml = `<span class="badge badge-locked">${SCHEDULE_LOCK_ICON_SVG}<span>Locked</span></span><span class="badge badge-amber">Scheduled</span>`;
        statusMetaHtml = `<span class="test-lock-note">${SCHEDULE_LOCK_ICON_SVG}<span>${lockState.message}</span></span>`;
      } else if (activeDraft) {
        statusPillHtml = `<span class="badge badge-amber mono-num">In Progress &bull; Q${(activeDraft.currentQuestionIndex || 0) + 1}</span><span class="badge badge-sky">Free Test</span>`;
        statusMetaHtml = `<span>Saved progress ready to resume</span>`;
      } else if (latestMetrics) {
        statusPillHtml = `<span class="badge badge-emerald">&#10003; Completed</span>`;
        statusMetaHtml = `<span class="mono-num">Score: <strong>${formatMarks(latestMetrics.score)} / ${formatMarks(latestMetrics.maxScore)}</strong> &bull; ${formatMarks(latestMetrics.accuracy)}% Accuracy</span>`;
      }

      const scoreRatio = bestMetrics ? bestMetrics.scorePercent : 0;
      const progressMarkup = bestMetrics && !lockState.isLocked
        ? `
          <div class="card-progress-track" aria-hidden="true">
            <div class="card-progress-fill" style="width:${scoreRatio}%"></div>
          </div>
        `
        : "";

      card.innerHTML = `
        <span class="test-attempt-badge mono-num" data-attempt-count-badge="${test.id}" title="${new Intl.NumberFormat("en-IN").format(initialAttemptCount)} total attempts" aria-label="${attemptBadgeLabel}">${ATTEMPT_USERS_ICON_SVG}<span class="test-attempt-badge-text">${attemptBadgeLabel}</span></span>
        <div class="test-card-main">
          <div class="test-card-head">
            <h3 class="test-title"></h3>
            <p class="test-meta-sub mono-num">${subLabel} &bull; ${qCount} Qs &bull; ${rules.durationMinutes} Mins &bull; 9 Langs</p>
          </div>
          <div class="test-card-status-row">
            <div class="test-card-badges">${statusPillHtml}</div>
            <div class="test-card-score-sub">${statusMetaHtml}</div>
          </div>
          ${progressMarkup}
        </div>
        <div class="test-card-actions"></div>
      `;

      card.querySelector(".test-title").textContent = test.title;
      const actions = card.querySelector(".test-card-actions");

      if (lockState.isLocked) {
        const lockedBtn = document.createElement("button");
        lockedBtn.type = "button";
        lockedBtn.className = "btn btn-locked";
        lockedBtn.disabled = true;
        lockedBtn.dataset.locked = "true";
        lockedBtn.setAttribute("aria-disabled", "true");
        lockedBtn.innerHTML = `${SCHEDULE_LOCK_ICON_SVG}<span>${lockState.message}</span>`;
        actions.appendChild(lockedBtn);

        card.addEventListener("click", () => {
          this._handleLockedTestAccess(test, lockState, {
            showModal: true,
            showToastMsg: false,
            preserveCurrentSection: true
          });
        });
      } else if (activeDraft) {
        const resumeBtn = document.createElement("button");
        resumeBtn.type = "button";
        resumeBtn.className = `btn ${primaryBtnClass}`;
        resumeBtn.dataset.requiresOnline = "true";
        resumeBtn.textContent = "Resume Test";
        resumeBtn.addEventListener("click", async () => {
          const ok = await requireOnlineForTest("resume this test", { onNotify: (m) => this.showToast(m) });
          if (!ok) return;
          const freshDraft = this.examEngine.loadDraft(test.id) || activeDraft;
          this.examEngine.resumeExamFromDraft(test, freshDraft, { historyMode: "push" });
        });

        const instrBtn = document.createElement("button");
        instrBtn.type = "button";
        instrBtn.className = "btn btn-outline";
        instrBtn.dataset.requiresOnline = "true";
        instrBtn.textContent = "Instructions";
        instrBtn.addEventListener("click", async () => {
          const ok = await requireOnlineForTest("open this test", { onNotify: (m) => this.showToast(m) });
          if (!ok) return;
          this.examEngine.openInstructions(test);
        });
        actions.append(instrBtn, resumeBtn);
      } else if (latestAttempt) {
        const analysisBtn = document.createElement("button");
        analysisBtn.type = "button";
        analysisBtn.className = "btn btn-outline";
        analysisBtn.textContent = "View Analysis";
        analysisBtn.addEventListener("click", () => this.examEngine.showAnalytics(latestAttempt, test));

        const reattemptBtn = document.createElement("button");
        reattemptBtn.type = "button";
        reattemptBtn.className = `btn ${primaryBtnClass}`;
        reattemptBtn.dataset.requiresOnline = "true";
        reattemptBtn.textContent = "Re-attempt";
        reattemptBtn.addEventListener("click", async () => {
          const ok = await requireOnlineForTest("re-attempt this test", { onNotify: (m) => this.showToast(m) });
          if (!ok) return;
          this.examEngine.openInstructions(test);
        });

        actions.append(analysisBtn, reattemptBtn);
      } else {
        const startBtn = document.createElement("button");
        startBtn.type = "button";
        startBtn.className = `btn ${primaryBtnClass}`;
        startBtn.dataset.requiresOnline = "true";
        startBtn.textContent = "Attempt Now";
        startBtn.addEventListener("click", async () => {
          const ok = await requireOnlineForTest("start this test", { onNotify: (m) => this.showToast(m) });
          if (!ok) return;
          this.examEngine.openInstructions(test);
        });
        actions.appendChild(startBtn);
      }

      const badgeEl = card.querySelector("[data-attempt-count-badge]");
      if (badgeEl) {
        pendingAttemptBadges.push({ test, badgeEl });
      }
      this.dom.testsGrid.appendChild(card);
    });

    this._hydrateCardAttemptCounts(pendingAttemptBadges);
    refreshOnlineButtons();
  }

  _hydrateCardAttemptCounts(entries) {
    if (!Array.isArray(entries) || !entries.length) return;
    if (typeof authService.fetchTestAttemptCount !== "function") return;
    const renderToken = (this._cardCountToken = (this._cardCountToken || 0) + 1);
    entries.forEach(({ test, badgeEl }) => {
      authService
        .fetchTestAttemptCount(test)
        .then((liveCount) => {
          if (renderToken !== this._cardCountToken) return;
          const label = formatCompactAttemptCount(liveCount);
          const textEl = badgeEl.querySelector?.(".test-attempt-badge-text");
          if (textEl) {
            textEl.textContent = label;
          }
          badgeEl.setAttribute?.("aria-label", label);
          badgeEl.title = `${new Intl.NumberFormat("en-IN").format(Math.max(0, Math.floor(Number(liveCount) || 0)))} total attempts`;
        })
        .catch(() => { });
    });
  }

  _renderAuthSlot(authState) {
    if (!this.dom.authUserContainer) return;
    this.dom.authUserContainer.innerHTML = "";

    if (this.dom.googleLoginBtn) {
      this.dom.googleLoginBtn.hidden = Boolean(
        !this._initialAuthResolved ||
        !isAppOnline() ||
        authState.isLoggedIn ||
        !CONFIG.features.enableGoogleLogin
      );
    }
    if (this.dom.navbarProfileWrap) {
      if (authState.isLoggedIn && authState.user) {
        const displayProfile = this.currentProfile || {
          fullName: sanitizePublicName(authState.user.displayName),
          photoURL: authState.user.photoURL || ""
        };
        this._renderAvatarInto(this.dom.chipAvatar, displayProfile);
        this.dom.chipName.textContent = sanitizePublicName(displayProfile.fullName);
        this.dom.navbarProfileWrap.hidden = false;
      } else {
        this.dom.navbarProfileWrap.hidden = true;
      }
    }
  }

  async handleGoogleSignIn() {
    if (this.profileAuth?.triggerGoogleLogin) {
      await this.profileAuth.triggerGoogleLogin();
      return;
    }
    const res = await authService.signInWithGoogle();
    if (res.ok) {
      this.showToast(`Signed in as ${res.user.displayName || "Google User"}`);
      return;
    }
    if (res.reason === "firebase_unconfigured") {
      this.openInfoModal(
        "Guest Mode Active",
        `<p>Your progress is automatically saved in <strong>localStorage</strong> right now.</p>
         <p style="margin-top:10px;">To enable Google Sign-In and Firestore Cloud Sync across devices, add your Firebase project credentials inside <code>js/config.js</code> under <code>firebase</code>.</p>`
      );
      return;
    }
    if (res.reason === "error") {
      this.showToast(res.message || "Could not complete Google Sign-In.");
    }
  }

  openMyAnalytics(initialTab = "history", { historyMode = "push" } = {}) {
    this._closeTransientOverlays();
    this.hubTab = initialTab;
    document.querySelectorAll("[data-hub-tab]").forEach((b) =>
      b.classList.toggle("active", b.dataset.hubTab === this.hubTab)
    );

    this.navigateView("myAnalytics", { historyMode, hubTab: this.hubTab });
    try {
      this._renderMyHubContent();
    } catch (err) {
      console.error("[TestPro Analytics] Failed to render Performance Analytics:", err);
      if (this.dom.myHubContent) {
        this.dom.myHubContent.innerHTML = `
          <div class="surface-card" style="padding:28px; text-align:center;">
            <strong>Unable to load analytics right now.</strong>
            <p class="muted-text" style="margin-top:6px;">Please try again in a moment.</p>
          </div>
        `;
      }
    } finally {
      window.requestAnimationFrame(() => syncSegmentedSlider(this.dom.myHubTabsWrap));
    }
  }

  _renderMyHubContent() {
    const container = this.dom.myHubContent;
    if (!container) return;
    container.innerHTML = "";
    this._hubRenderToken = (this._hubRenderToken || 0) + 1;
    const renderToken = this._hubRenderToken;

    if (this.hubTab === "history") {
      const attempts = authService.getAttempts();
      if (!attempts.length) {
        container.innerHTML = `
          <div class="surface-card" style="padding:28px; text-align:center;">
            <strong>No test attempts yet.</strong>
            <p class="muted-text" style="margin-top:6px;">Complete any mock test on the dashboard to see your score history and detailed solutions here.</p>
          </div>
        `;
        return;
      }

      const rankElsByTest = new Map();
      attempts.forEach((attempt) => {
        try {
          const test = this.tests.find((t) => t.id === attempt.testId);
          const section = getSectionMeta(attempt.section || attempt.category);
          const calc = calculateAttemptMetrics(attempt, test);
          const firstForTest = authService.getFirstAttempt?.(attempt.testId);
          const attemptOrd = authService.getAttemptNumber?.(attempt.testId, attempt) || 1;
          const isFirstAttempt = firstForTest ? firstForTest.attemptId === attempt.attemptId : attemptOrd === 1;
          const lb = isFirstAttempt ? computeLeaderboard(attempt, test) : null;
          const row = document.createElement("div");
          row.className = "surface-card history-row";
          const dt = attempt.submittedAt ? new Date(attempt.submittedAt) : null;
          const when = dt && !Number.isNaN(dt.getTime())
            ? dt.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })
            : "Recent attempt";
          const attemptTag = isFirstAttempt ? "Attempt #1 (Official Rank)" : `Attempt #${attemptOrd} (Reattempt)`;
          row.innerHTML = `
            <div>
              <span class="badge ${section.id === "railway" ? "badge-railway" : "badge-soft"} cat-badge-with-icon">${section.logoSvg}<span>${section.label}</span></span>
              <h3 style="margin:8px 0 4px; font-size:1.02rem;"></h3>
              <p class="muted-text">${when} • ${attemptTag} • Time: ${formatTimeMMSS(attempt.timeTakenSeconds)}</p>
            </div>
            <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
              <div class="metric-box tone-blue"><span>Score</span><strong>${formatMarks(calc.score)} / ${formatMarks(calc.maxScore)}</strong></div>
              <div class="metric-box tone-amber"><span>${isFirstAttempt ? "Official Rank" : "Leaderboard"}</span><strong data-history-rank>${isFirstAttempt ? `#${lb.rank}` : "Reattempt"}</strong></div>
              <div class="metric-box tone-emerald"><span>Accuracy</span><strong>${formatMarks(calc.accuracy)}%</strong></div>
              <button type="button" class="btn btn-primary btn-sm" ${test ? "" : "disabled"}>View Analysis</button>
            </div>
          `;
          row.querySelector("h3").textContent = attempt.testTitle || attempt.testId;
          const viewBtn = row.querySelector("button");
          if (test) {
            viewBtn.addEventListener("click", () => this.examEngine.showAnalytics(attempt, test));
          }
          if (isFirstAttempt) {
            if (!rankElsByTest.has(attempt.testId)) rankElsByTest.set(attempt.testId, []);
            rankElsByTest.get(attempt.testId).push({ attempt, test, el: row.querySelector("[data-history-rank]") });
          }
          container.appendChild(row);
        } catch (err) {
          console.warn("[TestPro History] Skipped malformed attempt row:", err?.message || err);
        }
      });

      rankElsByTest.forEach((items, testId) => {
        const firstForTest = authService.getFirstAttempt?.(testId) || items[0]?.attempt;
        const testObj = items[0]?.test;
        const firstCalc = firstForTest ? calculateAttemptMetrics(firstForTest, testObj) : null;
        authService
          .fetchLeaderboardSummary(testId, {
            currentUserScore: firstCalc?.score ?? null,
            currentUserAccuracy: firstCalc?.accuracy ?? null,
            currentUserAttempts: 1,
            currentUserTime: firstForTest?.timeTakenSeconds ?? 0,
            includeCurrentUser: true
          })
          .then((remoteSummary) => {
            if (!remoteSummary || renderToken !== this._hubRenderToken) return;
            items.forEach(({ attempt, test, el }) => {
              if (!el) return;
              const realLb = computeLeaderboard(attempt, test, remoteSummary, { includeCurrentUser: true });
              if (realLb.rank != null) el.textContent = `#${realLb.rank}`;
            });
          })
          .catch(() => { });
      });
      return;
    }

    if (this.hubTab === "leaderboard") {
      const attempts = authService.getAttempts();
      const seenTests = new Set();

      const appendLeaderboardCard = ({ test, firstAttempt, initialRemoteSummary = null }) => {
        const section = getSectionMeta(firstAttempt?.section || firstAttempt?.category || test?.section || test?.category);
        const rules = test ? getTestRules(test) : CONFIG.markingDefaults;
        const maxScore = firstAttempt
          ? calculateAttemptMetrics(firstAttempt, test).maxScore
          : Number((((test?.questions?.length || 0) * Number(rules.positiveMarks ?? 2))).toFixed(2));
        const firstMetrics = firstAttempt ? calculateAttemptMetrics(firstAttempt, test) : null;
        const tid = firstAttempt?.testId || test?.id;

        const card = document.createElement("section");
        card.className = "surface-card leaderboard-card";
        card.innerHTML = `
          <div class="leaderboard-head">
            <div>
              <span class="badge ${section.id === "railway" ? "badge-railway" : "badge-soft"} cat-badge-with-icon" style="margin-bottom:6px;">${section.logoSvg}<span>${section.label}</span></span>
              <h3></h3>
              <p class="muted-text mono-num" data-lb-sub></p>
            </div>
            <span class="badge badge-amber mono-num" data-lb-pill></span>
          </div>
          <div class="leaderboard-list"></div>
        `;
        card.querySelector("h3").textContent = firstAttempt?.testTitle || test?.title || firstAttempt?.testId || "";
        const subEl = card.querySelector("[data-lb-sub]");
        const pillEl = card.querySelector("[data-lb-pill]");
        const listEl = card.querySelector(".leaderboard-list");

        const updateCard = (lb) => {
          const pText = lb.totalParticipants === 1 ? "1 Participant" : `${lb.totalParticipants} Participants`;
          const topScope = lb.totalParticipants > 50 ? " • Showing Top 50" : "";
          if (firstMetrics && lb.rank != null) {
            subEl.textContent = `${pText}${topScope} • 1st Attempt Score: ${formatMarks(firstMetrics.score)} / ${formatMarks(maxScore)}`;
            pillEl.textContent = `Rank #${lb.rank} • ${lb.percentile}%ile`;
          } else {
            subEl.textContent = `${pText}${topScope} • Not attempted yet (1st attempt only)`;
            pillEl.textContent = `${pText}`;
          }
          renderLeaderboardRows(listEl, lb, maxScore);
        };

        updateCard(
          computeLeaderboard(firstAttempt, test, initialRemoteSummary, {
            includeCurrentUser: Boolean(firstAttempt)
          })
        );
        container.appendChild(card);

        if (!initialRemoteSummary && tid) {
          authService
            .fetchLeaderboardSummary(tid, {
              currentUserScore: firstMetrics?.score ?? null,
              currentUserAccuracy: firstMetrics?.accuracy ?? null,
              currentUserAttempts: 1,
              currentUserTime: firstAttempt?.timeTakenSeconds ?? 0,
              includeCurrentUser: Boolean(firstAttempt)
            })
            .then((remoteSummary) => {
              if (!remoteSummary || renderToken !== this._hubRenderToken) return;
              updateCard(
                computeLeaderboard(firstAttempt, test, remoteSummary, {
                  includeCurrentUser: Boolean(firstAttempt)
                })
              );
            })
            .catch(() => { });
        }
      };

      attempts.forEach((attempt) => {
        if (!attempt?.testId || seenTests.has(attempt.testId)) return;
        seenTests.add(attempt.testId);
        try {
          const test = this.tests.find((t) => t.id === attempt.testId);
          const firstAttempt = authService.getFirstAttempt?.(attempt.testId) || attempt;
          appendLeaderboardCard({ test, firstAttempt });
        } catch (err) {
          console.warn("[TestPro Leaderboard] Skipped malformed test card:", err?.message || err);
        }
      });

      const unattemptedTests = this.tests.filter((t) => t?.id && !seenTests.has(t.id));
      if (unattemptedTests.length > 0) {
        let placeholder = null;
        if (!seenTests.size) {
          placeholder = document.createElement("div");
          placeholder.className = "surface-card";
          placeholder.style.cssText = "padding:28px; text-align:center;";
          placeholder.innerHTML = `
            <strong>Loading live rankings...</strong>
            <p class="muted-text" style="margin-top:6px;">Fetching Top 50 participant scorecards.</p>
          `;
          container.appendChild(placeholder);
        }

        Promise.allSettled(
          unattemptedTests.map(async (test) => {
            const summary = await authService.fetchLeaderboardSummary(test.id, { includeCurrentUser: false });
            return { test, summary };
          })
        )
          .then((results) => {
            if (renderToken !== this._hubRenderToken) return;
            if (placeholder) placeholder.remove();
            let added = 0;
            results.forEach((res) => {
              if (res.status !== "fulfilled") return;
              const { test, summary } = res.value;
              if (summary && Array.isArray(summary.topEntries) && summary.topEntries.length > 0) {
                added += 1;
                appendLeaderboardCard({ test, firstAttempt: null, initialRemoteSummary: summary });
              }
            });
            if (!seenTests.size && added === 0) {
              container.innerHTML = `
                <div class="surface-card" style="padding:28px; text-align:center;">
                  <strong>Complete a mock test to unlock your Leaderboard rank!</strong>
                  <p class="muted-text" style="margin-top:6px;">Your Rank, Percentile, and live standing from real Firestore attempts appear here right after your first attempt.</p>
                </div>
              `;
            }
          })
          .catch(() => {
            if (renderToken !== this._hubRenderToken) return;
            if (placeholder) {
              placeholder.innerHTML = `
                <strong>Complete a mock test to unlock your Leaderboard rank!</strong>
                <p class="muted-text" style="margin-top:6px;">Your Rank, Percentile, and live standing from real Firestore attempts appear here right after your first attempt.</p>
              `;
            }
          });
      } else if (!seenTests.size) {
        container.innerHTML = `
          <div class="surface-card" style="padding:28px; text-align:center;">
            <strong>Complete a mock test to unlock your Leaderboard rank!</strong>
            <p class="muted-text" style="margin-top:6px;">Your Rank, Percentile, and live standing from real Firestore attempts appear here right after your first attempt.</p>
          </div>
        `;
      }
      return;
    }

    const bookmarks = authService.getBookmarks();
    if (!bookmarks.length) {
      container.innerHTML = `
        <div class="surface-card" style="padding:28px; text-align:center;">
          <strong>No bookmarked questions yet.</strong>
          <p class="muted-text" style="margin-top:6px;">Tap the Bookmark button during a test or in Solution Review to save key GK questions here.</p>
        </div>
      `;
      return;
    }

    bookmarks.forEach((bm) => {
      try {
        const test = this.tests.find((t) => t.id === bm.testId);
        const question = test?.questions?.find((q) => String(q.id) === String(bm.questionId));
        if (!test || !question) return;

        const section = getSectionMeta(test.section || test.category);
        const lang = normalizeLanguageCode(CONFIG.features.defaultLanguage || "en");
        const loc = getLocalizedQuestionData(question, lang, { testId: test.id });
        const options = loc.options || [];
        const card = document.createElement("article");
        card.className = "surface-card solution-card";
        card.innerHTML = `
          <div class="solution-card-head">
            <span class="badge ${section.id === "railway" ? "badge-railway" : "badge-soft"} cat-badge-with-icon">${section.logoSvg}<span>${section.label} • ${test.title}</span></span>
            <button type="button" class="btn btn-outline btn-sm">Remove Bookmark</button>
          </div>
          <p class="question-stem" style="margin:0; font-size:1rem;"></p>
          <div class="explanation-box">
            <strong>Answer: <span class="ans-text"></span></strong>
            <div class="exp-text"></div>
          </div>
        `;
        const stemEl = card.querySelector(".question-stem");
        stemEl.setAttribute("lang", loc.actualLang);
        renderMathAwareText(stemEl, loc.prompt || "");

        const ansEl = card.querySelector(".ans-text");
        ansEl.setAttribute("lang", loc.actualLang);
        renderMathAwareText(ansEl, options[question.correctIndex] ?? "");

        const expEl = card.querySelector(".exp-text");
        expEl.setAttribute("lang", loc.actualLang);
        renderMathAwareText(expEl, loc.explanation || "");
        card.querySelector("button").addEventListener("click", async () => {
          await authService.toggleBookmark(test.id, question.id);
          this._renderMyHubContent();
          this.showToast("Bookmark removed");
        });
        container.appendChild(card);
      } catch (err) {
        console.warn("[TestPro Bookmarks] Skipped malformed bookmark:", err?.message || err);
      }
    });
  }

  openInfoModal(title, htmlBody) {
    this.dom.infoModalTitle.textContent = title;
    this.dom.infoModalBody.innerHTML = htmlBody;
    this.dom.infoModal.hidden = false;
    this._handleOverlayHistory("info", true);
  }

  showToast(message) {
    const toast = document.createElement("div");
    toast.className = "toast";
    toast.textContent = message;
    this.dom.toastContainer.appendChild(toast);
    window.setTimeout(() => toast.remove(), 3200);
  }
}

const app = new TestProApp();
app.bootstrap();
window.addEventListener("beforeunload", () => {
  app.examEngine?._stopTimer?.();
  app.profileAuth?.destroy?.();
});
