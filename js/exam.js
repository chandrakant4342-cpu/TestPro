/**
 * TestPro Exam Simulation & Analytics Engine (js/exam.js)
 * ---------------------------------------------------------------------------
 * Handles Module B (Instructions), Module C (Exam Simulation), and
 * Module D (Post-Test Analytics & Solution Review).
 */

import { CONFIG } from "./config.js";
import { authService, normalizeTestKey, sanitizePublicName } from "./auth.js";
import { isAppOnline, requireOnlineForTest } from "./online-only.js";
import { downloadPerformanceReportPdf } from "./pdf-report.js";
import {
  buildOfficialScorecardModel,
  buildQrMatrixForUrl,
  buildScorecardPdfFilename,
  detectExamMode,
  distributeMixedQuestions,
  getSubjectVisualMeta,
  hasNoNegativeMarking,
  isUpPoliceTest
} from "./scorecard.js";

export { hasNoNegativeMarking, isUpPoliceTest };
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
const REVIEW_CTX_STORAGE_KEY = "testpro_review_ctx_v1";
const PALETTE_HIDDEN_KEY = "testpro_cbt_palette_hidden_v1";

export function calculateAttemptMetrics(attempt, test) {
  const safeQuestions = Array.isArray(test?.questions) ? test.questions : [];
  const rules = test ? getTestRules(test) : CONFIG.markingDefaults;
  const positiveMarks = Number(rules.positiveMarks ?? CONFIG.markingDefaults.positiveMarks ?? 2);
  const negativeMarks =
    rules.negative_marking_enabled === false
      ? 0
      : Number(rules.negativeMarks ?? CONFIG.markingDefaults.negativeMarks ?? 0.5);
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

export function calculateSectionBreakdown(attempt, test) {
  const safeQuestions = Array.isArray(test?.questions) ? test.questions : [];
  if (!safeQuestions.length) return [];

  const formatFallbackLabel = (raw) => {
    const clean = String(raw || "").trim();
    if (!clean) return "General";
    const map = {
      "sectional-test": "Sectional Test",
      "full-mock": "Full Mock",
      "ssc-cgl": "SSC CGL",
      "ssc-chsl": "SSC CHSL",
      "ssc-mts": "SSC MTS",
      "ssc-cpo": "SSC CPO",
      "ssc-gd": "SSC GD",
      "ssc-steno": "SSC Steno",
      "ssc-je": "SSC JE",
      "rrb-ntpc": "RRB NTPC",
      "rrb-alp": "RRB ALP",
      "rpf-constable": "RPF CONSTABLE",
      "group-d": "Group D",
      "current-affairs": "Current Affairs",
      "static": "Static GK",
      "polity": "Polity",
      "history": "History",
      "economics": "Economics",
      "geography": "Geography",
      "science": "Science"
    };
    return map[clean.toLowerCase()] || clean;
  };

  const fallbackSection = formatFallbackLabel(test.subject || test.subSection || test.folder || test.title);
  const respList = Array.isArray(attempt?.responses) ? attempt.responses : [];
  const respByQId = new Map(respList.map((r) => [String(r.questionId), r]));

  const buckets = new Map();
  safeQuestions.forEach((q, idx) => {
    const label = String(q.section || q.subject || q.topic || "").trim() || fallbackSection;
    if (!buckets.has(label)) {
      buckets.set(label, { label, total: 0, correct: 0, incorrect: 0, attempted: 0, timeSpentSeconds: 0 });
    }
    const b = buckets.get(label);
    b.total += 1;
    const resp = respByQId.get(String(q.id)) || respList[idx];
    if (resp) {
      b.timeSpentSeconds += Math.max(0, Number(resp.timeSpentSeconds || 0));
      const sel = resp.selectedIndex;
      if (sel !== null && sel !== undefined) {
        b.attempted += 1;
        if (Number(sel) === Number(q.correctIndex)) {
          b.correct += 1;
        } else {
          b.incorrect += 1;
        }
      }
    }
  });

  if (buckets.size === 1 && !respList.length && attempt) {
    const single = Array.from(buckets.values())[0];
    single.correct = Math.max(0, Number(attempt.correct) || 0);
    single.incorrect = Math.max(0, Number(attempt.incorrect) || 0);
    single.attempted = single.correct + single.incorrect;
    single.timeSpentSeconds = Math.max(0, Number(attempt.timeTakenSeconds) || 0);
  }

  const palette = ["blue", "amber", "teal", "indigo", "violet", "emerald"];
  return Array.from(buckets.values()).map((b, idx) => {
    const accuracy = b.attempted > 0 ? Number(((b.correct / b.attempted) * 100).toFixed(1)) : 0;
    const scoreRatio = b.total > 0 ? Math.max(0, Math.min(100, Math.round((b.correct / b.total) * 100))) : 0;
    return {
      ...b,
      accuracy,
      scoreRatio,
      tone: palette[idx % palette.length]
    };
  });
}

export function computeLeaderboard(attempt, test, remoteSummary = null, { includeCurrentUser = true } = {}) {
  const authState = authService.getAuthState();
  const currentUid = authState.user?.uid || "current-user";
  const profileName = authService._profileFullName ? sanitizePublicName(authService._profileFullName) : "";
  const userName = profileName || sanitizePublicName(authState.user?.displayName || "Candidate");
  const testId = test?.id || attempt?.testId || "";
  // Leaderboard is strictly determined by each user's FIRST attempt of the test
  const officialAttempt = testId ? (authService.getFirstAttempt?.(testId) || attempt) : attempt;
  const metrics = officialAttempt ? calculateAttemptMetrics(officialAttempt, test) : null;

  if (remoteSummary && Array.isArray(remoteSummary.topEntries)) {
    const topEntries = remoteSummary.topEntries.slice(0, 50).map((entry, idx) => ({
      uid: entry.uid,
      name: entry.isUser ? userName : sanitizePublicName(entry.name),
      score: Number(entry.score ?? 0),
      accuracy: Number(entry.accuracy ?? 0),
      timeTakenSeconds: Number(entry.timeTakenSeconds ?? 0),
      attempts: 1,
      rank: Number(entry.rank ?? idx + 1),
      isUser: Boolean(entry.isUser || entry.uid === currentUid)
    }));

    const userInTop = topEntries.find((e) => e.isUser) || null;
    const isBelowTop50 = Boolean(remoteSummary.isBelowTop50 && remoteSummary.currentUserEntry);
    const userRow = isBelowTop50
      ? {
        ...remoteSummary.currentUserEntry,
        name: userName,
        attempts: 1,
        isUser: true
      }
      : userInTop || remoteSummary.currentUserEntry || null;

    if (!topEntries.length && includeCurrentUser && metrics) {
      const selfRow = {
        uid: currentUid,
        name: userName,
        score: metrics.score,
        accuracy: metrics.accuracy,
        timeTakenSeconds: officialAttempt?.timeTakenSeconds ?? 0,
        attempts: 1,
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
    timeTakenSeconds: officialAttempt?.timeTakenSeconds ?? 0,
    attempts: 1,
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

function getRankMedalSvg(rank) {
  if (rank > 3) return "";
  const colors = {
    1: { rim: "#F59E0B", ribbon: "#EF4444" },
    2: { rim: "#94A3B8", ribbon: "#3B82F6" },
    3: { rim: "#D97706", ribbon: "#10B981" }
  };
  const c = colors[rank] || colors[1];
  return `<svg class="lb-medal-svg" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M7 2.5L9.2 7.5H5.5L4 2.5H7ZM13 2.5L10.8 7.5H14.5L16 2.5H13Z" fill="${c.ribbon}" />
    <circle cx="10" cy="12" r="5.2" fill="${c.rim}" stroke="#FFFFFF" stroke-width="1.2" />
  </svg>`;
}

export function getAnalyticsUiCopy() {
  // All UI chrome, headings, buttons, filters, and analytics labels remain strictly in English.
  // Language toggles scope only to question stems, options, and question explanations.
  return {
    isHi: false,
    mockTest: "Mock Test",
    completed: "Completed",
    justNow: "Just now",
    timeTaken: "Time taken",
    attemptId: "Attempt ID",
    viewSolutions: "View Solutions",
    exportReport: "Download Scorecard PDF",
    reattemptTest: "Re-attempt Test",
    guestSyncTitle: "Saved locally in Guest Mode.",
    guestSyncDesc: "Sign in with Google to sync your score & bookmarks across devices.",
    guestSyncBtn: "Continue with Google",
    scoreAccuracyTitle: "Score & Accuracy",
    overallSummary: "Overall Attempt Summary",
    totalScore: "Total Score",
    ofMaxMarks: (pct) => `${pct}% of max marks`,
    accuracy: "Accuracy",
    attemptAccuracy: "Attempt Accuracy",
    correctIncorrectSub: (c, w) => `${c} Correct • ${w} Incorrect`,
    attemptCountNote: (att, total) => `${att} total attempts out of ${total} questions`,
    perfRankTitle: "Performance & Rank Summary",
    rankShort: "Rank",
    percentileSuffix: "%ile",
    correctWord: "Correct",
    incorrectWord: "Incorrect",
    unattemptedWord: "Unattempted",
    metricLabels: {
      score: "Score",
      rank: "Rank",
      percentile: "Percentile",
      accuracy: "Accuracy",
      attempts: "Total Attempts",
      correct: "Total Correct",
      incorrect: "Total Incorrect",
      unattempted: "Not Attempted"
    },
    sectionPerfTitle: "Section-wise Performance",
    subjectBreakdown: "Subject breakdown",
    noSectionData: "No section breakdown available.",
    leaderboardTitle: "Mock Test Leaderboard",
    participantCount: (n) => (n === 1 ? "1 Participant" : `${n} Participants`),
    showingTop50: " • Showing Top 50",
    yourRankCohort: (rank, pct) => `Your Rank: #${rank} (${pct}%ile)`,
    lbHeaders: {
      rank: "Rank",
      candidate: "Candidate",
      attempts: "Attempts",
      accuracy: "Accuracy",
      timeTaken: "Time Taken",
      score: "Score"
    },
    lbYourRank: "Your Rank",
    lbOfCount: (rank, total, pct) => `#${rank} of ${total}${pct ? ` • ${pct}` : ""}`,
    lbTop50Divider: "Top 50 Leaderboard",
    lbNoSearchMatch: "No leaderboard entries match your search.",
    lbNoRecords: "No real attempt records found yet.",
    youSuffix: " (You)",
    youPill: "YOU",
    attemptsUnit: (n) => (n === 1 ? "attempt" : "attempts"),
    solutionsTitle: "Detailed Solutions",
    filters: {
      all: "All",
      correct: "Correct",
      incorrect: "Incorrect",
      unattempted: "Unattempted",
      bookmarked: "Bookmarked"
    },
    noMatchingQuestions: "No questions match this filter.",
    solBadges: {
      correct: "Correct",
      incorrect: "Incorrect",
      unattempted: "Unattempted"
    },
    solTimePrefix: "Time:",
    bookmark: "Bookmark",
    bookmarked: "Bookmarked",
    explanation: "Explanation",
    translating: "Translating...",
    showingFallback: (actLabel, reqLabel) => `Showing ${actLabel} (${reqLabel} unavailable)`
  };
}

function localizeAnalyticsSubjectLabel(rawLabel) {
  const clean = String(rawLabel || "").trim();
  const baseMap = {
    "sectional-test": "Sectional Test",
    "full-mock": "Full Mock",
    "ssc-cgl": "SSC CGL",
    "ssc-chsl": "SSC CHSL",
    "ssc-mts": "SSC MTS",
    "ssc-cpo": "SSC CPO",
    "ssc-gd": "SSC GD",
    "ssc-steno": "SSC Steno",
    "ssc-je": "SSC JE",
    "rrb-ntpc": "RRB NTPC",
    "rrb-alp": "RRB ALP",
    "rpf-constable": "RPF CONSTABLE",
    "group-d": "Group D",
    "current-affairs": "Current Affairs",
    static: "Static GK",
    polity: "Polity",
    history: "History",
    economics: "Economics",
    geography: "Geography",
    science: "Science"
  };
  return baseMap[clean.toLowerCase()] || clean || "General";
}

function createLeaderboardRowEl(entry, maxScore, lang = "en") {
  const copy = getAnalyticsUiCopy(lang);
  const row = document.createElement("div");
  row.className = `lb-row${entry.isUser ? " is-user" : ""}`;
  const rankNum = Number(entry.rank || 0);
  const rankClass = rankNum > 0 && rankNum <= 3 ? ` rank-${rankNum}` : "";
  const medalHtml = getRankMedalSvg(rankNum);
  const cleanName = sanitizePublicName(entry.name);
  const initials = cleanName
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0] || "")
    .join("")
    .toUpperCase() || "C";
  const avatarTone = (cleanName.charCodeAt(0) || 65) % 5;
  const youSuffix = entry.isUser ? copy.youSuffix : "";
  const youTag = entry.isUser ? `<span class="lb-you-pill">${copy.youPill}</span>` : "";
  const attCount = Number(entry.attempts ?? 1);
  const attLabel = `${attCount} ${copy.attemptsUnit(attCount)}`;
  const accVal = Math.max(0, Math.min(100, Number(entry.accuracy ?? 0)));
  const accTone = accVal >= 70 ? "good" : accVal >= 45 ? "mid" : "low";

  row.innerHTML = `
    <div class="lb-rank-cell">
      ${medalHtml}
      <span class="lb-rank-badge${rankClass}">#${rankNum}</span>
    </div>
    <div class="lb-user-cell">
      <span class="lb-avatar tone-${avatarTone}" aria-hidden="true">${initials}</span>
      <span class="lb-user-name"></span>
      ${youTag}
    </div>
    <span class="lb-attempts-cell mono-num">${attLabel}</span>
    <div class="lb-acc-cell">
      <span class="mono-num">${formatMarks(accVal)}%</span>
      <span class="lb-acc-track" aria-hidden="true"><span class="lb-acc-fill tone-${accTone}" style="width:${accVal}%"></span></span>
    </div>
    <span class="lb-time-cell mono-num">${formatTimeMMSS(entry.timeTakenSeconds)}</span>
    <strong class="lb-score">${formatMarks(entry.score)} / ${formatMarks(maxScore)}</strong>
  `;
  row.querySelector(".lb-user-name").textContent = `${cleanName}${youSuffix}`;
  return row;
}

export function renderLeaderboardRows(container, lb, maxScore, searchQuery = "", lang = "en") {
  const copy = getAnalyticsUiCopy(lang);
  container.innerHTML = "";
  const queryNorm = String(searchQuery || "").trim().toLowerCase();

  const appendTableHeader = (targetEl) => {
    const head = document.createElement("div");
    head.className = "lb-table-head";
    head.setAttribute("aria-hidden", "true");
    head.innerHTML = `
      <span>${copy.lbHeaders.rank}</span>
      <span>${copy.lbHeaders.candidate}</span>
      <span>${copy.lbHeaders.attempts}</span>
      <span>${copy.lbHeaders.accuracy}</span>
      <span>${copy.lbHeaders.timeTaken}</span>
      <span class="lb-th-score">${copy.lbHeaders.score}</span>
    `;
    targetEl.appendChild(head);
  };

  if (lb?.isBelowTop50 && lb?.userRow) {
    const yourCard = document.createElement("div");
    yourCard.className = "lb-your-rank-box";
    const pctText = lb.percentile !== null && lb.percentile !== undefined ? `${lb.percentile}${copy.percentileSuffix}` : "";
    yourCard.innerHTML = `
      <div class="lb-your-rank-head">
        <span class="lb-your-rank-label">${copy.lbYourRank}</span>
        <span class="lb-your-rank-meta mono-num">${copy.lbOfCount(lb.rank, lb.totalParticipants, pctText)}</span>
      </div>
    `;
    yourCard.appendChild(createLeaderboardRowEl(lb.userRow, maxScore, lang));
    container.appendChild(yourCard);

    if (lb.displayRows?.length) {
      const topLabel = document.createElement("div");
      topLabel.className = "lb-top-divider";
      topLabel.textContent = copy.lbTop50Divider;
      container.appendChild(topLabel);
    }
  }

  const rowsToRender = (lb?.displayRows || []).slice(0, 50).filter((entry) => {
    if (!queryNorm) return true;
    const nameStr = sanitizePublicName(entry.name).toLowerCase();
    return nameStr.includes(queryNorm) || `#${entry.rank}`.includes(queryNorm);
  });

  if (!rowsToRender.length) {
    if (!lb?.isBelowTop50) {
      container.innerHTML = `<p class="muted-text" style="padding:12px 4px;">${queryNorm ? copy.lbNoSearchMatch : copy.lbNoRecords}</p>`;
    }
    return;
  }

  appendTableHeader(container);
  rowsToRender.forEach((entry) => {
    container.appendChild(createLeaderboardRowEl(entry, maxScore, lang));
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
  const section = getSectionMeta(test?.section || test?.category);
  const secMarking = section?.marking || {};
  const noNeg = hasNoNegativeMarking(test);
  const positiveMarks =
    test?.positiveMarks ?? test?.positive_marking ?? secMarking.positiveMarks ?? CONFIG.markingDefaults.positiveMarks;
  const rawNeg =
    test?.negativeMarks ??
    test?.negative_marking ??
    secMarking.negativeMarks ??
    CONFIG.markingDefaults.negativeMarks;
  const negativeMarks = noNeg ? 0 : Math.abs(Number(rawNeg));
  return {
    durationMinutes:
      test?.durationMinutes ?? test?.duration_minutes ?? secMarking.durationMinutes ?? CONFIG.markingDefaults.durationMinutes,
    positiveMarks,
    negativeMarks,
    negative_marking: noNeg ? 0 : negativeMarks,
    negative_marking_enabled: !noNeg
  };
}

export const SCHEDULE_LOCK_ICON_SVG = `<svg viewBox="0 0 20 20" fill="none" class="lock-inline-icon" aria-hidden="true"><rect x="4" y="9" width="12" height="8" rx="2" stroke="currentColor" stroke-width="1.7"/><path d="M6.5 9V6.5a3.5 3.5 0 1 1 7 0V9" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="10" cy="13" r="1.1" fill="currentColor"/></svg>`;

export function getTestScheduleLockState(testOrId, nowMs = Date.now()) {
  const rawId =
    typeof testOrId === "string"
      ? testOrId
      : String(testOrId?.id || testOrId?.test_id || "").trim();
  const cfgEntry = rawId && CONFIG.scheduledTests ? CONFIG.scheduledTests[rawId] : null;
  const explicitLocked =
    typeof testOrId === "object" && testOrId
      ? testOrId.is_locked === true || testOrId.isLocked === true
      : false;
  const objLiveAt =
    typeof testOrId === "object" && testOrId
      ? testOrId.liveAt || testOrId.live_at || testOrId.scheduledLiveAt || testOrId.unlockAt
      : null;
  const liveAt = String(cfgEntry?.liveAt || objLiveAt || "").trim();
  if (!liveAt) {
    if (explicitLocked) {
      const msg = String(
        (typeof testOrId === "object" ? testOrId?.lockMessage || testOrId?.scheduleMessage : "") ||
          "Test is currently locked"
      ).trim();
      return { isScheduled: false, isLocked: true, liveAt: null, unlockMs: 0, remainingMs: 0, message: msg };
    }
    return { isScheduled: false, isLocked: false, liveAt: null, unlockMs: 0, remainingMs: 0, message: "" };
  }
  const unlockMs = Date.parse(liveAt);
  if (!Number.isFinite(unlockMs)) {
    return {
      isScheduled: false,
      isLocked: explicitLocked,
      liveAt,
      unlockMs: 0,
      remainingMs: 0,
      message: explicitLocked ? "Test is currently locked" : ""
    };
  }
  const refNow = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const remainingMs = Math.max(0, unlockMs - refNow);
  const message = String(
    cfgEntry?.message ||
      (typeof testOrId === "object" ? testOrId?.lockMessage || testOrId?.scheduleMessage : "") ||
      "Will live on 21 December 8:00 AM"
  ).trim();
  return {
    isScheduled: true,
    isLocked: explicitLocked || refNow < unlockMs,
    liveAt,
    unlockMs,
    remainingMs,
    message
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
  const isRailwayId = /\b(railway|rrb|rrc|ntpc|station[-_ ]?master)\b/i.test(String(testId || ""));
  const isStrictEnglishSection = Boolean(
    !isRailwayId &&
      (question?.englishOnly ||
        (String(testId || "") === "ssc-cgl-tier-1-full-mock-2" &&
          /english comprehension/i.test(String(question?.section || question?.subject || ""))))
  );
  if (isStrictEnglishSection) {
    const enOnly = readRawTranslationForLang(question, "en");
    return {
      prompt: enOnly?.prompt || String(question?.question_en || question?.question || ""),
      options: enOnly?.options?.length ? enOnly.options : Array.isArray(question?.options_en) ? question.options_en : [],
      explanation: enOnly?.explanation || String(question?.explanation_en || question?.explanation || ""),
      requestedLang: normalizeLanguageCode(requestedLang || "en"),
      actualLang: "en",
      usedFallback: false,
      needsTranslation: false,
      englishOnly: true
    };
  }
  const isStrictHindiSection = Boolean(
    !isRailwayId &&
      (question?.hindiOnly || String(question?.language_lock || "").trim().toLowerCase() === "hi")
  );
  if (isStrictHindiSection) {
    const hiOnly = readRawTranslationForLang(question, "hi");
    return {
      prompt: hiOnly?.prompt || String(question?.question_hi || question?.question_en || question?.question || ""),
      options: hiOnly?.options?.length
        ? hiOnly.options
        : Array.isArray(question?.options_hi)
          ? question.options_hi
          : Array.isArray(question?.options_en)
            ? question.options_en
            : [],
      explanation: hiOnly?.explanation || String(question?.explanation_hi || question?.explanation_en || question?.explanation || ""),
      requestedLang: normalizeLanguageCode(requestedLang || "en"),
      actualLang: "hi",
      usedFallback: false,
      needsTranslation: false,
      hindiOnly: true,
      language_lock: "hi"
    };
  }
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

const DI_DEFAULT_COLORS = ["#2563eb", "#0ea5e9", "#10b981", "#f59e0b", "#8b5cf6", "#ef4444", "#14b8a6"];

function formatVisualAmount(val, unit = "") {
  if (val === undefined || val === null || val === "") return "";
  if (typeof val === "string" && Number.isNaN(Number(val.replace(/,/g, "")))) return val;
  const num = Number(typeof val === "string" ? val.replace(/,/g, "") : val);
  if (!Number.isFinite(num)) return String(val);
  const formatted = num.toLocaleString("en-IN");
  const cleanUnit = String(unit || "").trim();
  if (!cleanUnit) return formatted;
  if (cleanUnit === "₹" || cleanUnit === "$" || cleanUnit === "€" || cleanUnit === "£") {
    return `${cleanUnit}${formatted}`;
  }
  if (cleanUnit === "%") {
    return `${formatted}%`;
  }
  return `${formatted} ${cleanUnit}`;
}

function buildDiTableCard(diTable, useHi) {
  const card = document.createElement("div");
  card.className = "di-card di-table-card";

  const titleText = useHi ? (diTable.title_hi || diTable.title || "") : (diTable.title || diTable.title_hi || "");
  if (titleText) {
    const head = document.createElement("div");
    head.className = "di-card-head";
    const titleEl = document.createElement("div");
    titleEl.className = "di-card-title";
    titleEl.textContent = String(titleText);
    head.appendChild(titleEl);
    card.appendChild(head);
  }

  const headers = useHi && Array.isArray(diTable.headers_hi) && diTable.headers_hi.length
    ? diTable.headers_hi
    : (Array.isArray(diTable.headers) ? diTable.headers : []);
  const rows = useHi && Array.isArray(diTable.rows_hi) && diTable.rows_hi.length
    ? diTable.rows_hi
    : (Array.isArray(diTable.rows) ? diTable.rows : []);

  const scrollWrap = document.createElement("div");
  scrollWrap.className = "di-table-scroll";

  const table = document.createElement("table");
  table.className = "di-table";

  if (headers.length) {
    const thead = document.createElement("thead");
    const tr = document.createElement("tr");
    headers.forEach((h) => {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = String(h ?? "");
      tr.appendChild(th);
    });
    thead.appendChild(tr);
    table.appendChild(thead);
  }

  if (rows.length) {
    const tbody = document.createElement("tbody");
    rows.forEach((row) => {
      if (!Array.isArray(row)) return;
      const tr = document.createElement("tr");
      row.forEach((cell) => {
        const td = document.createElement("td");
        td.textContent = String(cell ?? "");
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
  }

  scrollWrap.appendChild(table);
  card.appendChild(scrollWrap);
  return card;
}

function buildPieChartCard(pieChart, useHi) {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const segments = Array.isArray(pieChart.segments) ? pieChart.segments : [];
  // Visual arc sizing uses explicit percentages if present, otherwise explicit numeric values (only for arc angle drawing; never displayed as computed numbers)
  const arcWeights = segments.map((s) => {
    if (s?.percentage !== null && s?.percentage !== undefined && s?.percentage !== "") {
      return Math.max(0, Number(s.percentage) || 0);
    }
    if (s?.value !== null && s?.value !== undefined && s?.value !== "") {
      return Math.max(0, Number(String(s.value).replace(/,/g, "")) || 0);
    }
    return 0;
  });
  const totalWeight = arcWeights.reduce((sum, w) => sum + w, 0) || 1;

  const card = document.createElement("div");
  card.className = "di-card di-pie-card";

  const head = document.createElement("div");
  head.className = "di-card-head";
  const titleEl = document.createElement("div");
  titleEl.className = "di-card-title";
  titleEl.textContent = String(
    useHi ? (pieChart.title_hi || pieChart.title || "Pie Chart") : (pieChart.title || pieChart.title_hi || "Pie Chart")
  );
  head.appendChild(titleEl);

  const unitText = useHi ? (pieChart.unit_hi || pieChart.unit_en || "") : (pieChart.unit_en || pieChart.unit_hi || "");
  const totalText = pieChart.totalAmount
    ? String(pieChart.totalAmount)
    : pieChart.total !== null && pieChart.total !== undefined && pieChart.total !== ""
      ? formatVisualAmount(pieChart.total, unitText)
      : "";
  if (totalText) {
    const badge = document.createElement("span");
    badge.className = "di-total-badge";
    const fallbackTotalLabel = useHi ? "कुल" : "Total";
    const totalLabel = useHi
      ? (pieChart.totalLabel_hi || pieChart.totalLabel || fallbackTotalLabel)
      : (pieChart.totalLabel || fallbackTotalLabel);
    badge.textContent = totalLabel ? `${totalLabel}: ${totalText}` : totalText;
    head.appendChild(badge);
  }
  card.appendChild(head);

  const body = document.createElement("div");
  body.className = "di-pie-body";

  const svgWrap = document.createElement("div");
  svgWrap.className = "di-pie-svg-wrap";

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 220 220");
  svg.setAttribute("width", "196");
  svg.setAttribute("height", "196");
  svg.setAttribute("class", "di-pie-svg");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", titleEl.textContent);

  const cx = 110;
  const cy = 110;
  const radius = 94;
  let currentAngle = -Math.PI / 2;

  const readout = document.createElement("div");
  readout.className = "di-pie-active-readout";
  readout.textContent = useHi ? "विवरण देखने के लिए किसी स्लाइस पर टैप/होवर करें" : "Hover or tap a slice to inspect";

  const sliceEls = [];
  const legendEls = [];

  const formatSegAmt = (seg) => {
    if (!seg) return "";
    if (seg.amount !== undefined && seg.amount !== null && seg.amount !== "") return String(seg.amount);
    if (seg.value !== undefined && seg.value !== null && seg.value !== "") return formatVisualAmount(seg.value, unitText);
    return "";
  };

  const hasPct = (seg) => seg?.percentage !== null && seg?.percentage !== undefined && seg?.percentage !== "";

  const setActiveSlice = (activeIdx) => {
    sliceEls.forEach((el, idx) => el.classList.toggle("is-active", idx === activeIdx));
    legendEls.forEach((el, idx) => el.classList.toggle("is-active", idx === activeIdx));
    const seg = segments[activeIdx];
    if (seg) {
      const label = useHi ? (seg.label_hi || seg.label || "") : (seg.label || seg.label_hi || "");
      const pctPart = hasPct(seg) ? `${seg.percentage}%` : "";
      const amtStr = formatSegAmt(seg);
      const metricPart = [pctPart, amtStr].filter(Boolean).join(" • ");
      readout.textContent = metricPart ? `${label}: ${metricPart}` : label;
    }
  };

  segments.forEach((seg, idx) => {
    const weight = arcWeights[idx];
    const sliceAngle = (weight / totalWeight) * Math.PI * 2;
    const endAngle = currentAngle + sliceAngle;
    const midAngle = currentAngle + sliceAngle / 2;
    const color = String(seg?.color || DI_DEFAULT_COLORS[idx % DI_DEFAULT_COLORS.length]);

    const x1 = cx + radius * Math.cos(currentAngle);
    const y1 = cy + radius * Math.sin(currentAngle);
    const x2 = cx + radius * Math.cos(endAngle);
    const y2 = cy + radius * Math.sin(endAngle);
    const largeArc = sliceAngle > Math.PI ? 1 : 0;

    const path = document.createElementNS(SVG_NS, "path");
    const d =
      weight >= totalWeight
        ? `M ${cx} ${cy - radius} A ${radius} ${radius} 0 1 1 ${cx - 0.01} ${cy - radius} Z`
        : `M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;
    path.setAttribute("d", d);
    path.setAttribute("fill", color);
    path.setAttribute("class", "di-pie-slice");
    path.setAttribute("tabindex", "0");

    const segLabel = useHi ? (seg?.label_hi || seg?.label || "") : (seg?.label || seg?.label_hi || "");
    const segPctPart = hasPct(seg) ? `${seg.percentage}%` : "";
    const segAmt = formatSegAmt(seg);
    const ariaMetric = [segPctPart, segAmt].filter(Boolean).join(", ");
    path.setAttribute("aria-label", ariaMetric ? `${segLabel}: ${ariaMetric}` : segLabel);

    const activate = () => setActiveSlice(idx);
    path.addEventListener("pointerenter", activate);
    path.addEventListener("focus", activate);
    path.addEventListener("click", activate);

    svg.appendChild(path);
    sliceEls.push(path);

    // Only draw slice percentage label when percentage is explicitly provided in JSON
    if (hasPct(seg) && (weight / totalWeight) * 100 >= 7) {
      const labelR = radius * 0.63;
      const lx = cx + labelR * Math.cos(midAngle);
      const ly = cy + labelR * Math.sin(midAngle);
      const txt = document.createElementNS(SVG_NS, "text");
      txt.setAttribute("x", lx.toFixed(1));
      txt.setAttribute("y", ly.toFixed(1));
      txt.setAttribute("text-anchor", "middle");
      txt.setAttribute("dominant-baseline", "central");
      txt.setAttribute("class", "di-pie-slice-label");
      txt.textContent = `${seg.percentage}%`;
      svg.appendChild(txt);
    }

    currentAngle = endAngle;
  });

  svgWrap.appendChild(svg);
  svgWrap.appendChild(readout);

  const legend = document.createElement("ul");
  legend.className = "di-pie-legend";
  segments.forEach((seg, idx) => {
    const li = document.createElement("li");
    li.className = "di-pie-legend-item";
    li.setAttribute("tabindex", "0");

    const color = String(seg?.color || DI_DEFAULT_COLORS[idx % DI_DEFAULT_COLORS.length]);
    const swatch = document.createElement("span");
    swatch.className = "di-pie-swatch";
    swatch.style.backgroundColor = color;

    const labelSpan = document.createElement("span");
    labelSpan.className = "di-pie-legend-label";
    labelSpan.textContent = String(useHi ? (seg?.label_hi || seg?.label || "") : (seg?.label || seg?.label_hi || ""));

    const metricsSpan = document.createElement("span");
    metricsSpan.className = "di-pie-legend-val";
    const pctPart = hasPct(seg) ? `${seg.percentage}%` : "";
    const amtStr = formatSegAmt(seg);
    metricsSpan.textContent = [pctPart, amtStr].filter(Boolean).join(" • ");

    li.appendChild(swatch);
    li.appendChild(labelSpan);
    li.appendChild(metricsSpan);

    const activate = () => setActiveSlice(idx);
    li.addEventListener("pointerenter", activate);
    li.addEventListener("focus", activate);
    li.addEventListener("click", activate);

    legend.appendChild(li);
    legendEls.push(li);
  });

  body.appendChild(svgWrap);
  body.appendChild(legend);
  card.appendChild(body);
  return card;
}

function normalizeTableVisual(raw) {
  if (!raw || typeof raw !== "object") return null;
  const src = raw.data && typeof raw.data === "object" ? { ...raw, ...raw.data } : raw;
  const headers = Array.isArray(src.columns_en)
    ? src.columns_en
    : Array.isArray(src.headers)
      ? src.headers
      : Array.isArray(src.columns)
        ? src.columns
        : [];
  const rows = Array.isArray(src.rows_en) ? src.rows_en : Array.isArray(src.rows) ? src.rows : [];
  const headersHi = Array.isArray(src.columns_hi)
    ? src.columns_hi
    : Array.isArray(src.headers_hi)
      ? src.headers_hi
      : [];
  const rowsHi = Array.isArray(src.rows_hi) ? src.rows_hi : [];
  if (!headers.length && !rows.length && !headersHi.length && !rowsHi.length) return null;
  return {
    title: src.title_en ?? src.title ?? "",
    title_hi: src.title_hi ?? "",
    headers,
    headers_hi: headersHi,
    rows,
    rows_hi: rowsHi
  };
}

function normalizePieVisual(raw) {
  if (!raw || typeof raw !== "object") return null;
  const src = raw.data && typeof raw.data === "object" && !Array.isArray(raw.data) ? { ...raw, ...raw.data } : raw;
  const hasExplicitTotal = src.total !== undefined && src.total !== null && src.total !== "";
  let segments = [];
  const rawList = Array.isArray(src.slices)
    ? src.slices
    : Array.isArray(src.segments)
      ? src.segments
      : Array.isArray(raw.data)
        ? raw.data
        : null;

  if (rawList) {
    segments = rawList
      .filter((item) => item && typeof item === "object")
      .map((item, idx) => {
        const rawPct = item.percentage ?? item.percent;
        const hasPct = rawPct !== undefined && rawPct !== null && rawPct !== "" && Number.isFinite(Number(rawPct));
        const rawVal = item.value;
        const hasVal = rawVal !== undefined && rawVal !== null && rawVal !== "";
        return {
          label: item.label_en ?? item.label ?? item.name ?? item.title ?? `Item ${idx + 1}`,
          label_hi: item.label_hi ?? item.name_hi ?? item.title_hi ?? "",
          value: hasVal ? rawVal : null,
          percentage: hasPct ? Number(rawPct) : null,
          amount: item.amount ?? item.valueLabel ?? "",
          color: item.color || DI_DEFAULT_COLORS[idx % DI_DEFAULT_COLORS.length]
        };
      });
  } else if (Array.isArray(src.labels)) {
    segments = src.labels.map((lbl, idx) => {
      const rawPct = Array.isArray(src.percentages) ? src.percentages[idx] : undefined;
      const hasPct = rawPct !== undefined && rawPct !== null && rawPct !== "" && Number.isFinite(Number(rawPct));
      const rawVal = Array.isArray(src.values) ? src.values[idx] : undefined;
      const hasVal = rawVal !== undefined && rawVal !== null && rawVal !== "";
      return {
        label: String(lbl ?? ""),
        label_hi: String(src.labels_hi?.[idx] ?? ""),
        value: hasVal ? rawVal : null,
        percentage: hasPct ? Number(rawPct) : null,
        amount: src.amounts?.[idx] ?? "",
        color: src.colors?.[idx] || DI_DEFAULT_COLORS[idx % DI_DEFAULT_COLORS.length]
      };
    });
  }

  if (!segments.length) return null;
  return {
    title: src.title_en ?? src.title ?? "Chart",
    title_hi: src.title_hi ?? "",
    unit_en: src.unit_en ?? src.unit ?? "",
    unit_hi: src.unit_hi ?? src.unit_en ?? src.unit ?? "",
    total: hasExplicitTotal ? src.total : null,
    totalLabel: src.totalLabel_en ?? src.totalLabel ?? "",
    totalLabel_hi: src.totalLabel_hi ?? "",
    totalAmount: src.totalAmount ?? "",
    segments
  };
}

function extractQuestionVisuals(question) {
  const tables = [];
  const pies = [];
  const seenTableSigs = new Set();
  const seenPieSigs = new Set();
  if (!question || typeof question !== "object") return { tables, pies };

  const addTable = (tbl) => {
    if (!tbl) return;
    const sig = JSON.stringify({ headers: tbl.headers, rows: tbl.rows });
    if (!seenTableSigs.has(sig)) {
      seenTableSigs.add(sig);
      tables.push(tbl);
    }
  };
  const addPie = (pie) => {
    if (!pie) return;
    const sig = JSON.stringify(pie.segments.map((s) => [s.label, s.percentage, s.value]));
    if (!seenPieSigs.has(sig)) {
      seenPieSigs.add(sig);
      pies.push(pie);
    }
  };

  const pushGenericVisual = (v) => {
    if (!v || typeof v !== "object") return;
    const t = String(v.type || v.kind || "").trim().toLowerCase();
    if (t === "table" || t === "di_table" || t === "ditable") {
      addTable(normalizeTableVisual(v));
    } else if (t === "pie_chart" || t === "piechart" || t === "pie") {
      addPie(normalizePieVisual(v));
    } else if (t === "pie_and_table" || t === "combo") {
      addPie(normalizePieVisual(v.pieChart || v));
      addTable(normalizeTableVisual(v.diTable || v));
    }
  };

  if (question.visual) pushGenericVisual(question.visual);
  if (Array.isArray(question.visuals)) {
    question.visuals.forEach(pushGenericVisual);
  }
  if (question.diTable) addTable(normalizeTableVisual(question.diTable));
  if (question.hasPieChart || question.pieChart) addPie(normalizePieVisual(question.pieChart));

  return { tables, pies };
}

/**
 * Renders structured DI visual aids (table and/or pie chart) for a question.
 * Returns true if any visual was rendered.
 */
export function renderQuestionVisuals(containerEl, question, lang = "en") {
  if (!containerEl) return false;
  containerEl.innerHTML = "";

  const { tables, pies } = extractQuestionVisuals(question);
  const totalCount = tables.length + pies.length;

  if (totalCount === 0) {
    containerEl.hidden = true;
    containerEl.classList.remove("di-visual-wrap--split");
    return false;
  }

  const useHi = normalizeLanguageCode(lang) === "hi";
  containerEl.hidden = false;
  containerEl.setAttribute("lang", useHi ? "hi" : "en");
  containerEl.classList.toggle("di-visual-wrap--split", totalCount >= 2);

  pies.forEach((pie) => containerEl.appendChild(buildPieChartCard(pie, useHi)));
  tables.forEach((tbl) => containerEl.appendChild(buildDiTableCard(tbl, useHi)));
  return true;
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
  constructor({ onNavigateView, onAttemptSaved, onNotify, onRequestGoogleLogin, onOverlayChange, onOpenInfoModal, onFeedbackSubmitted = null }) {
    this.onNavigateView = onNavigateView;
    this.onAttemptSaved = onAttemptSaved;
    this.onNotify = onNotify;
    this.onRequestGoogleLogin = onRequestGoogleLogin;
    this.onOverlayChange = onOverlayChange;
    this.onOpenInfoModal = onOpenInfoModal;
    this.onFeedbackSubmitted = onFeedbackSubmitted;

    this.pendingTest = null;
    this.selectedLang = CONFIG.features.defaultLanguage || "en";

    this.session = null;
    this.timerInterval = null;
    this._tickSaveCounter = 0;
    this.pendingAutoSubmit = false;
    this.activeAnalyticsAttempt = null;
    this.activeAnalyticsTest = null;
    this.solutionFilter = "all";
    this.analyticsLang = "en";
    this.analyticsSearchQuery = "";
    this._latestAnalyticsLb = null;
    this.sscZoom = 1;
    this._questionRenderToken = 0;
    this._questionTranslateAbort = null;
    this._solutionsRenderToken = 0;
    this._solutionsTranslateAbort = null;
    this._feedbackRating = 0;
    this._feedbackHoverRating = 0;
    this._feedbackLoadToken = 0;
    this._scorecardModeOverride = null;
    this._scorecardMixedOverride = null;
    this._activeScorecardModel = null;
    this._mixerDebounceTimer = null;
    this._copyGuardListeners = [];
    this.solutionSession = null;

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
      railTimerSectionTag: document.getElementById("railTimerSectionTag"),
      railTimerLabel: document.getElementById("railTimerLabel"),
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
      solBackToScorecardBtn: document.getElementById("solBackToScorecardBtn"),
      sscSubmitSectionBtn: document.getElementById("sscSubmitSectionBtn"),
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
      sscSectionTabsBar: document.getElementById("sscSectionTabsBar"),
      sscSectionTabsList: document.getElementById("sscSectionTabsList"),
      sscSectionProgressBadge: document.getElementById("sscSectionProgressBadge"),
      solSectionTabsBar: document.getElementById("solSectionTabsBar"),
      solSectionTabsList: document.getElementById("solSectionTabsList"),
      solSectionProgressBadge: document.getElementById("solSectionProgressBadge"),
      railSectionBar: document.getElementById("railSectionBar"),
      railActiveSectionTab: document.getElementById("railActiveSectionTab"),
      examQNumCircle: document.getElementById("examQNumCircle"),
      examQCounter: document.getElementById("examQCounter"),
      examQMarks: document.getElementById("examQMarks"),
      solSubjectTag: document.getElementById("solSubjectTag"),
      solStatusBadge: document.getElementById("solStatusBadge"),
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
      examQuestionVisuals: document.getElementById("examQuestionVisuals"),
      examQuestionStem: document.getElementById("examQuestionStem"),
      examOptionsList: document.getElementById("examOptionsList"),
      solExplanationCard: document.getElementById("solExplanationCard"),
      solOfficialAttemptBadge: document.getElementById("solOfficialAttemptBadge"),
      solExplanationText: document.getElementById("solExplanationText"),
      solFooterActions: document.getElementById("solFooterActions"),
      solReattemptBtn: document.getElementById("solReattemptBtn"),
      solPracticeHint: document.getElementById("solPracticeHint"),
      solPrevBtn: document.getElementById("solPrevBtn"),
      solNextBtn: document.getElementById("solNextBtn"),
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
      sscAnalysisWrap: document.getElementById("sscAnalysisWrap"),
      sscAnalysisBody: document.getElementById("sscAnalysisBody"),
      railPaletteSectionName: document.getElementById("railPaletteSectionName"),
      paletteGrid: document.getElementById("paletteGrid"),
      railQuestionPaperBtn: document.getElementById("railQuestionPaperBtn"),
      railInstructionsBtn: document.getElementById("railInstructionsBtn"),
      drawerSubmitSectionBtn: document.getElementById("drawerSubmitSectionBtn"),
      drawerSubmitBtn: document.getElementById("drawerSubmitBtn"),
      drawerBackToScorecardBtn: document.getElementById("drawerBackToScorecardBtn"),

      // Submit modal
      submitModal: document.getElementById("submitModal"),
      submitModalTitle: document.getElementById("submitModalTitle"),
      submitModalDesc: document.getElementById("submitModalDesc"),
      submitSummaryGrid: document.getElementById("submitSummaryGrid"),
      cancelSubmitBtn: document.getElementById("cancelSubmitBtn"),
      confirmSubmitBtn: document.getElementById("confirmSubmitBtn"),

      // Analytics
      analyticsBackBtn: document.getElementById("analyticsBackBtn"),
      anBreadTestsBtn: document.getElementById("anBreadTestsBtn"),
      anBreadcrumbTestTitle: document.getElementById("anBreadcrumbTestTitle"),
      anExamSubtitle: document.getElementById("anExamSubtitle"),
      analyticsTestTitle: document.getElementById("analyticsTestTitle"),
      analyticsTimestamp: document.getElementById("analyticsTimestamp"),
      analyticsLangControl: document.getElementById("analyticsLangControl"),
      anLangEnBtn: document.getElementById("anLangEnBtn"),
      anLangHiBtn: document.getElementById("anLangHiBtn"),
      analyticsLangSelect: document.getElementById("analyticsLangSelect"),
      anLangMoreLabel: document.getElementById("anLangMoreLabel"),
      anSolLangToggleBtn: document.getElementById("anSolLangToggleBtn"),
      anSolLangLabel: document.getElementById("anSolLangLabel"),
      anSearchInput: document.getElementById("anSearchInput"),
      anViewSolutionsBtn: document.getElementById("anViewSolutionsBtn"),
      anViewSolutionsLabel: document.getElementById("anViewSolutionsLabel"),
      anExportReportBtn: document.getElementById("anExportReportBtn"),
      anExportReportLabel: document.getElementById("anExportReportLabel"),
      reattemptBtn: document.getElementById("reattemptBtn"),
      anReattemptLabel: document.getElementById("anReattemptLabel"),
      guestSyncBanner: document.getElementById("guestSyncBanner"),
      anGuestSyncTitle: document.getElementById("anGuestSyncTitle"),
      anGuestSyncDesc: document.getElementById("anGuestSyncDesc"),
      analyticsGoogleBtn: document.getElementById("analyticsGoogleBtn"),
      anScoreCardTitle: document.getElementById("anScoreCardTitle"),
      anScoreCardSub: document.getElementById("anScoreCardSub"),
      anTotalScoreCaption: document.getElementById("anTotalScoreCaption"),
      anRingAccuracyInner: document.getElementById("anRingAccuracyInner"),
      anAttemptAccuracyCaption: document.getElementById("anAttemptAccuracyCaption"),
      anPerfRankTitle: document.getElementById("anPerfRankTitle"),
      anSectionPerfTitle: document.getElementById("anSectionPerfTitle"),
      anSectionPerfSub: document.getElementById("anSectionPerfSub"),
      anLeaderboardTitle: document.getElementById("anLeaderboardTitle"),
      anSolutionsTitle: document.getElementById("anSolutionsTitle"),
      scoreRingFill: document.getElementById("scoreRingFill"),
      ringScoreValue: document.getElementById("ringScoreValue"),
      ringScoreMax: document.getElementById("ringScoreMax"),
      ringScorePercent: document.getElementById("ringScorePercent"),
      accuracyRingFill: document.getElementById("accuracyRingFill"),
      ringAccuracyValue: document.getElementById("ringAccuracyValue"),
      ringAccuracySub: document.getElementById("ringAccuracySub"),
      anScoreAttemptNote: document.getElementById("anScoreAttemptNote"),
      stackedProgressBar: document.getElementById("stackedProgressBar"),
      anStackedLegend: document.getElementById("anStackedLegend"),
      breakdownStats: document.getElementById("breakdownStats"),
      anSectionBreakdownList: document.getElementById("anSectionBreakdownList"),
      analyticsRankPill: document.getElementById("analyticsRankPill"),
      leaderboardSubtitle: document.getElementById("leaderboardSubtitle"),
      leaderboardCohortBadge: document.getElementById("leaderboardCohortBadge"),
      analyticsLeaderboardList: document.getElementById("analyticsLeaderboardList"),
      analyticsSolutionsSection: document.getElementById("analyticsSolutionsSection"),
      solutionFilters: document.getElementById("solutionFilters"),
      solutionsList: document.getElementById("solutionsList"),
      testFeedbackCard: document.getElementById("testFeedbackCard"),
      anFeedbackFormBody: document.getElementById("anFeedbackFormBody"),
      anFeedbackThankYou: document.getElementById("anFeedbackThankYou"),
      anFeedbackHeading: document.getElementById("anFeedbackHeading"),
      anFeedbackStars: document.getElementById("anFeedbackStars"),
      anFeedbackRatingLabel: document.getElementById("anFeedbackRatingLabel"),
      anFeedbackInput: document.getElementById("anFeedbackInput"),
      anFeedbackNote: document.getElementById("anFeedbackNote"),
      anFeedbackSubmitBtn: document.getElementById("anFeedbackSubmitBtn"),

      // Official Scorecard & Mixed-Question Distributor
      officialScorecardSection: document.getElementById("officialScorecardSection"),
      officialScorecardPreviewWrap: document.getElementById("officialScorecardPreviewWrap"),
      scPostDownloadBar: document.getElementById("scPostDownloadBar"),
      scPostDownloadNote: document.getElementById("scPostDownloadNote"),
      scTogglePreviewBtn: document.getElementById("scTogglePreviewBtn"),
      scExamHeaderTitle: document.getElementById("scExamHeaderTitle"),
      scSubtitle: document.getElementById("scSubtitle"),
      scExamDateMeta: document.getElementById("scExamDateMeta"),
      scCandAvatar: document.getElementById("scCandAvatar"),
      scCandName: document.getElementById("scCandName"),
      scCandRoll: document.getElementById("scCandRoll"),
      scAirBadge: document.getElementById("scAirBadge"),
      scAirTotal: document.getElementById("scAirTotal"),
      scPercentileBadge: document.getElementById("scPercentileBadge"),
      scTotalScore: document.getElementById("scTotalScore"),
      scMarksMax: document.getElementById("scMarksMax"),
      scCutoffNote: document.getElementById("scCutoffNote"),
      scHeroQualBadge: document.getElementById("scHeroQualBadge"),
      scAccuracy: document.getElementById("scAccuracy"),
      scAccRingCircle: document.getElementById("scAccRingCircle"),
      scAccSub: document.getElementById("scAccSub"),
      scTimeSpent: document.getElementById("scTimeSpent"),
      scTimeSub: document.getElementById("scTimeSub"),
      scAttempted: document.getElementById("scAttempted"),
      scAttemptProgress: document.getElementById("scAttemptProgress"),
      scAttemptCountsSub: document.getElementById("scAttemptCountsSub"),
      scStatusCard: document.getElementById("scStatusCard"),
      scStatus: document.getElementById("scStatus"),
      scStarsRow: document.getElementById("scStarsRow"),
      scScorePctNote: document.getElementById("scScorePctNote"),
      scStructureTag: document.getElementById("scStructureTag"),
      scSubjectTableBody: document.getElementById("scSubjectTableBody"),
      scBenchmarkBars: document.getElementById("scBenchmarkBars"),
      scInsightText: document.getElementById("scInsightText"),
      scQrWrap: document.getElementById("scQrWrap"),
      scPosMarksInput: document.getElementById("scPosMarksInput"),
      scNegMarksInput: document.getElementById("scNegMarksInput"),
      scCutoffInput: document.getElementById("scCutoffInput"),
      scMixedInput: document.getElementById("scMixedInput"),
      scDistributeBtn: document.getElementById("scDistributeBtn"),
      scLoadTestQsBtn: document.getElementById("scLoadTestQsBtn"),
      scResetMixerBtn: document.getElementById("scResetMixerBtn")
    };
  }

  _bindEvents() {
    populateLanguageSelect(this.dom.instrLangSelect, { selectedCode: this.selectedLang, compact: false });
    populateLanguageSelect(this.dom.examLangSelect, { selectedCode: this.selectedLang, compact: true });
    populateLanguageSelect(this.dom.railLangSelect, { selectedCode: this.selectedLang, compact: false });
    populateLanguageSelect(this.dom.analyticsLangSelect, { selectedCode: this.analyticsLang || "en", compact: false });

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
      if (!CONFIG.features.enableBilingual) return;
      const normalizedLang = normalizeLanguageCode(nextVal);
      if (this.solutionSession) {
        this.solutionSession.lang = normalizedLang;
        this.analyticsLang = normalizedLang;
        this._renderSolutionQuestion(false);
        this._persistReviewContext("solutions");
        return;
      }
      if (!this.session || this.session.isPaused) return;
      this.session.lang = normalizedLang;
      this._renderExamQuestion(false);
      this._persistDraft();
    };

    this.dom.examLangSelect?.addEventListener("change", (e) => {
      handleExamLangChange(e.target.value);
    });

    this.dom.railLangSelect?.addEventListener("change", (e) => {
      handleExamLangChange(e.target.value);
    });

    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("resize", () => {
        if (document.body?.classList?.contains("is-ssc-cbt")) {
          document.body.classList.toggle("is-ssc-desktop-mode", this._isSscDesktopMode());
        }
        if (this.session && !this.solutionSession && this.dom.viewExam && !this.dom.viewExam.hidden) {
          this._applyQuestionViewportFit();
        }
      });
    }

    const syncFullscreenUi = (isFs) => {
      document.body?.classList?.toggle("is-exam-fullscreen", Boolean(isFs));
      if (this.dom.examFullscreenBtn) {
        this.dom.examFullscreenBtn.setAttribute("aria-pressed", String(Boolean(isFs)));
      }
      if (this.dom.examFullscreenText) {
        this.dom.examFullscreenText.textContent = isFs ? "Exit Full Screen" : "Full Screen";
      }
    };

    this.dom.examFullscreenBtn?.addEventListener("click", async () => {
      const rootEl = document.documentElement || {};
      const fsElement =
        document.fullscreenElement ||
        document.webkitFullscreenElement ||
        document.msFullscreenElement ||
        null;
      try {
        if (!fsElement && !document.body?.classList?.contains("is-pseudo-fullscreen")) {
          const req =
            rootEl.requestFullscreen ||
            rootEl.webkitRequestFullscreen ||
            rootEl.msRequestFullscreen;
          if (typeof req === "function") {
            await req.call(rootEl);
            document.body?.classList?.remove("is-pseudo-fullscreen");
            syncFullscreenUi(true);
            return;
          }
          document.body?.classList?.add("is-pseudo-fullscreen");
          syncFullscreenUi(true);
        } else if (fsElement) {
          const exit =
            document.exitFullscreen ||
            document.webkitExitFullscreen ||
            document.msExitFullscreen;
          if (typeof exit === "function") {
            await exit.call(document);
          }
          document.body?.classList?.remove("is-pseudo-fullscreen");
          syncFullscreenUi(false);
        } else {
          document.body?.classList?.remove("is-pseudo-fullscreen");
          syncFullscreenUi(false);
        }
      } catch {
        const nextPseudo = !document.body?.classList?.contains("is-pseudo-fullscreen");
        document.body?.classList?.toggle("is-pseudo-fullscreen", nextPseudo);
        syncFullscreenUi(nextPseudo);
      }
    });

    const handleNativeFsChange = () => {
      const fsEl =
        document.fullscreenElement ||
        document.webkitFullscreenElement ||
        document.msFullscreenElement ||
        null;
      if (fsEl) {
        document.body?.classList?.remove("is-pseudo-fullscreen");
        syncFullscreenUi(true);
      } else if (!document.body?.classList?.contains("is-pseudo-fullscreen")) {
        syncFullscreenUi(false);
      }
    };
    document.addEventListener("fullscreenchange", handleNativeFsChange);
    document.addEventListener("webkitfullscreenchange", handleNativeFsChange);

    this.dom.railQuestionPaperBtn?.addEventListener("click", () => this._openRailwayQuestionPaperModal());
    this.dom.railInstructionsBtn?.addEventListener("click", () => this._openRailwayInstructionsModal());
    this.dom.sscInstructionsBtn?.addEventListener("click", () => this._openRailwayInstructionsModal());
    this.dom.sscSymbolsBtn?.addEventListener("click", () => this._openSscSymbolsModal());
    this.dom.sscSummaryBtn?.addEventListener("click", () => this._openSscSummaryModal());
    this.dom.sscZoomOutBtn?.addEventListener("click", () => this._adjustSscZoom(-0.1));
    this.dom.sscZoomInBtn?.addEventListener("click", () => this._adjustSscZoom(0.1));
    this.dom.railReportBtn?.addEventListener("click", () => this._openRailwayReportModal());

    this.dom.examBookmarkBtn.addEventListener("click", async () => {
      if (this.solutionSession) {
        const q = this.solutionSession.items[this.solutionSession.currentIndex]?.question;
        if (!q) return;
        const added = await authService.toggleBookmark(this.solutionSession.test.id, q.id);
        this._syncBookmarkButton(this.solutionSession.test.id, q.id);
        this.onNotify(added ? "Question bookmarked" : "Bookmark removed");
        return;
      }
      if (!this.session || this.session.isPaused) return;
      const q = this.session.test.questions[this.session.currentIndex];
      const added = await authService.toggleBookmark(this.session.test.id, q.id);
      this._syncBookmarkButton(this.session.test.id, q.id);
      this.onNotify(added ? "Question bookmarked" : "Bookmark removed");
    });

    this.dom.solBackToScorecardBtn?.addEventListener("click", () => this.closeSolutionViewer({ navigate: true }));
    this.dom.drawerBackToScorecardBtn?.addEventListener("click", () => this.closeSolutionViewer({ navigate: true }));
    this.dom.solReattemptBtn?.addEventListener("click", () => this._toggleSingleQuestionReattempt());
    this.dom.solPrevBtn?.addEventListener("click", () => {
      if (!this.solutionSession) return;
      this._goToSolutionRelative(-1);
    });
    this.dom.solNextBtn?.addEventListener("click", () => {
      if (!this.solutionSession) return;
      this._goToSolutionRelative(1);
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
    const openSectionSubmit = () => {
      const wasDrawerOpen = this.dom.questionPaletteDrawer.classList.contains("open");
      this._togglePaletteDrawer(false, { syncHistory: false, persistPref: false });
      this._openSubmitSectionModal({ replaceOverlay: wasDrawerOpen });
    };
    this.dom.examSubmitBtn.addEventListener("click", openSubmit);
    this.dom.drawerSubmitBtn.addEventListener("click", openSubmit);
    this.dom.sscFooterSubmitBtn?.addEventListener("click", openSubmit);
    this.dom.sscSubmitSectionBtn?.addEventListener("click", openSectionSubmit);
    this.dom.drawerSubmitSectionBtn?.addEventListener("click", openSectionSubmit);
    this.dom.cancelSubmitBtn.addEventListener("click", () => {
      if (this.onOverlayChange?.("submit", false)) return;
      this.dom.submitModal.hidden = true;
    });
    this.dom.confirmSubmitBtn.addEventListener("click", async () => {
      if (!this.session || this.dom.confirmSubmitBtn.disabled) return;
      if (this._pendingSubmitMode === "section") {
        this._pendingSubmitMode = "test";
        this.dom.submitModal.hidden = true;
        this.onOverlayChange?.("submit", false);
        this._advanceToNextSection({ auto: false });
        return;
      }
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
    this.dom.anLangEnBtn?.addEventListener("click", () => this.setAnalyticsLanguage("en"));
    this.dom.anLangHiBtn?.addEventListener("click", () => this.setAnalyticsLanguage("hi"));
    this.dom.analyticsLangSelect?.addEventListener("change", (e) => {
      this.setAnalyticsLanguage(e.target.value);
    });
    this.dom.anSolLangToggleBtn?.addEventListener("click", () => {
      const next = normalizeLanguageCode(this.analyticsLang) === "hi" ? "en" : "hi";
      this.setAnalyticsLanguage(next);
    });
    this.dom.analyticsBackBtn?.addEventListener("click", () => {
      this._solutionsTranslateAbort?.abort();
      this.onNavigateView("dashboard");
    });
    this.dom.anBreadTestsBtn?.addEventListener("click", () => {
      this._solutionsTranslateAbort?.abort();
      this.onNavigateView("dashboard");
    });
    this.dom.anViewSolutionsBtn?.addEventListener("click", () => {
      if (this.activeAnalyticsAttempt && this.activeAnalyticsTest) {
        this.openSolutionViewer();
      } else {
        this.dom.analyticsSolutionsSection?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
    this.dom.anExportReportBtn?.addEventListener("click", () => this._exportAnalyticsReport());
    this.dom.scTogglePreviewBtn?.addEventListener("click", () => {
      this._scorecardPreviewVisible = !this._scorecardPreviewVisible;
      if (this.dom.officialScorecardPreviewWrap) {
        this.dom.officialScorecardPreviewWrap.hidden = !this._scorecardPreviewVisible;
      }
      if (this.dom.scTogglePreviewBtn) {
        this.dom.scTogglePreviewBtn.textContent = this._scorecardPreviewVisible
          ? "Hide Scorecard"
          : "View Downloaded Scorecard";
      }
    });

    this.dom.scDistributeBtn?.addEventListener("click", () => this._applyMixedDistributor({ notifyOnEmpty: true }));
    const scheduleLiveDistribute = () => {
      if (!String(this.dom.scMixedInput?.value || "").trim()) return;
      if (this._mixerDebounceTimer) window.clearTimeout(this._mixerDebounceTimer);
      this._mixerDebounceTimer = window.setTimeout(() => {
        this._applyMixedDistributor({ notifyOnEmpty: false });
      }, 180);
    };
    this.dom.scMixedInput?.addEventListener("input", scheduleLiveDistribute);
    this.dom.scPosMarksInput?.addEventListener("input", scheduleLiveDistribute);
    this.dom.scNegMarksInput?.addEventListener("input", scheduleLiveDistribute);
    this.dom.scCutoffInput?.addEventListener("input", scheduleLiveDistribute);

    this.dom.scLoadTestQsBtn?.addEventListener("click", () => {
      const test = this.activeAnalyticsTest;
      const attempt = this.activeAnalyticsAttempt;
      if (!test || !Array.isArray(test.questions)) return;
      const respMap = new Map((attempt?.responses || []).map((r) => [String(r.questionId), r]));
      const payload = test.questions.map((q, idx) => {
        const r = respMap.get(String(q.id)) || attempt?.responses?.[idx];
        const sel = r?.selectedIndex;
        let status = "unattempted";
        if (sel !== null && sel !== undefined) {
          status = Number(sel) === Number(q.correctIndex) ? "correct" : "incorrect";
        }
        return {
          id: q.id,
          section: q.section || q.subject || "",
          question: q.question_en || q.en?.prompt || "",
          status,
          timeSpentSeconds: Number(r?.timeSpentSeconds || 0)
        };
      });
      if (this.dom.scMixedInput) {
        this.dom.scMixedInput.value = JSON.stringify(payload, null, 2);
      }
      this._applyMixedDistributor({ notifyOnEmpty: false });
      this.onNotify?.("Loaded active test questions into classifier.");
    });

    this.dom.scResetMixerBtn?.addEventListener("click", () => {
      this._scorecardMixedOverride = null;
      if (this.dom.scMixedInput) this.dom.scMixedInput.value = "";
      this._renderOfficialScorecard();
      this.onNotify?.("Scorecard restored to test attempt.");
    });
    this.dom.anSearchInput?.addEventListener("input", (e) => {
      this.analyticsSearchQuery = String(e.target.value || "").trim().toLowerCase();
      if (this._latestAnalyticsLb && this.dom.analyticsLeaderboardList && this.activeAnalyticsTest) {
        const calc = calculateAttemptMetrics(this.activeAnalyticsAttempt, this.activeAnalyticsTest);
        renderLeaderboardRows(
          this.dom.analyticsLeaderboardList,
          this._latestAnalyticsLb,
          calc.maxScore,
          this.analyticsSearchQuery,
          this.analyticsLang
        );
      }
      this._renderSolutions();
    });
    this.dom.reattemptBtn.addEventListener("click", async () => {
      if (!this.activeAnalyticsTest) return;
      const ok = await requireOnlineForTest("re-attempt this test", { onNotify: this.onNotify });
      if (!ok) return;
      this._solutionsTranslateAbort?.abort();
      this.openInstructions(this.activeAnalyticsTest);
    });
    this.dom.analyticsGoogleBtn.addEventListener("click", () => {
      if (this.onRequestGoogleLogin) this.onRequestGoogleLogin();
    });

    // Post-attempt 5-star rating & feedback
    if (this.dom.anFeedbackStars) {
      this.dom.anFeedbackStars.querySelectorAll("[data-fb-star]").forEach((starBtn) => {
        const val = Number(starBtn.dataset.fbStar || 0);
        starBtn.addEventListener("click", () => {
          this._feedbackRating = val;
          this._feedbackHoverRating = 0;
          this._renderFeedbackStars();
        });
        starBtn.addEventListener("pointerenter", () => {
          this._feedbackHoverRating = val;
          this._renderFeedbackStars();
        });
        starBtn.addEventListener("keydown", (e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowUp") {
            e.preventDefault();
            this._feedbackRating = Math.min(5, (this._feedbackRating || 0) + 1);
            this._renderFeedbackStars();
          } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
            e.preventDefault();
            this._feedbackRating = Math.max(1, (this._feedbackRating || 2) - 1);
            this._renderFeedbackStars();
          }
        });
      });
      this.dom.anFeedbackStars.addEventListener("pointerleave", () => {
        this._feedbackHoverRating = 0;
        this._renderFeedbackStars();
      });
    }
    this.dom.anFeedbackSubmitBtn?.addEventListener("click", () => this._submitAnalyticsFeedback());
  }

  /* -----------------------------------------------------------------------
   * Module B: Pre-Test Instructions & Language Setup
   * --------------------------------------------------------------------- */
  openInstructions(test, { historyMode = "push" } = {}) {
    const lockState = getTestScheduleLockState(test);
    if (lockState.isLocked) {
      this._notifyScheduledLock(test, lockState);
      return false;
    }
    this.pendingTest = test;
    const existingDraft = this.loadDraft(test.id);
    this.selectedLang = normalizeLanguageCode(CONFIG.features.defaultLanguage || "en");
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

    const noNeg = rules.negative_marking_enabled === false || Number(rules.negativeMarks) === 0;
    const hasStrictSections = Boolean(test.sectionalTimerRule?.strictSectionalTimer && Array.isArray(test.sections) && test.sections.length > 1);
    const secDuration = Math.round(Number(test.sectionalTimerRule?.durationSecondsPerSection || 900) / 60);
    this.dom.instrRulesList.innerHTML = `
      <li><strong>Marking Scheme:</strong> <strong>+${formatMarks(rules.positiveMarks)}</strong> for each correct answer &bull; ${noNeg ? "<strong>No Negative Marking (0)</strong> for wrong answers." : `<strong>-${formatMarks(rules.negativeMarks)}</strong> deducted for each wrong answer.`}</li>
      <li>Select one option per question and click <strong>Save &amp; Next</strong> to record your response.</li>
      <li>Switch anytime between <strong>English, Hindi, Marathi, Gujarati, Bengali, Tamil, Telugu, Kannada, and Punjabi</strong> (regional sets fall back safely to English/Hindi when unavailable).</li>
      ${
        hasStrictSections
          ? `<li><strong>Strict Sectional Timer:</strong> This test has <strong>${test.sections.length} sequential sections</strong> with a dedicated <strong>${secDuration}-minute</strong> timer per section. Submitted or expired sections lock immediately with no revisit, and the timer auto-advances when each ${secDuration}:00 reaches <strong>00:00</strong>.</li>`
          : `<li>The countdown timer runs continuously and automatically submits your test when it reaches <strong>00:00</strong>.</li>`
      }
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
          if (getTestScheduleLockState(rawTid).isLocked) {
            return null;
          }
          const directDraft = this.loadDraft(rawTid, ownerId);
          if (directDraft) {
            return { testId: rawTid, draft: directDraft, ownerId };
          }
        }
      }
      const ptr = this.getActiveDraftRef(ownerId);
      if (ptr?.testId) {
        if (getTestScheduleLockState(ptr.testId).isLocked) {
          localStorage.removeItem(this._getActiveDraftPtrKey(ownerId));
          return null;
        }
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
      if (getTestScheduleLockState(ptr.testId).isLocked) {
        localStorage.removeItem(this._getActiveDraftPtrKey(ownerId));
        return null;
      }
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
        elapsedSeconds: Math.max(0, Math.floor(this.session.elapsedSeconds || 0)),
        sectionalState: this.session.sectional
          ? {
              currentSectionIndex: this.session.sectional.currentSectionIndex,
              sectionRemainingSeconds: Math.max(0, Math.floor(this.session.sectional.sectionRemainingSeconds)),
              lockedSections: [...this.session.sectional.lockedSections]
            }
          : null,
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
    const owner = ownerId || "guest";
    const key = this._getTestSnapshotKey(test.id, owner);
    const json = JSON.stringify(test);
    try { sessionStorage.setItem(key, json); } catch { /* ignore */ }
    try { localStorage.setItem(key, json); } catch { /* ignore */ }
  }

  loadCachedTestSnapshot(testId, ownerOverride = null) {
    if (!testId) return null;
    try {
      const ownerId = ownerOverride || this._draftOwnerId();
      const key = this._getTestSnapshotKey(testId, ownerId);
      const raw =
        (typeof sessionStorage !== "undefined" ? sessionStorage.getItem(key) : null) ||
        (typeof localStorage !== "undefined" ? localStorage.getItem(key) : null);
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

  _buildRuntimeSections(test) {
    if (
      !test ||
      this._isRailwayTest(test) ||
      !test.sectionalTimerRule?.strictSectionalTimer ||
      !Array.isArray(test.sections) ||
      test.sections.length < 2
    ) {
      return null;
    }
    const defaultTimerSec = Math.max(1, Number(test.sectionalTimerRule?.durationSecondsPerSection || 900));
    let cursor = 0;
    const totalQ = Array.isArray(test.questions) ? test.questions.length : 0;
    const sections = test.sections.map((sec, i) => {
      const count = Number.isFinite(Number(sec.questionCount)) ? Number(sec.questionCount) : 25;
      const startIndex = Number.isFinite(Number(sec.startIndex)) ? Math.max(0, Number(sec.startIndex)) : cursor;
      const endIndex = Number.isFinite(Number(sec.endIndex))
        ? Math.min(Math.max(0, totalQ - 1), Number(sec.endIndex))
        : Math.min(Math.max(0, totalQ - 1), Math.max(startIndex, startIndex + count - 1));
      cursor = endIndex + 1;
      return {
        sectionIndex: i,
        sectionId: String(sec.sectionId || `SEC_${i + 1}`),
        partLabel: String(sec.partLabel || `PART-${String.fromCharCode(65 + i)}`),
        sectionName: String(sec.sectionName || `Section ${i + 1}`),
        startIndex,
        endIndex,
        timerSeconds: Math.max(1, Number(sec.timerSeconds || defaultTimerSec)),
        lockAfterTimeout: sec.lockAfterTimeout !== false && test.sectionalTimerRule?.lockAfterTimeout !== false,
        allowRevisitAfterSubmit: Boolean(sec.allowRevisitAfterSubmit && test.sectionalTimerRule?.allowRevisitAfterSubmit)
      };
    });
    return {
      rule: test.sectionalTimerRule,
      sections,
      totalSections: sections.length,
      currentSectionIndex: 0,
      sectionRemainingSeconds: sections[0].timerSeconds,
      lockedSections: []
    };
  }

  _getActiveSectionBounds() {
    if (this.session?.sectional) {
      const { sections, currentSectionIndex } = this.session.sectional;
      const active = sections[currentSectionIndex] || sections[0];
      return {
        startIndex: active.startIndex,
        endIndex: active.endIndex,
        section: active
      };
    }
    const total = Array.isArray(this.session?.test?.questions) ? this.session.test.questions.length : 0;
    return {
      startIndex: 0,
      endIndex: Math.max(0, total - 1),
      section: null
    };
  }

  _syncSectionalUI() {
    const sess = this.session;
    const sectional = sess?.sectional || null;
    if (!sess || !sectional) {
      if (this.dom.sscSectionTabsBar) this.dom.sscSectionTabsBar.hidden = true;
      if (this.dom.sscSectionProgressBadge) this.dom.sscSectionProgressBadge.hidden = true;
      if (this.dom.railTimerSectionTag) this.dom.railTimerSectionTag.hidden = true;
      if (this.dom.railTimerLabel) this.dom.railTimerLabel.textContent = "Time Left";
      if (this.dom.sscSubmitSectionBtn) this.dom.sscSubmitSectionBtn.hidden = true;
      if (this.dom.drawerSubmitSectionBtn) this.dom.drawerSubmitSectionBtn.hidden = true;
      if (this.dom.sscFooterSubmitBtn) this.dom.sscFooterSubmitBtn.hidden = !sess?.isSsc;
      if (this.dom.drawerSubmitBtn) this.dom.drawerSubmitBtn.hidden = false;
      return;
    }

    const { sections, currentSectionIndex, lockedSections } = sectional;
    const activeSec = sections[currentSectionIndex] || sections[0];
    const hasNextSection = currentSectionIndex < sections.length - 1;

    if (this.dom.railTimerSectionTag) {
      this.dom.railTimerSectionTag.textContent = activeSec.partLabel;
      this.dom.railTimerSectionTag.hidden = false;
    }
    if (this.dom.railTimerLabel) {
      this.dom.railTimerLabel.textContent = "Section Time Left";
    }
    if (this.dom.sscPartBadge) {
      this.dom.sscPartBadge.textContent = activeSec.partLabel;
    }
    if (this.dom.sscPartSectionName) {
      this.dom.sscPartSectionName.textContent = activeSec.sectionName;
    }
    if (this.dom.sscAnalysisTitle) {
      this.dom.sscAnalysisTitle.textContent = "Sectional Analysis";
    }
    if (this.dom.railPaletteSectionName) {
      this.dom.railPaletteSectionName.textContent = `${activeSec.partLabel}: ${activeSec.sectionName}`;
    }
    if (this.dom.railActiveSectionTab) {
      this.dom.railActiveSectionTab.textContent = activeSec.sectionName;
    }
    if (this.dom.sscSectionProgressBadge) {
      this.dom.sscSectionProgressBadge.textContent = `Section ${currentSectionIndex + 1} of ${sections.length}`;
      this.dom.sscSectionProgressBadge.hidden = false;
    }
    if (this.dom.sscSectionTabsBar && this.dom.sscSectionTabsList) {
      this.dom.sscSectionTabsBar.hidden = false;
      this.dom.sscSectionTabsList.innerHTML = "";
      sections.forEach((sec, idx) => {
        const isActive = idx === currentSectionIndex;
        const isSubmitted = lockedSections.includes(idx) || idx < currentSectionIndex;
        const isLockedFuture = !isActive && !isSubmitted;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `ssc-sec-pill${isActive ? " is-active" : isSubmitted ? " is-submitted" : " is-locked"}`;
        btn.setAttribute("aria-current", isActive ? "step" : "false");
        btn.setAttribute("aria-disabled", String(!isActive));
        btn.dataset.sectionIndex = String(idx);
        const lockSvg = !isActive
          ? `<svg class="ssc-sec-pill-lock" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5" stroke="currentColor" stroke-width="1.4"/><path d="M5.5 7V5.2C5.5 3.8 6.6 2.8 8 2.8C9.4 2.8 10.5 3.8 10.5 5.2V7" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`
          : "";
        btn.innerHTML = `${lockSvg}<span>${sec.partLabel}: ${sec.sectionName}</span>`;
        btn.addEventListener("click", () => {
          if (isActive) return;
          this.onNotify?.(
            isSubmitted
              ? `${sec.sectionName} is already submitted and locked.`
              : `${sec.sectionName} is locked until previous sections are completed.`
          );
        });
        this.dom.sscSectionTabsList.appendChild(btn);
      });
    }

    if (this.dom.sscSubmitSectionBtn) {
      this.dom.sscSubmitSectionBtn.hidden = !hasNextSection;
    }
    if (this.dom.drawerSubmitSectionBtn) {
      this.dom.drawerSubmitSectionBtn.hidden = !hasNextSection;
    }
    if (this.dom.sscFooterSubmitBtn) {
      this.dom.sscFooterSubmitBtn.hidden = hasNextSection || !sess.isSsc;
    }
    if (this.dom.drawerSubmitBtn) {
      this.dom.drawerSubmitBtn.hidden = hasNextSection;
    }
  }

  _advanceToNextSection({ auto = false } = {}) {
    if (!this.session || !this.session.sectional) return;
    const sectional = this.session.sectional;
    const prevIdx = sectional.currentSectionIndex;
    const prevSec = sectional.sections[prevIdx];
    this._recordElapsedForCurrent();

    if (!sectional.lockedSections.includes(prevIdx)) {
      sectional.lockedSections.push(prevIdx);
    }

    const nextIdx = prevIdx + 1;
    if (nextIdx >= sectional.sections.length) {
      sectional.sectionRemainingSeconds = 0;
      this.finishExam(true);
      return;
    }

    const nextSec = sectional.sections[nextIdx];
    sectional.currentSectionIndex = nextIdx;
    sectional.sectionRemainingSeconds = nextSec.timerSeconds;
    this.session.remainingSeconds = sectional.sections
      .slice(nextIdx)
      .reduce((acc, s) => acc + s.timerSeconds, 0);
    this.session.currentIndex = nextSec.startIndex;
    if (this.session.states[nextSec.startIndex]) {
      this.session.states[nextSec.startIndex].visited = true;
    }
    this.session.lastTickAt = Date.now();
    this.dom.submitModal.hidden = true;
    this._setPausedState(false);
    this._togglePaletteDrawer(false, { syncHistory: false, persistPref: false });
    this._updateTimerDisplay();
    this._syncSectionalUI();
    this._renderExamQuestion(true);
    this._renderPalette();
    this._syncPaletteToggleUI();
    this._persistDraft({ setActivePointer: true });

    const mins = Math.round(nextSec.timerSeconds / 60);
    this.onNotify?.(
      auto
        ? `Time's up for ${prevSec.sectionName}! Moved to ${nextSec.sectionName} (${mins}:00).`
        : `${prevSec.sectionName} submitted & locked. Started ${nextSec.sectionName} (${mins}:00).`
    );
  }

  _openSubmitSectionModal({ syncHistory = true, replaceOverlay = false } = {}) {
    if (!this.session || !this.session.sectional) return;
    const sectional = this.session.sectional;
    const activeSec = sectional.sections[sectional.currentSectionIndex];
    const nextSec = sectional.sections[sectional.currentSectionIndex + 1];
    if (!nextSec) {
      this._openSubmitModal({ syncHistory, replaceOverlay });
      return;
    }
    const bounds = this._getActiveSectionBounds();
    const counts = this._getPaletteCounts(bounds);
    const nextMins = Math.round(nextSec.timerSeconds / 60);
    this._pendingSubmitMode = "section";
    if (this.dom.submitModalTitle) {
      this.dom.submitModalTitle.textContent = `Submit ${activeSec.partLabel}: ${activeSec.sectionName}?`;
    }
    if (this.dom.submitModalDesc) {
      this.dom.submitModalDesc.textContent = `Once submitted, ${activeSec.sectionName} will be locked with no revisit. You will proceed directly to ${nextSec.partLabel}: ${nextSec.sectionName} (${nextMins}:00).`;
    }
    if (this.dom.confirmSubmitBtn) {
      this.dom.confirmSubmitBtn.textContent = "Confirm & Next Section";
    }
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

  _openSscSummaryModal() {
    if (!this.session || !this.onOpenInfoModal) return;
    const total = this.session.test.questions.length;
    let rowsHtml = "";
    if (this.session.sectional) {
      const { sections, currentSectionIndex, lockedSections } = this.session.sectional;
      rowsHtml = sections
        .map((sec, idx) => {
          const secCounts = this._getPaletteCounts({ startIndex: sec.startIndex, endIndex: sec.endIndex });
          const isActive = idx === currentSectionIndex;
          const isSubmitted = lockedSections.includes(idx) || idx < currentSectionIndex;
          const statusLabel = isActive ? "Active" : isSubmitted ? "Submitted 🔒" : "Locked 🔒";
          return `
            <tr>
              <td><strong>${sec.partLabel}: ${sec.sectionName}</strong> <span class="ssc-sec-status-tag ${isActive ? "is-active" : isSubmitted ? "is-submitted" : "is-locked"}">${statusLabel}</span></td>
              <td class="mono-num">${secCounts.answered + secCounts["answered-marked"]}</td>
              <td class="mono-num">${secCounts["not-answered"]}</td>
              <td class="mono-num">${secCounts.marked + secCounts["answered-marked"]}</td>
              <td class="mono-num">${secCounts["not-visited"]}</td>
            </tr>
          `;
        })
        .join("");
    } else {
      const counts = this._getPaletteCounts();
      const secName = String(this.session.test.subject || this.session.test.folder || "PART-A").trim();
      rowsHtml = `
        <tr>
          <td><strong>${secName}</strong></td>
          <td class="mono-num">${counts.answered + counts["answered-marked"]}</td>
          <td class="mono-num">${counts["not-answered"]}</td>
          <td class="mono-num">${counts.marked + counts["answered-marked"]}</td>
          <td class="mono-num">${counts["not-visited"]}</td>
        </tr>
      `;
    }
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
          <tbody>${rowsHtml}</tbody>
        </table>
        <div style="margin-top:14px; display:flex; justify-content:flex-end;">
          <button type="button" data-ssc-summary-qp="true" class="btn btn-outline btn-sm">View Question Paper</button>
        </div>
      </div>`
    );
    document.querySelector('[data-ssc-summary-qp="true"]')?.addEventListener("click", () => {
      this._openRailwayQuestionPaperModal();
    });
  }

  _shouldHideSectionalAnalysisForTest(test) {
    if (!test) return false;
    if (!this._isRailwayTest(test)) return true;
    const raw = [test.exam, test.examType, test.category, test.section, test.targetFolder, test.title]
      .filter(Boolean)
      .join(" ");
    return /\b(ssc|cgl|chsl|mts|cpo|steno|gd)\b/i.test(raw);
  }

  _isSscDesktopMode() {
    if (typeof window === "undefined") return false;
    const vw = Number(window.innerWidth || 0);
    if (vw >= 1024) return true;
    const finePointer = Boolean(window.matchMedia?.("(pointer: fine)")?.matches);
    const hoverCapable = Boolean(window.matchMedia?.("(hover: hover)")?.matches);
    const ua = typeof navigator !== "undefined" ? String(navigator.userAgent || "") : "";
    const nonMobileUa = Boolean(ua) && !/Mobi|Android|iPhone|iPod/i.test(ua);
    const screenW = Number(window.screen?.width || 0);
    return vw >= 900 || finePointer || hoverCapable || (nonMobileUa && screenW >= 1024);
  }

  _applyCbtLayoutMode(test) {
    const isRailway = this._isRailwayTest(test);
    const isSsc = !isRailway && Boolean(test);
    const hideSectionalAnalysis = this._shouldHideSectionalAnalysisForTest(test);
    if (this.dom.sscAnalysisWrap) {
      this.dom.sscAnalysisWrap.hidden = hideSectionalAnalysis;
      if (hideSectionalAnalysis && this.dom.sscAnalysisBody) {
        this.dom.sscAnalysisBody.innerHTML = "";
      }
    }
    const examType = isRailway ? "railway" : isSsc ? "ssc" : "standard";
    if (this.dom.viewExam) {
      this.dom.viewExam.dataset.cbtMode = examType;
      this.dom.viewExam.dataset.examType = examType;
    }
    if (document.body?.dataset) {
      document.body.dataset.examType = examType;
    }
    document.body.classList.toggle("is-railway-cbt", isRailway);
    document.body.classList.toggle("is-ssc-cbt", isSsc);
    document.body.classList.toggle("is-ssc-desktop-mode", Boolean(isSsc && this._isSscDesktopMode()));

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
        const noNeg = rules.negative_marking_enabled === false || Number(rules.negativeMarks) === 0;
        this.dom.railMarkNeg.textContent = noNeg ? "0" : `-${Number(rules.negativeMarks).toFixed(2)}`;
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
        this.dom.cbtHeaderCandidateSub.title = userName;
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
    const bounds = this._getActiveSectionBounds();
    const itemsHtml = this.session.test.questions
      .slice(bounds.startIndex, bounds.endIndex + 1)
      .map((q, offset) => {
        const idx = bounds.startIndex + offset;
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
    const noNeg = rules.negative_marking_enabled === false || Number(rules.negativeMarks) === 0;
    this.onOpenInfoModal(
      `${test.title} — Instructions`,
      `<ul class="rules-list">
        <li>Total Questions: <strong>${test.questions.length}</strong> &bull; Duration: <strong>${rules.durationMinutes} minutes</strong>.</li>
        <li>Marking Scheme: <strong>+${formatMarks(rules.positiveMarks)}</strong> for each correct answer and ${noNeg ? "<strong>No Negative Marking (0)</strong>" : `<strong>-${formatMarks(rules.negativeMarks)}</strong>`} for each wrong answer.</li>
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

  _notifyScheduledLock(test, lockState) {
    this._stopTimer();
    this.onNotify?.(lockState.message);
    this.onOpenInfoModal?.(
      "Scheduled Mock Locked",
      `<div class="scheduled-lock-dialog">
        <span class="scheduled-lock-dialog-icon" aria-hidden="true">${SCHEDULE_LOCK_ICON_SVG}</span>
        <div>
          <strong>${String(test?.title || "This Mock Test")}</strong>
          <p class="muted-text" style="margin:4px 0 0;">${lockState.message}</p>
        </div>
      </div>`
    );
    if (this.dom.viewExam && !this.dom.viewExam.hidden) {
      this.abortSession({ clearActivePointer: false });
    }
    this.onNavigateView?.("dashboard", { historyMode: "replace" });
  }

  /* -----------------------------------------------------------------------
   * Module C: Exam Simulation Interface
   * --------------------------------------------------------------------- */
  startExam(test, lang = "en", { historyMode = "push" } = {}) {
    const lockState = getTestScheduleLockState(test);
    if (lockState.isLocked) {
      this._notifyScheduledLock(test, lockState);
      return false;
    }
    this._stopTimer();
    if (this.solutionSession) {
      this.closeSolutionViewer({ navigate: false });
    } else {
      this._syncSolutionUiMode(false);
    }
    const rules = getTestRules(test);
    const sectional = this._buildRuntimeSections(test);
    const totalSeconds = sectional
      ? sectional.sections.reduce((acc, sec) => acc + sec.timerSeconds, 0)
      : rules.durationMinutes * 60;
    const { isRailway, isSsc } = this._applyCbtLayoutMode(test);

    this.session = {
      ownerId: this._draftOwnerId(),
      isRailway,
      isSsc,
      test,
      rules,
      sectional,
      lang: CONFIG.features.enableBilingual ? normalizeLanguageCode(lang) : "en",
      currentIndex: sectional ? sectional.sections[0].startIndex : 0,
      totalSeconds,
      remainingSeconds: totalSeconds,
      elapsedSeconds: 0,
      isPaused: false,
      startedAt: Date.now(),
      lastTickAt: Date.now(),
      states: test.questions.map((_, idx) => ({
        selectedIndex: null,
        visited: idx === (sectional ? sectional.sections[0].startIndex : 0),
        marked: false,
        timeSpentSeconds: 0
      }))
    };

    this._pendingSubmitMode = "test";
    this._tickSaveCounter = 0;
    this.dom.examBrandBadge.textContent = CONFIG.branding.appName;
    this.dom.examTestTitle.textContent = test.title;
    this.dom.examTestTitle.title = test.title || "";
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
    this._syncSectionalUI();
    this._updateTimerDisplay();
    this._renderExamQuestion(true);
    this._renderPalette();
    this._syncPaletteToggleUI();
    this._saveTestSnapshot(test, this.session.ownerId);
    this._persistDraft({ setActivePointer: true });
    this._setActiveTestCopyProtection(true);
    this.onNavigateView("exam", { historyMode, testId: test.id });

    this.timerInterval = window.setInterval(() => this._tickTimer(), 1000);
  }

  resumeExamFromDraft(test, draft, { historyMode = "replace" } = {}) {
    const lockState = getTestScheduleLockState(test);
    if (lockState.isLocked) {
      this._notifyScheduledLock(test, lockState);
      return false;
    }
    if (!test || !draft || draft.submitted !== false) {
      this.startExam(test, this.selectedLang, { historyMode });
      return;
    }

    this._stopTimer();
    if (this.solutionSession) {
      this.closeSolutionViewer({ navigate: false });
    } else {
      this._syncSolutionUiMode(false);
    }
    const rules = getTestRules(test);
    const sectional = this._buildRuntimeSections(test);
    const totalSeconds = sectional
      ? sectional.sections.reduce((acc, sec) => acc + sec.timerSeconds, 0)
      : Number(draft.totalSeconds) > 0
        ? Number(draft.totalSeconds)
        : rules.durationMinutes * 60;
    const qCount = test.questions.length;
    let currentIndex = Math.max(0, Math.min(qCount - 1, Number(draft.currentQuestionIndex) || 0));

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
    let elapsedSeconds = Math.max(0, Number(draft.elapsedSeconds || 0));

    const isPaused = Boolean(draft.isPaused);
    let sectionalAllExpired = false;
    if (sectional) {
      const savedSecState = draft.sectionalState || {};
      let secIdx = Math.max(0, Math.min(sectional.sections.length - 1, Number(savedSecState.currentSectionIndex ?? 0)));
      const lockedSet = new Set(Array.isArray(savedSecState.lockedSections) ? savedSecState.lockedSections.map(Number) : []);
      for (let i = 0; i < secIdx; i += 1) lockedSet.add(i);
      let secRem = Number(savedSecState.sectionRemainingSeconds);
      if (!Number.isFinite(secRem)) {
        secRem = sectional.sections[secIdx].timerSeconds;
      }
      secRem = Math.max(0, Math.min(sectional.sections[secIdx].timerSeconds, Math.floor(secRem)));

      if (!isPaused && Number.isFinite(Number(draft.savedAt))) {
        let away = Math.max(0, Math.floor((Date.now() - Number(draft.savedAt)) / 1000));
        if (away > 0) {
          if (states[currentIndex]) {
            states[currentIndex].timeSpentSeconds += Math.min(secRem, away);
          }
          while (away > 0 && secIdx < sectional.sections.length) {
            if (away < secRem) {
              secRem -= away;
              elapsedSeconds += away;
              away = 0;
            } else {
              away -= secRem;
              elapsedSeconds += secRem;
              lockedSet.add(secIdx);
              secIdx += 1;
              if (secIdx < sectional.sections.length) {
                secRem = sectional.sections[secIdx].timerSeconds;
                currentIndex = sectional.sections[secIdx].startIndex;
              } else {
                secRem = 0;
                sectionalAllExpired = true;
              }
            }
          }
        }
      }

      if (sectionalAllExpired) {
        secIdx = sectional.sections.length - 1;
      }
      const activeSec = sectional.sections[secIdx];
      currentIndex = Math.max(activeSec.startIndex, Math.min(activeSec.endIndex, currentIndex));
      if (states[currentIndex]) states[currentIndex].visited = true;
      sectional.currentSectionIndex = secIdx;
      sectional.sectionRemainingSeconds = secRem;
      sectional.lockedSections = Array.from(lockedSet).sort((a, b) => a - b);
      remainingSeconds = sectionalAllExpired
        ? 0
        : secRem + sectional.sections.slice(secIdx + 1).reduce((acc, s) => acc + s.timerSeconds, 0);
    } else if (!isPaused && Number.isFinite(Number(draft.savedAt))) {
      const elapsedWhileAway = Math.max(0, Math.floor((Date.now() - Number(draft.savedAt)) / 1000));
      if (elapsedWhileAway > 0) {
        const deducted = Math.min(remainingSeconds, elapsedWhileAway);
        remainingSeconds = Math.max(0, remainingSeconds - deducted);
        elapsedSeconds += deducted;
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
      sectional,
      lang: CONFIG.features.enableBilingual ? savedLang : "en",
      currentIndex,
      totalSeconds,
      remainingSeconds,
      elapsedSeconds: Math.min(totalSeconds, elapsedSeconds),
      isPaused,
      startedAt: Number(draft.startedAt) || Date.now(),
      lastTickAt: Date.now(),
      states
    };

    this._pendingSubmitMode = "test";
    this._tickSaveCounter = 0;
    this.dom.examBrandBadge.textContent = CONFIG.branding.appName;
    this.dom.examTestTitle.textContent = test.title;
    this.dom.examTestTitle.title = test.title || "";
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
    this._syncSectionalUI();
    this._updateTimerDisplay();
    this._renderExamQuestion(false);
    this._renderPalette();
    this._syncPaletteToggleUI();
    this._saveTestSnapshot(test, this.session.ownerId);
    this._persistDraft({ setActivePointer: true });
    this._setActiveTestCopyProtection(true);
    this.onNavigateView("exam", { historyMode, testId: test.id });
    document.documentElement.classList.remove("tp-resuming-exam");

    if (remainingSeconds <= 0 || sectionalAllExpired) {
      window.setTimeout(() => this.finishExam(true), 60);
      return;
    }

    this.timerInterval = window.setInterval(() => this._tickTimer(), 1000);
  }

  refreshActiveTestDefinition(freshTest) {
    if (!freshTest || !freshTest.id || !this.session || this.session.test?.id !== freshTest.id) {
      return false;
    }
    this.session.test = freshTest;
    this._saveTestSnapshot(freshTest, this.session.ownerId);
    if (this.dom.viewExam && !this.dom.viewExam.hidden) {
      this._renderExamQuestion(false);
    }
    return true;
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
    this._pendingSubmitMode = "test";
    this.session = null;
    this._syncSectionalUI();
    this._setActiveTestCopyProtection(false);
    document.body.classList.remove("is-railway-cbt", "is-ssc-cbt", "is-ssc-desktop-mode", "is-pseudo-fullscreen", "is-exam-fullscreen");
    if (document.body?.dataset) {
      delete document.body.dataset.examType;
    }
    if (this.dom.viewExam) {
      delete this.dom.viewExam.dataset.cbtMode;
      delete this.dom.viewExam.dataset.examType;
      this.dom.viewExam.style.removeProperty("--ssc-zoom-scale");
    }
    this._setPausedState(false);
    this.dom.submitModal.hidden = true;
    this._togglePaletteDrawer(false, { syncHistory: false, persistPref: false });
    this.dom.examWorkspace?.classList.remove("is-palette-collapsed");
    document.body.classList.remove("is-railway-cbt", "is-ssc-cbt", "is-ssc-desktop-mode");
  }

  _setActiveTestCopyProtection(enabled, { mode = "exam" } = {}) {
    const examRoot = this.dom.viewExam;
    if (!examRoot) return;

    if (Array.isArray(this._copyGuardListeners) && this._copyGuardListeners.length) {
      this._copyGuardListeners.forEach(([target, type, fn, opts]) => {
        target?.removeEventListener?.(type, fn, opts);
      });
      this._copyGuardListeners = [];
    }

    if (!enabled) {
      examRoot.removeAttribute("data-test-active");
      examRoot.removeAttribute("data-reattempt-active");
      return;
    }

    if (mode === "exam") {
      examRoot.setAttribute("data-test-active", "true");
    } else {
      examRoot.removeAttribute("data-test-active");
    }

    const isEditableTarget = (el) => {
      if (!el || typeof el !== "object") return false;
      const tag = String(el.tagName || "").toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "OPTION") return true;
      return Boolean(el.isContentEditable);
    };

    const getEventEl = (node) => (node?.nodeType === 3 ? node.parentElement : node);

    const isProtectedZone = (node) => {
      const el = getEventEl(node);
      return Boolean(
        el?.closest?.(
          "#examQuestionStage, .cbt-q-prompt-card, .question-stem, .di-visual-wrap, .options-list, .option-card, .sol-explanation-card, .sol-explanation-text, .solution-explanation"
        )
      );
    };

    const onBlockClipboard = (e) => {
      if (isEditableTarget(e.target)) return;
      const selNode = typeof window !== "undefined" ? window.getSelection?.()?.anchorNode : null;
      if (!isProtectedZone(e.target) && !isProtectedZone(selNode)) return;
      e.preventDefault();
      try {
        window.getSelection?.()?.removeAllRanges?.();
      } catch {
        // Ignore selection clear error
      }
    };

    const onBlockSelectStart = (e) => {
      if (isEditableTarget(e.target)) return;
      if (!isProtectedZone(e.target)) return;
      e.preventDefault();
    };

    const onBlockContextMenu = (e) => {
      if (isEditableTarget(e.target)) return;
      if (!isProtectedZone(e.target)) return;
      e.preventDefault();
    };

    const stageEl = this.dom.examQuestionStage || examRoot;
    const attach = (target, type, fn, opts = false) => {
      if (!target?.addEventListener) return;
      target.addEventListener(type, fn, opts);
      this._copyGuardListeners.push([target, type, fn, opts]);
    };

    attach(examRoot, "copy", onBlockClipboard, false);
    attach(examRoot, "cut", onBlockClipboard, false);
    attach(stageEl, "selectstart", onBlockSelectStart, false);
    attach(stageEl, "contextmenu", onBlockContextMenu, false);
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
      document.exitFullscreen?.().catch(() => { });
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
    this.session.elapsedSeconds = Number(this.session.elapsedSeconds || 0) + 1;
    if (this.session.sectional) {
      this.session.sectional.sectionRemainingSeconds = Math.max(
        0,
        Number(this.session.sectional.sectionRemainingSeconds || 0) - 1
      );
    }
    this._updateTimerDisplay();

    this._tickSaveCounter += 1;
    if (this._tickSaveCounter >= 2) {
      this._tickSaveCounter = 0;
      this._persistDraft();
    }

    if (this.session.sectional) {
      if (this.session.sectional.sectionRemainingSeconds <= 0) {
        this._advanceToNextSection({ auto: true });
      }
      return;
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
    const rem = this.session.sectional
      ? Math.max(0, Number(this.session.sectional.sectionRemainingSeconds || 0))
      : Math.max(0, Number(this.session.remainingSeconds || 0));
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

  _getPaletteCounts(bounds = null) {
    const counts = {
      answered: 0,
      "not-answered": 0,
      marked: 0,
      "answered-marked": 0,
      "not-visited": 0
    };
    const states = this.session?.states || [];
    const start = bounds ? Math.max(0, bounds.startIndex) : 0;
    const end = bounds ? Math.min(states.length - 1, bounds.endIndex) : states.length - 1;
    for (let i = start; i <= end; i += 1) {
      if (states[i]) {
        counts[this._classifyState(states[i])] += 1;
      }
    }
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

    this.dom.examQuestionStage?.classList.remove("is-compact-fit", "is-ultra-fit");
    this.dom.examOptionsList?.classList.remove("is-options-grid-2col");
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

    if (!this.dom.examQuestionVisuals && this.dom.examQuestionStem?.parentNode) {
      const visEl = document.createElement("div");
      visEl.id = "examQuestionVisuals";
      visEl.className = "di-visual-wrap";
      visEl.hidden = true;
      this.dom.examQuestionStem.parentNode.insertBefore(visEl, this.dom.examQuestionStem);
      this.dom.examQuestionVisuals = visEl;
    }

    this.dom.examQuestionStem.setAttribute("lang", renderLang);
    const hasDiVisual = renderQuestionVisuals(this.dom.examQuestionVisuals, question, renderLang);
    this.dom.examQuestionStage?.classList.toggle("has-di-visual", hasDiVisual);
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
          this._applyQuestionViewportFit({ options: res.options, hasDiVisual });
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

    const bounds = this._getActiveSectionBounds();
    this.dom.prevQuestionBtn.disabled = currentIndex <= bounds.startIndex;
    const isLast = currentIndex >= bounds.endIndex;
    this.dom.saveNextBtn.textContent = isLast ? "Save Response" : "Save & Next";

    if (animate) {
      this.dom.examQuestionStage.classList.remove("slide-fade");
      void this.dom.examQuestionStage.offsetWidth;
      this.dom.examQuestionStage.classList.add("slide-fade");
    }

    this._applyQuestionViewportFit({ options, hasDiVisual });
  }

  _applyQuestionViewportFit({ options = null, hasDiVisual = null } = {}) {
    const stage = this.dom.examQuestionStage;
    const optsList = this.dom.examOptionsList;
    if (!stage || !optsList) return;

    const diFlag =
      hasDiVisual !== null
        ? Boolean(hasDiVisual)
        : Boolean(stage.classList?.contains("has-di-visual"));

    const optTexts = Array.isArray(options)
      ? options.map((o) => String(o ?? "").trim())
      : Array.from(optsList.querySelectorAll?.(".option-text") || []).map((el) => String(el.textContent || "").trim());

    optsList.classList?.toggle("is-options-grid-2col", false);
    stage.classList?.remove("is-compact-fit", "is-ultra-fit");

    const schedule =
      typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
        ? (fn) => window.requestAnimationFrame(fn)
        : (fn) => fn();

    schedule(() => {
      if (!this.session || this.solutionSession) return;
      const clientH = Number(stage.clientHeight || 0);
      const scrollH = Number(stage.scrollHeight || 0);
      if (clientH <= 0 || scrollH <= clientH + 2) return;

      stage.classList?.add("is-compact-fit");
      if (Number(stage.scrollHeight || 0) > clientH + 2) {
        stage.classList?.add("is-ultra-fit");
      }
    });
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
    const bounds = this._getActiveSectionBounds();
    const counts = this._getPaletteCounts(bounds);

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

    if (this.dom.sscAnalysisWrap) {
      const hideAnalysis = this._shouldHideSectionalAnalysisForTest(this.session.test);
      this.dom.sscAnalysisWrap.hidden = hideAnalysis;
      if (hideAnalysis && this.dom.sscAnalysisBody) {
        this.dom.sscAnalysisBody.innerHTML = "";
      }
    }
    if (this.dom.sscAnalysisBody && this.session.isSsc && !this._shouldHideSectionalAnalysisForTest(this.session.test)) {
      if (this.session.sectional) {
        const { sections, currentSectionIndex, lockedSections } = this.session.sectional;
        this.dom.sscAnalysisBody.innerHTML = sections
          .map((sec, idx) => {
            const sc = this._getPaletteCounts({ startIndex: sec.startIndex, endIndex: sec.endIndex });
            const isActive = idx === currentSectionIndex;
            const isSub = lockedSections.includes(idx) || idx < currentSectionIndex;
            const badge = isActive ? "Active" : isSub ? "Done" : "🔒";
            return `
              <tr class="${isActive ? "is-active-row" : ""}">
                <td title="${sec.sectionName}"><strong>${sec.partLabel}</strong> <span class="ssc-sec-status-tag ${isActive ? "is-active" : isSub ? "is-submitted" : "is-locked"}">${badge}</span></td>
                <td class="mono-num ssc-td-ans">${sc.answered + sc["answered-marked"]}</td>
                <td class="mono-num ssc-td-na">${sc["not-answered"]}</td>
                <td class="mono-num ssc-td-rev">${sc.marked + sc["answered-marked"]}</td>
                <td class="mono-num ssc-td-nv">${sc["not-visited"]}</td>
              </tr>
            `;
          })
          .join("");
      } else {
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
    }

    this.dom.paletteGrid.innerHTML = "";
    for (let idx = bounds.startIndex; idx <= bounds.endIndex; idx += 1) {
      const st = this.session.states[idx];
      if (!st) continue;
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
    }
    this._syncPaletteToggleUI();
  }

  _jumpToQuestion(index) {
    if (!this.session || this.session.isPaused) return;
    if (index < 0 || index >= this.session.test.questions.length) return;
    const bounds = this._getActiveSectionBounds();
    if (index < bounds.startIndex || index > bounds.endIndex) {
      this.onNotify?.(
        `Section is locked. Navigate only within ${bounds.section?.sectionName || "the active section"}.`
      );
      return;
    }
    this._recordElapsedForCurrent();
    this.session.currentIndex = index;
    this.session.states[index].visited = true;
    this._renderExamQuestion(true);
    this._renderPalette();
    this._persistDraft();
  }

  _goToRelative(delta) {
    if (!this.session || this.session.isPaused) return;
    const bounds = this._getActiveSectionBounds();
    const target = this.session.currentIndex + delta;
    if (target < bounds.startIndex || target > bounds.endIndex) return;
    this._jumpToQuestion(target);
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
    const bounds = this._getActiveSectionBounds();
    if (this.session.currentIndex < bounds.endIndex) {
      this._jumpToQuestion(this.session.currentIndex + 1);
    } else {
      this._renderPalette();
      this._persistDraft();
      const hasNextSection = Boolean(
        this.session.sectional &&
          this.session.sectional.currentSectionIndex < this.session.sectional.sections.length - 1
      );
      this.onNotify(
        hasNextSection
          ? "Response saved. Last question of this section — click Submit Section when ready."
          : "Response saved. Ready to submit when finished."
      );
    }
  }

  _markForReviewAndNext() {
    if (!this.session || this.session.isPaused) return;
    const st = this.session.states[this.session.currentIndex];
    st.marked = true;
    playFeedbackTone(480, 40);
    const bounds = this._getActiveSectionBounds();
    if (this.session.currentIndex < bounds.endIndex) {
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
    const activeSess = this.session || this.solutionSession;
    return Boolean(activeSess && window.innerWidth >= 1024);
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
    if (this.dom.examWorkspace) {
      this.dom.examWorkspace.dataset.paletteOpen = visible ? "true" : "false";
    }
    if (this.dom.mobilePaletteToggle) {
      this.dom.mobilePaletteToggle.setAttribute("aria-expanded", String(visible));
      this.dom.mobilePaletteToggle.classList.toggle("is-palette-open", visible);
    }
    const activeSess = this.session || this.solutionSession;
    if (this.dom.mobilePaletteToggleText) {
      if (!this._isInlinePaletteViewport() && (activeSess?.isSsc || activeSess?.isRailway)) {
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
    if (this.dom.mobilePaletteBadge && activeSess) {
      if (this.solutionSession) {
        const activeSec = this._getActiveSolutionSection();
        const scopedItems = activeSec
          ? activeSec.indices.map((i) => this.solutionSession.items[i]).filter(Boolean)
          : this.solutionSession.items;
        const solved = scopedItems.filter((i) => i.officialOutcome !== "unattempted").length;
        this.dom.mobilePaletteBadge.textContent = `${solved}/${scopedItems.length}`;
      } else if (this.session) {
        const bounds = this._getActiveSectionBounds();
        const counts = this._getPaletteCounts(bounds);
        const answered = counts.answered + counts["answered-marked"];
        const secTotal = bounds.endIndex - bounds.startIndex + 1;
        this.dom.mobilePaletteBadge.textContent = `${answered}/${secTotal}`;
      }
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
    this._pendingSubmitMode = "test";
    if (this.dom.submitModalTitle) {
      this.dom.submitModalTitle.textContent = "Submit Mock Test?";
    }
    if (this.dom.submitModalDesc) {
      this.dom.submitModalDesc.textContent = "Review your question summary before finalizing your scorecard.";
    }
    if (this.dom.confirmSubmitBtn) {
      this.dom.confirmSubmitBtn.textContent = "Confirm & Submit";
    }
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

    const { test, rules, states, totalSeconds, remainingSeconds, elapsedSeconds, sectional, lang } = this.session;
    const totalTimeTaken = sectional
      ? Math.max(1, Number(elapsedSeconds || totalSeconds - Math.max(0, remainingSeconds)))
      : Math.max(1, totalSeconds - Math.max(0, remainingSeconds));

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
    this._syncSectionalUI();
    this._setActiveTestCopyProtection(false);
    document.body.classList.remove("is-railway-cbt", "is-ssc-cbt");
    if (this.dom.viewExam) {
      delete this.dom.viewExam.dataset.cbtMode;
      this.dom.viewExam.style.removeProperty("--ssc-zoom-scale");
    }
    if (this.onAttemptSaved) this.onAttemptSaved(attemptRecord);
    if (autoSubmitted) this.onNotify("Time is up! Test auto-submitted.");

    this.showAnalytics(attemptRecord, completedTest, { historyMode: "replace" });
  }

  /* -----------------------------------------------------------------------
   * Module D: Post-Test Analytics & Solution Review
   * --------------------------------------------------------------------- */
  _metricIconSvg(kind) {
    const map = {
      score: `<svg viewBox="0 0 18 18" fill="none" class="m-tile-ico" aria-hidden="true"><circle cx="9" cy="9" r="6" stroke="currentColor" stroke-width="1.5"/><path d="M6.5 9.2L8.2 10.9L11.8 7.3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
      rank: `<svg viewBox="0 0 18 18" fill="none" class="m-tile-ico" aria-hidden="true"><path d="M5.5 3.5H12.5V7.5C12.5 9.4 10.9 11 9 11C7.1 11 5.5 9.4 5.5 7.5V3.5Z" stroke="currentColor" stroke-width="1.5"/><path d="M9 11V14.5M6.5 14.5H11.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
      percentile: `<svg viewBox="0 0 18 18" fill="none" class="m-tile-ico" aria-hidden="true"><path d="M3.5 12.5L7.2 8.8L10.2 11.4L14.5 6.2M11.5 6.2H14.5V9.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
      accuracy: `<svg viewBox="0 0 18 18" fill="none" class="m-tile-ico" aria-hidden="true"><circle cx="9" cy="9" r="6" stroke="currentColor" stroke-width="1.5"/><circle cx="9" cy="9" r="2.2" stroke="currentColor" stroke-width="1.5"/></svg>`,
      attempts: `<svg viewBox="0 0 18 18" fill="none" class="m-tile-ico" aria-hidden="true"><rect x="3.5" y="3.5" width="11" height="11" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M6.5 9L8.2 10.7L11.7 7.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
      correct: `<svg viewBox="0 0 18 18" fill="none" class="m-tile-ico" aria-hidden="true"><circle cx="9" cy="9" r="6" stroke="currentColor" stroke-width="1.5"/><path d="M6.4 9.1L8.1 10.8L11.6 7.3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
      incorrect: `<svg viewBox="0 0 18 18" fill="none" class="m-tile-ico" aria-hidden="true"><circle cx="9" cy="9" r="6" stroke="currentColor" stroke-width="1.5"/><path d="M6.8 6.8L11.2 11.2M11.2 6.8L6.8 11.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
      unattempted: `<svg viewBox="0 0 18 18" fill="none" class="m-tile-ico" aria-hidden="true"><circle cx="9" cy="9" r="6" stroke="currentColor" stroke-width="1.5"/><path d="M9 5.8V9.2L11.4 10.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`
    };
    return map[kind] || "";
  }

  _renderSectionBreakdown(attempt, test) {
    if (!this.dom.anSectionBreakdownList) return;
    const lang = normalizeLanguageCode(this.analyticsLang || "en");
    const copy = getAnalyticsUiCopy(lang);
    const rows = calculateSectionBreakdown(attempt, test);
    if (!rows.length) {
      this.dom.anSectionBreakdownList.innerHTML = `<p class="muted-text">${copy.noSectionData}</p>`;
      return;
    }

    this.dom.anSectionBreakdownList.innerHTML = "";
    rows.forEach((sec) => {
      const item = document.createElement("div");
      item.className = "an-section-item";
      item.innerHTML = `
        <div class="an-section-row-top">
          <strong class="an-section-name"></strong>
          <div class="an-section-stats mono-num">
            <span>${formatMarks(sec.accuracy)}%</span>
            <span class="an-dot">&bull;</span>
            <strong>${sec.correct} / ${sec.total}</strong>
          </div>
        </div>
        <div class="an-section-bar-row">
          <div class="an-section-track" role="progressbar" aria-valuenow="${Math.round(sec.accuracy)}" aria-valuemin="0" aria-valuemax="100">
            <span class="an-section-fill tone-${sec.tone}" style="width:${Math.max(4, Math.min(100, sec.accuracy))}%"></span>
          </div>
          <span class="an-section-time mono-num">${formatTimeMMSS(sec.timeSpentSeconds)}</span>
        </div>
      `;
      item.querySelector(".an-section-name").textContent = localizeAnalyticsSubjectLabel(sec.label, lang);
      this.dom.anSectionBreakdownList.appendChild(item);
    });
  }

  _syncAnalyticsLangControls() {
    const lang = normalizeLanguageCode(this.analyticsLang || "en");
    const isEn = lang === "en";
    const isHi = lang === "hi";
    const isRegional = !isEn && !isHi;

    if (this.dom.anLangEnBtn) {
      this.dom.anLangEnBtn.classList.toggle("active", isEn);
      this.dom.anLangEnBtn.setAttribute("aria-pressed", String(isEn));
    }
    if (this.dom.anLangHiBtn) {
      this.dom.anLangHiBtn.classList.toggle("active", isHi);
      this.dom.anLangHiBtn.setAttribute("aria-pressed", String(isHi));
    }
    if (this.dom.analyticsLangSelect) {
      this.dom.analyticsLangSelect.value = lang;
    }
    if (this.dom.anLangMoreLabel) {
      const moreWrap = this.dom.anLangMoreLabel.closest(".an-lang-more-wrap");
      moreWrap?.classList.toggle("active", isRegional);
      this.dom.anLangMoreLabel.textContent = isRegional ? `${getLanguageMeta(lang).shortLabel} ▾` : "▾";
    }
    if (this.dom.anSolLangLabel) {
      const meta = getLanguageMeta(lang);
      const extraTag = isRegional ? `<span class="is-active">${meta.shortLabel}</span> / ` : "";
      this.dom.anSolLangLabel.innerHTML = `${extraTag}<span class="${isEn ? "is-active" : ""}">EN</span> / <span class="${isHi ? "is-active" : ""}">हिन्दी</span>`;
    }
  }

  _renderAnalyticsSummaryUI({ animateRings = false } = {}) {
    const attempt = this.activeAnalyticsAttempt;
    const test = this.activeAnalyticsTest;
    if (!attempt || !test) return;

    const lang = normalizeLanguageCode(this.analyticsLang || "en");
    const copy = getAnalyticsUiCopy(lang);
    const calc = calculateAttemptMetrics(attempt, test);
    const rules = getTestRules(test);
    const totalDurationSec = Number(rules.durationMinutes || 60) * 60;
    const secMeta = getSectionMeta(test.section || test.category);
    const safeScore = calc.score;
    const safeMaxScore = calc.maxScore;
    const safeAccuracy = calc.accuracy;
    const safeCorrect = calc.correct;
    const safeIncorrect = calc.incorrect;
    const safeUnattempted = calc.notAttempted;
    const safeTotalQ = Math.max(1, calc.totalQuestions);
    const attemptedCount = calc.totalAttempts;
    const testTitle = test.title || attempt.testTitle || copy.mockTest;

    if (this.dom.anBreadcrumbTestTitle) {
      this.dom.anBreadcrumbTestTitle.textContent = testTitle;
    }
    const noNegRule = rules.negative_marking_enabled === false || Number(rules.negativeMarks) === 0;
    if (this.dom.anExamSubtitle) {
      const rawSub = String(test.subject || test.subSection || "Mock Test").trim();
      const subName = localizeAnalyticsSubjectLabel(rawSub, lang);
      this.dom.anExamSubtitle.textContent = `${secMeta.label} • ${subName} • ${copy.mockTest}${noNegRule ? " • No Negative Marking (0)" : ""}`;
    }
    this.dom.analyticsTestTitle.textContent = testTitle;
    const dt = attempt.submittedAt ? new Date(attempt.submittedAt) : null;
    const dateStr = dt && !Number.isNaN(dt.getTime())
      ? dt.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })
      : copy.justNow;
    const shortAttemptId = String(attempt.attemptId || "TP01").slice(-8).toUpperCase();
    this.dom.analyticsTimestamp.textContent = `${copy.completed} ${dateStr} • ${copy.timeTaken}: ${formatTimeMMSS(attempt.timeTakenSeconds)} / ${formatTimeMMSS(totalDurationSec)} • ${copy.attemptId}: #${shortAttemptId}`;

    if (this.dom.anViewSolutionsLabel) this.dom.anViewSolutionsLabel.textContent = copy.viewSolutions;
    if (this.dom.anExportReportLabel) this.dom.anExportReportLabel.textContent = copy.exportReport;
    if (this.dom.anReattemptLabel) this.dom.anReattemptLabel.textContent = copy.reattemptTest;
    if (this.dom.anGuestSyncTitle) this.dom.anGuestSyncTitle.textContent = copy.guestSyncTitle;
    if (this.dom.anGuestSyncDesc) this.dom.anGuestSyncDesc.textContent = copy.guestSyncDesc;
    if (this.dom.analyticsGoogleBtn) this.dom.analyticsGoogleBtn.textContent = copy.guestSyncBtn;
    if (this.dom.anScoreCardTitle) this.dom.anScoreCardTitle.textContent = copy.scoreAccuracyTitle;
    if (this.dom.anScoreCardSub) this.dom.anScoreCardSub.textContent = copy.overallSummary;
    if (this.dom.anTotalScoreCaption) this.dom.anTotalScoreCaption.textContent = copy.totalScore;
    if (this.dom.anRingAccuracyInner) this.dom.anRingAccuracyInner.textContent = copy.accuracy;
    if (this.dom.anAttemptAccuracyCaption) this.dom.anAttemptAccuracyCaption.textContent = copy.attemptAccuracy;
    if (this.dom.anPerfRankTitle) this.dom.anPerfRankTitle.textContent = copy.perfRankTitle;
    if (this.dom.anSectionPerfTitle) this.dom.anSectionPerfTitle.textContent = copy.sectionPerfTitle;
    if (this.dom.anSectionPerfSub) this.dom.anSectionPerfSub.textContent = copy.subjectBreakdown;
    if (this.dom.anLeaderboardTitle) this.dom.anLeaderboardTitle.textContent = copy.leaderboardTitle;
    if (this.dom.anSolutionsTitle) this.dom.anSolutionsTitle.textContent = copy.solutionsTitle;

    const authState = authService.getAuthState();
    this.dom.guestSyncBanner.hidden = !CONFIG.features.enableGoogleLogin || authState.isLoggedIn;

    // Score & Accuracy SVG Rings (metrics untouched across language switches)
    const scoreRatio = safeMaxScore > 0 ? Math.max(0, Math.min(1, safeScore / safeMaxScore)) : 0;
    const accRatio = Math.max(0, Math.min(1, safeAccuracy / 100));

    this.dom.ringScoreValue.textContent = formatMarks(safeScore);
    this.dom.ringScoreMax.textContent = `/ ${formatMarks(safeMaxScore)}`;
    this.dom.ringScorePercent.textContent = copy.ofMaxMarks(calc.scorePercent);

    this.dom.ringAccuracyValue.textContent = `${formatMarks(safeAccuracy)}%`;
    this.dom.ringAccuracySub.textContent = copy.correctIncorrectSub(safeCorrect, safeIncorrect);
    if (this.dom.anScoreAttemptNote) {
      this.dom.anScoreAttemptNote.textContent = copy.attemptCountNote(attemptedCount, calc.totalQuestions);
    }

    if (animateRings) {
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
    } else {
      this.dom.scoreRingFill.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - scoreRatio));
      this.dom.accuracyRingFill.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - accRatio));
    }

    const pctCorrect = (safeCorrect / safeTotalQ) * 100;
    const pctIncorrect = (safeIncorrect / safeTotalQ) * 100;
    const pctUnattempted = (safeUnattempted / safeTotalQ) * 100;

    this.dom.stackedProgressBar.innerHTML = `
      <div class="stacked-seg seg-correct" style="width:${pctCorrect}%" title="${copy.correctWord}: ${safeCorrect}"></div>
      <div class="stacked-seg seg-incorrect" style="width:${pctIncorrect}%" title="${copy.incorrectWord}: ${safeIncorrect}"></div>
      <div class="stacked-seg seg-unattempted" style="width:${pctUnattempted}%" title="${copy.unattemptedWord}: ${safeUnattempted}"></div>
    `;
    if (this.dom.anStackedLegend) {
      this.dom.anStackedLegend.innerHTML = `
        <span class="an-leg-item"><i class="an-leg-dot seg-correct"></i>${copy.correctWord} (${safeCorrect})</span>
        <span class="an-leg-item"><i class="an-leg-dot seg-incorrect"></i>${copy.incorrectWord} (${safeIncorrect})</span>
        <span class="an-leg-item"><i class="an-leg-dot seg-unattempted"></i>${copy.unattemptedWord} (${safeUnattempted})</span>
      `;
    }

    this._renderSectionBreakdown(attempt, test);

    this._applyLeaderboardUI = (lb) => {
      this._latestAnalyticsLb = lb;
      const activeLang = normalizeLanguageCode(this.analyticsLang || "en");
      const activeCopy = getAnalyticsUiCopy(activeLang);
      const firstAttempt = authService.getFirstAttempt?.(test.id) || attempt;
      const isReattemptView = Boolean(
        attempt?.attemptId && firstAttempt?.attemptId && attempt.attemptId !== firstAttempt.attemptId
      );
      const officialCalc = isReattemptView ? calculateAttemptMetrics(firstAttempt, test) : calc;
      const pLabel = activeCopy.participantCount(lb.totalParticipants);
      const topScope = lb.totalParticipants > 50 ? activeCopy.showingTop50 : "";
      const officialScopeNote = isReattemptView
        ? ` • 1st Attempt Ranked (${formatMarks(officialCalc.score)}/${formatMarks(safeMaxScore)})`
        : " • Ranked by 1st Attempt";
      this.dom.analyticsRankPill.textContent = isReattemptView
        ? `1st Att. Rank #${lb.rank} • ${lb.percentile}${activeCopy.percentileSuffix}`
        : `${activeCopy.rankShort} #${lb.rank} • ${lb.percentile}${activeCopy.percentileSuffix}`;
      this.dom.breakdownStats.innerHTML = `
        <div class="metric-box tone-blue"><span>${this._metricIconSvg("score")}${activeCopy.metricLabels.score}</span><strong>${formatMarks(safeScore)} / ${formatMarks(safeMaxScore)}</strong></div>
        <div class="metric-box tone-amber"><span>${this._metricIconSvg("rank")}${isReattemptView ? "1st Att. Rank" : activeCopy.metricLabels.rank}</span><strong>#${lb.rank} / ${lb.totalParticipants}</strong></div>
        <div class="metric-box tone-violet"><span>${this._metricIconSvg("percentile")}${activeCopy.metricLabels.percentile}</span><strong>${lb.percentile}%</strong></div>
        <div class="metric-box tone-emerald"><span>${this._metricIconSvg("accuracy")}${activeCopy.metricLabels.accuracy}</span><strong>${formatMarks(safeAccuracy)}%</strong></div>
        <div class="metric-box tone-sky"><span>${this._metricIconSvg("attempts")}${activeCopy.metricLabels.attempts}</span><strong>${attemptedCount} / ${calc.totalQuestions}</strong></div>
        <div class="metric-box tone-emerald"><span>${this._metricIconSvg("correct")}${activeCopy.metricLabels.correct}</span><strong>${safeCorrect}</strong></div>
        <div class="metric-box tone-rose"><span>${this._metricIconSvg("incorrect")}${activeCopy.metricLabels.incorrect}</span><strong>${safeIncorrect}</strong></div>
        <div class="metric-box tone-neutral"><span>${this._metricIconSvg("unattempted")}${activeCopy.metricLabels.unattempted}</span><strong>${safeUnattempted}</strong></div>
      `;
      this.dom.leaderboardSubtitle.textContent = `${testTitle} • ${pLabel}${topScope}${officialScopeNote}`;
      this.dom.leaderboardCohortBadge.textContent = isReattemptView
        ? `1st Attempt Rank: #${lb.rank} (${lb.percentile}%ile)`
        : activeCopy.yourRankCohort(lb.rank, lb.percentile);
      renderLeaderboardRows(this.dom.analyticsLeaderboardList, lb, safeMaxScore, this.analyticsSearchQuery, activeLang);
      this._renderOfficialScorecard();
    };
    this._renderOfficialScorecard();
  }

  _applyMixedDistributor({ notifyOnEmpty = false } = {}) {
    const rawText = String(this.dom.scMixedInput?.value || "").trim();
    if (!rawText) {
      if (notifyOnEmpty) this.onNotify?.("Paste mixed question JSON or text lines first.");
      return;
    }
    try {
      const mode = this._scorecardModeOverride || detectExamMode(this.activeAnalyticsTest || "railway");
      const pos = Number(this.dom.scPosMarksInput?.value);
      const neg = Number(this.dom.scNegMarksInput?.value);
      const cutoff = Number(this.dom.scCutoffInput?.value);
      this._scorecardMixedOverride = distributeMixedQuestions(rawText, {
        examMode: mode,
        positiveMarks: Number.isFinite(pos) ? pos : undefined,
        negativeMarks: Number.isFinite(neg) ? neg : undefined,
        examFolder: this.activeAnalyticsTest?.examFolder || "",
        exam: this.activeAnalyticsTest?.exam || "",
        title: this.activeAnalyticsTest?.title || "",
        cutOffPercent: Number.isFinite(cutoff) && cutoff >= 0 ? cutoff : 40
      });
      this._renderOfficialScorecard();
      if (notifyOnEmpty) {
        this.onNotify?.(`Distributed ${this._scorecardMixedOverride.totalQuestions} questions across ${mode.toUpperCase()} subjects.`);
      }
    } catch (err) {
      if (notifyOnEmpty) {
        this.onNotify?.(`Could not parse mixed questions: ${err?.message || "Invalid format"}`);
      }
    }
  }

  _subjectIconHtml(kind) {
    if (kind === "math") return "%";
    if (kind === "reasoning") return "&#9733;";
    if (kind === "science") return "&#9883;";
    if (kind === "english") return "Aa";
    return "&#9673;";
  }

  _renderOfficialScorecard() {
    if (!this.dom.officialScorecardSection) return;
    const attempt = this.activeAnalyticsAttempt;
    const test = this.activeAnalyticsTest;
    if (!attempt && !this._scorecardMixedOverride) return;

    const candidateName = authService.getPublicDisplayName();
    const authUser = authService.getAuthState()?.user;
    const model = buildOfficialScorecardModel({
      attempt,
      test,
      leaderboard: this._latestAnalyticsLb,
      candidateName,
      examModeOverride: this._scorecardModeOverride,
      distributedOverride: this._scorecardMixedOverride
    });
    this._activeScorecardModel = model;

    const isRailway = model.examMode === "railway";
    if (this.dom.scStructureTag) {
      this.dom.scStructureTag.textContent = model.negative_marking_enabled === false
        ? `${model.isUpPolice ? "UP Police CBT" : "No Negative CBT"} (+${formatMarks(model.positiveMarks)} • No Negative Marking (0))`
        : isRailway
          ? "Railway CBT (+1 / -0.33)"
          : "SSC CBT (+2 / -0.5)";
    }
    if (this.dom.scExamHeaderTitle) {
      this.dom.scExamHeaderTitle.textContent = `EXAM: ${String(model.testTitle || "").toUpperCase()}`;
    }
    if (this.dom.scSubtitle) {
      this.dom.scSubtitle.textContent = `${model.examLabel} • FULL LENGTH CBT OFFICIAL REPORT`;
    }
    if (this.dom.scExamDateMeta) {
      const dt = model.submittedAt ? new Date(model.submittedAt) : new Date();
      const dtLabel = !Number.isNaN(dt.getTime())
        ? dt.toLocaleString("en-US", { month: "short", year: "numeric" }).toUpperCase()
        : "DEC 2026";
      this.dom.scExamDateMeta.textContent = `DATE: ${dtLabel}`;
    }

    if (this.dom.scCandAvatar) {
      const photoUrl = authUser?.photoURL || "";
      this.dom.scCandAvatar.innerHTML = "";
      if (photoUrl) {
        const img = document.createElement("img");
        img.src = photoUrl;
        img.alt = model.candidateName;
        this.dom.scCandAvatar.appendChild(img);
      } else {
        const initials = model.candidateName
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((w) => w[0].toUpperCase())
          .join("") || "TP";
        this.dom.scCandAvatar.textContent = initials;
      }
    }
    if (this.dom.scCandName) {
      this.dom.scCandName.textContent = model.candidateName.toUpperCase();
    }
    if (this.dom.scCandRoll) {
      this.dom.scCandRoll.textContent = `Attempt ID: TP-${model.attemptId}`;
    }
    if (this.dom.scAirBadge) {
      this.dom.scAirBadge.textContent = `AIR ${model.rankNum}`;
    }
    if (this.dom.scAirTotal) {
      this.dom.scAirTotal.textContent = `/ ${Number(model.totalParticipants || 1).toLocaleString("en-IN")}`;
    }
    if (this.dom.scPercentileBadge) {
      this.dom.scPercentileBadge.textContent = `${model.percentile}%ile`;
    }

    if (this.dom.scTotalScore) {
      this.dom.scTotalScore.textContent = formatMarks(model.totalScore);
    }
    if (this.dom.scMarksMax) {
      this.dom.scMarksMax.textContent = `/ ${formatMarks(model.maxScore)}`;
    }
    if (this.dom.scCutoffNote) {
      this.dom.scCutoffNote.textContent = `CUT-OFF: ${formatMarks(model.cutOffScore)}`;
    }
    if (this.dom.scHeroQualBadge) {
      const isPass = model.status === "QUALIFIED";
      this.dom.scHeroQualBadge.textContent = isPass ? "QUALIFIED ✓" : "BELOW CUT-OFF";
      this.dom.scHeroQualBadge.classList.toggle("is-pass", isPass);
      this.dom.scHeroQualBadge.classList.toggle("is-fail", !isPass);
    }

    if (this.dom.scAccuracy) {
      this.dom.scAccuracy.textContent = `${formatMarks(model.accuracy)}%`;
    }
    if (this.dom.scAccRingCircle) {
      const circ = 87.96;
      const ratio = Math.max(0, Math.min(1, Number(model.accuracy || 0) / 100));
      this.dom.scAccRingCircle.style.strokeDashoffset = String((circ * (1 - ratio)).toFixed(2));
    }
    if (this.dom.scAccSub) {
      this.dom.scAccSub.textContent = `${model.correct} Correct • ${model.incorrect} Incorrect`;
    }

    const rules = test ? getTestRules(test) : CONFIG.markingDefaults;
    const totalMins = Number(rules.durationMinutes || (isRailway ? 120 : 60));
    const spentSec = Math.max(0, Math.round(Number(model.timeSpentSeconds || 0)));
    const spentM = Math.floor(spentSec / 60);
    const spentS = spentSec % 60;
    if (this.dom.scTimeSpent) {
      this.dom.scTimeSpent.innerHTML = `${spentM}m ${String(spentS).padStart(2, "0")}s <small>/ ${totalMins}m</small>`;
    }
    if (this.dom.scTimeSub) {
      const avgPerQ = model.attempted > 0 ? Math.round(spentSec / model.attempted) : 0;
      this.dom.scTimeSub.textContent = avgPerQ > 0 ? `Avg Pace: ${avgPerQ}s / Q` : "Active CBT Duration";
    }

    if (this.dom.scAttempted) {
      this.dom.scAttempted.innerHTML = `${model.attempted} <small>/ ${model.totalQuestions} Questions</small>`;
    }
    if (this.dom.scAttemptProgress) {
      this.dom.scAttemptProgress.style.width = `${Math.max(0, Math.min(100, model.attemptRate || 0))}%`;
    }
    if (this.dom.scAttemptCountsSub) {
      this.dom.scAttemptCountsSub.textContent = `${formatMarks(model.attemptRate)}% Attempt Rate`;
    }
    if (this.dom.scStatus) {
      this.dom.scStatus.textContent = model.statusTier;
    }
    if (this.dom.scStatusCard) {
      this.dom.scStatusCard.classList.toggle("is-pass", model.status === "QUALIFIED");
      this.dom.scStatusCard.classList.toggle("is-fail", model.status !== "QUALIFIED");
    }
    if (this.dom.scStarsRow) {
      const stars = Math.max(1, Math.min(5, Number(model.ratingStars || 3)));
      this.dom.scStarsRow.innerHTML = Array.from({ length: 5 }, (_, idx) =>
        `<span class="${idx < stars ? "" : "sc-star-dim"}">&#9733;</span>`
      ).join("");
    }
    if (this.dom.scScorePctNote) {
      this.dom.scScorePctNote.textContent = `${formatMarks(model.scorePercent)}% score`;
    }

    if (this.dom.scSubjectTableBody) {
      this.dom.scSubjectTableBody.innerHTML = "";
      model.sections.forEach((sec) => {
        const meta = getSubjectVisualMeta(sec.label);
        const tr = document.createElement("tr");

        const tdSub = document.createElement("td");
        const subjDiv = document.createElement("div");
        subjDiv.className = "sc-subj-cell";
        const icoSpan = document.createElement("span");
        icoSpan.className = "sc-subj-badge";
        icoSpan.style.backgroundColor = meta.bg;
        icoSpan.style.color = meta.fg;
        icoSpan.innerHTML = this._subjectIconHtml(meta.kind);
        const nameSpan = document.createElement("span");
        nameSpan.textContent = sec.label;
        subjDiv.appendChild(icoSpan);
        subjDiv.appendChild(nameSpan);
        tdSub.appendChild(subjDiv);
        tr.appendChild(tdSub);

        [String(sec.correct), String(sec.incorrect), String(sec.unattempted)].forEach((val) => {
          const td = document.createElement("td");
          td.className = "mono-num";
          td.textContent = val;
          tr.appendChild(td);
        });

        const tdScore = document.createElement("td");
        tdScore.className = "mono-num sc-score-frac";
        tdScore.innerHTML = `<strong>${formatMarks(sec.score)}</strong> <span>/ ${formatMarks(sec.maxScore)}</span>`;
        tr.appendChild(tdScore);

        const tdAcc = document.createElement("td");
        const accPct = Math.max(0, Math.min(100, Number(sec.accuracy || 0)));
        const capWrap = document.createElement("div");
        capWrap.className = "sc-acc-capsule-wrap";
        const capFill = document.createElement("span");
        capFill.className = "sc-acc-capsule-fill";
        capFill.style.width = `${accPct}%`;
        capFill.style.backgroundColor = meta.bar;
        const capTxt = document.createElement("span");
        capTxt.className = `sc-acc-capsule-text mono-num${accPct < 35 ? " is-dark" : ""}`;
        capTxt.textContent = `${formatMarks(sec.accuracy)}%`;
        capWrap.appendChild(capFill);
        capWrap.appendChild(capTxt);
        tdAcc.appendChild(capWrap);
        tr.appendChild(tdAcc);

        this.dom.scSubjectTableBody.appendChild(tr);
      });
    }

    if (this.dom.scBenchmarkBars) {
      this.dom.scBenchmarkBars.innerHTML = "";
      const maxBench = Math.max(1, Number(model.benchmarks?.maxScore || 1));
      const bars = [
        { label: model.candidateName, val: model.benchmarks.studentScore, cls: "is-student" },
        { label: "Topper (Highest)", val: model.benchmarks.topperScore, cls: "is-topper" },
        { label: "Average Score", val: model.benchmarks.averageScore, cls: "is-avg" }
      ];
      bars.forEach((b) => {
        const row = document.createElement("div");
        row.className = "sc-bench-row";
        const ratio = Math.max(0, Math.min(100, (Number(b.val || 0) / maxBench) * 100));
        const nameEl = document.createElement("span");
        nameEl.className = "sc-bench-name";
        nameEl.textContent = b.label;
        const track = document.createElement("div");
        track.className = "sc-bench-track";
        const fill = document.createElement("div");
        fill.className = `sc-bench-fill ${b.cls}`;
        fill.style.width = `${ratio}%`;
        track.appendChild(fill);
        const valEl = document.createElement("span");
        valEl.className = `sc-bench-val mono-num ${b.cls}`;
        valEl.textContent = formatMarks(b.val);
        row.appendChild(nameEl);
        row.appendChild(track);
        row.appendChild(valEl);
        this.dom.scBenchmarkBars.appendChild(row);
      });
    }

    if (this.dom.scInsightText) {
      this.dom.scInsightText.textContent = model.insightText;
    }

    if (this.dom.scQrWrap && !this.dom.scQrWrap.dataset.rendered) {
      const mat = buildQrMatrixForUrl(model.telegramUrl);
      const n = mat.length;
      const rects = [];
      for (let r = 0; r < n; r += 1) {
        for (let c = 0; c < n; c += 1) {
          if (mat[r][c]) rects.push(`<rect x="${c + 2}" y="${r + 2}" width="1" height="1" />`);
        }
      }
      this.dom.scQrWrap.innerHTML = `<svg viewBox="0 0 ${n + 4} ${n + 4}" shape-rendering="crispEdges" role="img" aria-label="QR code for TestPro Telegram community"><rect width="${n + 4}" height="${n + 4}" fill="#ffffff"/><g fill="#0f172a">${rects.join("")}</g></svg>`;
      this.dom.scQrWrap.dataset.rendered = "true";
    }
  }

  _persistReviewContext(mode = "analytics") {
    try {
      const uid = this._draftOwnerId();
      let payload = null;
      if (mode === "solutions" && this.solutionSession) {
        const { attempt, test, activeSectionIndex, currentIndex, lang } = this.solutionSession;
        this._saveTestSnapshot(test, uid);
        payload = {
          mode: "solutions",
          uid,
          testId: test?.id || "",
          attemptId: attempt?.attemptId || attempt?.id || "",
          sectionIndex: Number(activeSectionIndex || 0),
          currentIndex: Number(currentIndex || 0),
          lang: normalizeLanguageCode(lang || "en"),
          attempt: attempt || null,
          updatedAt: Date.now()
        };
      } else if (this.activeAnalyticsAttempt && this.activeAnalyticsTest) {
        this._saveTestSnapshot(this.activeAnalyticsTest, uid);
        payload = {
          mode: mode === "solutions" ? "solutions" : "analytics",
          uid,
          testId: this.activeAnalyticsTest.id,
          attemptId: this.activeAnalyticsAttempt.attemptId || this.activeAnalyticsAttempt.id || "",
          sectionIndex: 0,
          currentIndex: 0,
          lang: normalizeLanguageCode(this.analyticsLang || "en"),
          attempt: this.activeAnalyticsAttempt,
          updatedAt: Date.now()
        };
      }
      if (payload) {
        const serialized = JSON.stringify(payload);
        try { sessionStorage.setItem(REVIEW_CTX_STORAGE_KEY, serialized); } catch { /* ignore */ }
        try { localStorage.setItem(REVIEW_CTX_STORAGE_KEY, serialized); } catch { /* ignore */ }
      }
    } catch {
      // Ignore storage restrictions
    }
  }

  readReviewContext({ testId = null, attemptId = null } = {}) {
    try {
      const raw =
        (typeof sessionStorage !== "undefined" ? sessionStorage.getItem(REVIEW_CTX_STORAGE_KEY) : null) ||
        (typeof localStorage !== "undefined" ? localStorage.getItem(REVIEW_CTX_STORAGE_KEY) : null);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return null;
      const curUid = this._draftOwnerId();
      if (parsed.uid && curUid && parsed.uid !== "guest" && curUid !== "guest" && parsed.uid !== curUid) {
        return null;
      }
      if (testId && parsed.testId && String(parsed.testId) !== String(testId)) {
        return null;
      }
      if (attemptId && parsed.attemptId && String(parsed.attemptId) !== String(attemptId)) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  clearReviewContext() {
    try { sessionStorage.removeItem(REVIEW_CTX_STORAGE_KEY); } catch { /* ignore */ }
    try { localStorage.removeItem(REVIEW_CTX_STORAGE_KEY); } catch { /* ignore */ }
  }

  setAnalyticsLanguage(langCode) {
    const nextLang = normalizeLanguageCode(langCode);
    this.analyticsLang = nextLang;
    this._syncAnalyticsLangControls();
    if (this.solutionSession) {
      this.solutionSession.lang = nextLang;
      this._renderSolutionQuestion(false);
      this._persistReviewContext("solutions");
    } else {
      this._persistReviewContext("analytics");
    }
    if (!this.activeAnalyticsAttempt || !this.activeAnalyticsTest) return;
    try {
      // Only re-render question stems, options, and explanations; keep all surrounding UI chrome in English.
      this._renderSolutions();
      this._initAnalyticsFeedbackCard(this.activeAnalyticsTest, this.activeAnalyticsAttempt);
    } catch (err) {
      console.warn("[TestPro Analytics] Language switch error:", err?.message || err);
    }
  }

  async _exportAnalyticsReport() {
    const attempt = this.activeAnalyticsAttempt;
    const test = this.activeAnalyticsTest;
    if (!attempt && !this._activeScorecardModel) return;

    const model =
      this._activeScorecardModel ||
      buildOfficialScorecardModel({
        attempt,
        test,
        leaderboard: this._latestAnalyticsLb,
        candidateName: authService.getPublicDisplayName(),
        examModeOverride: this._scorecardModeOverride,
        distributedOverride: this._scorecardMixedOverride
      });

    const rules = test ? getTestRules(test) : CONFIG.markingDefaults;
    const totalDurationSec = Number(rules.durationMinutes || 60) * 60;
    const sections = model.sections.map((s) => ({
      ...s,
      timeText: formatTimeMMSS(s.timeSpentSeconds || 0)
    }));
    const dt = attempt?.submittedAt ? new Date(attempt.submittedAt) : new Date();
    const completedText = !Number.isNaN(dt.getTime())
      ? dt.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })
      : "Recent";

    const filenameBase = buildScorecardPdfFilename(model.candidateName, model.testTitle);

    try {
      await downloadPerformanceReportPdf({
        filenameBase,
        candidateName: model.candidateName,
        examSubtitle: `${model.examLabel} • Official CBT Scorecard`,
        examLabel: model.examLabel,
        testTitle: model.testTitle,
        attemptShortId: model.attemptId,
        completedText,
        timeTakenText: `${formatTimeMMSS(model.timeSpentSeconds)} / ${formatTimeMMSS(totalDurationSec)}`,
        scoreText: `${formatMarks(model.totalScore)} / ${formatMarks(model.maxScore)}`,
        totalScore: model.totalScore,
        maxScore: model.maxScore,
        scorePercent: model.scorePercent,
        accuracyText: `${formatMarks(model.accuracy)}%`,
        accuracy: model.accuracy,
        attemptRate: model.attemptRate,
        statusTier: model.statusTier,
        ratingStars: model.ratingStars,
        insightText: model.insightText,
        rankNum: model.rankNum,
        totalParticipants: model.totalParticipants,
        percentile: model.percentile,
        rankText: `#${model.rankNum}`,
        participantsText: `of ${model.totalParticipants} participant${model.totalParticipants === 1 ? "" : "s"}`,
        percentileText: `${model.percentile}%`,
        attempted: model.attempted,
        totalQuestions: model.totalQuestions,
        correct: model.correct,
        incorrect: model.incorrect,
        unattempted: model.unattempted,
        status: model.status,
        cutOffScore: model.cutOffScore,
        benchmarks: model.benchmarks,
        sections,
        positiveMarks: model.positiveMarks ?? rules.positiveMarks,
        negativeMarks: model.negativeMarks ?? rules.negativeMarks,
        negative_marking: model.negative_marking ?? rules.negative_marking,
        negative_marking_enabled: model.negative_marking_enabled ?? rules.negative_marking_enabled,
        isUpPolice: model.isUpPolice || isUpPoliceTest(test)
      });
      if (this.dom.scPostDownloadBar) {
        this.dom.scPostDownloadBar.hidden = false;
      }
      if (this.dom.scPostDownloadNote) {
        this.dom.scPostDownloadNote.textContent = `Saved ${filenameBase}.pdf`;
      }
      if (this.dom.scTogglePreviewBtn) {
        this.dom.scTogglePreviewBtn.textContent = this._scorecardPreviewVisible
          ? "Hide Scorecard"
          : "View Downloaded Scorecard";
      }
      this.onNotify?.(`Official Scorecard PDF downloaded (${filenameBase}.pdf).`);
    } catch (err) {
      console.warn("[TestPro Analytics] PDF report export failed:", err?.message || err);
      this.onNotify?.("Could not generate PDF report on this browser.");
    }
  }

  showAnalytics(attempt, test, { historyMode = "push" } = {}) {
    if (!attempt || !test) {
      if (this.onNotify) this.onNotify("No analytics data available for this test yet.");
      this.onNavigateView("dashboard", { historyMode: "replace" });
      return;
    }

    this.activeAnalyticsAttempt = attempt;
    this.activeAnalyticsTest = test;
    this.solutionFilter = "all";
    this.analyticsLang = normalizeLanguageCode(CONFIG.features.defaultLanguage || "en");
    this.analyticsSearchQuery = "";
    this._scorecardModeOverride = detectExamMode(test);
    this._scorecardMixedOverride = null;
    this._scorecardPreviewVisible = false;
    if (this.dom.officialScorecardPreviewWrap) this.dom.officialScorecardPreviewWrap.hidden = true;
    if (this.dom.scPostDownloadBar) this.dom.scPostDownloadBar.hidden = true;
    if (this.dom.scTogglePreviewBtn) this.dom.scTogglePreviewBtn.textContent = "View Downloaded Scorecard";
    if (this.dom.scMixedInput) this.dom.scMixedInput.value = "";
    const scRules = getTestRules(test);
    if (this.dom.scPosMarksInput) this.dom.scPosMarksInput.value = String(scRules.positiveMarks ?? (this._scorecardModeOverride === "railway" ? 1 : 2));
    if (this.dom.scNegMarksInput) {
      this.dom.scNegMarksInput.value =
        scRules.negative_marking_enabled === false
          ? "0"
          : String(scRules.negativeMarks ?? (this._scorecardModeOverride === "railway" ? 0.33 : 0.5));
    }
    if (this.dom.anSearchInput) this.dom.anSearchInput.value = "";
    this._syncAnalyticsLangControls();

    const calc = calculateAttemptMetrics(attempt, test);

    try {
      this._renderAnalyticsSummaryUI({ animateRings: true });
      const firstAttempt = authService.getFirstAttempt?.(test.id) || attempt;
      const firstCalc = calculateAttemptMetrics(firstAttempt, test);
      this._applyLeaderboardUI(computeLeaderboard(firstAttempt, test));

      this._analyticsLoadToken = (this._analyticsLoadToken || 0) + 1;
      const loadToken = this._analyticsLoadToken;
      authService
        .fetchLeaderboardSummary(test.id, {
          currentUserScore: firstCalc.score,
          currentUserAccuracy: firstCalc.accuracy,
          currentUserAttempts: 1,
          currentUserTime: firstAttempt.timeTakenSeconds ?? 0,
          includeCurrentUser: true
        })
        .then((remoteSummary) => {
          if (!remoteSummary || loadToken !== this._analyticsLoadToken || this.activeAnalyticsAttempt !== attempt) return;
          this._applyLeaderboardUI(computeLeaderboard(firstAttempt, test, remoteSummary, { includeCurrentUser: true }));
        })
        .catch((err) => {
          console.warn("[TestPro Analytics] Leaderboard summary skipped:", err?.message || err);
        });

      this._renderSolutions();
      this._initAnalyticsFeedbackCard(test, attempt);
    } catch (err) {
      console.error("[TestPro Analytics] Failed to render analytics:", err);
      if (this.dom.analyticsLeaderboardList) {
        this.dom.analyticsLeaderboardList.innerHTML = `<p class="muted-text" style="padding:10px 4px;">Unable to load detailed leaderboard right now.</p>`;
      }
      if (this.dom.solutionsList) {
        this.dom.solutionsList.innerHTML = `<div class="surface-card solution-card"><p class="muted-text">Unable to render solutions for this attempt.</p></div>`;
      }
    } finally {
      this._persistReviewContext("analytics");
      this.onNavigateView("analytics", {
        historyMode,
        testId: test.id,
        attemptId: attempt?.attemptId || attempt?.id || null
      });
    }
  }

  refreshLeaderboardIfActive() {
    if (!this.activeAnalyticsAttempt || !this.activeAnalyticsTest || !this._applyLeaderboardUI) return;
    const attempt = this.activeAnalyticsAttempt;
    const test = this.activeAnalyticsTest;
    const firstAttempt = authService.getFirstAttempt?.(test.id) || attempt;
    const firstCalc = calculateAttemptMetrics(firstAttempt, test);
    this._analyticsLoadToken = (this._analyticsLoadToken || 0) + 1;
    const loadToken = this._analyticsLoadToken;
    authService
      .fetchLeaderboardSummary(test.id, {
        currentUserScore: firstCalc.score,
        currentUserAccuracy: firstCalc.accuracy,
        currentUserAttempts: 1,
        currentUserTime: firstAttempt.timeTakenSeconds ?? 0,
        includeCurrentUser: true
      })
      .then((remoteSummary) => {
        if (!remoteSummary || loadToken !== this._analyticsLoadToken || this.activeAnalyticsAttempt !== attempt) return;
        this._applyLeaderboardUI(computeLeaderboard(firstAttempt, test, remoteSummary, { includeCurrentUser: true }));
      })
      .catch(() => { });
  }

  refreshAuthBanner() {
    if (!this.activeAnalyticsAttempt) return;
    const authState = authService.getAuthState();
    this.dom.guestSyncBanner.hidden = !CONFIG.features.enableGoogleLogin || authState.isLoggedIn;
  }

  _renderFeedbackStars() {
    const activeVal = this._feedbackHoverRating || this._feedbackRating || 0;
    const ratingTexts = {
      1: "1 / 5 — Needs Improvement",
      2: "2 / 5 — Fair",
      3: "3 / 5 — Good",
      4: "4 / 5 — Very Good",
      5: "5 / 5 — Excellent"
    };
    this.dom.anFeedbackStars?.querySelectorAll("[data-fb-star]").forEach((btn) => {
      const val = Number(btn.dataset.fbStar || 0);
      const isActive = val <= activeVal;
      btn.classList.toggle("is-active", isActive);
      btn.setAttribute("aria-checked", String(this._feedbackRating === val));
    });
    if (this.dom.anFeedbackRatingLabel) {
      this.dom.anFeedbackRatingLabel.textContent = ratingTexts[activeVal] || "Select a rating";
    }
  }

  _resetFeedbackFormUI() {
    this._feedbackRating = 0;
    this._feedbackHoverRating = 0;
    this._renderFeedbackStars();
    if (this.dom.anFeedbackInput) this.dom.anFeedbackInput.value = "";
    if (this.dom.anFeedbackNote) {
      this.dom.anFeedbackNote.textContent = "Your rating helps improve upcoming SSC & Railway mock sets.";
    }
    if (this.dom.anFeedbackSubmitBtn) {
      this.dom.anFeedbackSubmitBtn.disabled = false;
      this.dom.anFeedbackSubmitBtn.textContent = "Submit Feedback";
    }
  }

  _initAnalyticsFeedbackCard(test, attempt = null) {
    if (!this.dom.testFeedbackCard || !test) return;
    const alreadySubmitted = authService.hasSubmittedFeedback(test.id, attempt?.attemptId);
    if (alreadySubmitted) {
      this.dom.testFeedbackCard.hidden = true;
      if (this.dom.anFeedbackFormBody) this.dom.anFeedbackFormBody.hidden = true;
      if (this.dom.anFeedbackThankYou) this.dom.anFeedbackThankYou.hidden = true;
      this._resetFeedbackFormUI();
      return;
    }

    this.dom.testFeedbackCard.hidden = false;
    if (this.dom.anFeedbackFormBody) this.dom.anFeedbackFormBody.hidden = false;
    if (this.dom.anFeedbackThankYou) this.dom.anFeedbackThankYou.hidden = true;
    this._resetFeedbackFormUI();
  }

  async _submitAnalyticsFeedback() {
    const test = this.activeAnalyticsTest;
    const attempt = this.activeAnalyticsAttempt;
    if (!test) return;
    if (authService.hasSubmittedFeedback(test.id, attempt?.attemptId)) {
      if (this.dom.anFeedbackFormBody) this.dom.anFeedbackFormBody.hidden = true;
      if (this.dom.anFeedbackThankYou) this.dom.anFeedbackThankYou.hidden = false;
      return;
    }

    const rating = Number(this._feedbackRating || 0);
    if (rating < 1 || rating > 5) {
      if (this.dom.anFeedbackNote) {
        this.dom.anFeedbackNote.textContent = "Please choose a 1 to 5 star rating before submitting.";
      }
      this.onNotify?.("Please select a 1 to 5 star rating.");
      return;
    }

    const btn = this.dom.anFeedbackSubmitBtn;
    const comment = String(this.dom.anFeedbackInput?.value || "").trim();
    const secMeta = getSectionMeta(test.section || test.category);
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Submitting...";
    }

    try {
      const res = await authService.submitTestFeedback({
        testId: test.id,
        attemptId: attempt?.attemptId || "",
        testTitle: test.title || test.id,
        section: secMeta.id,
        rating,
        feedback: comment
      });
      if (!res?.ok) {
        this.onNotify?.(res?.message || "Could not submit feedback.");
        return;
      }

      // Clear local form inputs immediately and replace form with a simple thank-you confirmation (no displayed rating/comment)
      this._resetFeedbackFormUI();
      if (this.dom.anFeedbackFormBody) this.dom.anFeedbackFormBody.hidden = true;
      if (this.dom.anFeedbackThankYou) this.dom.anFeedbackThankYou.hidden = false;
      this.onNotify?.("Thank you for your feedback!");
      this.onFeedbackSubmitted?.(res);
    } catch (err) {
      console.warn("[TestPro Feedback] Submit failed:", err?.message || err);
      this.onNotify?.("Could not submit feedback right now. Please try again.");
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Submit Feedback";
      }
    }
  }

  _renderSolutions() {
    const attempt = this.activeAnalyticsAttempt;
    const test = this.activeAnalyticsTest;
    if (!attempt || !test) return;

    const solLang = normalizeLanguageCode(this.analyticsLang || CONFIG.features.defaultLanguage || "en");
    this.analyticsLang = solLang;
    const copy = getAnalyticsUiCopy();
    const searchNorm = String(this.analyticsSearchQuery || "").trim().toLowerCase();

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
      { key: "all", label: copy.filters.all },
      { key: "correct", label: copy.filters.correct },
      { key: "incorrect", label: copy.filters.incorrect },
      { key: "unattempted", label: copy.filters.unattempted },
      { key: "bookmarked", label: copy.filters.bookmarked }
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
      if (this.solutionFilter === "bookmarked" && !item.bookmarked) return false;
      if (this.solutionFilter !== "all" && this.solutionFilter !== "bookmarked" && item.response.outcome !== this.solutionFilter) {
        return false;
      }
      if (searchNorm) {
        const locActive = getLocalizedQuestionData(item.question, solLang, { testId: test.id });
        const locEn = solLang === "en" ? locActive : getLocalizedQuestionData(item.question, "en", { testId: test.id });
        const hay = `${item.index} q${item.index} ${locActive.prompt} ${(locActive.options || []).join(" ")} ${locActive.explanation} ${locEn.prompt} ${(locEn.options || []).join(" ")} ${locEn.explanation}`.toLowerCase();
        if (!hay.includes(searchNorm)) return false;
      }
      return true;
    });

    this.dom.solutionsList.innerHTML = "";
    if (!filtered.length) {
      this.dom.solutionsList.innerHTML = `
        <div class="surface-card solution-card">
          <p class="muted-text">${copy.noMatchingQuestions}</p>
        </div>
      `;
      return;
    }

    this._solutionsTranslateAbort?.abort();
    this._solutionsTranslateAbort = null;
    this._solutionsRenderToken = (this._solutionsRenderToken || 0) + 1;
    const solToken = this._solutionsRenderToken;

    const pendingTranslations = [];

    filtered.forEach(({ index, question, response, bookmarked }) => {
      const card = document.createElement("article");
      card.className = "surface-card solution-card";

      const badgeMap = {
        correct: `<span class="badge badge-emerald">${copy.solBadges.correct}</span>`,
        incorrect: `<span class="badge badge-rose">${copy.solBadges.incorrect}</span>`,
        unattempted: `<span class="badge badge-neutral">${copy.solBadges.unattempted}</span>`
      };

      const loc = getLocalizedQuestionData(question, solLang, { testId: test.id });
      const stemText = loc.prompt;
      const options = loc.options;
      const explanation = loc.explanation;
      const fallbackBadgeHtml = loc.needsTranslation
        ? `<span class="cbt-sol-fallback-note is-translating"><span class="tr-spinner" aria-hidden="true"></span>${copy.translating}</span>`
        : loc.usedFallback
          ? `<span class="cbt-sol-fallback-note">${copy.showingFallback(getLanguageMeta(loc.actualLang).label, getLanguageMeta(loc.requestedLang).label)}</span>`
          : "";

      card.innerHTML = `
        <div class="solution-card-head">
          <div class="q-meta-left">
            <strong class="mono-num">Q${index}</strong>
            ${badgeMap[response.outcome] || ""}
            <span class="marks-pill mono-num">${copy.solTimePrefix} ${response.timeSpentSeconds || 0}s</span>
            ${fallbackBadgeHtml}
          </div>
          <button type="button" class="bookmark-btn" aria-pressed="${bookmarked}" ${CONFIG.features.enableBookmarks ? "" : "hidden"}>
            <svg viewBox="0 0 20 20" fill="none" class="icon-18" aria-hidden="true">
              <path d="M5.5 3.5H14.5C15.05 3.5 15.5 3.95 15.5 4.5V16.8L10 13.4L4.5 16.8V4.5C4.5 3.95 4.95 3.5 5.5 3.5Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>
            </svg>
            <span>${bookmarked ? copy.bookmarked : copy.bookmark}</span>
          </button>
        </div>
        <div class="di-visual-wrap sol-di-visuals" hidden></div>
        <p class="question-stem" style="margin:0; font-size:1.02rem;"></p>
        <div class="solution-options"></div>
        <div class="explanation-box">
          <strong>${copy.explanation}</strong>
          <div class="explanation-text"></div>
        </div>
      `;

      const solVisuals = card.querySelector(".sol-di-visuals");
      const solHasDi = renderQuestionVisuals(solVisuals, question, loc.actualLang);
      card.classList.toggle("has-di-visual", solHasDi);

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
            noteEl.textContent = copy.showingFallback(getLanguageMeta(item.actualLang).label, getLanguageMeta(solLang).label);
            if (res?.reason === "rate-limited" || res?.reason === "offline" || res?.reason === "network-or-cors") {
              // Avoid hammering further items in the list once rate-limited/offline
              const idx = pendingTranslations.indexOf(item);
              for (let j = idx + 1; j < pendingTranslations.length; j += 1) {
                const remNote = pendingTranslations[j].card.querySelector(".cbt-sol-fallback-note");
                if (remNote) {
                  remNote.classList.remove("is-translating");
                  remNote.textContent = copy.showingFallback(
                    getLanguageMeta(pendingTranslations[j].actualLang).label,
                    getLanguageMeta(solLang).label
                  );
                }
              }
              break;
            }
          }
        }
      })();
    }
  }

  /* -----------------------------------------------------------------------
   * Unified CBT Solution Viewer (Both SSC & Railway + Single-Q Re-attempt)
   * --------------------------------------------------------------------- */
  _syncSolutionUiMode(enabled) {
    const viewEl = this.dom.viewExam;
    if (viewEl) {
      if (enabled) {
        viewEl.setAttribute("data-solution-mode", "true");
      } else {
        viewEl.removeAttribute("data-solution-mode");
      }
    }
    document.body.classList.toggle("is-solution-cbt", Boolean(enabled));

    if (this.dom.solBackToScorecardBtn) this.dom.solBackToScorecardBtn.hidden = !enabled;
    if (this.dom.solFooterActions) this.dom.solFooterActions.hidden = !enabled;
    if (this.dom.drawerBackToScorecardBtn) this.dom.drawerBackToScorecardBtn.hidden = !enabled;

    if (this.dom.examSubmitBtn) this.dom.examSubmitBtn.hidden = enabled;
    if (this.dom.examPauseBtn) this.dom.examPauseBtn.hidden = enabled;
    if (this.dom.examTimerBox) this.dom.examTimerBox.hidden = enabled;
    if (this.dom.railTimerWrap) this.dom.railTimerWrap.hidden = enabled;
    if (this.dom.railReportBtn) this.dom.railReportBtn.hidden = enabled;
    if (this.dom.drawerSubmitBtn) this.dom.drawerSubmitBtn.hidden = enabled;
    if (this.dom.railQuestionPaperBtn) this.dom.railQuestionPaperBtn.hidden = enabled;
    if (this.dom.railInstructionsBtn) this.dom.railInstructionsBtn.hidden = enabled;
    if (this.dom.sscFooterSubmitBtn) this.dom.sscFooterSubmitBtn.hidden = enabled;
    if (enabled) {
      if (this.dom.sscSubmitSectionBtn) this.dom.sscSubmitSectionBtn.hidden = true;
      if (this.dom.drawerSubmitSectionBtn) this.dom.drawerSubmitSectionBtn.hidden = true;
      if (this.dom.sscSectionTabsBar) this.dom.sscSectionTabsBar.hidden = true;
      if (this.dom.sscSectionProgressBadge) this.dom.sscSectionProgressBadge.hidden = true;
      if (this.dom.railTimerSectionTag) this.dom.railTimerSectionTag.hidden = true;
    }

    if (!enabled) {
      if (this.dom.solSectionTabsBar) this.dom.solSectionTabsBar.hidden = true;
      if (this.dom.solSectionProgressBadge) this.dom.solSectionProgressBadge.hidden = true;
      if (this.dom.solSubjectTag) this.dom.solSubjectTag.hidden = true;
      if (this.dom.solStatusBadge) this.dom.solStatusBadge.hidden = true;
      if (this.dom.solExplanationCard) this.dom.solExplanationCard.hidden = true;
      if (this.dom.solPracticeHint) this.dom.solPracticeHint.hidden = true;
      if (!this.session) {
        document.body.classList.remove("is-railway-cbt", "is-ssc-cbt");
        if (viewEl) {
          delete viewEl.dataset.cbtMode;
          viewEl.style.removeProperty("--ssc-zoom-scale");
        }
      }
    }
  }

  openSolutionViewer(
    attempt = this.activeAnalyticsAttempt,
    test = this.activeAnalyticsTest,
    { historyMode = "push", initialIndex = 0, initialSectionIndex = null, initialLang = null } = {}
  ) {
    if (!attempt || !test || !Array.isArray(test.questions) || !test.questions.length) {
      this.dom.analyticsSolutionsSection?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }

    this.activeAnalyticsAttempt = attempt;
    this.activeAnalyticsTest = test;
    this._stopTimer();
    const { isRailway, isSsc } = this._applyCbtLayoutMode(test);
    const safeResponses = Array.isArray(attempt.responses) ? attempt.responses : [];

    const items = test.questions.map((q, idx) => {
      const resp =
        safeResponses.find((r) => String(r.questionId) === String(q.id)) ||
        safeResponses[idx] ||
        null;
      const rawSel = resp?.selectedIndex;
      const userSelectedIndex =
        rawSel !== null && rawSel !== undefined && Number.isInteger(Number(rawSel)) ? Number(rawSel) : null;
      const correctIndex = Number(q.correctIndex ?? q.answer ?? 0);
      let officialOutcome = "unattempted";
      if (userSelectedIndex !== null) {
        officialOutcome = userSelectedIndex === correctIndex ? "correct" : "incorrect";
      }
      return {
        index: idx,
        question: q,
        userSelectedIndex,
        correctIndex,
        officialOutcome,
        timeSpentSeconds: Math.max(0, Number(resp?.timeSpentSeconds || 0))
      };
    });

    const sections = this._buildSolutionSections(test, items);
    let activeSecIdx =
      initialSectionIndex !== null &&
      Number.isInteger(Number(initialSectionIndex)) &&
      sections[Number(initialSectionIndex)]
        ? Number(initialSectionIndex)
        : -1;
    let startIdx = Math.max(0, Math.min(items.length - 1, Number(initialIndex) || 0));
    if (activeSecIdx < 0) {
      activeSecIdx = Math.max(
        0,
        sections.findIndex((sec) => sec.indices.includes(startIdx))
      );
    } else if (!sections[activeSecIdx].indices.includes(startIdx)) {
      startIdx = sections[activeSecIdx].indices[0] ?? 0;
    }
    const resolvedLang = normalizeLanguageCode(
      initialLang || this.analyticsLang || attempt.language || CONFIG.features.defaultLanguage || "en"
    );

    this.solutionSession = {
      attempt,
      test,
      isRailway,
      isSsc,
      rules: getTestRules(test),
      lang: resolvedLang,
      items,
      sections,
      activeSectionIndex: activeSecIdx,
      currentIndex: startIdx,
      reattempts: new Map()
    };

    if (this.dom.examBrandBadge) this.dom.examBrandBadge.textContent = CONFIG.branding.appName;
    if (this.dom.examTestTitle) this.dom.examTestTitle.textContent = test.title || "Mock Test";
    if (this.dom.examLangSelect) {
      this.dom.examLangSelect.hidden = !CONFIG.features.enableBilingual;
    }
    if (this.dom.examBookmarkBtn) {
      this.dom.examBookmarkBtn.hidden = !CONFIG.features.enableBookmarks;
    }

    this._syncSolutionUiMode(true);
    this._setActiveTestCopyProtection(true, { mode: "solution" });
    const savedHidden = this._readInlinePalettePref();
    this.dom.examWorkspace?.classList.toggle(
      "is-palette-collapsed",
      Boolean(this._isInlinePaletteViewport() && savedHidden)
    );
    this.dom.questionPaletteDrawer?.classList.remove("open");
    this.dom.paletteBackdrop?.classList.remove("open");
    this.dom.examPauseOverlay.hidden = true;
    this.dom.submitModal.hidden = true;

    this._syncSolutionSectionTabs();
    this._renderSolutionQuestion(true);
    this._renderSolutionPalette();
    this._syncPaletteToggleUI();
    this._persistReviewContext("solutions");
    this.onNavigateView("solutions", {
      historyMode,
      testId: test.id,
      attemptId: attempt.attemptId || attempt.id || null
    });
  }

  _buildSolutionSections(test, items) {
    // Keep Railway mocks & mixed sets in their standard unified flow (no SSC-style section splitting/locks)
    if (this._isRailwayTest(test) || test?.isMixed) {
      return [
        {
          sectionIndex: 0,
          partLabel: test?.part || "FULL MOCK",
          sectionName: String(test?.subject || test?.title || "All Questions"),
          indices: items.map((_, i) => i)
        }
      ];
    }
    const groups = new Map();
    const orderKeys = [];
    const normKey = (s) =>
      String(s || "")
        .trim()
        .toLowerCase()
        .replace(/&/g, "and")
        .replace(/\s+/g, " ");

    items.forEach((item, idx) => {
      const rawSec = String(item.question?.section || item.question?.subject || "").trim();
      if (!rawSec) return;
      const key = normKey(rawSec);
      if (!groups.has(key)) {
        groups.set(key, { key, name: rawSec, indices: [] });
        orderKeys.push(key);
      }
      groups.get(key).indices.push(idx);
    });

    const explicitSecs = Array.isArray(test.sections) ? test.sections : [];
    if (orderKeys.length >= 2) {
      const used = new Set();
      const ordered = [];
      explicitSecs.forEach((sec) => {
        const k = normKey(sec.sectionName || sec.name || "");
        if (k && groups.has(k) && !used.has(k)) {
          used.add(k);
          const g = groups.get(k);
          ordered.push({
            sectionIndex: ordered.length,
            partLabel: sec.partLabel || `PART-${String.fromCharCode(65 + ordered.length)}`,
            sectionName: String(sec.sectionName || sec.name || g.name),
            indices: g.indices
          });
        }
      });
      orderKeys.forEach((k) => {
        if (used.has(k)) return;
        const g = groups.get(k);
        ordered.push({
          sectionIndex: ordered.length,
          partLabel: `PART-${String.fromCharCode(65 + ordered.length)}`,
          sectionName: g.name,
          indices: g.indices
        });
      });
      return ordered;
    }

    if (explicitSecs.length >= 2) {
      const out = [];
      explicitSecs.forEach((sec, idx) => {
        const start = Math.max(0, Number(sec.startIndex ?? (Number(sec.startQuestion) - 1 || 0)));
        const end = Math.min(items.length - 1, Number(sec.endIndex ?? (Number(sec.endQuestion) - 1 || start)));
        const indices = [];
        for (let i = start; i <= end; i += 1) indices.push(i);
        if (indices.length) {
          out.push({
            sectionIndex: out.length,
            partLabel: sec.partLabel || `PART-${String.fromCharCode(65 + idx)}`,
            sectionName: String(sec.sectionName || sec.name || `Section ${idx + 1}`),
            indices
          });
        }
      });
      if (out.length >= 2) return out;
    }

    return [
      {
        sectionIndex: 0,
        partLabel: test.part || "PART-A",
        sectionName: String(test.subject || test.folder || "All Questions"),
        indices: items.map((_, i) => i)
      }
    ];
  }

  _getActiveSolutionSection() {
    const sess = this.solutionSession;
    if (!sess || !Array.isArray(sess.sections) || !sess.sections.length) return null;
    return sess.sections[sess.activeSectionIndex] || sess.sections[0];
  }

  _selectSolutionSection(secIdx) {
    const sess = this.solutionSession;
    if (!sess || !Array.isArray(sess.sections) || !sess.sections[secIdx]) return;
    sess.activeSectionIndex = secIdx;
    const sec = sess.sections[secIdx];
    sess.currentIndex = sec.indices[0] ?? 0;
    this._syncSolutionSectionTabs();
    this._renderSolutionQuestion(true);
    this._renderSolutionPalette();
    this._persistReviewContext("solutions");
  }

  _goToSolutionRelative(delta) {
    const sess = this.solutionSession;
    if (!sess) return;
    const activeSec = this._getActiveSolutionSection();
    if (!activeSec || !activeSec.indices.length) {
      this._jumpSolutionQuestion(sess.currentIndex + delta);
      return;
    }
    const pos = activeSec.indices.indexOf(sess.currentIndex);
    const nextPos = pos + delta;
    if (nextPos < 0 || nextPos >= activeSec.indices.length) return;
    this._jumpSolutionQuestion(activeSec.indices[nextPos]);
  }

  _syncSolutionSectionTabs() {
    const sess = this.solutionSession;
    if (!sess) return;
    const { sections, activeSectionIndex } = sess;
    const activeSec = sections[activeSectionIndex] || sections[0];
    const isMulti = sections.length > 1;

    if (this.dom.sscPartBadge && activeSec) {
      this.dom.sscPartBadge.textContent = activeSec.partLabel || "PART-A";
    }
    if (this.dom.sscPartSectionName && activeSec) {
      this.dom.sscPartSectionName.textContent = activeSec.sectionName;
    }
    if (this.dom.railActiveSectionTab && activeSec) {
      this.dom.railActiveSectionTab.textContent = activeSec.sectionName;
    }
    if (this.dom.railPaletteSectionName && activeSec) {
      this.dom.railPaletteSectionName.textContent = isMulti
        ? `${activeSec.sectionName}`
        : activeSec.sectionName;
    }
    if (this.dom.solSectionProgressBadge) {
      this.dom.solSectionProgressBadge.textContent = `Section ${activeSectionIndex + 1} of ${sections.length}`;
      this.dom.solSectionProgressBadge.hidden = !isMulti;
    }
    if (this.dom.solSectionTabsBar && this.dom.solSectionTabsList) {
      this.dom.solSectionTabsBar.hidden = !isMulti;
      this.dom.solSectionTabsList.innerHTML = "";
      if (isMulti) {
        sections.forEach((sec, idx) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `sol-sec-tab${idx === activeSectionIndex ? " active" : ""}`;
          btn.setAttribute("aria-pressed", String(idx === activeSectionIndex));
          btn.dataset.solSectionIndex = String(idx);
          btn.innerHTML = `<span>${sec.sectionName}</span><span class="sol-sec-tab-count mono-num">${sec.indices.length}</span>`;
          btn.addEventListener("click", () => this._selectSolutionSection(idx));
          this.dom.solSectionTabsList.appendChild(btn);
        });
      }
    }
  }

  closeSolutionViewer({ navigate = true } = {}) {
    this._questionTranslateAbort?.abort();
    this._questionTranslateAbort = null;
    this.solutionSession = null;
    if (!this.session) {
      this._setActiveTestCopyProtection(false);
    } else if (this.dom.viewExam) {
      this.dom.viewExam.removeAttribute("data-reattempt-active");
    }
    this._syncSolutionUiMode(false);
    this.dom.questionPaletteDrawer?.classList.remove("open");
    this.dom.paletteBackdrop?.classList.remove("open");

    if (navigate) {
      if (this.activeAnalyticsAttempt && this.activeAnalyticsTest) {
        this._persistReviewContext("analytics");
        this.showAnalytics(this.activeAnalyticsAttempt, this.activeAnalyticsTest, { historyMode: "replace" });
      } else {
        this.clearReviewContext();
        this.onNavigateView("dashboard", { historyMode: "replace" });
      }
    }
  }

  _jumpSolutionQuestion(index) {
    if (!this.solutionSession) return;
    if (index < 0 || index >= this.solutionSession.items.length) return;
    const ownerSecIdx = this.solutionSession.sections.findIndex((s) => s.indices.includes(index));
    if (ownerSecIdx >= 0 && ownerSecIdx !== this.solutionSession.activeSectionIndex) {
      this.solutionSession.activeSectionIndex = ownerSecIdx;
      this._syncSolutionSectionTabs();
    }
    this.solutionSession.currentIndex = index;
    this._renderSolutionQuestion(true);
    this._renderSolutionPalette();
    this._persistReviewContext("solutions");
  }

  _toggleSingleQuestionReattempt() {
    if (!this.solutionSession) return;
    const idx = this.solutionSession.currentIndex;
    const existing = this.solutionSession.reattempts.get(idx);

    if (existing?.active && !existing.checked) {
      // Cancel waiting re-attempt back to official solution view
      this.solutionSession.reattempts.delete(idx);
    } else {
      // Start fresh ephemeral single-question practice attempt
      this.solutionSession.reattempts.set(idx, {
        active: true,
        pickedIndex: null,
        checked: false
      });
    }
    this._renderSolutionQuestion(false);
  }

  _renderSolutionQuestion(animate = true) {
    const sess = this.solutionSession;
    if (!sess) return;
    const { test, currentIndex, lang, items, reattempts } = sess;
    const item = items[currentIndex];
    if (!item) return;

    const { question, userSelectedIndex, correctIndex, officialOutcome, timeSpentSeconds } = item;
    const reattempt = reattempts.get(currentIndex) || null;
    const isReattemptActive = Boolean(reattempt?.active);
    const isPracticeWaiting = Boolean(isReattemptActive && !reattempt.checked);
    const isPracticeChecked = Boolean(isReattemptActive && reattempt.checked);

    if (this.dom.viewExam) {
      if (isReattemptActive) {
        this.dom.viewExam.setAttribute("data-reattempt-active", "true");
      } else {
        this.dom.viewExam.removeAttribute("data-reattempt-active");
      }
    }

    const activeSec = this._getActiveSolutionSection();
    const secTotal = activeSec?.indices?.length || items.length;
    const posInSec = activeSec?.indices ? activeSec.indices.indexOf(currentIndex) : currentIndex;
    const isMultiSec = (sess.sections?.length || 0) > 1;

    if (this.dom.examQNumCircle) {
      this.dom.examQNumCircle.textContent = String(currentIndex + 1);
    }
    if (this.dom.examMobileQHeading) {
      this.dom.examMobileQHeading.textContent = `Question No. ${currentIndex + 1}`;
    }
    if (this.dom.examQCounter) {
      this.dom.examQCounter.textContent = isMultiSec && posInSec >= 0
        ? `Section Q${posInSec + 1} of ${secTotal} (Q${currentIndex + 1})`
        : `Question No. ${currentIndex + 1} of ${items.length}`;
    }
    if (this.dom.examQMarks) {
      this.dom.examQMarks.hidden = true;
    }
    if (this.dom.railQuestionTime) {
      this.dom.railQuestionTime.textContent = formatTimeMMSS(timeSpentSeconds);
    }

    if (this.dom.solSubjectTag) {
      const qSub = String(question.section || question.subject || question.topic || test.subject || test.folder || "").trim();
      this.dom.solSubjectTag.textContent = qSub;
      this.dom.solSubjectTag.hidden = !qSub;
    }

    if (this.dom.solStatusBadge) {
      if (isPracticeWaiting) {
        this.dom.solStatusBadge.textContent = "Practice Re-attempt";
        this.dom.solStatusBadge.className = "badge badge-amber sol-status-badge";
      } else if (isPracticeChecked) {
        const practiceCorrect = reattempt.pickedIndex === correctIndex;
        this.dom.solStatusBadge.textContent = practiceCorrect ? "Re-attempt: Correct" : "Re-attempt: Incorrect";
        this.dom.solStatusBadge.className = `badge ${practiceCorrect ? "badge-emerald" : "badge-rose"} sol-status-badge`;
      } else if (officialOutcome === "correct") {
        this.dom.solStatusBadge.textContent = "Correct";
        this.dom.solStatusBadge.className = "badge badge-emerald sol-status-badge";
      } else if (officialOutcome === "incorrect") {
        this.dom.solStatusBadge.textContent = "Incorrect";
        this.dom.solStatusBadge.className = "badge badge-rose sol-status-badge";
      } else {
        this.dom.solStatusBadge.textContent = "Unattempted";
        this.dom.solStatusBadge.className = "badge badge-neutral sol-status-badge";
      }
      this.dom.solStatusBadge.hidden = false;
    }

    const activeLang = CONFIG.features.enableBilingual ? normalizeLanguageCode(lang) : "en";
    if (this.dom.examLangSelect) this.dom.examLangSelect.value = activeLang;
    if (this.dom.railLangSelect) this.dom.railLangSelect.value = activeLang;

    this._syncBookmarkButton(test.id, question.id);

    const loc = getLocalizedQuestionData(question, activeLang, { testId: test.id });
    const renderLang = loc.actualLang;

    this._questionTranslateAbort?.abort();
    this._questionTranslateAbort = null;
    this._questionRenderToken = (this._questionRenderToken || 0) + 1;
    const renderToken = this._questionRenderToken;

    this.dom.examQuestionStage?.classList.remove("is-compact-fit", "is-ultra-fit");
    this.dom.examOptionsList?.classList.remove("is-options-grid-2col");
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
    const hasDiVisual = renderQuestionVisuals(this.dom.examQuestionVisuals, question, renderLang);
    this.dom.examQuestionStage?.classList.toggle("has-di-visual", hasDiVisual);
    renderMathAwareText(this.dom.examQuestionStem, loc.prompt);

    const options = loc.options || [];
    this.dom.examOptionsList.innerHTML = "";
    options.forEach((optText, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";

      let optClasses = "option-card";
      let badgeHtml = "";

      if (isPracticeWaiting) {
        optClasses += " is-sol-practice";
      } else if (isPracticeChecked) {
        optClasses += " is-sol-review";
        const isCorrectOpt = idx === correctIndex;
        const isPickedOpt = idx === reattempt.pickedIndex;
        if (isCorrectOpt) {
          optClasses += " is-sol-correct";
          badgeHtml = isPickedOpt
            ? `<span class="sol-opt-tag is-correct">&#10003; Correct &bull; Practice Pick</span>`
            : `<span class="sol-opt-tag is-correct">&#10003; Correct Answer</span>`;
        } else if (isPickedOpt) {
          optClasses += " is-sol-wrong";
          badgeHtml = `<span class="sol-opt-tag is-wrong">&#10005; Your Practice Pick</span>`;
        }
      } else {
        optClasses += " is-sol-review";
        const isCorrectOpt = idx === correctIndex;
        const isUserOpt = idx === userSelectedIndex;
        if (isCorrectOpt) {
          optClasses += " is-sol-correct";
          badgeHtml = isUserOpt
            ? `<span class="sol-opt-tag is-correct">&#10003; Correct Answer &bull; Your Answer</span>`
            : `<span class="sol-opt-tag is-correct">&#10003; Correct Answer</span>`;
        } else if (isUserOpt) {
          optClasses += " is-sol-wrong";
          badgeHtml = `<span class="sol-opt-tag is-wrong">&#10005; Your Answer</span>`;
        }
      }

      btn.className = optClasses;
      btn.setAttribute("role", "radio");
      btn.setAttribute(
        "aria-checked",
        String(
          isPracticeChecked
            ? idx === reattempt.pickedIndex
            : isPracticeWaiting
              ? false
              : idx === userSelectedIndex
        )
      );
      if (!isPracticeWaiting) {
        btn.disabled = true;
      }

      btn.innerHTML = `
        <span class="option-letter"><span class="opt-alpha">${OPTION_LETTERS[idx]}</span><span class="opt-num">${idx + 1}.</span></span>
        <span class="option-text"></span>
        ${badgeHtml}
      `;
      const optLabel = btn.querySelector(".option-text");
      optLabel.setAttribute("lang", renderLang);
      renderMathAwareText(optLabel, optText);

      if (isPracticeWaiting) {
        btn.addEventListener("click", () => {
          if (!this.solutionSession) return;
          this.solutionSession.reattempts.set(currentIndex, {
            active: true,
            pickedIndex: idx,
            checked: true
          });
          playFeedbackTone(idx === correctIndex ? 760 : 380, 45);
          this._renderSolutionQuestion(false);
        });
      }

      this.dom.examOptionsList.appendChild(btn);
    });

    // Inline Explanation Card (hidden during unchecked single-question practice, visible otherwise)
    if (this.dom.solExplanationCard) {
      this.dom.solExplanationCard.hidden = isPracticeWaiting;
    }
    if (this.dom.solOfficialAttemptBadge) {
      let attemptNote = "Your Exam Attempt: Unattempted";
      let badgeTone = "is-neutral";
      if (userSelectedIndex !== null && OPTION_LETTERS[userSelectedIndex]) {
        const letter = OPTION_LETTERS[userSelectedIndex];
        attemptNote =
          officialOutcome === "correct"
            ? `Your Exam Attempt: Option ${letter} (Correct)`
            : `Your Exam Attempt: Option ${letter} (Incorrect)`;
        badgeTone = officialOutcome === "correct" ? "is-correct" : "is-wrong";
      }
      this.dom.solOfficialAttemptBadge.textContent = attemptNote;
      this.dom.solOfficialAttemptBadge.className = `sol-official-attempt-badge ${badgeTone}`;
      this.dom.solOfficialAttemptBadge.hidden = false;
    }
    if (this.dom.solExplanationText) {
      this.dom.solExplanationText.setAttribute("lang", renderLang);
      const expStr = String(loc.explanation || "").trim();
      renderMathAwareText(
        this.dom.solExplanationText,
        expStr || "Detailed explanation is not available for this question."
      );
    }

    if (this.dom.solReattemptBtn) {
      this.dom.solReattemptBtn.textContent = isPracticeWaiting
        ? "Show Solution"
        : isPracticeChecked
          ? "Re-attempt Again"
          : "Re-attempt Question";
    }
    if (this.dom.solPracticeHint) {
      this.dom.solPracticeHint.hidden = !isPracticeWaiting;
    }
    const activeSecForNav = this._getActiveSolutionSection();
    const navPos = activeSecForNav?.indices ? activeSecForNav.indices.indexOf(currentIndex) : currentIndex;
    const navLen = activeSecForNav?.indices ? activeSecForNav.indices.length : items.length;
    if (this.dom.solPrevBtn) {
      this.dom.solPrevBtn.disabled = navPos <= 0;
    }
    if (this.dom.solNextBtn) {
      this.dom.solNextBtn.disabled = navPos >= navLen - 1;
    }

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
          !this.solutionSession ||
          this.solutionSession.test.id !== test.id ||
          this.solutionSession.currentIndex !== currentIndex ||
          this.solutionSession.lang !== activeLang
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
          if (this.dom.solExplanationText && res.explanation) {
            this.dom.solExplanationText.setAttribute("lang", activeLang);
            renderMathAwareText(this.dom.solExplanationText, res.explanation);
          }
          if (this.dom.examLangFallbackNote) {
            this.dom.examLangFallbackNote.classList.remove("is-translating");
            this.dom.examLangFallbackNote.hidden = true;
            this.dom.examLangFallbackNote.textContent = "";
          }
        }
      });
    }

    if (animate && this.dom.examQuestionStage) {
      this.dom.examQuestionStage.classList.remove("slide-fade");
      void this.dom.examQuestionStage.offsetWidth;
      this.dom.examQuestionStage.classList.add("slide-fade");
    }
  }

  _renderSolutionPalette() {
    const sess = this.solutionSession;
    if (!sess) return;
    const { items, currentIndex } = sess;
    const activeSec = this._getActiveSolutionSection();
    const scopedIndices = activeSec?.indices?.length ? activeSec.indices : items.map((_, i) => i);
    const scopedItems = scopedIndices.map((i) => items[i]).filter(Boolean);

    const correctCount = scopedItems.filter((i) => i.officialOutcome === "correct").length;
    const incorrectCount = scopedItems.filter((i) => i.officialOutcome === "incorrect").length;
    const unattemptedCount = scopedItems.filter((i) => i.officialOutcome === "unattempted").length;

    if (this.dom.paletteSummary) {
      this.dom.paletteSummary.innerHTML = `
        <div class="pal-stat-chip">
          <span class="pal-chip-label"><span class="pal-swatch pal-sol-correct">${correctCount}</span><span>Correct</span></span>
        </div>
        <div class="pal-stat-chip">
          <span class="pal-chip-label"><span class="pal-swatch pal-sol-incorrect">${incorrectCount}</span><span>Incorrect</span></span>
        </div>
        <div class="pal-stat-chip is-wide">
          <span class="pal-chip-label"><span class="pal-swatch pal-sol-unattempted">${unattemptedCount}</span><span>Unattempted</span></span>
        </div>
      `;
    }

    if (this.dom.paletteGrid) {
      this.dom.paletteGrid.innerHTML = "";
      scopedIndices.forEach((idx) => {
        const item = items[idx];
        if (!item) return;
        const statusCls = `pal-sol-${item.officialOutcome}`;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `pal-btn ${statusCls}${idx === currentIndex ? " current" : ""}`;
        btn.textContent = String(idx + 1);
        btn.setAttribute("aria-label", `Question ${idx + 1}: ${item.officialOutcome}`);
        btn.addEventListener("click", () => {
          this._jumpSolutionQuestion(idx);
          if (!this._isInlinePaletteViewport()) {
            this._togglePaletteDrawer(false);
          }
        });
        this.dom.paletteGrid.appendChild(btn);
      });
    }

    this._syncSolutionSectionTabs();
    this._syncPaletteToggleUI();
  }
}
