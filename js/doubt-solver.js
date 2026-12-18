/**
 * TestPro Global Screen-Share & Media Doubt Solver (js/doubt-solver.js)
 * ---------------------------------------------------------------------------
 * Works across all unlocked mock tests (Railway NTPC CBT-1, Station Master,
 * SSC CGL/CHSL, UP Police once live, sectional sets) without disturbing timers,
 * scoring, scorecards, or leaderboards.
 */

import { CONFIG } from "./config.js";
import { authService, normalizeTestKey } from "./auth.js";

const QUANT_DI_REASONING_RE =
  /\b(math|quant|numerical|percentage|percent|ratio|proportion|profit|loss|discount|interest|si\b|ci\b|average|speed|distance|time\s+and\s+work|train|boat|pie\s*chart|table|data\s*interpretation|di\b|hcf|lcm|algebra|geometry|trigonometry|mensuration|reasoning|syllogism|coding|decoding|series|analogy|blood\s+relation|seating|puzzle|direction|venn|mirror|dice|calendar|clock|अनुपात|प्रतिशत|लाभ|हानि|ब्याज|औसत|चाल|दूरी|समय|कार्य|तालिका|पाई|तर्क|कथन|निष्कर्ष|श्रृंखला|सादृश्य)\b/i;

const HINGLISH_HINT_RE =
  /\b(kaise|kyun|kyu|galat|sahi|batao|samjhao|samjha|iska|hoga|hogi|karo|nahi|nhi|bhai|yaar|kya|kitna|option\s*[a-d1-4]\s*hona|chahiye|trick|shortcut|vala|wala)\b/i;

const DEVANAGARI_RE = /[\u0900-\u097F]/;

function safeLocalGet(key) {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeLocalSet(key, val) {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(key, val);
  } catch {
    // Ignore storage quota errors
  }
}

function safeLocalRemove(key) {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem(key);
  } catch {
    // Ignore
  }
}

export async function computeStableHash(input = "") {
  const str = String(input || "");
  if (!str) return "0";

  try {
    if (typeof crypto !== "undefined" && crypto.subtle && typeof TextEncoder !== "undefined") {
      const bytes = new TextEncoder().encode(str);
      const buf = await crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(buf))
        .slice(0, 12)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }
  } catch {
    // Fall back to deterministic FNV-1a 64-bit pair below
  }

  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (ch << 1) ^ i;
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export function resolveQuestionLanguageLock(question, test) {
  if (!question) return "none";
  if (question.hindiOnly || String(question.language_lock || "").trim().toLowerCase() === "hi") {
    return "hi";
  }
  if (question.englishOnly || String(question.language_lock || "").trim().toLowerCase() === "en") {
    return "en";
  }
  const qSec = String(question.section || question.subject || "").trim();
  const secRule = String(test?.section_languages?.[qSec] || "").trim().toLowerCase();
  if (secRule === "hi" || secRule === "hi_only") return "hi";
  if (secRule === "en" || secRule === "en_only") return "en";
  if (/सामान्य\s*हिंदी|general\s*hindi/i.test(qSec)) return "hi";
  if (/english\s*comprehension/i.test(qSec)) return "en";
  return "none";
}

export async function buildDoubtCacheKey({
  testId = "",
  questionId = "",
  languageLock = "none",
  imageDataUrl = "",
  textDoubt = ""
} = {}) {
  const normTest = normalizeTestKey(testId || "general");
  const normQ = String(questionId ?? "general").trim() || "general";
  const normLock = String(languageLock || "none").trim().toLowerCase() || "none";
  const normText = String(textDoubt || "").trim().replace(/\s+/g, " ").toLowerCase();
  const [imageHash, textHash] = await Promise.all([
    imageDataUrl ? computeStableHash(imageDataUrl) : Promise.resolve("noimg"),
    normText ? computeStableHash(normText) : Promise.resolve("notext")
  ]);
  return {
    cacheKey: `${normTest}::${normQ}::${normLock}::${imageHash}::${textHash}`,
    docId: `${normTest}_${normQ}_${normLock}_${imageHash}_${textHash}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120),
    imageHash,
    textHash
  };
}

export function detectUserDoubtLanguage(textDoubt = "", requestedLang = "en", languageLock = "none") {
  if (languageLock === "hi") return "hi";
  if (languageLock === "en") return "en";
  const text = String(textDoubt || "").trim();
  if (DEVANAGARI_RE.test(text)) return "hi";
  if (HINGLISH_HINT_RE.test(text)) return "hinglish";
  return String(requestedLang || "en").trim().toLowerCase() === "hi" ? "hi" : "en";
}

export function buildDoubtSystemInstruction({
  languageLock = "none",
  responseLang = "en",
  subjectName = "Mock Test"
} = {}) {
  const langRule =
    languageLock === "hi"
      ? "STRICT LANGUAGE LOCK: Respond ONLY in clear Hindi (Devanagari). Never mix English sentences."
      : languageLock === "en"
        ? "STRICT LANGUAGE LOCK: Respond ONLY in English."
        : responseLang === "hinglish"
          ? "Match the user's Hinglish tone clearly (natural conversational Hinglish with crisp exam terms)."
          : responseLang === "hi"
            ? "Respond in crisp Hindi (Devanagari) matching the user's query."
            : "Respond in crisp exam-oriented English matching the user's query.";

  return [
    `You are TestPro's concise competitive-exam Doubt Solver (${subjectName}).`,
    "1. Lead immediately with the direct final answer / short conclusion upfront.",
    "2. Show short exam-ready steps only — skip long textbook derivations.",
    "3. For Quant, DI, or Reasoning doubts, present Ratio Method, Value Substitution, or Exam Shortcut FIRST.",
    "4. Add a 1-2 line Option Elimination note explaining why the other options are incorrect.",
    "5. If the student states a wrong premise or picks the wrong option, correct them calmly and directly without lecturing.",
    "6. Keep memory of previously shared screenshot/image and prior follow-up turns.",
    `7. ${langRule}`
  ].join("\n");
}

export function isQuantDiOrReasoningContext(question, textDoubt = "") {
  const combined = [
    question?.section,
    question?.subject,
    question?.topic,
    question?.question_en,
    question?.question_hi,
    textDoubt
  ]
    .filter(Boolean)
    .join(" ");
  return Boolean(
    question?.diTable || question?.pieChart || question?.visual || QUANT_DI_REASONING_RE.test(combined)
  );
}

export function isQuantOrDiContext(question, textDoubt = "") {
  return isQuantDiOrReasoningContext(question, textDoubt);
}

function detectUserMisconception(userQuery = "", correctIdx = NaN, opts = []) {
  const raw = String(userQuery || "").trim();
  if (!raw || !Number.isFinite(correctIdx)) return { hasMisconception: false, guessedLetter: "" };
  const optionGuessMatch = raw.match(/\b(?:option|opt|ans|answer)?\s*\b([A-Da-d])\b(?:\s*(?:hona|hogi|hai|is|should|lag|correct|sahi))?/i);
  if (optionGuessMatch) {
    const guessedIdx = optionGuessMatch[1].toUpperCase().charCodeAt(0) - 65;
    if (guessedIdx >= 0 && guessedIdx < opts.length && guessedIdx !== correctIdx) {
      return { hasMisconception: true, guessedLetter: optionGuessMatch[1].toUpperCase() };
    }
  }
  const wrongClaim = /\b(galat|wrong|nahi hoga|nhi hoga|same as si|equal to|cannot be)\b/i.test(raw);
  return { hasMisconception: wrongClaim, guessedLetter: "" };
}

function buildOptionElimination(opts = [], correctIdx = NaN, mode = "en") {
  if (!Array.isArray(opts) || !opts.length || !Number.isFinite(correctIdx)) {
    return mode === "hi"
      ? "गलत विकल्प मूल शर्त, मान या इकाई/चिह्न नियम से मेल नहीं खाते।"
      : mode === "hinglish"
        ? "Baaki options question ki exact condition, unit ya sign rule ko satisfy nahi karte."
        : "Other options fail either the magnitude check, unit/sign rule, or stated constraint.";
  }
  const wrongLabels = opts
    .map((val, idx) => (idx !== correctIdx ? `${["A", "B", "C", "D"][idx] || idx + 1} (${String(val)})` : null))
    .filter(Boolean);
  if (!wrongLabels.length) return "";
  if (mode === "hi") {
    return `बाकी विकल्प ${wrongLabels.join(", ")} दी गई शर्त/गणना या सही संदर्भ से मेल न खाने के कारण गलत हैं।`;
  }
  if (mode === "hinglish") {
    return `Baaki options ${wrongLabels.join(", ")} question ki main condition/calculation satisfy nahi karte, isliye eliminate ho jaate hain.`;
  }
  return `Options ${wrongLabels.join(", ")} are eliminated because they do not satisfy the core constraint or calculated value.`;
}

export function solveDoubtWithFallback({
  test,
  question,
  questionNumber = 1,
  languageLock = "none",
  requestedLang = "en",
  textDoubt = "",
  hasImage = false,
  imageSourceLabel = "",
  followUpQuestion = "",
  conversationHistory = []
} = {}) {
  const userQuery = String(followUpQuestion || textDoubt || "").trim();
  const responseLang = detectUserDoubtLanguage(userQuery, requestedLang, languageLock);
  const isHindi = responseLang === "hi";
  const isHinglish = responseLang === "hinglish";
  const isExamShortcutSubject = isQuantDiOrReasoningContext(question, `${textDoubt} ${followUpQuestion}`);

  const qPrompt = isHindi
    ? String(question?.question_hi || question?.question_en || question?.question || "").trim()
    : String(question?.question_en || question?.question_hi || question?.question || "").trim();
  const rawExp = isHindi
    ? String(question?.explanation_hi || question?.explanation_en || "").trim()
    : String(question?.explanation_en || question?.explanation_hi || "").trim();
  const opts = isHindi
    ? Array.isArray(question?.options_hi) && question.options_hi.length
      ? question.options_hi
      : question?.options_en || []
    : Array.isArray(question?.options_en) && question.options_en.length
      ? question.options_en
      : question?.options_hi || [];
  const rawAnsIdx = question?.correctIndex ?? question?.answer;
  const correctIdx = rawAnsIdx !== null && rawAnsIdx !== undefined && rawAnsIdx !== "" ? Number(rawAnsIdx) : NaN;
  const correctLetter = Number.isFinite(correctIdx) && ["A", "B", "C", "D"][correctIdx] ? ["A", "B", "C", "D"][correctIdx] : "";
  const correctText = Number.isFinite(correctIdx) && opts[correctIdx] ? String(opts[correctIdx]) : "";

  const subjectName = String(question?.section || question?.subject || test?.subject || "Mock Test").trim();
  const misconception = detectUserMisconception(userQuery, correctIdx, opts);
  const eliminationNote = buildOptionElimination(opts, correctIdx, responseLang);
  const hasPrevContext = Array.isArray(conversationHistory) && conversationHistory.length > 0;

  if (isHindi) {
    const finalAnswer = correctLetter
      ? `सीधा उत्तर: विकल्प ${correctLetter}${correctText ? ` (${correctText})` : ""} सही है।`
      : `निष्कर्ष (प्र. ${questionNumber} • ${subjectName}): दी गई शर्त के अनुसार मुख्य नियम लागू करें।`;

    const correctionNote = misconception.hasMisconception
      ? misconception.guessedLetter
        ? `स्पष्ट सुधार: विकल्प ${misconception.guessedLetter} नहीं बल्कि विकल्प ${correctLetter || "?"} सही है — नीचे दिए संक्षिप्त चरण में कारण देखें।`
        : `स्पष्ट सुधार: आपकी धारणा में थोड़ा अंतर है; सही नियम नीचे संक्षेप में दिया गया है।`
      : "";

    const shortcutMethod = isExamShortcutSubject
      ? "परीक्षा शॉर्टकट (अनुपात / मान-स्थापन): प्रतिशत या शब्दों को सीधे अनुपात/भिन्न (जैसे 10% = 1/10, 20% = 1/5) में बदलें और विकल्पों का अंतिम अंक (Unit Digit) जाँचें।"
      : "";

    const hint = isExamShortcutSubject
      ? `संकेत (प्र. ${questionNumber}): लंबी गणना के बजाय अनुपात या सरल मान रखकर जाँचें।`
      : `संकेत (प्र. ${questionNumber}): प्रश्न के मुख्य शब्द को पकड़कर गलत विकल्प तुरंत हटाएँ।`;

    const steps = [];
    if (hasImage || hasPrevContext) {
      steps.push(
        `संदर्भ: ${hasImage ? `${imageSourceLabel || "स्क्रीनशॉट/इमेज"}` : "पिछली बातचीत"} + प्र. ${questionNumber}${userQuery ? ` ("${userQuery}")` : ""} के आधार पर:`
      );
    }
    if (isExamShortcutSubject) {
      steps.push("शॉर्टकट लागू करें: दिए गए डेटा को आधार अनुपात या सरल मान (x = 100 या छोटा पूर्णांक) में बदलें।");
    } else if (qPrompt) {
      steps.push(`मुख्य बिंदु: ${qPrompt.slice(0, 140)}${qPrompt.length > 140 ? "..." : ""}`);
    }
    if (rawExp) {
      steps.push(`संक्षिप्त हल: ${rawExp}`);
    } else if (correctLetter) {
      steps.push(`निष्कर्ष: शर्त लागू करने पर सीधा मान विकल्प ${correctLetter}${correctText ? ` (${correctText})` : ""} प्राप्त होता है।`);
    }

    return {
      source: "local-structured",
      language: "hi",
      finalAnswer,
      correctionNote,
      hint,
      shortcutMethod,
      steps,
      eliminationNote
    };
  }

  if (isHinglish) {
    const finalAnswer = correctLetter
      ? `Direct Answer: Option ${correctLetter}${correctText ? ` (${correctText})` : ""} sahi hai.`
      : `Conclusion (Q${questionNumber} • ${subjectName}): Question ki core condition ke hisaab se check karein.`;

    const correctionNote = misconception.hasMisconception
      ? misconception.guessedLetter
        ? `Quick Correction: Option ${misconception.guessedLetter} nahi, Option ${correctLetter || "?"} sahi hai — reason neeche short steps me hai.`
        : `Quick Correction: Yahan concept thoda alag apply hoga; sahi rule seedhe neeche dekhein.`
      : "";

    const shortcutMethod = isExamShortcutSubject
      ? "Exam Shortcut (Ratio / Value Put / Trick): Percentages ko fraction (e.g., 12.5% = 1/8, 25% = 1/4) ya base ratio me convert karein, ya 100/small value put karke unit digit check karein."
      : "";

    const hint = isExamShortcutSubject
      ? `Hint (Q${questionNumber}): Long formula ki jagah ratio ya value substitution use karein.`
      : `Hint (Q${questionNumber}): Core keyword pakad kar wrong options eliminate karein.`;

    const steps = [];
    if (hasImage || hasPrevContext) {
      steps.push(
        `Context: ${hasImage ? `${imageSourceLabel || "captured image"}` : "previous doubt context"} + Q${questionNumber}${userQuery ? ` ("${userQuery}")` : ""} ke base par:`
      );
    }
    if (isExamShortcutSubject) {
      steps.push("Shortcut step: Given data ko simplified ratio / base 100 me convert karke seedha target unit nikaalein.");
    } else if (qPrompt) {
      steps.push(`Key Check: ${qPrompt.slice(0, 140)}${qPrompt.length > 140 ? "..." : ""}`);
    }
    if (rawExp) {
      steps.push(`Short Solution: ${rawExp}`);
    } else if (correctLetter) {
      steps.push(`Final Check: Condition apply karne par exact match Option ${correctLetter}${correctText ? ` (${correctText})` : ""} aata hai.`);
    }

    return {
      source: "local-structured",
      language: "hinglish",
      finalAnswer,
      correctionNote,
      hint,
      shortcutMethod,
      steps,
      eliminationNote
    };
  }

  const finalAnswer = correctLetter
    ? `Direct Answer: Option ${correctLetter}${correctText ? ` (${correctText})` : ""}.`
    : `Conclusion (Q${questionNumber} • ${subjectName}): Apply the core rule directly to the stem.`;

  const correctionNote = misconception.hasMisconception
    ? misconception.guessedLetter
      ? `Clarification: Option ${misconception.guessedLetter} does not match the condition; Option ${correctLetter || "?"} is correct as shown below.`
      : `Clarification: That premise does not hold here — follow the direct rule below.`
    : "";

  const shortcutMethod = isExamShortcutSubject
    ? "Exam Shortcut (Ratio / Substitution / Trick): Convert values to base ratios/fractions (e.g., 12.5% = 1/8, 25% = 1/4) or substitute simple test values and verify via unit digits."
    : "";

  const hint = isExamShortcutSubject
    ? `Hint (Q${questionNumber} • ${subjectName}): Use a base ratio or value substitution instead of full expansion.`
    : `Hint (Q${questionNumber} • ${subjectName}): Match the stem's core keyword and eliminate mismatched options.`;

  const steps = [];
  if (hasImage || hasPrevContext) {
    steps.push(
      `Context: Using ${hasImage ? `${imageSourceLabel || "captured image"}` : "prior conversation"} for Q${questionNumber}${userQuery ? ` ("${userQuery}")` : ""}.`
    );
  }
  if (isExamShortcutSubject) {
    steps.push("Apply Shortcut: Reduce terms to a ratio or base-100 scale and compare target units directly.");
  } else if (qPrompt) {
    steps.push(`Core Check: ${qPrompt.slice(0, 140)}${qPrompt.length > 140 ? "..." : ""}`);
  }
  if (rawExp) {
    steps.push(`Short Solution: ${rawExp}`);
  } else if (correctLetter) {
    steps.push(`Verified Match: Option ${correctLetter}${correctText ? ` (${correctText})` : ""} satisfies the condition directly.`);
  }

  return {
    source: "local-structured",
    language: responseLang,
    finalAnswer,
    correctionNote,
    hint,
    shortcutMethod,
    steps,
    eliminationNote
  };
}

export class DoubtSolverController {
  constructor({ getScheduleLockState, getLocalizedQuestion, onNotify } = {}) {
    this.getScheduleLockState =
      typeof getScheduleLockState === "function"
        ? getScheduleLockState
        : () => ({ isLocked: false });
    this.getLocalizedQuestion = typeof getLocalizedQuestion === "function" ? getLocalizedQuestion : null;
    this.onNotify = typeof onNotify === "function" ? onNotify : () => {};

    this.context = {
      view: "dashboard",
      test: null,
      question: null,
      questionNumber: 1,
      lang: "en"
    };
    this.isOpen = false;
    this.isSolving = false;
    this.attachedImage = null; // { dataUrl, label, name }
    this.lastSolved = null;
    this.followUpHistory = [];
    this.memoryCache = new Map();

    this._cacheDom();
    this._bindEvents();
    this._syncAvailability();
  }

  _cacheDom() {
    this.dom = {
      viewExam: document.getElementById("viewExam"),
      fab: document.getElementById("doubtSolverFab"),
      backdrop: document.getElementById("doubtSolverBackdrop"),
      drawer: document.getElementById("doubtSolverDrawer"),
      closeBtn: document.getElementById("doubtCloseBtn"),
      subtitle: document.getElementById("doubtContextSubtitle"),
      langLockBadge: document.getElementById("doubtLangLockBadge"),
      captureScreenBtn: document.getElementById("doubtCaptureScreenBtn"),
      attachMediaBtn: document.getElementById("doubtAttachMediaBtn"),
      mediaInput: document.getElementById("doubtMediaInput"),
      previewWrap: document.getElementById("doubtPreviewWrap"),
      previewImg: document.getElementById("doubtPreviewImg"),
      previewLabel: document.getElementById("doubtPreviewLabel"),
      changeMediaBtn: document.getElementById("doubtChangeMediaBtn"),
      removeMediaBtn: document.getElementById("doubtRemoveMediaBtn"),
      form: document.getElementById("doubtSolveForm"),
      textInput: document.getElementById("doubtTextInput"),
      solveBtn: document.getElementById("doubtSolveSubmitBtn"),
      statusLine: document.getElementById("doubtStatusLine"),
      outputWrap: document.getElementById("doubtOutputWrap"),
      cacheBadge: document.getElementById("doubtCacheBadge"),
      finalAnswerCard: document.getElementById("doubtFinalAnswerCard"),
      finalAnswerText: document.getElementById("doubtFinalAnswerText"),
      correctionBox: document.getElementById("doubtCorrectionBox"),
      correctionText: document.getElementById("doubtCorrectionText"),
      hintText: document.getElementById("doubtHintText"),
      shortcutBox: document.getElementById("doubtShortcutBox"),
      shortcutText: document.getElementById("doubtShortcutText"),
      stepsList: document.getElementById("doubtStepsList"),
      eliminationBox: document.getElementById("doubtEliminationBox"),
      eliminationText: document.getElementById("doubtEliminationText"),
      followUpThread: document.getElementById("doubtFollowUpThread"),
      followUpForm: document.getElementById("doubtFollowUpForm"),
      followUpInput: document.getElementById("doubtFollowUpInput"),
      followUpBtn: document.getElementById("doubtFollowUpBtn")
    };
  }

  _bindEvents() {
    this.dom.fab?.addEventListener("click", () => {
      if (this.dom.fab.disabled) return;
      this.toggleDrawer(!this.isOpen);
    });
    this.dom.closeBtn?.addEventListener("click", () => this.toggleDrawer(false));
    this.dom.backdrop?.addEventListener("click", () => this.toggleDrawer(false));

    this.dom.captureScreenBtn?.addEventListener("click", () => this.captureScreenFrame());
    this.dom.attachMediaBtn?.addEventListener("click", () => this.dom.mediaInput?.click());
    this.dom.changeMediaBtn?.addEventListener("click", () => this.dom.mediaInput?.click());
    this.dom.removeMediaBtn?.addEventListener("click", () => this.clearAttachment());
    this.dom.mediaInput?.addEventListener("change", (e) => {
      const file = e?.target?.files?.[0];
      if (file) {
        this.attachImageFile(file);
      }
      if (e?.target) e.target.value = "";
    });

    this.dom.form?.addEventListener("submit", (e) => {
      e.preventDefault();
      this.solveCurrentDoubt();
    });

    this.dom.followUpForm?.addEventListener("submit", (e) => {
      e.preventDefault();
      this.submitFollowUp();
    });
  }

  canEnableForState({ view, test } = this.context) {
    if (!CONFIG.doubtSolver?.enabled) return false;
    const activeViews = new Set(["exam", "solutions", "analytics"]);
    if (!activeViews.has(String(view || "").toLowerCase())) return false;
    if (!test) return false;
    const lock = this.getScheduleLockState(test);
    if (lock?.isLocked) return false;
    return true;
  }

  updateContext({ view, test, question, questionNumber, lang } = {}) {
    const prevQKey = `${this.context.test?.id || ""}::${this.context.question?.id ?? ""}`;
    if (view !== undefined) this.context.view = view;
    if (test !== undefined) this.context.test = test;
    if (question !== undefined) this.context.question = question;
    if (questionNumber !== undefined) this.context.questionNumber = questionNumber;
    if (lang !== undefined) this.context.lang = lang;
    const nextQKey = `${this.context.test?.id || ""}::${this.context.question?.id ?? ""}`;
    if (prevQKey !== nextQKey) {
      this.followUpHistory = [];
    }
    this._syncAvailability();
    this._renderContextHeader();
  }

  _syncAvailability() {
    const allowed = this.canEnableForState(this.context);
    if (this.dom.fab) {
      this.dom.fab.hidden = !allowed;
      this.dom.fab.disabled = !allowed;
      this.dom.fab.setAttribute("aria-disabled", String(!allowed));
    }
    if (this.dom.viewExam) {
      this.dom.viewExam.classList.toggle("has-doubt-fab", Boolean(allowed && this.context.view !== "analytics"));
    }
    if (!allowed && this.isOpen) {
      this.toggleDrawer(false);
    }
  }

  _renderContextHeader() {
    const { test, question, questionNumber } = this.context;
    const langLock = resolveQuestionLanguageLock(question, test);
    if (this.dom.subtitle) {
      const titleStr = test?.title || "Active Mock Test";
      const qLabel = question?.id ? `Q${questionNumber}` : "Summary";
      this.dom.subtitle.textContent = `${titleStr} • ${qLabel}`;
    }
    if (this.dom.langLockBadge) {
      if (langLock === "hi") {
        this.dom.langLockBadge.hidden = false;
        this.dom.langLockBadge.textContent = "Hindi-Only Lock (hi)";
      } else if (langLock === "en") {
        this.dom.langLockBadge.hidden = false;
        this.dom.langLockBadge.textContent = "English-Only Lock (en)";
      } else {
        this.dom.langLockBadge.hidden = true;
        this.dom.langLockBadge.textContent = "";
      }
    }
  }

  toggleDrawer(open) {
    if (open && !this.canEnableForState(this.context)) return;
    this.isOpen = Boolean(open);
    if (this.dom.drawer) {
      this.dom.drawer.hidden = !this.isOpen;
    }
    if (this.dom.backdrop) {
      this.dom.backdrop.hidden = !this.isOpen;
    }
    this.dom.fab?.setAttribute("aria-expanded", String(this.isOpen));
    if (this.isOpen) {
      this._renderContextHeader();
    }
  }

  _renderPreview() {
    const hasImg = Boolean(this.attachedImage?.dataUrl);
    if (this.dom.previewWrap) {
      this.dom.previewWrap.hidden = !hasImg;
    }
    if (this.dom.previewImg) {
      this.dom.previewImg.src = hasImg ? this.attachedImage.dataUrl : "";
    }
    if (this.dom.previewLabel) {
      this.dom.previewLabel.textContent = hasImg ? this.attachedImage.label || "Attached image" : "";
    }
  }

  clearAttachment() {
    this.attachedImage = null;
    if (this.dom.mediaInput) {
      this.dom.mediaInput.value = "";
    }
    this._renderPreview();
  }

  async attachImageFile(file) {
    if (!file) return false;
    const maxBytes = Number(CONFIG.doubtSolver?.maxImageBytes || 4 * 1024 * 1024);
    if (file.type && !file.type.startsWith("image/")) {
      this._setStatus("Please attach a valid image file (PNG, JPG, WebP).", true);
      return false;
    }
    if (file.size > maxBytes) {
      this._setStatus("Image is too large (max 4 MB). Please pick a smaller screenshot.", true);
      return false;
    }
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Could not read image"));
        reader.readAsDataURL(file);
      });
      this.attachedImage = {
        dataUrl,
        label: file.name || "Attached Photo / Screenshot",
        source: "file"
      };
      this._renderPreview();
      this._setStatus("Image attached. Type your doubt or click Solve Doubt.", false);
      return true;
    } catch {
      this._setStatus("Unable to read the selected image.", true);
      return false;
    }
  }

  async captureScreenFrame() {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getDisplayMedia) {
      this._setStatus("Screen capture isn't supported in this browser/WebView — use Attach Image instead.", true);
      return false;
    }
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { cursor: "always" },
        audio: false
      });
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await new Promise((resolve, reject) => {
        video.onloadedmetadata = () => resolve();
        video.onerror = () => reject(new Error("Video stream error"));
        window.setTimeout(resolve, 450);
      });
      await video.play?.().catch(() => {});

      const vw = Number(video.videoWidth) || 1280;
      const vh = Number(video.videoHeight) || 720;
      const maxDim = 1280;
      const scale = Math.min(1, maxDim / Math.max(vw, vh));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(vw * scale));
      canvas.height = Math.max(1, Math.round(vh * scale));
      const ctx = canvas.getContext?.("2d");
      if (!ctx) throw new Error("Canvas unavailable");
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.82);

      this.attachedImage = {
        dataUrl,
        label: "Screen Capture",
        source: "screen-capture"
      };
      this._renderPreview();
      this._setStatus("Screen frame captured cleanly. Ready to solve!", false);
      return true;
    } catch (err) {
      const msg =
        err?.name === "NotAllowedError"
          ? "Screen share cancelled. You can capture again or attach a screenshot."
          : "Screen capture unavailable — attach a screenshot using the paperclip button.";
      this._setStatus(msg, true);
      return false;
    } finally {
      if (stream && typeof stream.getTracks === "function") {
        stream.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch {
            // Ignore
          }
        });
      }
    }
  }

  _setStatus(message, isError = false) {
    if (!this.dom.statusLine) return;
    this.dom.statusLine.textContent = String(message || "");
    this.dom.statusLine.hidden = !message;
    this.dom.statusLine.classList.toggle("is-error", Boolean(isError));
  }

  _readCachedResult(cacheKey) {
    if (this.memoryCache.has(cacheKey)) {
      return this.memoryCache.get(cacheKey);
    }
    const prefix = CONFIG.doubtSolver?.cacheStoragePrefix || "testpro_doubt_cache_v1::";
    const raw = safeLocalGet(`${prefix}${cacheKey}`);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.steps)) {
        this.memoryCache.set(cacheKey, parsed);
        return parsed;
      }
    } catch {
      // Ignore corrupt entry
    }
    return null;
  }

  _writeCachedResult(cacheKey, payload) {
    this.memoryCache.set(cacheKey, payload);
    const prefix = CONFIG.doubtSolver?.cacheStoragePrefix || "testpro_doubt_cache_v1::";
    safeLocalSet(`${prefix}${cacheKey}`, JSON.stringify(payload));
    // Prune oldest entries if cache grows beyond limit
    const maxEntries = Number(CONFIG.doubtSolver?.cacheMaxEntries || 120);
    if (this.memoryCache.size > maxEntries) {
      const oldest = this.memoryCache.keys().next().value;
      this.memoryCache.delete(oldest);
      safeLocalRemove(`${prefix}${oldest}`);
    }
  }

  async _readFirestoreDoubtCache(docId) {
    try {
      if (!authService?._db || !authService?._fb?.fsMod) return null;
      const { doc, getDoc } = authService._fb.fsMod;
      const col = CONFIG.doubtSolver?.firestoreDoubtsCollection || "doubtSolutions";
      const snap = await getDoc(doc(authService._db, col, docId));
      const data = snap?.exists?.() ? snap.data() : null;
      if (data && Array.isArray(data.steps)) return data;
    } catch {
      // Rules or offline: silent fallback
    }
    return null;
  }

  async _writeFirestoreDoubtCache(docId, payload) {
    try {
      if (!authService?._db || !authService?._fb?.fsMod || !authService?.user?.uid) return;
      const { doc, setDoc } = authService._fb.fsMod;
      const col = CONFIG.doubtSolver?.firestoreDoubtsCollection || "doubtSolutions";
      await setDoc(
        doc(authService._db, col, docId),
        {
          testId: payload.testId,
          questionId: payload.questionId,
          languageLock: payload.languageLock,
          imageHash: payload.imageHash,
          textHash: payload.textHash,
          finalAnswer: payload.finalAnswer || "",
          correctionNote: payload.correctionNote || "",
          hint: payload.hint,
          shortcutMethod: payload.shortcutMethod || "",
          steps: payload.steps,
          eliminationNote: payload.eliminationNote || "",
          uid: authService.user.uid,
          updatedAt: new Date().toISOString()
        },
        { merge: true }
      );
    } catch {
      // Silent fallback if Firestore rules/network restrict writes
    }
  }

  async _requestBackendOrFallback({
    test,
    question,
    questionNumber,
    languageLock,
    requestedLang,
    textDoubt,
    imageDataUrl,
    imageHash,
    textHash,
    followUpQuestion = "",
    conversationHistory = []
  }) {
    const responseLang = detectUserDoubtLanguage(followUpQuestion || textDoubt, requestedLang, languageLock);
    const systemInstruction = buildDoubtSystemInstruction({
      languageLock,
      responseLang,
      subjectName: String(question?.section || question?.subject || test?.subject || "Mock Test")
    });
    const endpoint = String(CONFIG.doubtSolver?.endpoint || "").trim();
    if (endpoint && typeof fetch === "function") {
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = window.setTimeout(() => controller?.abort(), Number(CONFIG.doubtSolver?.timeoutMs || 12000));
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller?.signal,
          body: JSON.stringify({
            systemInstruction,
            testId: test?.id || "",
            questionId: question?.id ?? null,
            languageLock,
            requestedLang: languageLock !== "none" ? languageLock : responseLang,
            textDoubt,
            followUpQuestion,
            conversationHistory,
            imageDataUrl: imageDataUrl || null,
            imageHash,
            textHash
          })
        });
        if (res.ok) {
          const data = await res.json();
          if (data && (data.finalAnswer || data.hint || Array.isArray(data.steps))) {
            return {
              source: "backend-ai",
              language: languageLock !== "none" ? languageLock : responseLang,
              finalAnswer: String(data.finalAnswer || ""),
              correctionNote: String(data.correctionNote || ""),
              hint: String(data.hint || ""),
              shortcutMethod: String(data.shortcutMethod || ""),
              steps: Array.isArray(data.steps) ? data.steps.map(String) : [],
              eliminationNote: String(data.eliminationNote || "")
            };
          }
        }
      } catch (err) {
        console.warn("[TestPro DoubtSolver] Endpoint unavailable, using structured solver:", err?.message || err);
      } finally {
        window.clearTimeout(timer);
      }
    }

    return solveDoubtWithFallback({
      test,
      question,
      questionNumber,
      languageLock,
      requestedLang,
      textDoubt,
      hasImage: Boolean(imageDataUrl),
      imageSourceLabel: this.attachedImage?.label || "",
      followUpQuestion,
      conversationHistory
    });
  }

  _renderSolvedOutput(result, { fromCache = false } = {}) {
    if (!this.dom.outputWrap || !result) return;
    this.dom.outputWrap.hidden = false;
    if (this.dom.cacheBadge) {
      this.dom.cacheBadge.hidden = !fromCache;
      this.dom.cacheBadge.textContent = fromCache ? "Cached" : "";
    }
    if (this.dom.finalAnswerCard && this.dom.finalAnswerText) {
      const hasFinal = Boolean(result.finalAnswer);
      this.dom.finalAnswerCard.hidden = !hasFinal;
      this.dom.finalAnswerText.textContent = result.finalAnswer || "";
    }
    if (this.dom.correctionBox && this.dom.correctionText) {
      const hasCorrection = Boolean(result.correctionNote);
      this.dom.correctionBox.hidden = !hasCorrection;
      this.dom.correctionText.textContent = result.correctionNote || "";
    }
    if (this.dom.hintText) {
      this.dom.hintText.textContent = result.hint || "";
    }
    if (this.dom.shortcutBox && this.dom.shortcutText) {
      const hasShortcut = Boolean(result.shortcutMethod);
      this.dom.shortcutBox.hidden = !hasShortcut;
      this.dom.shortcutText.textContent = result.shortcutMethod || "";
    }
    if (this.dom.stepsList) {
      this.dom.stepsList.innerHTML = "";
      (result.steps || []).forEach((step) => {
        const li = document.createElement("li");
        li.textContent = step;
        this.dom.stepsList.appendChild(li);
      });
    }
    if (this.dom.eliminationBox && this.dom.eliminationText) {
      const hasElim = Boolean(result.eliminationNote);
      this.dom.eliminationBox.hidden = !hasElim;
      this.dom.eliminationText.textContent = result.eliminationNote || "";
    }
  }

  async solveCurrentDoubt() {
    if (this.isSolving || !this.canEnableForState(this.context)) return null;
    const { test, question, questionNumber, lang } = this.context;
    const textDoubt = String(this.dom.textInput?.value || "").trim();
    const imageDataUrl = this.attachedImage?.dataUrl || "";

    if (!textDoubt && !imageDataUrl && !question) {
      this._setStatus("Attach an image, capture screen, or type your doubt first.", true);
      return null;
    }

    const languageLock = resolveQuestionLanguageLock(question, test);
    const keyMeta = await buildDoubtCacheKey({
      testId: test?.id || "",
      questionId: question?.id ?? questionNumber,
      languageLock,
      imageDataUrl,
      textDoubt
    });

    this.isSolving = true;
    if (this.dom.solveBtn) this.dom.solveBtn.disabled = true;
    this._setStatus("Solving doubt...", false);

    try {
      let cached = this._readCachedResult(keyMeta.cacheKey);
      let fromCache = Boolean(cached);

      if (!cached) {
        cached = await this._readFirestoreDoubtCache(keyMeta.docId);
        if (cached) {
          fromCache = true;
          this._writeCachedResult(keyMeta.cacheKey, cached);
        }
      }

      let solved = cached;
      if (!solved) {
        solved = await this._requestBackendOrFallback({
          test,
          question,
          questionNumber,
          languageLock,
          requestedLang: lang,
          textDoubt,
          imageDataUrl,
          imageHash: keyMeta.imageHash,
          textHash: keyMeta.textHash
        });
        const record = {
          ...solved,
          testId: test?.id || "",
          questionId: String(question?.id ?? questionNumber),
          languageLock,
          imageHash: keyMeta.imageHash,
          textHash: keyMeta.textHash
        };
        this._writeCachedResult(keyMeta.cacheKey, record);
        this._writeFirestoreDoubtCache(keyMeta.docId, record);
        solved = record;
      }

      this.lastSolved = {
        ...solved,
        keyMeta,
        imageDataUrl: imageDataUrl || "",
        originalTextDoubt: textDoubt
      };
      this.followUpHistory = [
        {
          role: "user",
          text: textDoubt || `[${question?.section || "Question"} Q${questionNumber}]`,
          hasImage: Boolean(imageDataUrl)
        },
        {
          role: "assistant",
          text: [solved.finalAnswer, solved.shortcutMethod, ...(solved.steps || [])].filter(Boolean).join(" ")
        }
      ];
      if (this.dom.followUpThread) {
        this.dom.followUpThread.innerHTML = "";
        this.dom.followUpThread.hidden = true;
      }
      this._renderSolvedOutput(solved, { fromCache });
      this._setStatus("", false);
      return { ...solved, fromCache };
    } finally {
      this.isSolving = false;
      if (this.dom.solveBtn) this.dom.solveBtn.disabled = false;
    }
  }

  async submitFollowUp() {
    const qText = String(this.dom.followUpInput?.value || "").trim();
    if (!qText || !this.canEnableForState(this.context)) return null;

    const { test, question, questionNumber, lang } = this.context;
    const languageLock = resolveQuestionLanguageLock(question, test);
    const activeImgDataUrl = this.attachedImage?.dataUrl || this.lastSolved?.imageDataUrl || "";
    const priorSignature = this.followUpHistory.map((m) => m.text).join("|").slice(0, 120);
    const keyMeta = await buildDoubtCacheKey({
      testId: test?.id || "",
      questionId: question?.id ?? questionNumber,
      languageLock,
      imageDataUrl: activeImgDataUrl,
      textDoubt: `followup::${priorSignature}::${qText}`
    });

    let answer = this._readCachedResult(keyMeta.cacheKey);
    if (!answer) {
      answer = await this._requestBackendOrFallback({
        test,
        question,
        questionNumber,
        languageLock,
        requestedLang: lang,
        textDoubt: String(this.dom.textInput?.value || this.lastSolved?.originalTextDoubt || "").trim(),
        imageDataUrl: activeImgDataUrl,
        imageHash: keyMeta.imageHash,
        textHash: keyMeta.textHash,
        followUpQuestion: qText,
        conversationHistory: this.followUpHistory
      });
      this._writeCachedResult(keyMeta.cacheKey, answer);
    }

    const answerSummary = [answer.finalAnswer, answer.correctionNote, answer.shortcutMethod, ...(answer.steps || []), answer.eliminationNote]
      .filter(Boolean)
      .join(" ");
    this.followUpHistory.push(
      { role: "user", text: qText, hasImage: Boolean(activeImgDataUrl) },
      { role: "assistant", text: answerSummary }
    );

    if (this.dom.followUpThread) {
      const item = document.createElement("div");
      item.className = "doubt-followup-item";
      const qStrong = document.createElement("strong");
      qStrong.textContent = `You: ${qText}`;
      const aP = document.createElement("p");
      aP.textContent = answerSummary;
      item.append(qStrong, aP);
      this.dom.followUpThread.appendChild(item);
      this.dom.followUpThread.hidden = false;
    }
    if (this.dom.followUpInput) {
      this.dom.followUpInput.value = "";
    }
    return answer;
  }
}
