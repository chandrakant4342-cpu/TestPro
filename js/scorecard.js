/**
 * TestPro Official Scorecard & Mixed-Question Classifier (js/scorecard.js)
 * ---------------------------------------------------------------------------
 * Implements strict SSC and Railway CBT subject grouping, automatic mixed
 * question classification (explicit tags + topic keyword heuristics), and
 * complete scorecard metrics without inventing fake rankings or benchmarks.
 */

export const TELEGRAM_COMMUNITY_URL = "https://t.me/testproyourexampartner";
export const TELEGRAM_COMMUNITY_SHORT = "t.me/testproyourexampartner";

export const SSC_SUBJECTS = [
  "General Intelligence & Reasoning",
  "Quantitative Aptitude (Maths)",
  "General Awareness & GK",
  "English Comprehension"
];

export const RAILWAY_SUBJECTS = [
  "General Awareness & Current Affairs",
  "Mathematics",
  "General Intelligence & Reasoning",
  "General Science & Technical"
];

const SCIENCE_RE =
  /\b(physics|chemistry|biology|si unit|unit of|newton|joule|watt|ohm|ohm's|resistors?|resistance|voltage|current|ampere|kinetic energy|potential energy|momentum|impulse|friction|velocity|acceleration|celsius|fahrenheit|heat energy|specific heat|lever|mechanical advantage|velocity ratio|relative density|weight|mass|gravity|gravitational|atoms?|atomic number|elements?|periodic table|isotopes?|valency|cells?|mitochondria|photosynthesis|enzymes?|vitamins?|hormones?|blood|acids?|bases?|ph\b|metals?|alloys?|mirrors?|lens|lenses|refraction|reflection|wavelength|frequency|bacteria|virus|chemical|molecules?|protons?|electrons?)\b/i;

const MATH_RE =
  /\b(algebra|geometry|trigonometry|sin\b|cos\b|tan\b|cot\b|sec\b|cosec\b|profit|loss|discount|ratio|proportion|percentages?|percent|average|arithmetic mean|median|mode|range|standard deviation|variance|skew|scatter|correlation|simple interest|compound interest|time and work|pipes?|cistern|boats?|stream|trains?|speed|distance|lcm|hcf|remainder|perimeter|area|volume|chords?|radius|diameter|circle|triangle|rectangle|cube|cylinder|sphere|arithmetic progression|polynomial|equation|x\^2|x\^3|1\/x|freight loading|maintenance budget|pie chart|data interpretation|data sufficiency|tickets sold|male passenger|female passenger|batch of \d+ candidates)\b/i;

const REASONING_RE =
  /\b(syllogisms?|statement(?:s)?\s*(?:and|&|[-–/])\s*(?:conclusions?|assumptions?|arguments?|courses?\s+of\s+action)|conclusion(?:s)?\s+(?:follow|follows|logically)|course of action|assertion\s*(?:and|&)\s*reason|coding|decoding|blood relations?|analog(?:y|ies)|series|venn|puzzles?|seating|circular table|facing the centre|directions?|north|south|east|west|mirror image|water image|dice|calendar|clock|odd one out|missing number|alphabet|alphabetical|logical|ranked|row of)\b/i;

const ENGLISH_RE =
  /\b(synonyms?|antonyms?|idioms?|phrases?|reading comprehension|passage|grammar|active voice|passive voice|narration|direct speech|indirect speech|spellings?|misspelt|one[- ]word substitution|cloze|error spotting|fill in the blanks?|prepositions?|conjunctions?|nouns?|pronouns?|adjectives?|adverbs?|vocabulary)\b/i;

const GA_RE =
  /\b(constitution|polity|articles?|schedules?|amendments?|parliament|lok sabha|rajya sabha|president|prime minister|supreme court|governor|panchayat|fundamental rights?|directive principles?|constituent assembly|history|dynast(?:y|ies)|mughal|maurya|gupta|harappa|indus valley|gandhi|revolt|freedom|geography|rivers?|mountains?|monsoon|soil|plateau|latitude|longitude|climate|economy|economics|rbi|gdp|inflation|budget|fiscal|gst|five[- ]year|current affairs|schemes?|yojana|awards?|nobel|olympic|summits?|ministr(?:y|ies)|railway zones?|census|static gk|national parks?|biosphere|dance|festivals?)\b/i;

const RAILWAY_MODE_RE = /\b(railway|rrb|rrc|ntpc|station\s*master|group\s*d|alp|technician)\b/i;
const SSC_MODE_RE = /\b(ssc|cgl|chsl|mts|cpo|gd|steno)\b/i;
const UP_POLICE_RE = /\b(up[\s_-]*police|upsi|upprpb|up[\s_-]*constable)\b/i;

export function isUpPoliceTest(testOrMeta) {
  if (!testOrMeta || typeof testOrMeta !== "object") {
    return typeof testOrMeta === "string" ? UP_POLICE_RE.test(testOrMeta) : false;
  }
  const folderKey = String(
    testOrMeta.examFolder || testOrMeta.parentFolder || testOrMeta.folder || ""
  )
    .trim()
    .toLowerCase();
  if (folderKey === "up-police") return true;
  const sourcePath = String(testOrMeta._sourcePath || testOrMeta.sourcePath || "").toLowerCase();
  if (sourcePath.includes("/up-police/")) return true;
  const combined = [
    testOrMeta.examCategory,
    testOrMeta.examType,
    testOrMeta.exam,
    testOrMeta.category,
    testOrMeta.targetFolder,
    testOrMeta.examLabel,
    testOrMeta.testTitle,
    testOrMeta.title,
    testOrMeta.test_title
  ]
    .filter(Boolean)
    .join(" ");
  return UP_POLICE_RE.test(combined);
}

export function hasNoNegativeMarking(testOrMeta) {
  if (!testOrMeta) return false;
  if (typeof testOrMeta === "string") return UP_POLICE_RE.test(testOrMeta);
  if (testOrMeta.negative_marking_enabled === false || testOrMeta.negativeMarkingEnabled === false) {
    return true;
  }
  if (
    testOrMeta.negative_marking !== undefined &&
    testOrMeta.negative_marking !== null &&
    testOrMeta.negative_marking !== "" &&
    Number(testOrMeta.negative_marking) === 0
  ) {
    return true;
  }
  return isUpPoliceTest(testOrMeta);
}

export function detectExamMode(testOrHint) {
  if (typeof testOrHint === "string") {
    return RAILWAY_MODE_RE.test(testOrHint) ? "railway" : "ssc";
  }
  const combined = [
    testOrHint?.examCategory,
    testOrHint?.examType,
    testOrHint?.exam,
    testOrHint?.section,
    testOrHint?.category,
    testOrHint?.folder,
    testOrHint?.subSection,
    testOrHint?.testTitle,
    testOrHint?.title
  ]
    .filter(Boolean)
    .join(" ");
  if (RAILWAY_MODE_RE.test(combined)) {
    return "railway";
  }
  if (SSC_MODE_RE.test(combined)) {
    return "ssc";
  }
  return "ssc";
}

export function isFullMockTest(testOrHint, totalQuestions = 0) {
  if (Number(totalQuestions) >= 80) return true;
  if (!testOrHint || typeof testOrHint !== "object") return false;
  const hay = [
    testOrHint.folder,
    testOrHint.subSection,
    testOrHint.group,
    testOrHint.category,
    testOrHint.stage,
    testOrHint.testTitle,
    testOrHint.title
  ]
    .filter(Boolean)
    .join(" ");
  return /\bfull[\s_-]*mock\b|\bfull[\s_-]*length\b/i.test(hay);
}

export function buildScorecardPdfFilename(candidateName = "Candidate", testTitle = "Mock_Test") {
  const sanitize = (v, fallback) => {
    const clean = String(v || "")
      .trim()
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
    return clean || fallback;
  };
  const stu = sanitize(candidateName, "Candidate");
  const tst = sanitize(testTitle, "Mock_Test");
  return `TestPro_Scorecard_${stu}_${tst}`;
}

export function getSubjectStructureForMode(examMode = "ssc") {
  return detectExamMode(examMode) === "railway" ? [...RAILWAY_SUBJECTS] : [...SSC_SUBJECTS];
}

export function classifyQuestionSubject(item, examMode = "ssc") {
  const mode = detectExamMode(examMode);
  const tag = String(item?.subject || item?.section || item?.topic || "").trim().toLowerCase();
  const promptText = String(
    item?.question ||
      item?.prompt ||
      item?.question_en ||
      item?.en?.prompt ||
      item?.question_hi ||
      item?.hi?.prompt ||
      ""
  ).trim();

  // 1. Explicit exact/clean subject tags first
  if (tag) {
    if (mode === "railway") {
      if (tag === "general science & technical" || tag === "general science" || tag === "science") {
        return "General Science & Technical";
      }
      if (
        tag === "mathematics" ||
        tag === "maths" ||
        tag === "math" ||
        tag === "quantitative aptitude" ||
        tag === "data analysis & interpretation" ||
        tag === "data interpretation"
      ) {
        return "Mathematics";
      }
      if (
        tag.includes("reasoning") ||
        tag.includes("intelligence") ||
        tag.includes("logical") ||
        tag.includes("mental")
      ) {
        return "General Intelligence & Reasoning";
      }
      if (
        tag === "general awareness & current affairs" ||
        tag === "general awareness" ||
        tag.includes("polity") ||
        tag.includes("history") ||
        tag.includes("geography") ||
        tag.includes("econom") ||
        tag.includes("static") ||
        tag.includes("current affairs") ||
        tag === "gk"
      ) {
        return "General Awareness & Current Affairs";
      }
      if (tag.includes("basic science") && tag.includes("math")) {
        return SCIENCE_RE.test(promptText) ? "General Science & Technical" : "Mathematics";
      }
      if (tag.includes("science") || tag.includes("technical")) {
        return "General Science & Technical";
      }
    } else {
      if (tag === "english comprehension" || tag.includes("english")) {
        return "English Comprehension";
      }
      if (
        tag === "quantitative aptitude (maths)" ||
        tag.includes("quant") ||
        tag.includes("math") ||
        tag.includes("data interpretation") ||
        tag.includes("data analysis")
      ) {
        return "Quantitative Aptitude (Maths)";
      }
      if (
        tag.includes("reasoning") ||
        tag.includes("intelligence") ||
        tag.includes("logical") ||
        tag.includes("mental")
      ) {
        return "General Intelligence & Reasoning";
      }
      if (
        tag.includes("awareness") ||
        tag.includes("gk") ||
        tag.includes("polity") ||
        tag.includes("history") ||
        tag.includes("geography") ||
        tag.includes("econom") ||
        tag.includes("static") ||
        tag.includes("current affairs") ||
        tag.includes("science")
      ) {
        return "General Awareness & GK";
      }
    }
  }

  // 2. Keyword & topic heuristics for mixed/untagged questions
  if (mode === "ssc" && ENGLISH_RE.test(promptText)) {
    return "English Comprehension";
  }
  if (SCIENCE_RE.test(promptText)) {
    return mode === "railway" ? "General Science & Technical" : "General Awareness & GK";
  }
  if (REASONING_RE.test(promptText)) {
    return "General Intelligence & Reasoning";
  }
  if (MATH_RE.test(promptText)) {
    return mode === "railway" ? "Mathematics" : "Quantitative Aptitude (Maths)";
  }
  if (GA_RE.test(promptText)) {
    return mode === "railway" ? "General Awareness & Current Affairs" : "General Awareness & GK";
  }

  // Fallback bucket by mode
  return mode === "railway" ? "General Awareness & Current Affairs" : "General Awareness & GK";
}

function normalizeStatus(rawStatus, item) {
  const s = String(rawStatus || item?.outcome || "").trim().toLowerCase();
  if (s === "correct" || s === "right" || s === "pass" || s === "c") return "correct";
  if (s === "incorrect" || s === "wrong" || s === "w" || s === "false") return "incorrect";
  if (s === "unattempted" || s === "skipped" || s === "skip" || s === "unanswered" || s === "u") {
    return "unattempted";
  }
  if (item && item.selectedIndex !== undefined && item.selectedIndex !== null) {
    if (item.correctIndex !== undefined && item.correctIndex !== null) {
      return Number(item.selectedIndex) === Number(item.correctIndex) ? "correct" : "incorrect";
    }
  }
  if (item && typeof item.marks === "number") {
    if (item.marks > 0) return "correct";
    if (item.marks < 0) return "incorrect";
  }
  return "unattempted";
}

export function parseMixedQuestionsInput(rawInput) {
  if (Array.isArray(rawInput)) return rawInput;
  if (rawInput && typeof rawInput === "object") {
    if (Array.isArray(rawInput.questions)) return rawInput.questions;
    if (Array.isArray(rawInput.items)) return rawInput.items;
    return [rawInput];
  }

  const text = String(rawInput || "").trim();
  if (!text) return [];

  // Try JSON array or object wrapper first
  if (text.startsWith("[") || text.startsWith("{")) {
    const parsed = JSON.parse(text);
    return parseMixedQuestionsInput(parsed);
  }

  // Line-by-line parser supporting:
  // "Subject | Question text | correct|incorrect|unattempted | marks | 25s"
  // or "[Subject] Question text (correct)"
  // or plain question text lines
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  return lines.map((line, idx) => {
    if (line.includes("|")) {
      const parts = line.split("|").map((p) => p.trim());
      const isStatusToken = (tok) =>
        /^(correct|right|incorrect|wrong|unattempted|skipped|skip|unanswered|c|w|u)$/i.test(String(tok || "").trim());

      // Format A: "Question | status | [marks] | [time]" (no explicit subject column)
      if (parts.length >= 2 && isStatusToken(parts[1])) {
        const question = parts[0];
        const status = parts[1];
        const marks = parts[2] !== undefined && parts[2] !== "" ? Number(parts[2]) : undefined;
        const timeMatch = String(parts[3] || "").match(/(\d+)/);
        return {
          id: idx + 1,
          subject: "",
          question,
          status: normalizeStatus(status, { marks }),
          marks: Number.isFinite(marks) ? marks : undefined,
          timeSpentSeconds: timeMatch ? Number(timeMatch[1]) : 0
        };
      }

      // Format B: "Subject | Question | status | [marks] | [time]"
      if (parts.length >= 3) {
        const subject = parts[0];
        const question = parts[1];
        const status = parts[2];
        const marks = parts[3] !== undefined && parts[3] !== "" ? Number(parts[3]) : undefined;
        const timeMatch = String(parts[4] || "").match(/(\d+)/);
        return {
          id: idx + 1,
          subject,
          question,
          status: normalizeStatus(status, { marks }),
          marks: Number.isFinite(marks) ? marks : undefined,
          timeSpentSeconds: timeMatch ? Number(timeMatch[1]) : 0
        };
      }

      const [first, second] = parts;
      return {
        id: idx + 1,
        subject: "",
        question: `${first} ${second || ""}`.trim(),
        status: "unattempted"
      };
    }

    let subject = "";
    let working = line;
    const tagMatch = working.match(/^\[([^\]]+)\]\s*(.+)$/);
    if (tagMatch) {
      subject = tagMatch[1].trim();
      working = tagMatch[2].trim();
    }

    let status = "unattempted";
    const statusMatch = working.match(/(?:\(|\[|\s-\s)(correct|right|incorrect|wrong|unattempted|skipped)(?:\)|\])?\s*$/i);
    if (statusMatch) {
      status = normalizeStatus(statusMatch[1]);
      working = working.slice(0, statusMatch.index).trim();
    }

    return {
      id: idx + 1,
      subject,
      question: working,
      status
    };
  });
}

export function distributeMixedQuestions(
  rawInput,
  {
    examMode = "railway",
    positiveMarks = null,
    negativeMarks = null,
    negative_marking_enabled = undefined,
    negative_marking = undefined,
    examFolder = "",
    exam = "",
    title = "",
    testTitle = "",
    cutOffPercent = 40,
    totalTimeSeconds = null,
    isFullMock = null
  } = {}
) {
  const mode = detectExamMode(examMode);
  const noNeg = hasNoNegativeMarking({
    examMode,
    negative_marking_enabled,
    negative_marking,
    examFolder,
    exam,
    title,
    testTitle
  });
  const pos =
    positiveMarks !== null && positiveMarks !== undefined && Number.isFinite(Number(positiveMarks))
      ? Number(positiveMarks)
      : mode === "railway"
        ? 1
        : 2;
  const neg = noNeg
    ? 0
    : negativeMarks !== null && negativeMarks !== undefined && Number.isFinite(Number(negativeMarks))
      ? Math.abs(Number(negativeMarks))
      : mode === "railway"
        ? 0.33
        : 0.5;

  const items = parseMixedQuestionsInput(rawInput);
  const orderedSubjects = getSubjectStructureForMode(mode);
  const bucketMap = new Map(
    orderedSubjects.map((label, idx) => [
      label,
      {
        subject: label,
        label,
        total: 0,
        correct: 0,
        incorrect: 0,
        unattempted: 0,
        attempted: 0,
        score: 0,
        maxScore: 0,
        accuracy: 0,
        timeSpentSeconds: 0,
        tone: ["blue", "teal", "indigo", "amber"][idx % 4]
      }
    ])
  );

  let derivedTimeSum = 0;
  items.forEach((rawItem) => {
    const subject = classifyQuestionSubject(rawItem, mode);
    if (!bucketMap.has(subject)) {
      bucketMap.set(subject, {
        subject,
        label: subject,
        total: 0,
        correct: 0,
        incorrect: 0,
        unattempted: 0,
        attempted: 0,
        score: 0,
        maxScore: 0,
        accuracy: 0,
        timeSpentSeconds: 0,
        tone: "violet"
      });
    }
    const b = bucketMap.get(subject);
    const status = normalizeStatus(rawItem?.status, rawItem);
    const rawItemMarks =
      rawItem?.marks !== undefined && rawItem?.marks !== null && Number.isFinite(Number(rawItem.marks))
        ? Number(rawItem.marks)
        : null;
    const itemMarks =
      rawItemMarks !== null
        ? (noNeg && rawItemMarks < 0 ? 0 : rawItemMarks)
        : status === "correct"
          ? pos
          : status === "incorrect"
            ? -neg
            : 0;
    const secSpent = Math.max(0, Number(rawItem?.timeSpentSeconds) || 0);
    derivedTimeSum += secSpent;

    b.total += 1;
    b.maxScore = Number((b.maxScore + pos).toFixed(2));
    b.timeSpentSeconds += secSpent;
    if (status === "correct") {
      b.correct += 1;
      b.attempted += 1;
    } else if (status === "incorrect") {
      b.incorrect += 1;
      b.attempted += 1;
    } else {
      b.unattempted += 1;
    }
    b.score = Number((b.score + itemMarks).toFixed(2));
  });

  let totalQuestions = 0;
  let totalCorrect = 0;
  let totalIncorrect = 0;
  let totalUnattempted = 0;
  let totalAttempted = 0;
  let totalScore = 0;
  let maxScore = 0;

  let sections = Array.from(bucketMap.values()).map((b) => {
    b.accuracy = b.attempted > 0 ? Number(((b.correct / b.attempted) * 100).toFixed(1)) : 0;
    b.scoreRatio = b.maxScore > 0 ? Math.max(0, Math.min(100, Math.round((b.score / b.maxScore) * 100))) : 0;
    totalQuestions += b.total;
    totalCorrect += b.correct;
    totalIncorrect += b.incorrect;
    totalUnattempted += b.unattempted;
    totalAttempted += b.attempted;
    totalScore += b.score;
    maxScore += b.maxScore;
    return b;
  });

  const fullMock = isFullMock !== null && isFullMock !== undefined ? Boolean(isFullMock) : totalQuestions >= 80;
  if (totalQuestions > 0) {
    if (mode === "railway") {
      // Railway: show only active sections on mini/sectional tests; on full mocks include General Science only if science questions exist
      sections = fullMock
        ? sections.filter((b) => b.subject !== "General Science & Technical" || b.total > 0)
        : sections.filter((b) => b.total > 0);
    } else if (!fullMock) {
      // SSC: show all 4 SSC sections on full mocks, or only active sections on mini/sectional tests
      const activeOnly = sections.filter((b) => b.total > 0);
      if (activeOnly.length > 0) sections = activeOnly;
    }
  }

  totalScore = Number(totalScore.toFixed(2));
  maxScore = Number(maxScore.toFixed(2));
  const overallAccuracy = totalAttempted > 0 ? Number(((totalCorrect / totalAttempted) * 100).toFixed(1)) : 0;
  const scorePercent = maxScore > 0 ? Math.max(0, Math.min(100, Number(((totalScore / maxScore) * 100).toFixed(1)))) : 0;
  const cutOffScore = Number(((maxScore * Math.max(0, Number(cutOffPercent) || 40)) / 100).toFixed(2));
  const status = maxScore > 0 && totalScore >= cutOffScore ? "QUALIFIED" : "BELOW CUT-OFF";

  return {
    examMode: mode,
    positiveMarks: pos,
    negativeMarks: neg,
    negative_marking: neg,
    negative_marking_enabled: !noNeg,
    sections,
    totalQuestions,
    correct: totalCorrect,
    incorrect: totalIncorrect,
    unattempted: totalUnattempted,
    attempted: totalAttempted,
    totalScore,
    maxScore,
    accuracy: overallAccuracy,
    scorePercent,
    cutOffPercent: Number(cutOffPercent) || 40,
    cutOffScore,
    status,
    timeSpentSeconds:
      totalTimeSeconds !== null && totalTimeSeconds !== undefined && Number.isFinite(Number(totalTimeSeconds))
        ? Math.max(0, Number(totalTimeSeconds))
        : derivedTimeSum
  };
}

export function buildOfficialScorecardModel({
  attempt,
  test,
  leaderboard = null,
  candidateName = "Candidate",
  examModeOverride = null,
  distributedOverride = null,
  positiveMarks = null,
  negativeMarks = null
} = {}) {
  const mode = detectExamMode(examModeOverride || test || attempt);
  const upPoliceFlag = isUpPoliceTest(test) || isUpPoliceTest(attempt);
  const noNeg =
    upPoliceFlag ||
    hasNoNegativeMarking(test) ||
    hasNoNegativeMarking(attempt) ||
    hasNoNegativeMarking(distributedOverride) ||
    hasNoNegativeMarking({ negativeMarks });
  const pos =
    positiveMarks !== null && positiveMarks !== undefined
      ? Number(positiveMarks)
      : Number(test?.positiveMarks ?? test?.marking?.correct ?? (mode === "railway" ? 1 : 2));
  const neg = noNeg
    ? 0
    : negativeMarks !== null && negativeMarks !== undefined
      ? Math.abs(Number(negativeMarks))
      : Math.abs(Number(test?.negativeMarks ?? test?.marking?.wrong ?? (mode === "railway" ? 0.33 : 0.5)));

  let distributed = distributedOverride;
  if (!distributed) {
    const questions = Array.isArray(test?.questions) ? test.questions : [];
    const responses = Array.isArray(attempt?.responses) ? attempt.responses : [];
    const respByQId = new Map(responses.map((r) => [String(r.questionId), r]));

    const fullMockFlag = isFullMockTest(test || attempt, questions.length);
    const parentSubjectHint = !fullMockFlag
      ? String(test?.subject || test?.subSection || test?.group || "").trim()
      : "";
    const usableParentTag =
      parentSubjectHint && !/^(sectional|full[-_\s]*mock|mock|all|mixed)$/i.test(parentSubjectHint)
        ? parentSubjectHint
        : "";

    const combinedItems = questions.map((q, idx) => {
      const resp = respByQId.get(String(q.id)) || responses[idx];
      const sel = resp?.selectedIndex;
      const ansIdx = q.correctIndex ?? q.answer;
      let status = "unattempted";
      if (sel !== null && sel !== undefined) {
        status = Number(sel) === Number(ansIdx) ? "correct" : "incorrect";
      }
      return {
        id: q.id,
        section: q.section || "",
        subject: q.subject || usableParentTag,
        topic: q.topic || "",
        question: q.question_en || q.en?.prompt || "",
        correctIndex: ansIdx,
        selectedIndex: sel,
        status,
        timeSpentSeconds: Number(resp?.timeSpentSeconds || 0)
      };
    });

    distributed = distributeMixedQuestions(combinedItems, {
      examMode: mode,
      positiveMarks: pos,
      negativeMarks: neg,
      negative_marking: neg,
      negative_marking_enabled: !noNeg,
      examFolder: test?.examFolder || attempt?.examFolder || "",
      exam: test?.exam || attempt?.exam || "",
      title: test?.title || attempt?.testTitle || "",
      totalTimeSeconds: attempt?.timeTakenSeconds ?? 0,
      isFullMock: fullMockFlag
    });
  }

  // Benchmarks strictly computed from real leaderboard rows (zero fabricated dummy users/scores)
  const lbRows = Array.isArray(leaderboard?.displayRows) ? leaderboard.displayRows : [];
  const topperScore = lbRows.length
    ? Math.max(distributed.totalScore, ...lbRows.map((r) => Number(r.score) || 0))
    : distributed.totalScore;
  const avgScore = lbRows.length
    ? Number((lbRows.reduce((s, r) => s + (Number(r.score) || 0), 0) / lbRows.length).toFixed(2))
    : distributed.totalScore;

  const rankNum = leaderboard?.rank ?? 1;
  const totalParticipants = leaderboard?.totalParticipants ?? 1;
  const percentile =
    leaderboard?.percentile !== null && leaderboard?.percentile !== undefined ? leaderboard.percentile : 100;
  const attemptRate =
    distributed.totalQuestions > 0
      ? Number(((distributed.attempted / distributed.totalQuestions) * 100).toFixed(1))
      : 0;
  const sp = Number(distributed.scorePercent || 0);
  const statusTier =
    sp >= 75
      ? "EXCELLENT"
      : sp >= 60
        ? "VERY GOOD"
        : distributed.status === "QUALIFIED"
          ? "QUALIFIED"
          : "NEEDS WORK";
  const ratingStars = sp >= 80 ? 5 : sp >= 60 ? 4 : sp >= 40 ? 3 : sp >= 20 ? 2 : 1;
  const insightText = `PERFORMANCE INSIGHT: ${distributed.accuracy}% ACCURACY • ${attemptRate}% ATTEMPT RATE • ${percentile}%ILE RANKING`;

  return {
    ...distributed,
    negative_marking: neg,
    negative_marking_enabled: !noNeg,
    isUpPolice: upPoliceFlag,
    markingSchemeLabel: noNeg ? `+${pos} • No Negative Marking (0)` : `+${pos} / -${neg}`,
    candidateName: String(candidateName || "Candidate").trim() || "Candidate",
    examLabel: upPoliceFlag ? "STATE EXAMS • UP POLICE CBT" : mode === "railway" ? "RAILWAY RRB CBT" : "SSC CGL / CHSL CBT",
    testTitle: test?.title || attempt?.testTitle || (upPoliceFlag ? "UP Police Mock Test" : mode === "railway" ? "Railway Mock Test" : "SSC Mock Test"),
    attemptId: String(attempt?.attemptId || "CUSTOM").slice(-8).toUpperCase(),
    submittedAt: attempt?.submittedAt || new Date().toISOString(),
    rankNum,
    totalParticipants,
    percentile,
    attemptRate,
    statusTier,
    ratingStars,
    insightText,
    benchmarks: {
      studentScore: distributed.totalScore,
      topperScore: Number(topperScore.toFixed(2)),
      averageScore: Number(avgScore.toFixed(2)),
      maxScore: Math.max(1, distributed.maxScore)
    },
    telegramUrl: TELEGRAM_COMMUNITY_URL,
    telegramShort: TELEGRAM_COMMUNITY_SHORT
  };
}

export function getSubjectVisualMeta(subjectLabel) {
  const s = String(subjectLabel || "").toLowerCase();
  if (s.includes("reasoning") || s.includes("intelligence")) {
    return { kind: "reasoning", bg: "#FEF3C7", fg: "#D97706", bar: "#10B981" };
  }
  if (s.includes("math") || s.includes("quant")) {
    return { kind: "math", bg: "#E0F2FE", fg: "#0284C7", bar: "#0EA5E9" };
  }
  if (s.includes("science") || s.includes("tech")) {
    return { kind: "science", bg: "#EDE9FE", fg: "#6D28D9", bar: "#6366F1" };
  }
  if (s.includes("english")) {
    return { kind: "english", bg: "#DBEAFE", fg: "#1D4ED8", bar: "#2563EB" };
  }
  return { kind: "ga", bg: "#CCFBF1", fg: "#0F766E", bar: "#14B8A6" };
}

/**
 * Generates an ISO/IEC 18004 Byte-mode QR Code boolean matrix (ECC Level L, mask 0)
 * for short URLs like https://t.me/testproyourexampartner (32 bytes -> Version 2: 25x25 or Version 3: 29x29).
 */
export function buildQrMatrixForUrl(text = TELEGRAM_COMMUNITY_URL) {
  const bytes = Array.from(new TextEncoder().encode(String(text || TELEGRAM_COMMUNITY_URL)));
  // Version 3-L holds up to 53 data codewords (55 total - 2 byte-mode header = 53 max bytes); RS ECC = 15 codewords
  const size = 29;
  const dataCodewordsCap = 55;
  const eccLen = 15;
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(Math.min(52, bytes.length), 8);
  bytes.slice(0, 52).forEach((b) => pushBits(b, 8));
  const maxDataBits = dataCodewordsCap * 8;
  pushBits(0, Math.min(4, maxDataBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (bits.length < maxDataBits) {
    pushBits(padBytes[padIdx % 2], 8);
    padIdx += 1;
  }

  const dataWords = [];
  for (let i = 0; i < dataCodewordsCap; i += 1) {
    let w = 0;
    for (let b = 0; b < 8; b += 1) w = (w << 1) | bits[i * 8 + b];
    dataWords.push(w);
  }

  // GF(256) with primitive polynomial 0x11D
  const gfExp = new Array(512);
  const gfLog = new Array(256).fill(0);
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    gfExp[i] = x;
    gfLog[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) gfExp[i] = gfExp[i - 255];
  const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : gfExp[gfLog[a] + gfLog[b]]);

  let gen = [1];
  for (let i = 0; i < eccLen; i += 1) {
    const next = new Array(gen.length + 1).fill(0);
    const root = gfExp[i];
    for (let j = 0; j < gen.length; j += 1) {
      next[j] ^= gen[j];
      next[j + 1] ^= gfMul(gen[j], root);
    }
    gen = next;
  }
  const rem = [...dataWords, ...new Array(eccLen).fill(0)];
  for (let i = 0; i < dataWords.length; i += 1) {
    const coef = rem[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j += 1) {
        rem[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  const allWords = [...dataWords, ...rem.slice(dataWords.length)];
  const streamBits = [];
  allWords.forEach((w) => {
    for (let b = 7; b >= 0; b -= 1) streamBits.push((w >> b) & 1);
  });
  for (let i = 0; i < 7; i += 1) streamBits.push(0); // Version 3 remainder bits

  const mat = Array.from({ length: size }, () => new Array(size).fill(null));
  const reserved = Array.from({ length: size }, () => new Array(size).fill(false));
  const setFunc = (r, c, val) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      mat[r][c] = Boolean(val);
      reserved[r][c] = true;
    }
  };
  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const rr = r0 + dr;
        const cc = c0 + dc;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(rr, cc, inOuter && (onBorder || inCore));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Version 3 alignment pattern at (22, 22) -> 5x5 block
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
      setFunc(22 + dr, 22 + dc, dark);
    }
  }

  for (let i = 8; i < size - 8; i += 1) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }
  setFunc(size - 8, 8, true); // Dark module

  // Reserve format info cells
  for (let i = 0; i <= 8; i += 1) {
    if (!reserved[8][i]) reserved[8][i] = true;
    if (!reserved[i][8]) reserved[i][8] = true;
  }
  for (let i = size - 8; i < size; i += 1) reserved[8][i] = true;
  for (let i = size - 7; i < size; i += 1) reserved[i][8] = true;

  // Zigzag placement + mask 0 ((r + c) % 2 === 0)
  let bitIdx = 0;
  let upward = true;
  for (let c = size - 1; c > 0; c -= 2) {
    if (c === 6) c -= 1;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (const cc of [c, c - 1]) {
        if (!reserved[r][cc]) {
          const rawBit = bitIdx < streamBits.length ? streamBits[bitIdx] : 0;
          bitIdx += 1;
          const masked = (r + cc) % 2 === 0 ? rawBit ^ 1 : rawBit;
          mat[r][cc] = Boolean(masked);
        }
      }
    }
    upward = !upward;
  }

  // Format info for ECC L (01) + Mask 0 (000) -> 15-bit BCH-encoded value = 0x77C4
  const fmt = 0x77c4;
  for (let i = 0; i < 15; i += 1) {
    const bit = Boolean((fmt >> (14 - i)) & 1);
    if (i < 6) mat[8][i] = bit;
    else if (i < 8) mat[8][i + 1] = bit;
    else mat[8][size - 15 + i] = bit;

    if (i < 8) mat[size - 1 - i][8] = bit;
    else if (i < 9) mat[7][8] = bit;
    else mat[14 - i][8] = bit;
  }

  return mat;
}
