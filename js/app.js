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
  calculateAttemptMetrics,
  computeLeaderboard,
  formatMarks,
  formatTimeMMSS,
  getLocalizedQuestionData,
  getLocalizedText,
  getSectionMeta,
  getSupportedLanguages,
  getTestRules,
  normalizeLanguageCode,
  renderLeaderboardRows,
  renderMathAwareText,
  syncSegmentedSlider
} from "./exam.js";

export function normalizeModularTestSet(rawSet, defaults = {}) {
  if (!rawSet || !rawSet.id) return null;

  const rawSec = String(rawSet.section || "").trim().toLowerCase();
  const rawExam = String(rawSet.exam || rawSet.category || "").trim().toLowerCase();
  const resolvedSecInput =
    defaults.section ||
    (rawSec === "ssc" || rawSec === "railway" ? rawSec : "") ||
    (rawExam === "railway" ? "railway" : "ssc");
  const sectionMeta = getSectionMeta(resolvedSecInput);
  const sectionId = sectionMeta.id;

  const rawSub = String(
    rawSet.subSection || defaults.subSection || rawSet.folder || rawSet.subject || "sectional-test"
  )
    .trim()
    .toLowerCase();
  const subSectionMap = {
    economy: "economics",
    "static-gk": "static",
    "static gk": "static",
    "current affairs": "current-affairs",
    "full mock": "full-mock",
    fullmock: "full-mock"
  };
  const subSection = subSectionMap[rawSub] || rawSub;
  const group =
    rawSet.group ||
    defaults.group ||
    (subSection === "science"
      ? "science"
      : subSection === "sectional-test"
        ? "sectional"
        : subSection === "full-mock"
          ? "full-mock"
          : "gk");

  const defaultPos = defaults.marking?.correct ?? defaults.positiveMarks ?? sectionMeta.marking?.positiveMarks ?? 2;
  const defaultNeg = Math.abs(
    defaults.marking?.wrong ?? defaults.negativeMarks ?? sectionMeta.marking?.negativeMarks ?? 0.5
  );
  const positiveMarks = Number(rawSet.positiveMarks ?? rawSet.marking?.correct ?? defaultPos);
  const negativeMarks = Math.abs(Number(rawSet.negativeMarks ?? rawSet.marking?.wrong ?? defaultNeg));
  const durationMinutes = Number(
    rawSet.durationMinutes ?? defaults.defaultDurationMinutes ?? sectionMeta.marking?.durationMinutes ?? 20
  );

  const rawQuestions = Array.isArray(rawSet.questions) ? rawSet.questions : [];
  const langList = getSupportedLanguages();
  const questions = rawQuestions.map((q, idx) => {
    const qEn = q.question_en ?? q.en?.prompt ?? q.en?.question ?? "";
    const qHi = q.question_hi ?? q.hi?.prompt ?? q.hi?.question ?? qEn;
    const optsEn = Array.isArray(q.options_en) ? q.options_en : Array.isArray(q.en?.options) ? q.en.options : [];
    const optsHi = Array.isArray(q.options_hi)
      ? q.options_hi
      : Array.isArray(q.hi?.options)
        ? q.hi.options
        : optsEn;
    const expEn = q.explanation_en ?? q.explanation?.en ?? "";
    const expHi = q.explanation_hi ?? q.explanation?.hi ?? expEn;
    const correctIdx = Number(q.correctIndex ?? q.answer ?? 0);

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

    return {
      id: q.id ?? idx + 1,
      section: String(q.section || q.subject || q.topic || "").trim(),
      question_en: String(qEn),
      question_hi: String(qHi),
      options_en: optsEn.map((o) => String(o)),
      options_hi: optsHi.map((o) => String(o)),
      correctIndex: Number.isFinite(correctIdx) ? correctIdx : 0,
      explanation_en: String(expEn),
      explanation_hi: String(expHi),
      ...extraLangFields,
      translations
    };
  });

  return {
    ...rawSet,
    id: String(rawSet.id),
    title: String(rawSet.title || rawSet.id),
    section: sectionId,
    category: rawSet.category || sectionMeta.label,
    group,
    subSection,
    durationMinutes: Number.isFinite(durationMinutes) && durationMinutes > 0 ? durationMinutes : 20,
    positiveMarks: Number.isFinite(positiveMarks) ? positiveMarks : defaultPos,
    negativeMarks: Number.isFinite(negativeMarks) ? negativeMarks : defaultNeg,
    questions
  };
}

class TestProApp {
  constructor() {
    this.tests = [];
    this.sectionStructures = {};
    this.subjectIndexes = CONFIG.data?.subjectIndexPaths || {};
    this._subjectIndexCache = new Map();
    this._subjectIndexInFlight = new Map();
    this._loadedTestFilePaths = new Set();
    this.testsLoaded = false;
    this.activeSectionId = (CONFIG.sections && CONFIG.sections[0]?.id) || "ssc";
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
    this._activeTestId = null;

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
      onOpenInfoModal: (title, html) => this.openInfoModal(title, html),
      onFeedbackSubmitted: () => {
        this._syncNotificationBadges();
        if (this.currentView === "adminFeedback") {
          this._renderAdminFeedbackList();
        }
      }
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
        myAnalytics: document.getElementById("viewMyAnalytics"),
        adminFeedback: document.getElementById("viewAdminFeedback")
      },

      myAnalyticsBackBtn: document.getElementById("myAnalyticsBackBtn"),
      myHubTabsWrap: document.querySelector(".my-hub-tabs"),
      myHubContent: document.getElementById("myHubContent"),
      dashAdminFeedbackNav: document.getElementById("dashAdminFeedbackNav"),
      anAdminFeedbackNav: document.getElementById("anAdminFeedbackNav"),
      adminFeedbackBackBtn: document.getElementById("adminFeedbackBackBtn"),
      adminFeedbackRefreshBtn: document.getElementById("adminFeedbackRefreshBtn"),
      adminFeedbackStats: document.getElementById("adminFeedbackStats"),
      adminFeedbackSearchInput: document.getElementById("adminFeedbackSearchInput"),
      adminFeedbackRatingFilter: document.getElementById("adminFeedbackRatingFilter"),
      adminFeedbackTestFilter: document.getElementById("adminFeedbackTestFilter"),
      adminFeedbackList: document.getElementById("adminFeedbackList"),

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
        } else if (key === "admin-feedback") {
          this.openAdminFeedbackView();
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
          document.getElementById("analyticsSolutionsSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
        } else if (key === "bookmarks") {
          this.openMyAnalytics("bookmarks");
        } else if (key === "admin-feedback") {
          this.openAdminFeedbackView();
        }
      });
    });

    this.dom.adminFeedbackBackBtn?.addEventListener("click", () =>
      this.navigateView("dashboard", { preferHistoryBack: true })
    );
    this.dom.adminFeedbackRefreshBtn?.addEventListener("click", () => this.openAdminFeedbackView({ historyMode: "none" }));
    this.dom.adminFeedbackSearchInput?.addEventListener("input", () => this._renderAdminFeedbackList());
    this.dom.adminFeedbackRatingFilter?.addEventListener("change", () => this._renderAdminFeedbackList());
    this.dom.adminFeedbackTestFilter?.addEventListener("change", () => this._renderAdminFeedbackList());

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
      this._syncAdminVisibility();
      this._refreshDashboardData();
      this.examEngine.refreshAuthBanner();
      if (this.currentView === "myAnalytics") {
        this._renderMyHubContent();
      } else if (this.currentView === "analytics") {
        this.examEngine.refreshLeaderboardIfActive?.();
      } else if (this.currentView === "adminFeedback") {
        this.openAdminFeedbackView({ historyMode: "none" });
      }
    });

    const initialResume = this.examEngine?.peekInitialResumeDraft?.(window.location.hash) || null;
    if (initialResume) {
      document.documentElement.classList.add("tp-resuming-exam");
    }

    const authInitPromise = authService.init();

    const attachProfileAuth = async () => {
      if (this.profileAuth) {
        this._initialAuthResolved = true;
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
          if (profile?.fullName && !silent && !isBackgroundSync && this.currentView !== "exam") {
            const meta = getSectionMeta(profile.targetExam || this.activeSectionId);
            this.showToast(`Welcome, ${profile.fullName}! ${meta.label} section selected.`);
          }
        },
        onAuthUserChanged: (user, profile) => {
          this._applyCandidateProfile(profile);
          if (!user && !profile) {
            const authConfigured = Boolean(authService.getAuthState().isConfigured);
            if (this.currentView === "exam" && !authConfigured) {
              return;
            }
            this.examEngine?.abortSession();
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
      this._renderAuthSlot(authService.getAuthState());
      this._syncLandingGate();
      this._syncAdminVisibility();
      this._refreshDashboardData();
    };
    this._attachProfileAuthFn = attachProfileAuth;

    const mountResumedExam = (targetTest, resumeDraft) => {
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

    if (optimisticProfile) {
      const initialHash = this._parseHash(window.location.hash);
      const hasExplicitHashSection = initialHash?.view === "dashboard" && Boolean(initialHash?.section);
      if (optimisticProfile.targetExam && !hasExplicitHashSection) {
        this.selectSection(optimisticProfile.targetExam, { historyMode: "none" });
      }
      this._initialAuthResolved = true;
      this._renderAuthSlot(preAuthState);
      if (initialHash.view === "instructions" || initialHash.view === "analytics") {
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

    if (!preAuthState.user) {
      this._initialAuthResolved = true;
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

    // Signed-in user with no cached profile on this device yet: resolve Firestore profile cleanly
    await Promise.all([authInitPromise, testsPromise]);
    if (authService.isReady) {
      await attachProfileAuth();
    } else {
      this._initialAuthResolved = true;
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
      const pushUniqueTest = (testObj) => {
        try {
          const normalized = normalizeModularTestSet(testObj);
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
              return Array.isArray(modData?.tests) ? modData.tests : [modData];
            } catch (fileErr) {
              console.warn(`[TestPro] Failed to parse modular test file (${filePath}):`, fileErr?.message || fileErr);
              return null;
            }
          })
        );

        results.forEach((res) => {
          if (res.status === "fulfilled" && Array.isArray(res.value)) {
            res.value.forEach(pushUniqueTest);
          }
        });

        if (loadedTests.length === 0 && (!Array.isArray(payload.tests) || payload.tests.length === 0)) {
          throw new Error("No modular test sets could be loaded.");
        }
      }

      if (Array.isArray(payload.tests)) {
        payload.tests.forEach(pushUniqueTest);
      }

      this.tests = loadedTests;
      this.testsLoaded = true;
      await this._loadSubjectFolderSets(this.activeSectionId, this.activeSubSectionId);
      this._renderSectionTabs();
      this._renderSubSectionFolders();
      this._renderTestsGrid(true);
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

  _buildRouteState({ view, section, subSection, testId, hubTab, overlay, seq } = {}) {
    return {
      tpRoute: true,
      view: view || (this._isUnlocked() ? this.currentView : "landing"),
      section: section || this.activeSectionId || "ssc",
      subSection: subSection || this.activeSubSectionId || "sectional-test",
      testId: testId !== undefined ? testId : this._activeTestId,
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
    if (state.view === "analytics" && state.testId) {
      return `#analytics/${encodeURIComponent(state.testId)}`;
    }
    if (state.view === "myAnalytics") {
      return `#hub/${encodeURIComponent(state.hubTab || "history")}`;
    }
    if (state.view === "adminFeedback") {
      return "#feedback-admin";
    }
    return `#dashboard/${sec}/${sub}`;
  }

  _parseHash(hashStr) {
    const clean = String(hashStr || "").replace(/^#\/?/, "").trim();
    const [seg, arg, arg2] = clean.split("/");
    const decodedArg = arg ? decodeURIComponent(arg) : null;
    const decodedArg2 = arg2 ? decodeURIComponent(arg2) : null;

    if (!clean || seg === "landing") {
      return {
        view: "landing",
        section: this.activeSectionId,
        subSection: this.activeSubSectionId,
        testId: null,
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
        hubTab: "history",
        overlay: null
      };
    }
    if (seg === "instructions" && decodedArg) {
      return { view: "instructions", section: this.activeSectionId, testId: decodedArg, hubTab: "history", overlay: null };
    }
    if (seg === "exam" && decodedArg) {
      return { view: "exam", section: this.activeSectionId, testId: decodedArg, hubTab: "history", overlay: null };
    }
    if (seg === "analytics" && decodedArg) {
      return { view: "analytics", section: this.activeSectionId, testId: decodedArg, hubTab: "history", overlay: null };
    }
    if (seg === "hub") {
      const allowedTabs = ["history", "leaderboard", "bookmarks"];
      const tab = allowedTabs.includes(decodedArg) ? decodedArg : "history";
      return { view: "myAnalytics", section: this.activeSectionId, testId: null, hubTab: tab, overlay: null };
    }
    if (seg === "feedback-admin") {
      return { view: "adminFeedback", section: this.activeSectionId, testId: null, hubTab: "history", overlay: null };
    }
    return { view: "dashboard", section: this.activeSectionId, testId: null, hubTab: "history", overlay: null };
  }

  _syncHistory(partialState = {}, mode = "push") {
    if (mode === "none" || this._isRestoringFromHistory || !this._historyReady) return;

    const currentSeq = Math.max(0, Number(window.history.state?.seq) || 0);
    const nextSeq = mode === "push" ? currentSeq + 1 : currentSeq;
    const clampedView = this._isUnlocked() ? (partialState.view || this.currentView) : "landing";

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
      cur.hubTab === nextState.hubTab &&
      cur.overlay === nextState.overlay
    ) {
      return;
    }

    const nextHash = this._buildHash(nextState);
    if (mode === "replace") {
      window.history.replaceState(nextState, "", nextHash);
    } else {
      window.history.pushState(nextState, "", nextHash);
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

    if (!unlocked) {
      this._syncHistory({ view: "landing", overlay: null }, "replace");
      return;
    }

    const activeRef = this.examEngine?.getActiveDraftRef?.() || null;
    const resumeTargetId =
      initial.view === "exam" && initial.testId ? initial.testId : activeRef?.testId || null;

    if (resumeTargetId) {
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
      const test = this.tests.find((t) => t.id === initial.testId);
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
          ? this._buildRouteState({ view: "instructions", testId: matchedTest.id, seq: 0 })
          : this._buildRouteState({ view: "dashboard", section: this.activeSectionId, testId: null, seq: 0 });
        window.history.replaceState(fallback, "", this._buildHash(fallback));
        this._applyRestoredState(fallback);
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
      if (test) {
        this.examEngine.openInstructions(test, { historyMode: "none" });
      } else {
        this.navigateView("dashboard", { historyMode: "none" });
      }
    } else if (view === "exam") {
      this.navigateView("exam", { historyMode: "none", testId: targetState.testId });
    } else if (view === "analytics") {
      const test = targetState.testId ? this.tests.find((t) => t.id === targetState.testId) : null;
      const attempt =
        this.examEngine.activeAnalyticsAttempt &&
          this.examEngine.activeAnalyticsAttempt.testId === targetState.testId
          ? this.examEngine.activeAnalyticsAttempt
          : test
            ? authService.getLatestAttempt(test.id)
            : null;
      if (test && attempt) {
        this.examEngine.showAnalytics(attempt, test, { historyMode: "none" });
      } else {
        this.navigateView("dashboard", { historyMode: "none" });
      }
    } else if (view === "myAnalytics") {
      this.openMyAnalytics(targetState.hubTab || "history", { historyMode: "none" });
    } else if (view === "adminFeedback") {
      this.openAdminFeedbackView({ historyMode: "none" });
    }

    this._syncOverlayFromState(targetState?.overlay || null);
  }

  navigateView(viewName, { historyMode = "push", testId = undefined, hubTab = undefined, preferHistoryBack = false } = {}) {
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

    Object.entries(this.dom.views).forEach(([key, el]) => {
      const active = key === viewName;
      el.hidden = !active;
      el.classList.toggle("view-active", active);
    });

    this.dom.navbar.hidden =
      viewName === "exam" ||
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
      this.currentView === "analytics" ||
      (this.currentView === "dashboard" && isUnlocked);
    this._syncOfflineScreenState(isAppOnline());
  }

  _syncExamCandidateBadge() {
    const show = this.currentView === "exam" && Boolean(this.currentProfile);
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
      railway: ["RRB NTPC", "Group D", "ALP", "JE", "RPF"]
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
      card.innerHTML = `
        <span class="exam-cat-emblem ${sec.id === "railway" ? "is-railway" : "is-ssc"}" aria-hidden="true">${sec.logoSvg}</span>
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
    this._renderSectionTabs();
    this._renderActiveSectionBanner();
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

  _getSectionFoldersStructure(sectionId) {
    const fromData = this.sectionStructures?.[String(sectionId || "").toLowerCase()];
    if (Array.isArray(fromData) && fromData.length) return fromData;
    return Array.isArray(CONFIG.sectionFolders) ? CONFIG.sectionFolders : [];
  }

  _findSubSectionMeta(sectionId, subId, strict = false) {
    const rows = this._getSectionFoldersStructure(sectionId);
    const normalized = String(subId || "").trim().toLowerCase();
    for (const row of rows) {
      const match = (row.folders || []).find((f) => f.id.toLowerCase() === normalized);
      if (match) return match;
    }
    if (strict) return null;
    for (const row of rows) {
      if (row.folders?.length) return row.folders[row.folders.length - 1];
    }
    return { id: "sectional-test", label: "Sectional Test", group: "sectional" };
  }

  _getSubjectIndexUrl(sectionId, subSectionId) {
    const sec = String(sectionId || "").trim().toLowerCase();
    const sub = String(subSectionId || "sectional-test").trim().toLowerCase();
    return (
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
          group: payload.group || folderMeta?.group,
          subSection: subKey,
          marking: payload.marking,
          defaultDurationMinutes: payload.defaultDurationMinutes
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
        if (added > 0 && this.testsLoaded && this.activeSectionId === secKey && this.activeSubSectionId === subKey) {
          this._renderSubSectionFolders();
          this._renderTestsGrid(true);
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

  _getTestsForFolder(sectionId, subSectionId) {
    const folderKey = String(subSectionId || "sectional-test").trim().toLowerCase();
    return this._getTestsForSection(sectionId).filter(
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
      "full-mock": `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="4" y="3.5" width="12" height="13" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M7 8H13M7 11.2H13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`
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
    const sectionTests = this._getTestsForSection(this.activeSectionId);
    container.dataset.section = this.activeSectionId;
    container.innerHTML = "";

    const subjectRowEl = document.createElement("div");
    subjectRowEl.className = "folder-row folder-row-subjects";
    const subjectHeader = document.createElement("span");
    subjectHeader.className = "folder-section-title";
    subjectHeader.textContent = "GK / General Knowledge & Science Subjects";
    subjectRowEl.appendChild(subjectHeader);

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
      "full-mock": "tone-format-indigo"
    };

    rows.forEach((row) => {
      const grp = String(row.group || "gk").toLowerCase();
      const targetChips = grp === "sectional" || grp === "full-mock" ? formatChips : subjectChips;

      (row.folders || []).forEach((folder) => {
        const count = sectionTests.filter(
          (t) => String(t.subSection || "sectional-test").trim().toLowerCase() === folder.id.toLowerCase()
        ).length;
        const isActive = folder.id === this.activeSubSectionId;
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

    if (subjectChips.childElementCount > 0) {
      subjectRowEl.appendChild(subjectChips);
      container.appendChild(subjectRowEl);
    }
    if (formatChips.childElementCount > 0) {
      const formatRowEl = document.createElement("div");
      formatRowEl.className = "folder-row folder-row-formats";
      formatRowEl.appendChild(formatChips);
      container.appendChild(formatRowEl);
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
    const userFeedback = authService.getLocalFeedbackEntries();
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

    userFeedback.slice(0, 4).forEach((fb) => {
      const ts = Date.parse(fb.updatedAt || fb.createdAt || "");
      const dt = !Number.isNaN(ts)
        ? new Date(ts).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })
        : "Saved";
      const matchedTest = this.tests.find((t) => t.id === fb.testId) || null;
      const matchedAttempt = matchedTest ? authService.getLatestAttempt(matchedTest.id) : null;
      const commentSnippet = fb.feedback ? ` • "${fb.feedback.slice(0, 60)}${fb.feedback.length > 60 ? "..." : ""}"` : "";
      items.push({
        id: `fb_${fb.id}`,
        kind: matchedAttempt && matchedTest ? "attempt" : "feedback",
        timestamp: Number.isFinite(ts) ? ts : 0,
        title: `Rated ${fb.testTitle || fb.testId} (${fb.rating} / 5 stars)`,
        detail: `Feedback saved${commentSnippet} • ${dt}`,
        attempt: matchedAttempt,
        test: matchedTest
      });
    });

    if (authService.isAdmin) {
      const currentUid = authService.getAuthState().user?.uid || "";
      authService
        .getAdminFeedbackCache()
        .filter((f) => f.userId && f.userId !== currentUid)
        .slice(0, 6)
        .forEach((fb) => {
          const ts = Date.parse(fb.updatedAt || fb.createdAt || "");
          const dt = !Number.isNaN(ts)
            ? new Date(ts).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })
            : "Recent";
          const snippet = fb.feedback ? ` — "${fb.feedback.slice(0, 65)}${fb.feedback.length > 65 ? "..." : ""}"` : "";
          items.push({
            id: `adm_fb_${fb.id}`,
            kind: "admin-feedback",
            timestamp: Number.isFinite(ts) ? ts : 0,
            title: `New ${fb.rating}-star feedback from ${sanitizePublicName(fb.userName)}`,
            detail: `${fb.testTitle || fb.testId}${snippet} • ${dt}`
          });
        });
    }

    if (bookmarks.length > 0) {
      items.push({
        id: "bookmarks_summary",
        kind: "bookmark",
        timestamp: 0,
        title: `${bookmarks.length} bookmarked question${bookmarks.length === 1 ? "" : "s"} saved`,
        detail: "Available under Bookmarks for quick GK & formula revision."
      });
    }

    return items.sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0));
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
            ${n.kind === "admin-feedback" ? `<button type="button" class="btn btn-outline btn-sm" data-notif-admin-fb="true">Open</button>` : ""}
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
      const admBtn = el.querySelector("[data-notif-admin-fb]");
      if (admBtn) {
        admBtn.addEventListener("click", () => {
          this.dom.infoModal.hidden = true;
          this.openAdminFeedbackView();
        });
      }
    });
  }

  _syncAdminVisibility() {
    authService
      .checkIsAdmin()
      .then((isAdmin) => {
        if (this.dom.dashAdminFeedbackNav) this.dom.dashAdminFeedbackNav.hidden = !isAdmin;
        if (this.dom.anAdminFeedbackNav) this.dom.anAdminFeedbackNav.hidden = !isAdmin;
        if (isAdmin) {
          authService
            .fetchAllFeedbackForAdmin({ limitCount: 100 })
            .then(() => this._syncNotificationBadges())
            .catch(() => { });
        }
      })
      .catch(() => {
        if (this.dom.dashAdminFeedbackNav) this.dom.dashAdminFeedbackNav.hidden = true;
        if (this.dom.anAdminFeedbackNav) this.dom.anAdminFeedbackNav.hidden = true;
      });
  }

  async openAdminFeedbackView({ historyMode = "push" } = {}) {
    this._closeTransientOverlays();
    const isAdmin = await authService.checkIsAdmin(true).catch(() => false);
    if (this.dom.dashAdminFeedbackNav) this.dom.dashAdminFeedbackNav.hidden = !isAdmin;
    if (this.dom.anAdminFeedbackNav) this.dom.anAdminFeedbackNav.hidden = !isAdmin;

    if (!isAdmin) {
      this.showToast("Feedback & Ratings dashboard is restricted to the owner/admin account.");
      this.navigateView("dashboard", { historyMode: "replace" });
      return;
    }

    this.navigateView("adminFeedback", { historyMode });
    if (this.dom.adminFeedbackList) {
      this.dom.adminFeedbackList.innerHTML = `<div class="surface-card" style="padding:24px;"><p class="muted-text">Loading ratings and feedback...</p></div>`;
    }

    const res = await authService.fetchAllFeedbackForAdmin({ forceRefresh: true });
    if (!res.ok && res.reason === "permission-denied") {
      if (this.dom.adminFeedbackList) {
        this.dom.adminFeedbackList.innerHTML = `<div class="surface-card" style="padding:24px;"><strong>Permission Denied</strong><p class="muted-text" style="margin-top:6px;">Ensure your UID is listed under <code>admins/{uid}</code> in Firestore and updated Firestore rules are deployed.</p></div>`;
      }
      return;
    }

    this._populateAdminTestFilter(res.items || []);
    this._renderAdminFeedbackList(res.items || []);
    this._syncNotificationBadges();
  }

  _populateAdminTestFilter(items = []) {
    const sel = this.dom.adminFeedbackTestFilter;
    if (!sel) return;
    const prev = sel.value || "all";
    const testsMap = new Map();
    items.forEach((item) => {
      if (item.testId && !testsMap.has(item.testId)) {
        testsMap.set(item.testId, item.testTitle || item.testId);
      }
    });
    sel.innerHTML = `<option value="all">All Mock Tests</option>`;
    Array.from(testsMap.entries())
      .sort((a, b) => a[1].localeCompare(b[1]))
      .forEach(([tid, title]) => {
        const opt = document.createElement("option");
        opt.value = tid;
        opt.textContent = title;
        sel.appendChild(opt);
      });
    sel.value = testsMap.has(prev) ? prev : "all";
  }

  _renderAdminFeedbackList(sourceItems = null) {
    const listEl = this.dom.adminFeedbackList;
    const statsEl = this.dom.adminFeedbackStats;
    if (!listEl) return;

    const allItems = Array.isArray(sourceItems) ? sourceItems : authService.getAdminFeedbackCache();
    const totalCount = allItems.length;
    const avgRating = totalCount
      ? (allItems.reduce((sum, item) => sum + Number(item.rating || 0), 0) / totalCount).toFixed(2)
      : "0.00";
    const fiveStarCount = allItems.filter((item) => Number(item.rating) === 5).length;
    const uniqueTestsCount = new Set(allItems.map((item) => item.testId).filter(Boolean)).size;

    if (statsEl) {
      statsEl.innerHTML = `
        <div class="surface-card admin-fb-kpi tone-amber">
          <span>Average Rating</span>
          <strong class="mono-num">${avgRating} / 5.0</strong>
        </div>
        <div class="surface-card admin-fb-kpi tone-blue">
          <span>Total Feedback</span>
          <strong class="mono-num">${totalCount}</strong>
        </div>
        <div class="surface-card admin-fb-kpi tone-emerald">
          <span>5-Star Reviews</span>
          <strong class="mono-num">${fiveStarCount}</strong>
        </div>
        <div class="surface-card admin-fb-kpi tone-violet">
          <span>Tests Rated</span>
          <strong class="mono-num">${uniqueTestsCount}</strong>
        </div>
      `;
    }

    const qNorm = String(this.dom.adminFeedbackSearchInput?.value || "").trim().toLowerCase();
    const ratingFilter = String(this.dom.adminFeedbackRatingFilter?.value || "all");
    const testFilter = String(this.dom.adminFeedbackTestFilter?.value || "all");

    const filtered = allItems.filter((item) => {
      if (ratingFilter !== "all" && Number(item.rating) !== Number(ratingFilter)) return false;
      if (testFilter !== "all" && item.testId !== testFilter) return false;
      if (qNorm) {
        const hay = `${item.userName} ${item.testTitle} ${item.testId} ${item.feedback}`.toLowerCase();
        if (!hay.includes(qNorm)) return false;
      }
      return true;
    });

    listEl.innerHTML = "";
    if (!filtered.length) {
      listEl.innerHTML = `
        <div class="surface-card" style="padding:26px; text-align:center;">
          <strong>${totalCount ? "No matching feedback found." : "No feedback submissions yet."}</strong>
          <p class="muted-text" style="margin-top:6px;">Candidate ratings and comments submitted after completing mock tests will appear here.</p>
        </div>
      `;
      return;
    }

    filtered.forEach((item) => {
      const card = document.createElement("article");
      card.className = "surface-card admin-fb-card";
      const secMeta = getSectionMeta(item.section || "ssc");
      const dt = item.updatedAt ? new Date(item.updatedAt) : null;
      const when = dt && !Number.isNaN(dt.getTime())
        ? dt.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })
        : "Recent";
      const starNum = Math.max(1, Math.min(5, Number(item.rating) || 1));
      const starsMarkup = Array.from({ length: 5 }, (_, i) =>
        `<span class="admin-fb-star${i < starNum ? " is-filled" : ""}" aria-hidden="true">&#9733;</span>`
      ).join("");

      card.innerHTML = `
        <div class="admin-fb-card-head">
          <div class="admin-fb-card-title-group">
            <span class="badge ${secMeta.id === "railway" ? "badge-railway" : "badge-soft"}">${secMeta.label}</span>
            <h3 class="admin-fb-test-title"></h3>
          </div>
          <div class="admin-fb-stars" aria-label="${starNum} out of 5 stars">
            ${starsMarkup}
            <strong class="mono-num">${starNum}/5</strong>
          </div>
        </div>
        <p class="admin-fb-comment"></p>
        <div class="admin-fb-meta muted-text">
          <strong class="admin-fb-user"></strong>
          <span>&bull;</span>
          <span class="mono-num">${when}</span>
        </div>
      `;
      card.querySelector(".admin-fb-test-title").textContent = item.testTitle || item.testId;
      const commentEl = card.querySelector(".admin-fb-comment");
      if (item.feedback) {
        commentEl.textContent = item.feedback;
      } else {
        commentEl.textContent = "No written comment provided.";
        commentEl.classList.add("is-empty");
      }
      card.querySelector(".admin-fb-user").textContent = sanitizePublicName(item.userName);
      listEl.appendChild(card);
    });
  }

  _refreshDashboardData() {
    this._renderSubSectionFolders();
    this._renderTestsGrid(false);
    this._syncNotificationBadges();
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
    const activeSubMeta = this._findSubSectionMeta(this.activeSectionId, this.activeSubSectionId);
    if (this.dom.testsCountLabel) {
      this.dom.testsCountLabel.textContent = queryNorm
        ? `${filtered.length} matching ${activeMeta.label} ${filtered.length === 1 ? "Test" : "Tests"}`
        : `${filtered.length} ${activeMeta.label} • ${activeSubMeta.label} ${filtered.length === 1 ? "Test" : "Tests"}`;
    }
    this.dom.testsGrid.innerHTML = "";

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
            <strong>No mock tests in "${activeMeta.label} — ${activeSubMeta.label}" yet.</strong>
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

      const primaryBtnClass = section.id === "railway" ? "btn-railway" : "btn-primary";
      const latestMetrics = latestAttempt ? calculateAttemptMetrics(latestAttempt, test) : null;
      const bestMetrics = bestAttempt ? calculateAttemptMetrics(bestAttempt, test) : null;

      let statusPillHtml = `<span class="badge badge-sky">Free Test</span><span class="badge badge-amber">Unattempted</span>`;
      let statusMetaHtml = `<span>All tests free &amp; unlocked &bull; 9 Languages</span>`;
      if (activeDraft) {
        statusPillHtml = `<span class="badge badge-amber mono-num">In Progress &bull; Q${(activeDraft.currentQuestionIndex || 0) + 1}</span><span class="badge badge-sky">Free Test</span>`;
        statusMetaHtml = `<span>Saved progress ready to resume</span>`;
      } else if (latestMetrics) {
        statusPillHtml = `<span class="badge badge-emerald">&#10003; Completed</span>`;
        statusMetaHtml = `<span class="mono-num">Score: <strong>${formatMarks(latestMetrics.score)} / ${formatMarks(latestMetrics.maxScore)}</strong> &bull; ${formatMarks(latestMetrics.accuracy)}% Accuracy</span>`;
      }

      const scoreRatio = bestMetrics ? bestMetrics.scorePercent : 0;
      const progressMarkup = bestMetrics
        ? `
          <div class="card-progress-track" aria-hidden="true">
            <div class="card-progress-fill" style="width:${scoreRatio}%"></div>
          </div>
        `
        : "";

      card.innerHTML = `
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

      if (activeDraft) {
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

      this.dom.testsGrid.appendChild(card);
    });

    refreshOnlineButtons();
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
          const lb = computeLeaderboard(attempt, test);
          const row = document.createElement("div");
          row.className = "surface-card history-row";
          const dt = attempt.submittedAt ? new Date(attempt.submittedAt) : null;
          const when = dt && !Number.isNaN(dt.getTime())
            ? dt.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })
            : "Recent attempt";
          row.innerHTML = `
            <div>
              <span class="badge ${section.id === "railway" ? "badge-railway" : "badge-soft"} cat-badge-with-icon">${section.logoSvg}<span>${section.label}</span></span>
              <h3 style="margin:8px 0 4px; font-size:1.02rem;"></h3>
              <p class="muted-text">${when} • Time: ${formatTimeMMSS(attempt.timeTakenSeconds)}</p>
            </div>
            <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
              <div class="metric-box tone-blue"><span>Score</span><strong>${formatMarks(calc.score)} / ${formatMarks(calc.maxScore)}</strong></div>
              <div class="metric-box tone-amber"><span>Rank</span><strong data-history-rank>#${lb.rank}</strong></div>
              <div class="metric-box tone-emerald"><span>Accuracy</span><strong>${formatMarks(calc.accuracy)}%</strong></div>
              <button type="button" class="btn btn-primary btn-sm" ${test ? "" : "disabled"}>View Analysis</button>
            </div>
          `;
          row.querySelector("h3").textContent = attempt.testTitle || attempt.testId;
          const viewBtn = row.querySelector("button");
          if (test) {
            viewBtn.addEventListener("click", () => this.examEngine.showAnalytics(attempt, test));
          }
          if (!rankElsByTest.has(attempt.testId)) rankElsByTest.set(attempt.testId, []);
          rankElsByTest.get(attempt.testId).push({ attempt, test, el: row.querySelector("[data-history-rank]") });
          container.appendChild(row);
        } catch (err) {
          console.warn("[TestPro History] Skipped malformed attempt row:", err?.message || err);
        }
      });

      rankElsByTest.forEach((items, testId) => {
        const bestForTest = authService.getBestAttempt(testId) || items[0]?.attempt;
        const testObj = items[0]?.test;
        const bestCalc = bestForTest ? calculateAttemptMetrics(bestForTest, testObj) : null;
        authService
          .fetchLeaderboardSummary(testId, {
            currentUserScore: bestCalc?.score ?? null,
            currentUserAccuracy: bestCalc?.accuracy ?? null,
            currentUserAttempts: items.length,
            currentUserTime: bestForTest?.timeTakenSeconds ?? 0,
            includeCurrentUser: true
          })
          .then((remoteSummary) => {
            if (!remoteSummary || renderToken !== this._hubRenderToken) return;
            items.forEach(({ attempt, test, el }) => {
              if (!el) return;
              const calc = calculateAttemptMetrics(attempt, test);
              if (bestCalc && Math.abs(calc.score - bestCalc.score) < 1e-6) {
                const realLb = computeLeaderboard(attempt, test, remoteSummary, { includeCurrentUser: true });
                if (realLb.rank != null) el.textContent = `#${realLb.rank}`;
                return;
              }
              authService
                .fetchLeaderboardSummary(testId, {
                  currentUserScore: calc.score,
                  currentUserAccuracy: calc.accuracy,
                  currentUserAttempts: items.length,
                  currentUserTime: attempt.timeTakenSeconds ?? 0,
                  includeCurrentUser: true
                })
                .then((rowSummary) => {
                  if (!rowSummary || renderToken !== this._hubRenderToken) return;
                  const realLb = computeLeaderboard(attempt, test, rowSummary, { includeCurrentUser: true });
                  if (realLb.rank != null) el.textContent = `#${realLb.rank}`;
                })
                .catch(() => { });
            });
          })
          .catch(() => { });
      });
      return;
    }

    if (this.hubTab === "leaderboard") {
      const attempts = authService.getAttempts();
      const seenTests = new Set();

      const appendLeaderboardCard = ({ test, bestAttempt, initialRemoteSummary = null }) => {
        const section = getSectionMeta(bestAttempt?.section || bestAttempt?.category || test?.section || test?.category);
        const rules = test ? getTestRules(test) : CONFIG.markingDefaults;
        const maxScore = bestAttempt
          ? calculateAttemptMetrics(bestAttempt, test).maxScore
          : Number((((test?.questions?.length || 0) * Number(rules.positiveMarks ?? 2))).toFixed(2));
        const bestMetrics = bestAttempt ? calculateAttemptMetrics(bestAttempt, test) : null;
        const tid = bestAttempt?.testId || test?.id;
        const userAttemptsCount = tid ? attempts.filter((a) => a.testId === tid).length || 1 : 1;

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
        card.querySelector("h3").textContent = bestAttempt?.testTitle || test?.title || bestAttempt?.testId || "";
        const subEl = card.querySelector("[data-lb-sub]");
        const pillEl = card.querySelector("[data-lb-pill]");
        const listEl = card.querySelector(".leaderboard-list");

        const updateCard = (lb) => {
          const pText = lb.totalParticipants === 1 ? "1 Participant" : `${lb.totalParticipants} Participants`;
          const topScope = lb.totalParticipants > 50 ? " • Showing Top 50" : "";
          if (bestMetrics && lb.rank != null) {
            subEl.textContent = `${pText}${topScope} • Best Score: ${formatMarks(bestMetrics.score)} / ${formatMarks(maxScore)}`;
            pillEl.textContent = `Rank #${lb.rank} • ${lb.percentile}%ile`;
          } else {
            subEl.textContent = `${pText}${topScope} • Not attempted yet`;
            pillEl.textContent = `${pText}`;
          }
          renderLeaderboardRows(listEl, lb, maxScore);
        };

        updateCard(
          computeLeaderboard(bestAttempt, test, initialRemoteSummary, {
            includeCurrentUser: Boolean(bestAttempt)
          })
        );
        container.appendChild(card);

        if (!initialRemoteSummary && tid) {
          authService
            .fetchLeaderboardSummary(tid, {
              currentUserScore: bestMetrics?.score ?? null,
              currentUserAccuracy: bestMetrics?.accuracy ?? null,
              currentUserAttempts: userAttemptsCount,
              currentUserTime: bestAttempt?.timeTakenSeconds ?? 0,
              includeCurrentUser: Boolean(bestAttempt)
            })
            .then((remoteSummary) => {
              if (!remoteSummary || renderToken !== this._hubRenderToken) return;
              updateCard(
                computeLeaderboard(bestAttempt, test, remoteSummary, {
                  includeCurrentUser: Boolean(bestAttempt)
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
          const bestAttempt = authService.getBestAttempt(attempt.testId) || attempt;
          appendLeaderboardCard({ test, bestAttempt });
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
                appendLeaderboardCard({ test, bestAttempt: null, initialRemoteSummary: summary });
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
