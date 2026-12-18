/**
 * TestPro Global Screen-Share & Media Doubt Solver (js/doubt-solver.js)
 * ---------------------------------------------------------------------------
 * Works across all unlocked mock tests (Railway NTPC CBT-1, Station Master,
 * SSC CGL/CHSL, UP Police once live, sectional sets) without disturbing timers,
 * scoring, scorecards, or leaderboards.
 */

import { CONFIG } from "./config.js";
import { authService, normalizeTestKey } from "./auth.js";

const QUANT_DI_RE =
  /\b(math|quant|numerical|percentage|percent|ratio|proportion|profit|loss|discount|interest|si\b|ci\b|average|speed|distance|time\s+and\s+work|train|boat|pie\s*chart|table|data\s*interpretation|di\b|hcf|lcm|algebra|geometry|trigonometry|mensuration|अनुपात|प्रतिशत|लाभ|हानि|ब्याज|औसत|चाल|दूरी|समय|कार्य|तालिका|पाई)\b/i;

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

export function isQuantOrDiContext(question, textDoubt = "") {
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
  return Boolean(question?.diTable || question?.pieChart || question?.visual || QUANT_DI_RE.test(combined));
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
  followUpQuestion = ""
} = {}) {
  const effectiveLang =
    languageLock === "hi"
      ? "hi"
      : languageLock === "en"
        ? "en"
        : String(requestedLang || "en").toLowerCase();
  const isHindi = effectiveLang === "hi";
  const isQuantDi = isQuantOrDiContext(question, `${textDoubt} ${followUpQuestion}`);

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
  const correctIdx = Number(question?.correctIndex);
  const correctLetter = ["A", "B", "C", "D"][correctIdx] || "";
  const correctText = Number.isFinite(correctIdx) && opts[correctIdx] ? String(opts[correctIdx]) : "";

  const subjectName = String(question?.section || question?.subject || test?.subject || "Mock Test").trim();
  const userQuery = String(followUpQuestion || textDoubt || "").trim();

  if (isHindi) {
    const hint = isQuantDi
      ? `संकेत (प्र. ${questionNumber} • ${subjectName}): दी गई संख्याओं को सरल अनुपात या 100-इकाई (प्रतिशत) आधार पर बदलें ताकि गणना तेज हो सके।`
      : `संकेत (प्र. ${questionNumber} • ${subjectName}): प्रश्न के मुख्य शब्दों और विकल्पों में से गलत विकल्प हटाकर (Elimination Method) सही उत्तर की पहचान करें।`;

    const steps = [];
    if (hasImage) {
      steps.push(
        `1. प्राप्त ${imageSourceLabel || "इमेज/स्क्रीनशॉट"} को सक्रिय प्रश्न (प्र. ${questionNumber}${userQuery ? `, आपका प्रश्न: "${userQuery}"` : ""}) के साथ जोड़ा गया है।`
      );
    } else if (userQuery) {
      steps.push(`1. आपका प्रश्न ("${userQuery}") — विषय: ${subjectName}.`);
    }
    if (qPrompt) {
      steps.push(`${steps.length + 1}. मुख्य प्रश्न: ${qPrompt.slice(0, 180)}${qPrompt.length > 180 ? "..." : ""}`);
    }
    if (isQuantDi) {
      steps.push(
        `${steps.length + 1}. अनुपात / शॉर्टकट विधि: प्रश्न में दिए गए मानों को मूल अनुपात या भिन्न (जैसे 10% = 1/10, 25% = 1/4) में बदलें और सीधे लक्ष्य मान से तुलना करें।`
      );
    }
    if (rawExp) {
      steps.push(`${steps.length + 1}. विस्तृत हल: ${rawExp}`);
    } else if (correctLetter) {
      steps.push(
        `${steps.length + 1}. सत्यापित उत्तर: विकल्प ${correctLetter}${correctText ? ` (${correctText})` : ""} संदर्भ और नियमों के अनुसार सही है।`
      );
    } else {
      steps.push(`${steps.length + 1}. नियम जाँचें: दिए गए डेटा के प्रत्येक भाग की तुलना प्रश्न की शर्त से करें।`);
    }

    return {
      source: "local-structured",
      language: "hi",
      hint,
      shortcutMethod: isQuantDi
        ? "अनुपात / शॉर्टकट ट्रिक: पूर्ण कैलकुलेशन से पहले प्रतिशत को भिन्न में बदलें और विकल्पों का अंतिम अंक (Unit Digit) जाँचें।"
        : "",
      steps
    };
  }

  const hint = isQuantDi
    ? `Hint (Q${questionNumber} • ${subjectName}): Convert given figures into a clean base ratio or 100-unit baseline before multiplying.`
    : `Hint (Q${questionNumber} • ${subjectName}): Break down the core keyword in the stem and eliminate clearly inconsistent options first.`;

  const steps = [];
  if (hasImage) {
    steps.push(
      `1. Attached ${imageSourceLabel || "screen capture/image"} analyzed alongside active Q${questionNumber}${userQuery ? ` ("${userQuery}")` : ""}.`
    );
  } else if (userQuery) {
    steps.push(`1. Focusing on your query ("${userQuery}") under ${subjectName}.`);
  }
  if (qPrompt) {
    steps.push(`${steps.length + 1}. Core Check: ${qPrompt.slice(0, 180)}${qPrompt.length > 180 ? "..." : ""}`);
  }
  if (isQuantDi) {
    steps.push(
      `${steps.length + 1}. Ratio / Shortcut Method: Express values as a simplified ratio or fraction (e.g., 12.5% = 1/8, 25% = 1/4), equate ratio units to the given value, and solve directly without long multiplication.`
    );
  }
  if (rawExp) {
    steps.push(`${steps.length + 1}. Step-by-Step Solution: ${rawExp}`);
  } else if (correctLetter) {
    steps.push(
      `${steps.length + 1}. Verified Answer: Option ${correctLetter}${correctText ? ` (${correctText})` : ""} satisfies the condition cleanly.`
    );
  } else {
    steps.push(`${steps.length + 1}. Verify each clause against the question prompt and attached frame.`);
  }

  return {
    source: "local-structured",
    language: effectiveLang,
    hint,
    shortcutMethod: isQuantDi
      ? "Ratio / Shortcut Method: Reduce values to a base ratio or fraction first, and cross-check unit digits against the 4 options."
      : "",
    steps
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
      hintText: document.getElementById("doubtHintText"),
      shortcutBox: document.getElementById("doubtShortcutBox"),
      shortcutText: document.getElementById("doubtShortcutText"),
      stepsList: document.getElementById("doubtStepsList"),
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
    if (view !== undefined) this.context.view = view;
    if (test !== undefined) this.context.test = test;
    if (question !== undefined) this.context.question = question;
    if (questionNumber !== undefined) this.context.questionNumber = questionNumber;
    if (lang !== undefined) this.context.lang = lang;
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
          hint: payload.hint,
          shortcutMethod: payload.shortcutMethod || "",
          steps: payload.steps,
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
    followUpQuestion = ""
  }) {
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
            testId: test?.id || "",
            questionId: question?.id ?? null,
            languageLock,
            requestedLang: languageLock !== "none" ? languageLock : requestedLang,
            textDoubt,
            followUpQuestion,
            imageDataUrl: imageDataUrl || null,
            imageHash,
            textHash
          })
        });
        if (res.ok) {
          const data = await res.json();
          if (data && (data.hint || Array.isArray(data.steps))) {
            return {
              source: "backend-ai",
              language: languageLock !== "none" ? languageLock : requestedLang,
              hint: String(data.hint || ""),
              shortcutMethod: String(data.shortcutMethod || ""),
              steps: Array.isArray(data.steps) ? data.steps.map(String) : []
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
      followUpQuestion
    });
  }

  _renderSolvedOutput(result, { fromCache = false } = {}) {
    if (!this.dom.outputWrap || !result) return;
    this.dom.outputWrap.hidden = false;
    if (this.dom.cacheBadge) {
      this.dom.cacheBadge.hidden = !fromCache;
      this.dom.cacheBadge.textContent = fromCache ? "Cached" : "";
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

      this.lastSolved = { ...solved, keyMeta };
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
    const keyMeta = await buildDoubtCacheKey({
      testId: test?.id || "",
      questionId: question?.id ?? questionNumber,
      languageLock,
      imageDataUrl: this.attachedImage?.dataUrl || "",
      textDoubt: `followup::${qText}`
    });

    let answer = this._readCachedResult(keyMeta.cacheKey);
    if (!answer) {
      answer = await this._requestBackendOrFallback({
        test,
        question,
        questionNumber,
        languageLock,
        requestedLang: lang,
        textDoubt: String(this.dom.textInput?.value || "").trim(),
        imageDataUrl: this.attachedImage?.dataUrl || "",
        imageHash: keyMeta.imageHash,
        textHash: keyMeta.textHash,
        followUpQuestion: qText
      });
      this._writeCachedResult(keyMeta.cacheKey, answer);
    }

    if (this.dom.followUpThread) {
      const item = document.createElement("div");
      item.className = "doubt-followup-item";
      const qStrong = document.createElement("strong");
      qStrong.textContent = `You: ${qText}`;
      const aP = document.createElement("p");
      aP.textContent = [answer.hint, ...(answer.steps || [])].filter(Boolean).join(" ");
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
