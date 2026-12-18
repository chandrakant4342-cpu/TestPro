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
const AUTH_SESSION_MIRROR_KEY = "testpro_auth_session_v1";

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
    this._cloudSyncPromise = null;
    this._offlineInitError = false;
    this._syncToken = 0;
    this._profileFullName = "";
    this._leaderboardCache = new Map();
    this._attemptCountCache = new Map();
    this._attemptCountInFlight = new Map();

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
      const mirrorRaw = localStorage.getItem(AUTH_SESSION_MIRROR_KEY);
      if (mirrorRaw && mirrorRaw !== "null") {
        const parsedMirror = JSON.parse(mirrorRaw);
        if (parsedMirror && parsedMirror.uid) {
          return {
            uid: parsedMirror.uid,
            displayName: parsedMirror.displayName || "TestPro Learner",
            email: parsedMirror.email || "",
            photoURL: parsedMirror.photoURL || ""
          };
        }
      }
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

  _writePersistedUserMirror(userObj) {
    try {
      if (userObj && userObj.uid) {
        localStorage.setItem(
          AUTH_SESSION_MIRROR_KEY,
          JSON.stringify({
            uid: userObj.uid,
            displayName: userObj.displayName || "TestPro Learner",
            email: userObj.email || "",
            photoURL: userObj.photoURL || "",
            updatedAt: Date.now()
          })
        );
      } else {
        localStorage.removeItem(AUTH_SESSION_MIRROR_KEY);
      }
    } catch {
      // Ignore storage access restrictions
    }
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

      if (typeof authMod.initializeAuth === "function" && authMod.browserLocalPersistence) {
        try {
          const persistences = [authMod.browserLocalPersistence];
          if (authMod.indexedDBLocalPersistence) persistences.push(authMod.indexedDBLocalPersistence);
          this._auth = authMod.initializeAuth(app, {
            persistence: persistences,
            ...(authMod.browserPopupRedirectResolver
              ? { popupRedirectResolver: authMod.browserPopupRedirectResolver }
              : {})
          });
        } catch {
          this._auth = authMod.getAuth(app);
        }
      } else {
        this._auth = authMod.getAuth(app);
      }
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
    this._explicitSignOut = true;
    this._writePersistedUserMirror(null);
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
    const { updateDoc } = this._fb.fsMod;
    const updatedName = this.getPublicDisplayName();
    const nowIso = new Date().toISOString();
    const primaryWrite = setDoc(userRef, { profile: payload, ...payload }, { merge: true });
    const secondaryWrites = [
      (typeof updateDoc === "function"
        ? updateDoc(lbRef, { name: updatedName, displayName: updatedName, updatedAt: nowIso })
        : setDoc(lbRef, { uid, name: updatedName, displayName: updatedName, updatedAt: nowIso }, { merge: true })
      ).catch(() => {})
    ];

    const seenTests = new Set(this.store.attempts.map((a) => a?.testId).filter(Boolean));
    seenTests.forEach((tid) => {
      const normalizedKey = normalizeTestKey(tid);
      const nameUpdate = {
        name: updatedName,
        displayName: updatedName,
        updatedAt: nowIso
      };
      if (typeof updateDoc === "function") {
        secondaryWrites.push(updateDoc(doc(this._db, resultsCol, tid, "entries", uid), nameUpdate).catch(() => {}));
        secondaryWrites.push(updateDoc(doc(this._db, rankingsCol, normalizedKey, "participants", uid), nameUpdate).catch(() => {}));
      }
    });

    await withTimeout(primaryWrite, 8000, "Profile save");
    await withTimeout(Promise.allSettled(secondaryWrites), 5000, "Profile name sync").catch(() => {});
    this._leaderboardCache.clear();
    return true;
  }

  _getMatchingAttempts(testId, attempts = this.store.attempts) {
    if (!testId || !Array.isArray(attempts)) return [];
    const targetKey = normalizeTestKey(testId);
    return attempts.filter((a) => a?.testId === testId || normalizeTestKey(a?.testId) === targetKey);
  }

  _isEarlierAttempt(candidate, incumbent) {
    if (!candidate) return false;
    if (!incumbent) return true;
    const candTime = Date.parse(candidate.submittedAt || "");
    const incTime = Date.parse(incumbent.submittedAt || "");
    const candValid = Number.isFinite(candTime);
    const incValid = Number.isFinite(incTime);
    if (candValid && incValid && candTime !== incTime) {
      return candTime < incTime;
    }
    const candNum = Number(candidate.attemptNumber);
    const incNum = Number(incumbent.attemptNumber);
    if (Number.isFinite(candNum) && Number.isFinite(incNum) && candNum !== incNum) {
      return candNum < incNum;
    }
    return false;
  }

  _pickFirstAttempt(testId, attempts = this.store.attempts) {
    const matching = this._getMatchingAttempts(testId, attempts);
    if (!matching.length) return null;
    let first = matching[matching.length - 1];
    for (let i = matching.length - 2; i >= 0; i -= 1) {
      if (this._isEarlierAttempt(matching[i], first)) {
        first = matching[i];
      }
    }
    return first;
  }

  _buildTestResultEntry(testId, attempts, displayNameOverride = "") {
    const targetKey = normalizeTestKey(testId);
    const first = this._pickFirstAttempt(testId, attempts);
    if (!first) return null;
    const name = sanitizePublicName(displayNameOverride || this._profileFullName || this.user?.displayName);
    const totalQuestions =
      first.totalQuestions ??
      Math.max(0, Number(first.correct ?? 0) + Number(first.incorrect ?? 0) + Number(first.unattempted ?? 0));
    return {
      testId,
      testKey: targetKey,
      testTitle: first.testTitle || testId,
      uid: this.user?.uid || "",
      name,
      displayName: name,
      attemptId: first.attemptId || "",
      attemptNumber: 1,
      isFirstAttempt: true,
      score: Number(first.score ?? 0),
      maxScore: Number(first.maxScore ?? 0),
      accuracy: Number(first.accuracy ?? 0),
      correct: first.correct ?? 0,
      incorrect: first.incorrect ?? 0,
      unattempted: first.unattempted ?? 0,
      totalQuestions,
      attempts: 1,
      timeTakenSeconds: first.timeTakenSeconds ?? 0,
      submittedAt: first.submittedAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
  }

  _buildLeaderboardSnapshot(attempts, displayNameOverride = "") {
    const testsMap = {};
    for (let i = attempts.length - 1; i >= 0; i -= 1) {
      const a = attempts[i];
      if (!a?.testId) continue;
      const key = normalizeTestKey(a.testId);
      const prev = testsMap[key];
      if (!prev || this._isEarlierAttempt(a, prev)) {
        testsMap[key] = {
          testId: a.testId,
          testTitle: a.testTitle || a.testId,
          attemptId: a.attemptId || "",
          attemptNumber: 1,
          attempts: 1,
          score: a.score,
          maxScore: a.maxScore,
          accuracy: a.accuracy ?? 0,
          timeTakenSeconds: a.timeTakenSeconds ?? 0,
          submittedAt: a.submittedAt || new Date().toISOString()
        };
      }
    }
    const firstAttemptList = Object.values(testsMap);
    const aggregateScore = Number(firstAttemptList.reduce((sum, t) => sum + (Number(t.score) || 0), 0).toFixed(2));
    return {
      uid: this.user?.uid || "",
      displayName: sanitizePublicName(displayNameOverride || this._profileFullName || this.user?.displayName),
      attempts: firstAttemptList.length,
      score: aggregateScore,
      tests: testsMap,
      updatedAt: new Date().toISOString()
    };
  }

  _handleUserChange(firebaseUser) {
    const token = ++this._syncToken;
    this._leaderboardCache.clear();

    if (!firebaseUser) {
      // Never wipe persisted session on transient null emission if auth isn't ready or offline unless explicitly signed out
      if (!this._explicitSignOut && this._offlineInitError && this.user?.uid) {
        console.warn("[TestPro Auth] Preserving cached user during offline/transient null.");
        this._notify();
        return;
      }
      this._explicitSignOut = false;
      this._writePersistedUserMirror(null);
      this.user = null;
      this._profileFullName = "";
      this.store = this._readLocal(CONFIG.authSettings.guestStorageKey);
      this._notify();
      return;
    }

    this._explicitSignOut = false;
    this.user = {
      uid: firebaseUser.uid,
      displayName: firebaseUser.displayName || "TestPro Learner",
      email: firebaseUser.email || "",
      photoURL: firebaseUser.photoURL || ""
    };
    this._writePersistedUserMirror(this.user);

    const userCacheKey = `${CONFIG.authSettings.userCachePrefix}${this.user.uid}`;
    this.store = this._readLocal(userCacheKey);
    // Notify UI immediately without blocking onAuthStateChanged
    this._notify();

    // Sync cloud attempts/bookmarks asynchronously in background
    this._cloudSyncPromise = this._syncWithFirestoreOnLogin(token)
      .then((synced) => {
        if (synced && token === this._syncToken && this.user) {
          this._writeLocal(userCacheKey, this.store);
          this._notify();
        }
        return synced;
      })
      .catch((err) => {
        console.warn("[TestPro Auth] Cloud sync delayed, using local cache:", err?.message || err);
        return false;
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
    if (cloudUserData.feedbackSubmittedTests && typeof cloudUserData.feedbackSubmittedTests === "object") {
      const localDone = this._readFeedbackSubmittedMap(expectedUid);
      let changed = false;
      Object.entries(cloudUserData.feedbackSubmittedTests).forEach(([k, v]) => {
        if (v === true && !localDone[k]) {
          localDone[k] = true;
          changed = true;
        }
      });
      if (changed) {
        this._writeFeedbackSubmittedMap(localDone, expectedUid);
      }
    }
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
      const { getDoc } = this._fb.fsMod;
      const lbRef = doc(this._db, lbCol, expectedUid);
      uploads.push(setDoc(lbRef, this._buildLeaderboardSnapshot(mergedAttempts, cloudName), { merge: true }));

      const seenTests = new Set(mergedAttempts.map((a) => a?.testId).filter(Boolean));
      for (const tid of seenTests) {
        const entry = this._buildTestResultEntry(tid, mergedAttempts, cloudName);
        if (!entry) continue;
        const resultRef = doc(this._db, resultsCol, tid, "entries", expectedUid);
        const rankingRef = doc(this._db, rankingsCol, entry.testKey, "participants", expectedUid);
        uploads.push(
          getDoc(resultRef)
            .then((snap) => (!snap?.exists?.() ? setDoc(resultRef, entry) : null))
            .catch(() => {})
        );
        uploads.push(
          getDoc(rankingRef)
            .then((snap) => (!snap?.exists?.() ? setDoc(rankingRef, entry) : null))
            .catch(() => {})
        );
      }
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
    const priorMatching = this._getMatchingAttempts(attempt?.testId, this.store.attempts);
    const isFirstLocalAttempt = priorMatching.length === 0;
    const normalized = {
      ...attempt,
      attemptId: attempt.attemptId || `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      submittedAt: attempt.submittedAt || new Date().toISOString(),
      attemptNumber: Number(attempt?.attemptNumber) > 0 ? Number(attempt.attemptNumber) : priorMatching.length + 1,
      isLeaderboardEligible: isFirstLocalAttempt
    };

    this.store.attempts = [
      normalized,
      ...this.store.attempts.filter((a) => a.attemptId !== normalized.attemptId)
    ];
    this.store.updatedAt = new Date().toISOString();
    this._writeLocal(this._currentCacheKey(), this.store);
    this._leaderboardCache.delete(normalizeTestKey(normalized.testId));
    this._attemptCountCache.delete(normalizeTestKey(normalized.testId));

    if (!this.isReady && this._initPromise) {
      await this._initPromise.catch(() => {});
    }

    if (this.user && this._db && this._fb) {
      try {
        const { doc, setDoc, getDoc, getDocFromServer } = this._fb.fsMod;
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

        const leaderboardWrites = [];
        if (isFirstLocalAttempt) {
          const readExistingDoc = (docRef) =>
            (typeof getDocFromServer === "function"
              ? withTimeout(getDocFromServer(docRef), 5000, "Leaderboard first-attempt check").catch(() =>
                  withTimeout(getDoc(docRef), 4000, "Leaderboard check fallback")
                )
              : withTimeout(getDoc(docRef), 5000, "Leaderboard first-attempt check")
            ).catch(() => null);

          const [rankingSnap, testEntrySnap] = await Promise.all([
            readExistingDoc(rankingRef),
            readExistingDoc(testEntryRef)
          ]);

          const alreadyOnLeaderboard = Boolean(rankingSnap?.exists?.() || testEntrySnap?.exists?.());
          if (alreadyOnLeaderboard) {
            normalized.isLeaderboardEligible = false;
            if (normalized.attemptNumber === 1) normalized.attemptNumber = 2;
            this._writeLocal(this._currentCacheKey(), this.store);
          } else {
            const firstEntry = this._buildTestResultEntry(normalized.testId, this.store.attempts);
            if (firstEntry) {
              if (!testEntrySnap?.exists?.()) {
                leaderboardWrites.push(setDoc(testEntryRef, firstEntry));
              }
              if (!rankingSnap?.exists?.()) {
                leaderboardWrites.push(setDoc(rankingRef, firstEntry));
              }
              leaderboardWrites.push(setDoc(lbRef, this._buildLeaderboardSnapshot(this.store.attempts), { merge: true }));
            }
          }
        }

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
            ...leaderboardWrites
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

    if (topUserIdx !== -1) {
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
    const effectiveScore = ownDocScore !== null ? ownDocScore : (hasOverrideScore ? overrideScoreNum : null);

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
      accuracy: Number(ownData?.accuracy ?? currentUserAccuracy ?? 0),
      attempts: Number(ownData?.attempts ?? 1),
      timeTakenSeconds: Number(ownData?.timeTakenSeconds ?? currentUserTime ?? 0),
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

  getFallbackTestAttemptCount(testOrId) {
    const isObj = Boolean(testOrId && typeof testOrId === "object");
    const testId = isObj ? String(testOrId.id || testOrId.test_id || "").trim() : String(testOrId || "").trim();
    const docRaw = isObj ? (testOrId.attemptCount ?? testOrId.attempts) : undefined;
    const docNum = Number(docRaw);
    const hasDocNum = docRaw !== undefined && docRaw !== null && docRaw !== "" && Number.isFinite(docNum) && docNum >= 0;
    const cfgFallback = Number(
      (testId && CONFIG.fallbackAttemptCounts?.[testId]) ??
        (isObj ? testOrId.fallbackAttemptCount : undefined) ??
        0
    );
    const fallbackBase = hasDocNum
      ? Math.floor(docNum)
      : Number.isFinite(cfgFallback) && cfgFallback >= 0
        ? Math.floor(cfgFallback)
        : 0;
    const hasLocalAttempt = testId ? Boolean(this.getLatestAttempt(testId)) : false;
    return Math.max(fallbackBase, hasLocalAttempt ? 1 : 0);
  }

  getCachedTestAttemptCount(testOrId) {
    const isObj = Boolean(testOrId && typeof testOrId === "object");
    const testId = isObj ? String(testOrId.id || testOrId.test_id || "").trim() : String(testOrId || "").trim();
    if (!testId) return 0;
    const normalizedKey = normalizeTestKey(testId);
    const now = Date.now();

    const lbCached = this._leaderboardCache.get(normalizedKey);
    if (lbCached && now - lbCached.fetchedAt < LEADERBOARD_CACHE_TTL_MS) {
      return Math.max(Number(lbCached.totalParticipants) || 0, this.getFallbackTestAttemptCount(testOrId));
    }

    const cntCached = this._attemptCountCache.get(normalizedKey);
    if (cntCached && now - cntCached.fetchedAt < LEADERBOARD_CACHE_TTL_MS) {
      return Math.max(Number(cntCached.count) || 0, this.getFallbackTestAttemptCount(testOrId));
    }

    return this.getFallbackTestAttemptCount(testOrId);
  }

  async fetchTestAttemptCount(testOrId, { forceRefresh = false } = {}) {
    const isObj = Boolean(testOrId && typeof testOrId === "object");
    const testId = isObj ? String(testOrId.id || testOrId.test_id || "").trim() : String(testOrId || "").trim();
    if (!testId) return 0;

    const fallback = this.getFallbackTestAttemptCount(testOrId);
    const normalizedKey = normalizeTestKey(testId);
    const now = Date.now();

    if (!forceRefresh) {
      const lbCached = this._leaderboardCache.get(normalizedKey);
      if (lbCached && now - lbCached.fetchedAt < LEADERBOARD_CACHE_TTL_MS) {
        return Math.max(Number(lbCached.totalParticipants) || 0, fallback);
      }
      const cntCached = this._attemptCountCache.get(normalizedKey);
      if (cntCached && now - cntCached.fetchedAt < LEADERBOARD_CACHE_TTL_MS) {
        return Math.max(Number(cntCached.count) || 0, fallback);
      }
      if (this._attemptCountInFlight.has(normalizedKey)) {
        return this._attemptCountInFlight.get(normalizedKey);
      }
    }

    const loadPromise = (async () => {
      if (!this.isReady && this._initPromise) {
        await this._initPromise.catch(() => {});
      }
      if (!this._db || !this._fb) {
        return fallback;
      }

      const { collection, doc, getDoc, getCountFromServer } = this._fb.fsMod;
      const rankingsCol = CONFIG.authSettings.firestoreTestRankingsCollection || "testRankings";
      const participantsCol = collection(this._db, rankingsCol, normalizedKey, "participants");
      let liveCount = 0;

      try {
        if (typeof getCountFromServer === "function") {
          const countSnap = await withTimeout(
            getCountFromServer(participantsCol),
            4500,
            "Test attempt count"
          );
          const n = Number(countSnap?.data?.()?.count);
          if (Number.isFinite(n) && n >= 0) {
            liveCount = Math.floor(n);
          }
        } else {
          const parentSnap = await withTimeout(
            getDoc(doc(this._db, rankingsCol, normalizedKey)),
            4500,
            "Test attempt doc"
          );
          const d = parentSnap?.data?.() || {};
          const n = Number(d.attemptCount ?? d.attempts ?? 0);
          if (Number.isFinite(n) && n >= 0) {
            liveCount = Math.floor(n);
          }
        }
      } catch (err) {
        console.warn("[TestPro] Attempt count lookup skipped:", err?.message || err);
        return fallback;
      }

      const resolved = Math.max(liveCount, fallback);
      this._attemptCountCache.set(normalizedKey, { count: resolved, fetchedAt: Date.now() });
      return resolved;
    })().finally(() => {
      this._attemptCountInFlight.delete(normalizedKey);
    });

    this._attemptCountInFlight.set(normalizedKey, loadPromise);
    return loadPromise;
  }

  getAttempts() {
    return [...this.store.attempts];
  }

  getAttemptByIdOrTest(attemptId, testId = null) {
    if (attemptId) {
      const byId = this.store.attempts.find(
        (a) => String(a?.attemptId || a?.id || "") === String(attemptId)
      );
      if (byId) return byId;
    }
    if (testId) {
      return this.getLatestAttempt(testId);
    }
    return null;
  }

  async waitForCloudSync() {
    if (this._cloudSyncPromise) {
      try {
        await this._cloudSyncPromise;
      } catch {
        // Ignore sync error; fallback checks continue
      }
    }
    return true;
  }

  async resolveAttempt({ attemptId = null, testId = null } = {}) {
    const localHit = this.getAttemptByIdOrTest(attemptId, testId);
    if (localHit && Array.isArray(localHit.responses)) {
      return localHit;
    }

    if (!this.isReady && this._initPromise) {
      await this._initPromise.catch(() => {});
    }

    await this.waitForCloudSync();

    const afterSyncHit = this.getAttemptByIdOrTest(attemptId, testId);
    if (afterSyncHit && Array.isArray(afterSyncHit.responses)) {
      return afterSyncHit;
    }

    if (this.user && this._db && this._fb) {
      try {
        const { doc, getDoc, collection, getDocs } = this._fb.fsMod;
        const usersCol = CONFIG.authSettings.firestoreUsersCollection;
        const attemptsColName = CONFIG.authSettings.attemptsSubcollection;

        if (attemptId) {
          const attRef = doc(this._db, usersCol, this.user.uid, attemptsColName, String(attemptId));
          const snap = await withTimeout(getDoc(attRef), 8000, "Fetch attempt");
          if (snap?.exists?.()) {
            const data = snap.data();
            if (data && data.attemptId) {
              this.store.attempts = [
                data,
                ...this.store.attempts.filter((a) => a.attemptId !== data.attemptId)
              ];
              this._writeLocal(this._currentCacheKey(), this.store);
              return data;
            }
          }
        }

        if (testId) {
          const colRef = collection(this._db, usersCol, this.user.uid, attemptsColName);
          const snaps = await withTimeout(getDocs(colRef), 8000, "Fetch test attempts");
          const fetched = [];
          snaps?.forEach((d) => fetched.push(d.data()));
          if (fetched.length) {
            const mergedMap = new Map();
            [...fetched, ...this.store.attempts].forEach((a) => {
              if (a && a.attemptId) mergedMap.set(a.attemptId, a);
            });
            this.store.attempts = Array.from(mergedMap.values()).sort(
              (a, b) => new Date(b.submittedAt) - new Date(a.submittedAt)
            );
            this._writeLocal(this._currentCacheKey(), this.store);
            const matched = this.getAttemptByIdOrTest(attemptId, testId);
            if (matched) return matched;
          }
        }
      } catch (err) {
        console.warn("[TestPro Auth] Direct Firestore attempt lookup failed:", err?.message || err);
      }
    }

    return localHit || afterSyncHit || null;
  }

  getLatestAttempt(testId) {
    return this._getMatchingAttempts(testId, this.store.attempts)[0] || null;
  }

  getFirstAttempt(testId) {
    return this._pickFirstAttempt(testId, this.store.attempts);
  }

  getAttemptNumber(testId, attempt) {
    const matching = this._getMatchingAttempts(testId, this.store.attempts);
    if (!matching.length) return 1;
    const ordered = [...matching].sort((a, b) => {
      if (this._isEarlierAttempt(a, b)) return -1;
      if (this._isEarlierAttempt(b, a)) return 1;
      return 0;
    });
    const idx = attempt?.attemptId
      ? ordered.findIndex((a) => a.attemptId === attempt.attemptId)
      : 0;
    return idx >= 0 ? idx + 1 : ordered.length;
  }

  getBestAttempt(testId) {
    const matching = this._getMatchingAttempts(testId, this.store.attempts);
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
    this._leaderboardCache.delete(normalizeTestKey(testId));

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

  _feedbackSubmittedKey(uid = this.user?.uid) {
    return `testpro_feedback_submitted_v1::${uid || "guest"}`;
  }

  _readFeedbackSubmittedMap(uid = this.user?.uid) {
    try {
      const raw = localStorage.getItem(this._feedbackSubmittedKey(uid));
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  _writeFeedbackSubmittedMap(map, uid = this.user?.uid) {
    try {
      localStorage.setItem(this._feedbackSubmittedKey(uid), JSON.stringify(map || {}));
    } catch {
      // Ignore storage quota errors
    }
  }

  hasSubmittedFeedback(testId, attemptId = null) {
    if (!testId) return false;
    const map = this._readFeedbackSubmittedMap();
    const testKey = normalizeTestKey(testId);
    if (map[testKey] === true) return true;
    if (attemptId && map[`att_${attemptId}`] === true) return true;
    return false;
  }

  async submitTestFeedback({ testId, attemptId = "", testTitle = "", section = "ssc", rating, feedback = "" }) {
    const cleanRating = Math.min(5, Math.max(1, Math.round(Number(rating) || 0)));
    if (!testId || !Number.isFinite(cleanRating) || cleanRating < 1) {
      return { ok: false, reason: "invalid_rating", message: "Please select a 1 to 5 star rating." };
    }

    const testKey = normalizeTestKey(testId);
    if (this.hasSubmittedFeedback(testId, attemptId)) {
      return { ok: true, alreadySubmitted: true };
    }

    const uid = this.user?.uid || "guest";
    const nowIso = new Date().toISOString();
    const entry = {
      userId: uid,
      userName: this.getPublicDisplayName(),
      testId: String(testId),
      testKey,
      testTitle: String(testTitle || testId),
      section: String(section || "ssc"),
      attemptId: attemptId ? String(attemptId) : "",
      rating: cleanRating,
      feedback: String(feedback || "").trim().slice(0, 2000),
      createdAt: nowIso
    };

    const doneMap = this._readFeedbackSubmittedMap(uid);
    doneMap[testKey] = true;
    if (attemptId) doneMap[`att_${attemptId}`] = true;
    this._writeFeedbackSubmittedMap(doneMap, uid);

    let syncedToCloud = false;
    let cloudError = null;

    if (!this.isReady && this._initPromise) {
      await this._initPromise.catch(() => {});
    }

    if (this.user?.uid && this._db && this._fb) {
      try {
        const { collection, addDoc, doc, setDoc } = this._fb.fsMod;
        const fbCol = CONFIG.authSettings.firestoreFeedbackCollection || "testFeedback";
        const userRef = doc(this._db, CONFIG.authSettings.firestoreUsersCollection, this.user.uid);
        await withTimeout(
          Promise.all([
            addDoc(collection(this._db, fbCol), entry),
            setDoc(userRef, { feedbackSubmittedTests: { [testKey]: true } }, { merge: true }).catch(() => {})
          ]),
          7000,
          "Submit feedback"
        );
        syncedToCloud = true;
      } catch (err) {
        cloudError = err?.message || "Firestore write failed";
        console.warn("[TestPro Feedback] Write-only Firestore create failed:", cloudError);
      }
    }

    return {
      ok: true,
      syncedToCloud,
      cloudError
    };
  }
}

export const authService = new AuthSyncService();
