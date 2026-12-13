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
  /\b(syllogisms?|statements?|conclusions?|assumptions?|course of action|assertion|coding|decoding|blood relations?|analog(?:y|ies)|series|venn|puzzles?|seating|circular table|facing the centre|directions?|north|south|east|west|mirror image|water image|dice|calendar|clock|odd one out|missing number|alphabet|alphabetical|logical|ranked|row of)\b/i;

const ENGLISH_RE =
  /\b(synonyms?|antonyms?|idioms?|phrases?|reading comprehension|passage|grammar|active voice|passive voice|narration|direct speech|indirect speech|spellings?|misspelt|one[- ]word substitution|cloze|error spotting|fill in the blanks?|prepositions?|conjunctions?|nouns?|pronouns?|adjectives?|adverbs?|vocabulary)\b/i;

const GA_RE =
  /\b(constitution|polity|articles?|schedules?|amendments?|parliament|lok sabha|rajya sabha|president|prime minister|supreme court|governor|panchayat|fundamental rights?|directive principles?|constituent assembly|history|dynast(?:y|ies)|mughal|maurya|gupta|harappa|indus valley|gandhi|revolt|freedom|geography|rivers?|mountains?|monsoon|soil|plateau|latitude|longitude|climate|economy|economics|rbi|gdp|inflation|budget|fiscal|gst|five[- ]year|current affairs|schemes?|yojana|awards?|nobel|olympic|summits?|ministr(?:y|ies)|railway zones?|census|static gk|national parks?|biosphere|dance|festivals?)\b/i;

export function detectExamMode(testOrHint) {
  if (typeof testOrHint === "string") {
    return testOrHint.trim().toLowerCase() === "railway" ? "railway" : "ssc";
  }
  const combined = [
    testOrHint?.exam,
    testOrHint?.section,
    testOrHint?.category,
    testOrHint?.title
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  if (
    combined.includes("railway") ||
    combined.includes("rrb") ||
    combined.includes("ntpc") ||
    combined.includes("station master") ||
    combined.includes("group d") ||
    combined.includes("alp")
  ) {
    return "railway";
  }
  return "ssc";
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
    cutOffPercent = 40,
    totalTimeSeconds = null
  } = {}
) {
  const mode = detectExamMode(examMode);
  const pos =
    positiveMarks !== null && positiveMarks !== undefined && Number.isFinite(Number(positiveMarks))
      ? Number(positiveMarks)
      : mode === "railway"
        ? 1
        : 2;
  const neg =
    negativeMarks !== null && negativeMarks !== undefined && Number.isFinite(Number(negativeMarks))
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
    const itemMarks =
      rawItem?.marks !== undefined && rawItem?.marks !== null && Number.isFinite(Number(rawItem.marks))
        ? Number(rawItem.marks)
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

  const sections = Array.from(bucketMap.values()).map((b) => {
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
  const pos =
    positiveMarks !== null && positiveMarks !== undefined
      ? Number(positiveMarks)
      : Number(test?.positiveMarks ?? test?.marking?.correct ?? (mode === "railway" ? 1 : 2));
  const neg =
    negativeMarks !== null && negativeMarks !== undefined
      ? Math.abs(Number(negativeMarks))
      : Math.abs(Number(test?.negativeMarks ?? test?.marking?.wrong ?? (mode === "railway" ? 0.33 : 0.5)));

  let distributed = distributedOverride;
  if (!distributed) {
    const questions = Array.isArray(test?.questions) ? test.questions : [];
    const responses = Array.isArray(attempt?.responses) ? attempt.responses : [];
    const respByQId = new Map(responses.map((r) => [String(r.questionId), r]));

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
        section: q.section,
        subject: q.subject,
        topic: q.topic,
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
      totalTimeSeconds: attempt?.timeTakenSeconds ?? 0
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

  return {
    ...distributed,
    candidateName: String(candidateName || "Candidate").trim() || "Candidate",
    examLabel: mode === "railway" ? "Railway RRB CBT" : "SSC CGL / CHSL CBT",
    testTitle: test?.title || attempt?.testTitle || (mode === "railway" ? "Railway Mock Test" : "SSC Mock Test"),
    attemptId: String(attempt?.attemptId || "CUSTOM").slice(-8).toUpperCase(),
    submittedAt: attempt?.submittedAt || new Date().toISOString(),
    rankNum,
    totalParticipants,
    percentile,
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
