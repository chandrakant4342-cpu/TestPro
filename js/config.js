/**
 * TestPro Central Control Panel (js/config.js)
 * ---------------------------------------------------------------------------
 * Edit this file to update branding, theme colors, exam categories, marking
 * defaults, feature flags, or Firebase Google Auth settings without touching
 * any core application code.
 */

export const SUPPORTED_LANGUAGES = [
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

export const CONFIG = {
  branding: {
    appName: "TestPro",
    tagline: "SSC & Railway Exam Mock Test Platform",
    logoText: "TestPro",
    logoSubtext: "SSC & Railway CBT Hub",
    logoIconSvg: `
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M5 6.5H19V9.2H13.4V18.5H10.6V9.2H5V6.5Z" fill="currentColor"/>
        <circle cx="17.8" cy="16.8" r="3.6" fill="#10B981"/>
        <path d="M16.3 16.8L17.3 17.8L19.4 15.7" stroke="#FFFFFF" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    `,
    footerText: "Built for focused competitive exam practice"
  },

  theme: {
    background: "#F8FAFC",
    surface: "#FFFFFF",
    well: "#F1F5F9",
    border: "#E2E8F0",
    primary: "#2563EB",
    primaryEnd: "#4F46E5",
    primaryHover: "#1D4ED8",
    softTint: "#EFF6FF",
    emerald: "#10B981",
    rose: "#F43F5E",
    violet: "#8B5CF6",
    amber: "#F59E0B",
    neutral: "#F1F5F9",
    textPrimary: "#0F172A",
    textSecondary: "#475569",
    textMuted: "#64748B"
  },

  themeDark: {
    background: "#0B1120",
    surface: "#111827",
    well: "#1E293B",
    border: "rgba(148, 163, 184, 0.14)",
    primary: "#60A5FA",
    primaryEnd: "#818CF8",
    primaryHover: "#93C5FD",
    softTint: "rgba(59, 130, 246, 0.14)",
    emerald: "#10B981",
    rose: "#F43F5E",
    violet: "#A78BFA",
    amber: "#FBBF24",
    neutral: "#1E293B",
    textPrimary: "#F8FAFC",
    textSecondary: "#CBD5E1",
    textMuted: "#94A3B8"
  },

  markingDefaults: {
    positiveMarks: 2,
    negativeMarks: 0.5,
    durationMinutes: 10,
    timerWarningSeconds: 60
  },

  sections: [
    {
      id: "ssc",
      label: "SSC",
      fullTitle: "SSC Exams",
      subtitle: "CGL • CHSL • MTS • CPO • GD",
      accent: "#2563EB",
      accentEnd: "#4F46E5",
      accentDark: "#60A5FA",
      accentDarkEnd: "#818CF8",
      marking: {
        positiveMarks: 2,
        negativeMarks: 0.5,
        durationMinutes: 10
      },
      iconPng: "./icons/ssc-exam.png",
      logoSvg: `<img src="./icons/ssc-exam.png" alt="" class="exam-emblem-png" aria-hidden="true" />`
    },
    {
      id: "railway",
      label: "Railway",
      fullTitle: "Railway Exams",
      subtitle: "RRB NTPC • Group D • ALP • JE",
      accent: "#D97706",
      accentEnd: "#EA580C",
      accentDark: "#FBBF24",
      accentDarkEnd: "#FB923C",
      marking: {
        positiveMarks: 1,
        negativeMarks: 0.33,
        durationMinutes: 10
      },
      iconPng: "./icons/railway-exam.png",
      logoSvg: `<img src="./icons/railway-exam.png" alt="" class="exam-emblem-png" aria-hidden="true" />`
    },
    {
      id: "state-exams",
      label: "State Exams",
      fullTitle: "State Exams",
      subtitle: "UP Police • UPSI • Constable • UPSSSC",
      accent: "#059669",
      accentEnd: "#0D9488",
      accentDark: "#34D399",
      accentDarkEnd: "#2DD4BF",
      marking: {
        positiveMarks: 2,
        negativeMarks: 0.5,
        durationMinutes: 20
      },
      iconPng: "./icons/state-exams-emblem.png",
      logoSvg: `<img src="./icons/state-exams-emblem.png" alt="State Exams" class="exam-emblem-png" aria-hidden="true" />`
    }
  ],

  sectionFolders: [
    {
      rowLabel: "GK",
      group: "gk",
      folders: [
        { id: "polity", label: "Polity", group: "gk" },
        { id: "history", label: "History", group: "gk" },
        { id: "economics", label: "Economics", group: "gk" },
        { id: "static", label: "Static", group: "gk" },
        { id: "geography", label: "Geography", group: "gk" }
      ]
    },
    {
      rowLabel: null,
      group: "science",
      folders: [
        { id: "science", label: "Science", group: "science" }
      ]
    },
    {
      rowLabel: null,
      group: "sectional",
      folders: [
        { id: "sectional-test", label: "Sectional Test", group: "sectional" }
      ]
    },
    {
      rowLabel: null,
      group: "full-mock",
      folders: [
        { id: "full-mock", label: "FULL MOCK", group: "full-mock" }
      ]
    }
  ],

  features: {
    enableGoogleLogin: true,
    enableBilingual: true,
    defaultLanguage: "en",
    languageStorageKey: "testpro_default_lang",
    defaultTheme: "system",
    themeStorageKey: "testpro_theme",
    enableSoundEffects: false,
    enablePWAInstall: true,
    enableBookmarks: true
  },

  languages: SUPPORTED_LANGUAGES,

  translation: {
    enabled: true,
    primarySourceLang: "en",
    secondarySourceLang: "hi",
    autoTranslateLanguages: ["mr", "gu", "bn", "ta", "te", "kn", "pa"],
    // Supported providers: "google-gtx" | "mymemory" | "libretranslate" | "custom"
    provider: "google-gtx",
    endpoint: "https://translate.googleapis.com/translate_a/single",
    fallbackProvider: "mymemory",
    fallbackEndpoint: "https://api.mymemory.translated.net/get",
    apiKey: "",
    apiKeyHeader: "",
    timeoutMs: 6500,
    minIntervalMs: 320,
    maxConcurrent: 1,
    cooldownOnRateLimitMs: 25000,
    cooldownOnCorsBlockMs: 45000,
    cacheStoragePrefix: "testpro_tr_v1::",
    cacheMaxEntries: 400
  },

  data: {
    testsUrl: "./data/tests.json",
    subjectIndexPaths: {
      ssc: {
        polity: "./data/ssc/polity/index.json",
        history: "./data/ssc/history/index.json",
        geography: "./data/ssc/geography/index.json",
        economics: "./data/ssc/economy/index.json",
        economy: "./data/ssc/economy/index.json",
        science: "./data/ssc/science/index.json",
        static: "./data/ssc/static-gk/index.json",
        "static-gk": "./data/ssc/static-gk/index.json",
        "current-affairs": "./data/ssc/current-affairs/index.json",
        maths: "./data/ssc/maths/index.json",
        reasoning: "./data/ssc/reasoning/index.json",
        english: "./data/ssc/english/index.json",
        "sectional-test": "./data/ssc/sectional/index.json",
        "ssc-cgl": "./data/ssc/ssc-cgl/index.json",
        "ssc-chsl": "./data/ssc/ssc-chsl/index.json",
        "ssc-mts": "./data/ssc/ssc-mts/index.json",
        "ssc-cpo": "./data/ssc/ssc-cpo/index.json",
        "ssc-gd": "./data/ssc/ssc-gd/index.json",
        "ssc-steno": "./data/ssc/ssc-steno/index.json",
        "ssc-je": "./data/ssc/ssc-je/index.json",
        "full-mock": "./data/ssc/ssc-cgl/index.json"
      },
      railway: {
        science: "./data/railway/science/index.json",
        polity: "./data/railway/polity/index.json",
        history: "./data/railway/history/index.json",
        geography: "./data/railway/geography/index.json",
        economics: "./data/railway/economy/index.json",
        economy: "./data/railway/economy/index.json",
        static: "./data/railway/static-gk/index.json",
        "static-gk": "./data/railway/static-gk/index.json",
        "current-affairs": "./data/railway/current-affairs/index.json",
        maths: "./data/railway/maths/index.json",
        reasoning: "./data/railway/reasoning/index.json",
        "sectional-test": "./data/railway/sectional/index.json",
        "rrb-ntpc": "./data/railway/rrb-ntpc/index.json",
        "rrb-alp": "./data/railway/rrb-alp/index.json",
        "rpf-constable": "./data/railway/rpf-constable/index.json",
        "group-d": "./data/railway/group-d/index.json",
        "full-mock": "./data/railway/rrb-ntpc/index.json"
      },
      "state-exams": {
        "up-police::sectional-test": "./data/state-exams/up-police/sectional/index.json",
        "up-police::full-mock": "./data/state-exams/up-police/full-mock/index.json",
        "sectional-test": "./data/state-exams/up-police/sectional/index.json",
        "full-mock": "./data/state-exams/up-police/full-mock/index.json"
      }
    }
  },

  // Firebase Modular v10 Configuration (via CDN).
  // Leave values blank ("") to run seamlessly in local Guest Mode.
  firebaseSdkVersion: "10.14.1",
  firebase: {
    apiKey: "AIzaSyCJ687OeOTrhosw4TddYKU_yyM5Y1flYiY",
    authDomain: "testpro-69be6.firebaseapp.com",
    projectId: "testpro-69be6",
    storageBucket: "testpro-69be6.firebasestorage.app",
    messagingSenderId: "918761553720",
    appId: "1:918761553720:web:5bad8cef7b2f578dd10bcd",
    measurementId: "G-5YQ1PS3HPH"
  },

  authSettings: {
    firestoreUsersCollection: "users",
    firestoreLeaderboardCollection: "leaderboard",
    firestoreTestResultsCollection: "testResults",
    firestoreTestRankingsCollection: "testRankings",
    firestoreFeedbackCollection: "testFeedback",
    attemptsSubcollection: "attempts",
    mergeGuestOnLogin: true,
    guestStorageKey: "testpro_guest_data_v1",
    userCachePrefix: "testpro_user_cache_v1_"
  },

  scheduledTests: {
    "up-police-selection-mock-1": {
      liveAt: "2026-12-21T08:00:00+05:30",
      message: "Will live on 21 December 8:00 AM"
    }
  },

  fallbackAttemptCounts: {}
};

export const firebaseConfig = CONFIG.firebase;
