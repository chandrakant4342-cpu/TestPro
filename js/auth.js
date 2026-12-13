/**
 * TestPro Hybrid Auth & Cloud Sync Engine (js/auth.js)
 * ---------------------------------------------------------------------------
 * Uses Firebase Modular SDK v10 via CDN when configured in js/config.js,
 * and falls back gracefully to localStorage Guest Mode when keys are blank.
 */

import { CONFIG } from "./config.js";
import { reportOffline } from "./online-only.js";

const LEADERBOARD_TOP_LIMIT = 50;
const LEADERBOARD_CACHE_TTL_MS = 60 * 1000;

const DEFAULT_STORE = () => ({
  attempts: [],
  bookmarks: [],
  updatedAt: null
});

export function normalizeTestKey(testId) {
  return (
    String(testId || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "default_test"
  );
}

export function sanitizePublicName(rawName) {
  const str = String(rawName || "").trim();
  if (!str || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str)) {
    return "Candidate";
  }
  return str;
}

function withTimeout(promise, ms = 8000, label = "Operation") {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = window.setTimeout(() => reject(new Error(`${label} timed out`)), ms);
    })
  ]).finally(() => {
    if (timer) window.clearTimeout(timer);
  });
}

class AuthSyncService {
  constructor() {
    this.mode = "guest";
    this.isConfigured = false;
    this.isReady = false;
    this.user = null;
    this.store = this._readLocal(CONFIG.authSettings.guestStorageKey);
    this.listeners = new Set();

    this._fb = null;
    this._auth = null;
    this._db = null;
    this._provider = null;
    this._authUnsub = null;
    this._initPromise = null;
    this._offlineInitError = false;
    this._syncToken = 0;
    this._profileFullName = "";
    this._leaderboardCache = new Map();
    this.isAdmin = false;
    this._adminCheckedUid = null;
    this._adminFeedbackCache = [];

    // Pre-hydrate synchronously from browserLocalPersistence so cached UI renders immediately
    const fbCfg = CONFIG.firebase || {};
    const hasKeys = Boolean(
      CONFIG.features.enableGoogleLogin &&
      fbCfg.apiKey &&
      fbCfg.authDomain &&
      fbCfg.projectId &&
      fbCfg.appId
    );
    if (hasKeys) {
      this.isConfigured = true;
      this.mode = "firebase";
      const persistedUser = this._readPersistedUserSync();
      if (persistedUser?.uid) {
        this.user = persistedUser;
        this.store = this._readLocal(`${CONFIG.authSettings.userCachePrefix}${persistedUser.uid}`);
      }
    }
  }

  _readPersistedUserSync() {
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith("firebase:authUser:")) {
          const raw = localStorage.getItem(k);
          if (raw && raw !== "null") {
            const parsed = JSON.parse(raw);
            if (parsed && parsed.uid) {
              return {
                uid: parsed.uid,
                displayName: parsed.displayName || "TestPro Learner",
                email: parsed.email || "",
                photoURL: parsed.photoURL || ""
              };
            }
          }
        }
      }
    } catch {
      // Ignore storage access restrictions
    }
    return null;
  }

  async waitUntilReady() {
    if (this.isReady) return this.getAuthState();
    if (this._initPromise) return this._initPromise;
    return this.init();
  }

  async init() {
    if (this._initPromise) return this._initPromise;
    this._initPromise = this._doInit();
    return this._initPromise;
  }

  async _doInit() {
    const fbCfg = CONFIG.firebase || {};
    const hasKeys = Boolean(
      CONFIG.features.enableGoogleLogin &&
      fbCfg.apiKey &&
      fbCfg.authDomain &&
      fbCfg.projectId &&
      fbCfg.appId
    );

    if (!hasKeys) {
      this.mode = "guest";
      this.isConfigured = false;
      this.isReady = true;
      this._notify();
      return this.getAuthState();
    }

    try {
      this._offlineInitError = false;
      const ver = CONFIG.firebaseSdkVersion || "10.14.1";
      const base = `https://www.gstatic.com/firebasejs/${ver}`;
      const [appMod, authMod, fsMod] = await Promise.all([
        import(`${base}/firebase-app.js`),
        import(`${base}/firebase-auth.js`),
        import(`${base}/firebase-firestore.js`)
      ]);

      const app = appMod.getApps().length
        ? appMod.getApps()[0]
        : appMod.initializeApp(fbCfg);

      this._auth = authMod.getAuth(app);
      if (typeof authMod.setPersistence === "function" && authMod.browserLocalPersistence) {
        await authMod.setPersistence(this._auth, authMod.browserLocalPersistence).catch((err) => {
          console.warn("[TestPro Auth] Persistence setup notice:", err?.message || err);
        });
      }
      if (typeof this._auth.authStateReady === "function") {
        await withTimeout(this._auth.authStateReady(), 6000, "Auth state ready").catch(() => {});
      }
      this._db = fsMod.getFirestore(app);
      this._provider = new authMod.GoogleAuthProvider();
      this._provider.setCustomParameters({ prompt: "select_account" });
      this._fb = { appMod, authMod, fsMod };
      this.isConfigured = true;
      this.mode = "firebase";

      if (this._authUnsub) {
        this._authUnsub();
        this._authUnsub = null;
      }

      await new Promise((resolve) => {
        let resolved = false;
        const finishInit = () => {
          if (!resolved) {
            resolved = true;
            this.isReady = true;
            resolve();
          }
        };
        const safetyTimer = window.setTimeout(finishInit, 6000);

        this._authUnsub = authMod.onAuthStateChanged(this._auth, (firebaseUser) => {
          window.clearTimeout(safetyTimer);
          this._handleUserChange(firebaseUser);
          finishInit();
        });
      });
    } catch (err) {
      console.warn("[TestPro Auth] Network/Firebase init paused while offline:", err?.message || err);
      this._offlineInitError = true;
      this._initPromise = null;
      this.isConfigured = true;
      this.mode = "firebase";
      this.isReady = false;
      reportOffline();
      this._notify();
    }

    return this.getAuthState();
  }

  onAuthChange(callback) {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  _notify() {
    const state = this.getAuthState();
    this.listeners.forEach((cb) => {
      try {
        cb(state);
      } catch (e) {
        console.error("[TestPro Auth] Listener error:", e);
      }
    });
  }

  getAuthState() {
    return {
      isReady: this.isReady,
      isConfigured: this.isConfigured,
      mode: this.mode,
      isLoggedIn: Boolean(this.user),
      user: this.user ? { ...this.user } : null
    };
  }

  async signInWithGoogle() {
    if (!CONFIG.features.enableGoogleLogin) {
      return { ok: false, reason: "disabled" };
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      reportOffline();
      return { ok: false, reason: "offline" };
    }
    if (!this.isConfigured) {
      return { ok: false, reason: "firebase_unconfigured" };
    }
    if (this._offlineInitError || !this._auth || !this._fb) {
      reportOffline();
      return { ok: false, reason: "offline" };
    }

    try {
      if (typeof this._fb.authMod.setPersistence === "function" && this._fb.authMod.browserLocalPersistence) {
        await this._fb.authMod.setPersistence(this._auth, this._fb.authMod.browserLocalPersistence).catch(() => {});
      }
      const provider = this._provider || new this._fb.authMod.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      const result = await this._fb.authMod.signInWithPopup(this._auth, provider);
      return { ok: true, user: result.user };
    } catch (err) {
      const code = err?.code || "";
      if (code === "auth/network-request-failed" || (typeof navigator !== "undefined" && navigator.onLine === false)) {
        reportOffline();
        return { ok: false, reason: "offline" };
      }
      if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
        return { ok: false, reason: "cancelled" };
      }
      if (code === "auth/popup-blocked") {
        return {
          ok: false,
          reason: "error",
          message: "Popup was blocked by your browser. Please allow popups for Google Sign-In."
        };
      }
      return { ok: false, reason: "error", message: err?.message || "Google Sign-In failed." };
    }
  }

  async signOutUser() {
    if (this._auth && this._fb) {
      await this._fb.authMod.signOut(this._auth);
    } else {
      this.user = null;
      this.store = this._readLocal(CONFIG.authSettings.guestStorageKey);
      this._notify();
    }
  }

  async getUserProfileWithStatus(uid) {
    if (!uid || !this._db || !this._fb) {
      return { ok: false, confirmedEmpty: false, source: "unavailable", data: null };
    }
    const { doc, getDoc, getDocFromServer } = this._fb.fsMod;
    const userRef = doc(this._db, CONFIG.authSettings.firestoreUsersCollection, uid);
    try {
      if (typeof getDocFromServer === "function") {
        const snap = await withTimeout(getDocFromServer(userRef), 7000, "Profile fetch");
        return {
          ok: true,
          confirmedEmpty: !snap.exists(),
          source: "server",
          data: snap.exists() ? snap.data() : null
        };
      }
      const snap = await withTimeout(getDoc(userRef), 7000, "Profile fetch");
      return {
        ok: true,
        confirmedEmpty: !snap.exists(),
        source: "cache",
        data: snap.exists() ? snap.data() : null
      };
    } catch {
      try {
        const snap = await withTimeout(getDoc(userRef), 5000, "Profile cache fetch");
        if (snap.exists()) {
          return { ok: true, confirmedEmpty: false, source: "cache", data: snap.data() };
        }
        return { ok: false, confirmedEmpty: false, source: "error", data: null };
      } catch {
        return { ok: false, confirmedEmpty: false, source: "error", data: null };
      }
    }
  }

  async getUserProfile(uid) {
    const res = await this.getUserProfileWithStatus(uid);
    return res.data;
  }

  async saveUserProfile(uid, profileData) {
    if (!uid || !this._db || !this._fb) return false;
    const { doc, setDoc } = this._fb.fsMod;
    const userRef = doc(this._db, CONFIG.authSettings.firestoreUsersCollection, uid);
    const payload = { ...profileData, profileCompleted: true };
    if (payload.fullName) {
      this._profileFullName = String(payload.fullName).trim();
    }
    const lbCol = CONFIG.authSettings.firestoreLeaderboardCollection || "leaderboard";
    const resultsCol = CONFIG.authSettings.firestoreTestResultsCollection || "testResults";
    const rankingsCol = CONFIG.authSettings.firestoreTestRankingsCollection || "testRankings";
    const lbRef = doc(this._db, lbCol, uid);
    const updatedName = this.getPublicDisplayName();
    const primaryWrite = setDoc(userRef, { profile: payload, ...payload }, { merge: true });
    const secondaryWrites = [
      setDoc(
        lbRef,
        {
          uid,
          name: updatedName,
          displayName: updatedName,
          updatedAt: new Date().toISOString()
        },
        { merge: true }
      )
    ];

    const seenTests = new Set(this.store.attempts.map((a) => a?.testId).filter(Boolean));
    seenTests.forEach((tid) => {
      const normalizedKey = normalizeTestKey(tid);
      const nameUpdate = {
        uid,
        testId: tid,
        testKey: normalizedKey,
        name: updatedName,
        displayName: updatedName,
        updatedAt: new Date().toISOString()
      };
      secondaryWrites.push(setDoc(doc(this._db, resultsCol, tid, "entries", uid), nameUpdate, { merge: true }));
      secondaryWrites.push(setDoc(doc(this._db, rankingsCol, normalizedKey, "participants", uid), nameUpdate, { merge: true }));
    });

    await withTimeout(primaryWrite, 8000, "Profile save");
    await withTimeout(Promise.allSettled(secondaryWrites), 5000, "Profile name sync").catch(() => {});
    this._leaderboardCache.clear();
    return true;
  }

  _buildTestResultEntry(testId, attempts, displayNameOverride = "") {
    const targetKey = normalizeTestKey(testId);
    const matching = attempts.filter((a) => a?.testId === testId || normalizeTestKey(a?.testId) === targetKey);
    if (!matching.length) return null;
    const best = matching.reduce((b, curr) => {
      if (curr.score > b.score) return curr;
      if (curr.score === b.score && (curr.timeTakenSeconds ?? 0) < (b.timeTakenSeconds ?? 0)) return curr;
      return b;
    }, matching[0]);
    const name = sanitizePublicName(displayNameOverride || this._profileFullName || this.user?.displayName);
    const totalQuestions =
      best.totalQuestions ??
      Math.max(0, Number(best.correct ?? 0) + Number(best.incorrect ?? 0) + Number(best.unattempted ?? 0));
    return {
      testId,
      testKey: targetKey,
      testTitle: best.testTitle || testId,
      uid: this.user?.uid || "",
      name,
      displayName: name,
      score: Number(best.score ?? 0),
      maxScore: Number(best.maxScore ?? 0),
      accuracy: Number(best.accuracy ?? 0),
      correct: best.correct ?? 0,
      incorrect: best.incorrect ?? 0,
      unattempted: best.unattempted ?? 0,
      totalQuestions,
      attempts: matching.length,
      timeTakenSeconds: best.timeTakenSeconds ?? 0,
      submittedAt: best.submittedAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
  }

  _buildLeaderboardSnapshot(attempts, displayNameOverride = "") {
    const testsMap = {};
    const countsByTest = {};
    for (const a of attempts) {
      if (!a?.testId) continue;
      countsByTest[a.testId] = (countsByTest[a.testId] || 0) + 1;
      const prev = testsMap[a.testId];
      const isBetter =
        !prev ||
        a.score > prev.score ||
        (a.score === prev.score && (a.timeTakenSeconds ?? 0) < (prev.timeTakenSeconds ?? 0));
      if (isBetter) {
        testsMap[a.testId] = {
          testId: a.testId,
          testTitle: a.testTitle || a.testId,
          score: a.score,
          maxScore: a.maxScore,
          accuracy: a.accuracy ?? 0,
          timeTakenSeconds: a.timeTakenSeconds ?? 0,
          submittedAt: a.submittedAt || new Date().toISOString()
        };
      }
    }
    Object.keys(testsMap).forEach((tid) => {
      testsMap[tid].attempts = countsByTest[tid] || 1;
    });
    const bestList = Object.values(testsMap);
    const aggregateScore = Number(bestList.reduce((sum, t) => sum + (Number(t.score) || 0), 0).toFixed(2));
    return {
      uid: this.user?.uid || "",
      displayName: sanitizePublicName(displayNameOverride || this._profileFullName || this.user?.displayName),
      attempts: attempts.length,
      score: aggregateScore,
      tests: testsMap,
      updatedAt: new Date().toISOString()
    };
  }

  _handleUserChange(firebaseUser) {
    const token = ++this._syncToken;
    this._leaderboardCache.clear();
    this.isAdmin = false;
    this._adminCheckedUid = null;
    this._adminFeedbackCache = [];

    if (!firebaseUser) {
      this.user = null;
      this._profileFullName = "";
      this.store = this._readLocal(CONFIG.authSettings.guestStorageKey);
      this._notify();
      return;
    }

    this.user = {
      uid: firebaseUser.uid,
      displayName: firebaseUser.displayName || "TestPro Learner",
      email: firebaseUser.email || "",
      photoURL: firebaseUser.photoURL || ""
    };

    const userCacheKey = `${CONFIG.authSettings.userCachePrefix}${this.user.uid}`;
    this.store = this._readLocal(userCacheKey);
    // Notify UI immediately without blocking onAuthStateChanged
    this._notify();

    // Sync cloud attempts/bookmarks asynchronously in background
    this._syncWithFirestoreOnLogin(token)
      .then((synced) => {
        if (synced && token === this._syncToken && this.user) {
          this._writeLocal(userCacheKey, this.store);
          this._notify();
        }
      })
      .catch((err) => {
        console.warn("[TestPro Auth] Cloud sync delayed, using local cache:", err?.message || err);
      });
  }

  async _syncWithFirestoreOnLogin(syncToken = this._syncToken) {
    if (!this._db || !this._fb || !this.user) return false;
    const expectedUid = this.user.uid;
    const { doc, getDoc, setDoc, collection, getDocs } = this._fb.fsMod;
    const usersCol = CONFIG.authSettings.firestoreUsersCollection;
    const attemptsColName = CONFIG.authSettings.attemptsSubcollection;

    const userRef = doc(this._db, usersCol, expectedUid);
    const userSnap = await withTimeout(getDoc(userRef), 8000, "User sync");
    if (syncToken !== this._syncToken || this.user?.uid !== expectedUid) return false;

    const cloudUserData = userSnap.exists() ? userSnap.data() : {};
    const cloudName = String(cloudUserData.fullName || cloudUserData.profile?.fullName || "").trim();
    if (cloudName) this._profileFullName = cloudName;
    const cloudBookmarks = Array.isArray(cloudUserData.bookmarks) ? cloudUserData.bookmarks : [];

    const attemptsRef = collection(this._db, usersCol, expectedUid, attemptsColName);
    const attemptSnaps = await withTimeout(getDocs(attemptsRef), 8000, "Attempts sync");
    if (syncToken !== this._syncToken || this.user?.uid !== expectedUid) return false;

    const cloudAttempts = [];
    attemptSnaps.forEach((d) => cloudAttempts.push(d.data()));

    let guestData = DEFAULT_STORE();
    if (CONFIG.authSettings.mergeGuestOnLogin) {
      guestData = this._readLocal(CONFIG.authSettings.guestStorageKey);
    }

    const mergedAttemptsMap = new Map();
    [...cloudAttempts, ...this.store.attempts, ...guestData.attempts].forEach((a) => {
      if (a && a.attemptId) mergedAttemptsMap.set(a.attemptId, a);
    });
    const mergedAttempts = Array.from(mergedAttemptsMap.values()).sort(
      (a, b) => new Date(b.submittedAt) - new Date(a.submittedAt)
    );

    const bookmarkSet = new Map();
    [...cloudBookmarks, ...this.store.bookmarks, ...guestData.bookmarks].forEach((b) => {
      if (b && b.testId && b.questionId !== undefined) {
        bookmarkSet.set(`${b.testId}::${b.questionId}`, b);
      }
    });
    const mergedBookmarks = Array.from(bookmarkSet.values());

    const bestScores = { ...(cloudUserData.bestScores || {}) };
    for (const a of mergedAttempts) {
      if (!a?.testId) continue;
      const prev = bestScores[a.testId];
      const isBetter =
        !prev ||
        a.score > prev.score ||
        (a.score === prev.score && a.timeTakenSeconds < prev.timeTakenSeconds);
      if (isBetter) {
        bestScores[a.testId] = {
          testId: a.testId,
          score: a.score,
          maxScore: a.maxScore,
          accuracy: a.accuracy,
          timeTakenSeconds: a.timeTakenSeconds,
          submittedAt: a.submittedAt
        };
      }
    }

    const cloudAttemptIds = new Set(cloudAttempts.map((a) => a.attemptId));
    const uploads = [];
    for (const attempt of mergedAttempts) {
      if (!cloudAttemptIds.has(attempt.attemptId)) {
        const ref = doc(this._db, usersCol, expectedUid, attemptsColName, attempt.attemptId);
        uploads.push(setDoc(ref, attempt));
      }
    }

    uploads.push(
      setDoc(
        userRef,
        {
          displayName: this.user.displayName,
          email: this.user.email,
          bookmarks: mergedBookmarks,
          bestScores,
          updatedAt: new Date().toISOString()
        },
        { merge: true }
      )
    );

    if (mergedAttempts.length > 0) {
      const lbCol = CONFIG.authSettings.firestoreLeaderboardCollection || "leaderboard";
      const resultsCol = CONFIG.authSettings.firestoreTestResultsCollection || "testResults";
      const rankingsCol = CONFIG.authSettings.firestoreTestRankingsCollection || "testRankings";
      const lbRef = doc(this._db, lbCol, expectedUid);
      uploads.push(setDoc(lbRef, this._buildLeaderboardSnapshot(mergedAttempts, cloudName), { merge: true }));

      const seenTests = new Set(mergedAttempts.map((a) => a?.testId).filter(Boolean));
      seenTests.forEach((tid) => {
        const entry = this._buildTestResultEntry(tid, mergedAttempts, cloudName);
        if (entry) {
          uploads.push(setDoc(doc(this._db, resultsCol, tid, "entries", expectedUid), entry, { merge: true }));
          uploads.push(
            setDoc(doc(this._db, rankingsCol, entry.testKey, "participants", expectedUid), entry, { merge: true })
          );
        }
      });
    }

    await withTimeout(Promise.allSettled(uploads), 8000, "Cloud upload");
    if (syncToken !== this._syncToken || this.user?.uid !== expectedUid) return false;

    this.store = {
      attempts: mergedAttempts,
      bookmarks: mergedBookmarks,
      updatedAt: new Date().toISOString()
    };

    if (CONFIG.authSettings.mergeGuestOnLogin && (guestData.attempts.length || guestData.bookmarks.length)) {
      this._writeLocal(CONFIG.authSettings.guestStorageKey, DEFAULT_STORE());
    }
    return true;
  }

  _currentCacheKey() {
    return this.user
      ? `${CONFIG.authSettings.userCachePrefix}${this.user.uid}`
      : CONFIG.authSettings.guestStorageKey;
  }

  _readLocal(key) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return DEFAULT_STORE();
      const parsed = JSON.parse(raw);
      return {
        attempts: Array.isArray(parsed.attempts) ? parsed.attempts : [],
        bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
        updatedAt: parsed.updatedAt || null
      };
    } catch {
      return DEFAULT_STORE();
    }
  }

  _writeLocal(key, data) {
    try {
      localStorage.setItem(key, JSON.stringify(data));
    } catch (e) {
      console.warn("[TestPro Auth] Failed to persist localStorage:", e);
    }
  }

  async saveAttempt(attempt) {
    const normalized = {
      ...attempt,
      attemptId: attempt.attemptId || `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      submittedAt: attempt.submittedAt || new Date().toISOString()
    };

    this.store.attempts = [
      normalized,
      ...this.store.attempts.filter((a) => a.attemptId !== normalized.attemptId)
    ];
    this.store.updatedAt = new Date().toISOString();
    this._writeLocal(this._currentCacheKey(), this.store);
    this._leaderboardCache.delete(normalizeTestKey(normalized.testId));

    if (!this.isReady && this._initPromise) {
      await this._initPromise.catch(() => {});
    }

    if (this.user && this._db && this._fb) {
      try {
        const { doc, setDoc } = this._fb.fsMod;
        const ref = doc(
          this._db,
          CONFIG.authSettings.firestoreUsersCollection,
          this.user.uid,
          CONFIG.authSettings.attemptsSubcollection,
          normalized.attemptId
        );
        const best = this.getBestAttempt(normalized.testId) || normalized;
        const userRef = doc(this._db, CONFIG.authSettings.firestoreUsersCollection, this.user.uid);
        const lbCol = CONFIG.authSettings.firestoreLeaderboardCollection || "leaderboard";
        const resultsCol = CONFIG.authSettings.firestoreTestResultsCollection || "testResults";
        const rankingsCol = CONFIG.authSettings.firestoreTestRankingsCollection || "testRankings";
        const normalizedKey = normalizeTestKey(normalized.testId);
        const lbRef = doc(this._db, lbCol, this.user.uid);
        const testEntryRef = doc(this._db, resultsCol, normalized.testId, "entries", this.user.uid);
        const rankingRef = doc(this._db, rankingsCol, normalizedKey, "participants", this.user.uid);
        const testEntry = this._buildTestResultEntry(normalized.testId, this.store.attempts);

        await withTimeout(
          Promise.allSettled([
            setDoc(ref, normalized),
            setDoc(
              userRef,
              {
                bestScores: {
                  [normalized.testId]: {
                    testId: normalized.testId,
                    score: best.score,
                    maxScore: best.maxScore,
                    accuracy: best.accuracy,
                    timeTakenSeconds: best.timeTakenSeconds,
                    submittedAt: best.submittedAt
                  }
                },
                updatedAt: new Date().toISOString()
              },
              { merge: true }
            ),
            setDoc(lbRef, this._buildLeaderboardSnapshot(this.store.attempts), { merge: true }),
            testEntry ? setDoc(testEntryRef, testEntry, { merge: true }) : Promise.resolve(),
            testEntry ? setDoc(rankingRef, testEntry, { merge: true }) : Promise.resolve()
          ]),
          8000,
          "Save attempt"
        );
      } catch (err) {
        console.warn("[TestPro Auth] Attempt cached locally; Firestore write failed:", err?.message || err);
      }
    }

    this._notify();
    return normalized;
  }

  getPublicDisplayName() {
    return sanitizePublicName(this._profileFullName || this.user?.displayName || "Candidate");
  }

  invalidateLeaderboardCache(testId = null) {
    if (!testId) {
      this._leaderboardCache.clear();
      return;
    }
    this._leaderboardCache.delete(normalizeTestKey(testId));
  }

  async _getDocsFresh(queryOrRef, label) {
    const { getDocs, getDocsFromServer } = this._fb.fsMod;
    try {
      return typeof getDocsFromServer === "function"
        ? await withTimeout(getDocsFromServer(queryOrRef), 6500, label)
        : await withTimeout(getDocs(queryOrRef), 6500, label);
    } catch (err) {
      if (err?.code === "permission-denied") throw err;
      return await withTimeout(getDocs(queryOrRef), 4500, `${label} fallback`);
    }
  }

  async fetchLeaderboardSummary(
    testId,
    {
      currentUserScore = null,
      currentUserAccuracy = null,
      currentUserAttempts = null,
      currentUserTime = null,
      includeCurrentUser = false,
      forceRefresh = false
    } = {}
  ) {
    if (!testId) return null;
    if (!this.isReady && this._initPromise) {
      await this._initPromise.catch(() => {});
    }
    if (!this._db || !this._fb) return null;

    const {
      collection,
      doc,
      getDoc,
      getDocFromServer,
      getCountFromServer,
      query,
      orderBy,
      limit,
      where
    } = this._fb.fsMod;

    const rankingsCol = CONFIG.authSettings.firestoreTestRankingsCollection || "testRankings";
    const normalizedKey = normalizeTestKey(testId);
    const participantsCol = collection(this._db, rankingsCol, normalizedKey, "participants");
    const currentUid = this.user?.uid || null;
    const now = Date.now();

    let cached = !forceRefresh ? this._leaderboardCache.get(normalizedKey) : null;
    if (cached && now - cached.fetchedAt >= LEADERBOARD_CACHE_TTL_MS) {
      cached = null;
      this._leaderboardCache.delete(normalizedKey);
    }

    if (!cached) {
      try {
        const topQuery = query(participantsCol, orderBy("score", "desc"), limit(LEADERBOARD_TOP_LIMIT));
        const topSnap = await this._getDocsFresh(topQuery, "Top 50 leaderboard");
        const topEntries = [];

        topSnap.forEach((docSnap) => {
          const d = docSnap.data() || {};
          const numScore = Number(d.score);
          if (!Number.isFinite(numScore)) return;
          const uid = d.uid || docSnap.id;
          topEntries.push({
            uid,
            name: sanitizePublicName(d.name || d.displayName),
            score: numScore,
            maxScore: Number(d.maxScore ?? 0),
            accuracy: Number(d.accuracy ?? 0),
            attempts: Number(d.attempts ?? 1),
            timeTakenSeconds: Number(d.timeTakenSeconds ?? 0)
          });
        });

        let totalParticipants = topEntries.length;
        if (topEntries.length >= LEADERBOARD_TOP_LIMIT && typeof getCountFromServer === "function") {
          try {
            const totalSnap = await withTimeout(
              getCountFromServer(participantsCol),
              5000,
              "Total participants count"
            );
            const serverTotal = Number(totalSnap?.data?.()?.count);
            if (Number.isFinite(serverTotal) && serverTotal >= topEntries.length) {
              totalParticipants = serverTotal;
            }
          } catch (countErr) {
            console.warn("[TestPro Leaderboard] Total participants count skipped:", countErr?.message || countErr);
          }
        }

        cached = {
          topEntries,
          totalParticipants,
          fetchedAt: Date.now(),
          userRankCache: new Map()
        };
        this._leaderboardCache.set(normalizedKey, cached);
      } catch (err) {
        console.warn("[TestPro Leaderboard] Top 50 query skipped:", err?.message || err);
        return null;
      }
    }

    const topEntries = cached.topEntries.slice(0, LEADERBOARD_TOP_LIMIT).map((entry, idx) => {
      const isUser = Boolean(currentUid && entry.uid === currentUid);
      return {
        ...entry,
        name: isUser ? this.getPublicDisplayName() : sanitizePublicName(entry.name),
        rank: idx + 1,
        isUser
      };
    });

    const hasOverrideScore =
      currentUserScore !== null &&
      currentUserScore !== undefined &&
      Number.isFinite(Number(currentUserScore));
    const overrideScoreNum = hasOverrideScore ? Number(currentUserScore) : null;

    const topUserIdx = currentUid ? topEntries.findIndex((e) => e.uid === currentUid) : -1;
    const baseTotal = Math.max(cached.totalParticipants, topEntries.length);

    if (topUserIdx !== -1 && (!hasOverrideScore || Math.abs(overrideScoreNum - topEntries[topUserIdx].score) < 1e-6 || overrideScoreNum >= topEntries[topUserIdx].score)) {
      const rank = topUserIdx + 1;
      const totalParticipants = baseTotal;
      const percentile =
        totalParticipants > 1
          ? Number((((totalParticipants - rank) / totalParticipants) * 100).toFixed(1))
          : 100;

      return {
        topEntries,
        totalParticipants,
        rank,
        percentile,
        isBelowTop50: false,
        currentUserEntry: topEntries[topUserIdx]
      };
    }

    if (!currentUid) {
      return {
        topEntries,
        totalParticipants: baseTotal,
        rank: null,
        percentile: null,
        isBelowTop50: false,
        currentUserEntry: null
      };
    }

    const rankCacheKey = `${currentUid}:${hasOverrideScore ? overrideScoreNum : "doc"}:${includeCurrentUser ? 1 : 0}`;
    const cachedUserRank = cached.userRankCache.get(rankCacheKey);
    if (cachedUserRank && Date.now() - cachedUserRank.fetchedAt < LEADERBOARD_CACHE_TTL_MS) {
      return {
        topEntries,
        totalParticipants: cachedUserRank.totalParticipants,
        rank: cachedUserRank.rank,
        percentile: cachedUserRank.percentile,
        isBelowTop50: cachedUserRank.isBelowTop50,
        currentUserEntry: cachedUserRank.currentUserEntry
      };
    }

    let ownData = null;
    try {
      const ownRef = doc(this._db, rankingsCol, normalizedKey, "participants", currentUid);
      const ownSnap =
        typeof getDocFromServer === "function"
          ? await withTimeout(getDocFromServer(ownRef), 5000, "User rank doc").catch(() =>
              withTimeout(getDoc(ownRef), 4000, "User rank doc fallback")
            )
          : await withTimeout(getDoc(ownRef), 5000, "User rank doc");
      if (ownSnap?.exists?.()) {
        ownData = ownSnap.data() || null;
      }
    } catch (ownErr) {
      console.warn("[TestPro Leaderboard] User participant doc read skipped:", ownErr?.message || ownErr);
    }

    const ownDocScore = ownData && Number.isFinite(Number(ownData.score)) ? Number(ownData.score) : null;
    const effectiveScore = hasOverrideScore ? overrideScoreNum : ownDocScore;

    if (effectiveScore === null || (!includeCurrentUser && ownDocScore === null)) {
      return {
        topEntries,
        totalParticipants: baseTotal,
        rank: null,
        percentile: null,
        isBelowTop50: false,
        currentUserEntry: null
      };
    }

    let higherCount = 0;
    if (typeof getCountFromServer === "function") {
      try {
        const aheadQuery = query(participantsCol, where("score", ">", effectiveScore));
        const aheadSnap = await withTimeout(getCountFromServer(aheadQuery), 5000, "Ahead count");
        const countVal = Number(aheadSnap?.data?.()?.count);
        if (Number.isFinite(countVal) && countVal >= 0) {
          higherCount = countVal;
        }
      } catch (aheadErr) {
        console.warn("[TestPro Leaderboard] Ahead count query skipped:", aheadErr?.message || aheadErr);
        higherCount = topEntries.filter((e) => e.score > effectiveScore).length;
      }
    } else {
      higherCount = topEntries.filter((e) => e.score > effectiveScore).length;
    }

    let rank = higherCount + 1;
    if (topUserIdx === -1 && topEntries.length >= LEADERBOARD_TOP_LIMIT && rank <= LEADERBOARD_TOP_LIMIT) {
      rank = LEADERBOARD_TOP_LIMIT + 1;
    }

    const totalParticipants = Math.max(
      baseTotal,
      rank,
      topEntries.length + (topUserIdx === -1 ? 1 : 0)
    );
    const percentile =
      totalParticipants > 1
        ? Number((((totalParticipants - rank) / totalParticipants) * 100).toFixed(1))
        : 100;

    const isBelowTop50 = topUserIdx === -1 && (rank > LEADERBOARD_TOP_LIMIT || topEntries.length >= LEADERBOARD_TOP_LIMIT);
    const currentUserEntry = {
      uid: currentUid,
      name: this.getPublicDisplayName(),
      score: effectiveScore,
      accuracy: Number(currentUserAccuracy ?? ownData?.accuracy ?? 0),
      attempts: Number(currentUserAttempts ?? ownData?.attempts ?? 1),
      timeTakenSeconds: Number(currentUserTime ?? ownData?.timeTakenSeconds ?? 0),
      rank,
      isUser: true
    };

    cached.userRankCache.set(rankCacheKey, {
      totalParticipants,
      rank,
      percentile,
      isBelowTop50,
      currentUserEntry,
      fetchedAt: Date.now()
    });

    return {
      topEntries,
      totalParticipants,
      rank,
      percentile,
      isBelowTop50,
      currentUserEntry
    };
  }

  getAttempts() {
    return [...this.store.attempts];
  }

  getLatestAttempt(testId) {
    return this.store.attempts.find((a) => a.testId === testId) || null;
  }

  getBestAttempt(testId) {
    const matching = this.store.attempts.filter((a) => a.testId === testId);
    if (!matching.length) return null;
    return matching.reduce((best, curr) => (curr.score > best.score ? curr : best), matching[0]);
  }

  isBookmarked(testId, questionId) {
    return this.store.bookmarks.some(
      (b) => b.testId === testId && String(b.questionId) === String(questionId)
    );
  }

  getBookmarks() {
    return [...this.store.bookmarks];
  }

  async toggleBookmark(testId, questionId) {
    if (!CONFIG.features.enableBookmarks) return false;
    const exists = this.isBookmarked(testId, questionId);

    if (exists) {
      this.store.bookmarks = this.store.bookmarks.filter(
        (b) => !(b.testId === testId && String(b.questionId) === String(questionId))
      );
    } else {
      this.store.bookmarks = [
        { testId, questionId, savedAt: new Date().toISOString() },
        ...this.store.bookmarks
      ];
    }

    this.store.updatedAt = new Date().toISOString();
    this._writeLocal(this._currentCacheKey(), this.store);
    this._leaderboardCache.delete(normalizeTestKey(normalized.testId));

    if (!this.isReady && this._initPromise) {
      await this._initPromise.catch(() => {});
    }

    if (this.user && this._db && this._fb) {
      try {
        const { doc, setDoc } = this._fb.fsMod;
        const userRef = doc(this._db, CONFIG.authSettings.firestoreUsersCollection, this.user.uid);
        await setDoc(
          userRef,
          { bookmarks: this.store.bookmarks, updatedAt: this.store.updatedAt },
          { merge: true }
        );
      } catch (err) {
        console.warn("[TestPro Auth] Bookmark saved locally; Firestore sync failed:", err?.message || err);
      }
    }

    this._notify();
    return !exists;
  }

  getStats() {
    const attempts = this.store.attempts;
    const uniqueTests = new Set(attempts.map((a) => a.testId)).size;
    const avgAccuracy = attempts.length
      ? Math.round(attempts.reduce((sum, a) => sum + (a.accuracy || 0), 0) / attempts.length)
      : 0;

    const days = Array.from(
      new Set(
        attempts
          .map((a) => (a.submittedAt ? a.submittedAt.slice(0, 10) : null))
          .filter(Boolean)
      )
    ).sort((a, b) => (a > b ? -1 : 1));

    let streak = 0;
    if (days.length > 0) {
      const today = new Date();
      const todayStr = today.toISOString().slice(0, 10);
      const yesterday = new Date(today.getTime() - 86400000).toISOString().slice(0, 10);
      if (days[0] === todayStr || days[0] === yesterday) {
        streak = 1;
        for (let i = 1; i < days.length; i++) {
          const prev = new Date(days[i - 1]);
          const curr = new Date(days[i]);
          const diffDays = Math.round((prev - curr) / 86400000);
          if (diffDays === 1) streak += 1;
          else break;
        }
      }
    }

    return {
      totalAttempts: attempts.length,
      uniqueTests,
      avgAccuracy,
      bookmarksCount: this.store.bookmarks.length,
      streak
    };
  }

  _feedbackStorageKey(uid = this.user?.uid) {
    return `testpro_feedback_v1::${uid || "guest"}`;
  }

  _readLocalFeedbackMap(uid = this.user?.uid) {
    try {
      const raw = localStorage.getItem(this._feedbackStorageKey(uid));
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  _writeLocalFeedbackMap(map, uid = this.user?.uid) {
    try {
      localStorage.setItem(this._feedbackStorageKey(uid), JSON.stringify(map || {}));
    } catch {
      // Ignore storage quota errors
    }
  }

  getLocalFeedbackEntries() {
    const map = this._readLocalFeedbackMap();
    return Object.values(map)
      .filter((item) => item && typeof item === "object" && Number(item.rating) >= 1)
      .sort((a, b) => Date.parse(b.updatedAt || b.createdAt || 0) - Date.parse(a.updatedAt || a.createdAt || 0));
  }

  getAdminFeedbackCache() {
    return Array.isArray(this._adminFeedbackCache) ? [...this._adminFeedbackCache] : [];
  }

  async checkIsAdmin(force = false) {
    if (!this.user?.uid) {
      this.isAdmin = false;
      this._adminCheckedUid = null;
      return false;
    }
    if (!force && this._adminCheckedUid === this.user.uid) {
      return this.isAdmin;
    }

    const adminUids = Array.isArray(CONFIG.admin?.uids) ? CONFIG.admin.uids.map((u) => String(u).trim()).filter(Boolean) : [];
    const adminEmails = Array.isArray(CONFIG.admin?.emails)
      ? CONFIG.admin.emails.map((e) => String(e).trim().toLowerCase()).filter(Boolean)
      : [];
    const userEmail = String(this.user.email || "").trim().toLowerCase();

    if (adminUids.includes(this.user.uid) || (userEmail && adminEmails.includes(userEmail))) {
      this.isAdmin = true;
      this._adminCheckedUid = this.user.uid;
      return true;
    }

    if (!this.isReady && this._initPromise) {
      await this._initPromise.catch(() => {});
    }

    if (!this._db || !this._fb) {
      this.isAdmin = false;
      return false;
    }

    try {
      const { doc, getDoc, getDocFromServer } = this._fb.fsMod;
      const adminsCol = CONFIG.authSettings.firestoreAdminsCollection || "admins";
      const adminRef = doc(this._db, adminsCol, this.user.uid);
      const snap =
        typeof getDocFromServer === "function"
          ? await withTimeout(getDocFromServer(adminRef), 5000, "Admin check").catch(() =>
              withTimeout(getDoc(adminRef), 4000, "Admin check fallback")
            )
          : await withTimeout(getDoc(adminRef), 5000, "Admin check");
      this.isAdmin = Boolean(snap?.exists?.());
      this._adminCheckedUid = this.user.uid;
      return this.isAdmin;
    } catch {
      this.isAdmin = false;
      this._adminCheckedUid = this.user.uid;
      return false;
    }
  }

  async getUserTestFeedback(testId) {
    if (!testId) return null;
    const testKey = normalizeTestKey(testId);
    const localMap = this._readLocalFeedbackMap();
    const localEntry = localMap[testKey] || null;

    if (!this.isReady && this._initPromise) {
      await this._initPromise.catch(() => {});
    }
    if (!this.user?.uid || !this._db || !this._fb) {
      return localEntry;
    }

    try {
      const { doc, getDoc, getDocFromServer } = this._fb.fsMod;
      const fbCol = CONFIG.authSettings.firestoreFeedbackCollection || "testFeedback";
      const fbRef = doc(this._db, fbCol, `${this.user.uid}__${testKey}`);
      const snap =
        typeof getDocFromServer === "function"
          ? await withTimeout(getDocFromServer(fbRef), 5000, "Load test feedback").catch(() =>
              withTimeout(getDoc(fbRef), 4000, "Load test feedback fallback")
            )
          : await withTimeout(getDoc(fbRef), 5000, "Load test feedback");

      if (snap?.exists?.()) {
        const d = snap.data() || {};
        const entry = {
          id: snap.id,
          userId: d.userId || this.user.uid,
          userName: sanitizePublicName(d.userName || this.getPublicDisplayName()),
          testId: d.testId || testId,
          testKey: d.testKey || testKey,
          testTitle: d.testTitle || testId,
          section: d.section || "ssc",
          rating: Number(d.rating) || 5,
          feedback: String(d.feedback || ""),
          createdAt: d.createdAt || d.updatedAt || new Date().toISOString(),
          updatedAt: d.updatedAt || d.createdAt || new Date().toISOString()
        };
        localMap[testKey] = entry;
        this._writeLocalFeedbackMap(localMap);
        return entry;
      }
      return localEntry;
    } catch (err) {
      console.warn("[TestPro Feedback] Cloud feedback check skipped:", err?.message || err);
      return localEntry;
    }
  }

  async submitTestFeedback({ testId, testTitle = "", section = "ssc", rating, feedback = "" }) {
    const cleanRating = Math.min(5, Math.max(1, Math.round(Number(rating) || 0)));
    if (!testId || !Number.isFinite(cleanRating) || cleanRating < 1) {
      return { ok: false, reason: "invalid_rating", message: "Please select a 1 to 5 star rating." };
    }

    const testKey = normalizeTestKey(testId);
    const localMap = this._readLocalFeedbackMap();
    const existing = localMap[testKey] || null;
    const nowIso = new Date().toISOString();
    const uid = this.user?.uid || "guest";
    const docId = `${uid}__${testKey}`;
    const entry = {
      id: docId,
      userId: uid,
      userName: this.getPublicDisplayName(),
      testId: String(testId),
      testKey,
      testTitle: String(testTitle || testId),
      section: String(section || "ssc"),
      rating: cleanRating,
      feedback: String(feedback || "").trim().slice(0, 2000),
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso
    };

    localMap[testKey] = entry;
    this._writeLocalFeedbackMap(localMap);

    let syncedToCloud = false;
    let cloudError = null;

    if (!this.isReady && this._initPromise) {
      await this._initPromise.catch(() => {});
    }

    if (this.user?.uid && this._db && this._fb) {
      try {
        const { doc, setDoc } = this._fb.fsMod;
        const fbCol = CONFIG.authSettings.firestoreFeedbackCollection || "testFeedback";
        const fbRef = doc(this._db, fbCol, docId);
        await withTimeout(setDoc(fbRef, entry, { merge: true }), 7000, "Submit feedback");
        syncedToCloud = true;
      } catch (err) {
        cloudError = err?.message || "Firestore write failed";
        console.warn("[TestPro Feedback] Saved locally; Firestore write failed:", cloudError);
      }
    }

    if (this.isAdmin) {
      this._adminFeedbackCache = [
        entry,
        ...this._adminFeedbackCache.filter((item) => item.id !== entry.id)
      ];
    }

    this._notify();
    return {
      ok: true,
      entry,
      isUpdate: Boolean(existing),
      syncedToCloud,
      cloudError
    };
  }

  async fetchAllFeedbackForAdmin({ limitCount = 250, forceRefresh = false } = {}) {
    const allowed = await this.checkIsAdmin(forceRefresh);
    if (!allowed) {
      return { ok: false, reason: "forbidden", items: [] };
    }
    if (!this._db || !this._fb) {
      return { ok: false, reason: "unavailable", items: this.getAdminFeedbackCache() };
    }

    try {
      const { collection, query, orderBy, limit } = this._fb.fsMod;
      const fbCol = CONFIG.authSettings.firestoreFeedbackCollection || "testFeedback";
      const q = query(collection(this._db, fbCol), orderBy("updatedAt", "desc"), limit(limitCount));
      const snap = await this._getDocsFresh(q, "Admin feedback list");
      const items = [];
      snap.forEach((docSnap) => {
        const d = docSnap.data() || {};
        items.push({
          id: docSnap.id,
          userId: d.userId || "",
          userName: sanitizePublicName(d.userName || "Candidate"),
          testId: String(d.testId || ""),
          testKey: String(d.testKey || ""),
          testTitle: String(d.testTitle || d.testId || "Mock Test"),
          section: String(d.section || "ssc"),
          rating: Math.max(1, Math.min(5, Number(d.rating) || 0)),
          feedback: String(d.feedback || ""),
          createdAt: d.createdAt || d.updatedAt || "",
          updatedAt: d.updatedAt || d.createdAt || ""
        });
      });
      this._adminFeedbackCache = items;
      return { ok: true, items };
    } catch (err) {
      const code = err?.code || "";
      console.warn("[TestPro Admin Feedback] Fetch failed:", err?.message || err);
      return {
        ok: false,
        reason: code === "permission-denied" ? "permission-denied" : "error",
        message: err?.message || "Could not load feedback.",
        items: this.getAdminFeedbackCache()
      };
    }
  }
}

export const authService = new AuthSyncService();
