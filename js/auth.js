/**
 * TestPro Hybrid Auth & Cloud Sync Engine (js/auth.js)
 * ---------------------------------------------------------------------------
 * Uses Firebase Modular SDK v10 via CDN when configured in js/config.js,
 * and falls back gracefully to localStorage Guest Mode when keys are blank.
 */

import { CONFIG } from "./config.js";

const DEFAULT_STORE = () => ({
  attempts: [],
  bookmarks: [],
  updatedAt: null
});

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
  }

  async init() {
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
      this._db = fsMod.getFirestore(app);
      this._provider = new authMod.GoogleAuthProvider();
      this._provider.setCustomParameters({ prompt: "select_account" });
      this._fb = { appMod, authMod, fsMod };
      this.isConfigured = true;
      this.mode = "firebase";

      await new Promise((resolve) => {
        let resolved = false;
        authMod.onAuthStateChanged(this._auth, async (firebaseUser) => {
          await this._handleUserChange(firebaseUser);
          if (!resolved) {
            resolved = true;
            this.isReady = true;
            resolve();
          }
        });
      });
    } catch (err) {
      console.warn("[TestPro Auth] Falling back to Guest Mode:", err?.message || err);
      this.mode = "guest";
      this.isConfigured = false;
      this.user = null;
      this.store = this._readLocal(CONFIG.authSettings.guestStorageKey);
      this.isReady = true;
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
    if (!this.isConfigured || !this._auth || !this._fb) {
      return { ok: false, reason: "firebase_unconfigured" };
    }

    try {
      const provider = this._provider || new this._fb.authMod.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      const result = await this._fb.authMod.signInWithPopup(this._auth, provider);
      return { ok: true, user: result.user };
    } catch (err) {
      const code = err?.code || "";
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

  async getUserProfile(uid) {
    if (!uid || !this._db || !this._fb) return null;
    const { doc, getDoc, getDocFromServer } = this._fb.fsMod;
    const userRef = doc(this._db, CONFIG.authSettings.firestoreUsersCollection, uid);
    try {
      const snap = typeof getDocFromServer === "function"
        ? await getDocFromServer(userRef)
        : await getDoc(userRef);
      return snap.exists() ? snap.data() : null;
    } catch {
      const snap = await getDoc(userRef);
      return snap.exists() ? snap.data() : null;
    }
  }

  async saveUserProfile(uid, profileData) {
    if (!uid || !this._db || !this._fb) return false;
    const { doc, setDoc } = this._fb.fsMod;
    const userRef = doc(this._db, CONFIG.authSettings.firestoreUsersCollection, uid);
    const payload = { ...profileData, profileCompleted: true };
    await setDoc(userRef, { profile: payload, ...payload }, { merge: true });
    return true;
  }

  async _handleUserChange(firebaseUser) {
    if (!firebaseUser) {
      this.user = null;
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

    try {
      await this._syncWithFirestoreOnLogin();
    } catch (err) {
      console.warn("[TestPro Auth] Cloud sync delayed, using local cache:", err?.message || err);
    }

    this._writeLocal(userCacheKey, this.store);
    this._notify();
  }

  async _syncWithFirestoreOnLogin() {
    if (!this._db || !this._fb || !this.user) return;
    const { doc, getDoc, setDoc, collection, getDocs } = this._fb.fsMod;
    const usersCol = CONFIG.authSettings.firestoreUsersCollection;
    const attemptsColName = CONFIG.authSettings.attemptsSubcollection;

    const userRef = doc(this._db, usersCol, this.user.uid);
    const userSnap = await getDoc(userRef);
    const cloudUserData = userSnap.exists() ? userSnap.data() : {};
    const cloudBookmarks = Array.isArray(cloudUserData.bookmarks) ? cloudUserData.bookmarks : [];

    const attemptsRef = collection(this._db, usersCol, this.user.uid, attemptsColName);
    const attemptSnaps = await getDocs(attemptsRef);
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

    const cloudAttemptIds = new Set(cloudAttempts.map((a) => a.attemptId));
    const uploads = [];
    for (const attempt of mergedAttempts) {
      if (!cloudAttemptIds.has(attempt.attemptId)) {
        const ref = doc(this._db, usersCol, this.user.uid, attemptsColName, attempt.attemptId);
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
          updatedAt: new Date().toISOString()
        },
        { merge: true }
      )
    );

    await Promise.all(uploads);

    this.store = {
      attempts: mergedAttempts,
      bookmarks: mergedBookmarks,
      updatedAt: new Date().toISOString()
    };

    if (CONFIG.authSettings.mergeGuestOnLogin && (guestData.attempts.length || guestData.bookmarks.length)) {
      this._writeLocal(CONFIG.authSettings.guestStorageKey, DEFAULT_STORE());
    }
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
        await setDoc(ref, normalized);
      } catch (err) {
        console.warn("[TestPro Auth] Attempt cached locally; Firestore write failed:", err?.message || err);
      }
    }

    this._notify();
    return normalized;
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

  exportBackup() {
    return {
      app: CONFIG.branding.appName,
      exportedAt: new Date().toISOString(),
      mode: this.user ? "google-synced" : "guest",
      user: this.user ? { displayName: this.user.displayName, email: this.user.email } : null,
      attempts: this.store.attempts,
      bookmarks: this.store.bookmarks
    };
  }
}

export const authService = new AuthSyncService();
