/**
 * TestPro Google Auth & Mandatory Firestore Profile Module (js/profile-auth.js)
 * ---------------------------------------------------------------------------
 * Handles direct Google Sign-In (signInWithPopup with signInWithRedirect
 * fallback + prompt: 'select_account'), mandatory Firestore users/{uid}
 * profile setup (#profileSetupModal), localStorage cache per uid, and Logout.
 */

import { CONFIG } from "./config.js";

const PROFILE_CACHE_PREFIX = "testpro_profile_v1_";

function readCachedProfile(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeCachedProfile(key, profile) {
  try {
    localStorage.setItem(key, JSON.stringify(profile));
  } catch (err) {
    console.warn("[TestPro Profile] Unable to cache profile locally:", err?.message || err);
  }
}

function removeCachedProfile(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore storage removal errors
  }
}

function isProfileComplete(profile) {
  return Boolean(
    profile &&
    profile.fullName &&
    profile.dob &&
    profile.country &&
    profile.state &&
    (profile.targetExam === "ssc" || profile.targetExam === "railway")
  );
}

function getInitials(name) {
  return (name || "TP")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0])
    .join("")
    .toUpperCase();
}

export async function initGoogleAuthWithProfile({
  onProfileReady,
  onAuthUserChanged,
  onNotify,
  onUnconfigured
} = {}) {
  const loginBtn = document.getElementById("googleLoginBtn");
  const heroLoginBtn = document.getElementById("heroGoogleLoginBtn");
  const logoutBtn = document.getElementById("logoutBtn");
  const modal = document.getElementById("profileSetupModal");
  const form = document.getElementById("profileSetupForm");
  const modalUserHeader = document.getElementById("profileModalUserHeader");
  const modalAvatar = document.getElementById("profileModalAvatar");
  const modalGoogleName = document.getElementById("profileModalGoogleName");
  const modalGoogleEmail = document.getElementById("profileModalGoogleEmail");
  const nameInput = document.getElementById("profileName");
  const dobInput = document.getElementById("profileDob");
  const countrySelect = document.getElementById("profileCountry");
  const stateSelect = document.getElementById("profileState");
  const targetExamSelect = document.getElementById("profileTargetExam");
  const saveBtn = document.getElementById("saveProfileBtn");

  let activeUser = null;
  let activeProfileComplete = false;
  let fb = null;
  let auth = null;
  let db = null;
  let provider = null;
  let isFirebaseReady = false;
  let isSigningIn = false;

  const loginButtons = [loginBtn, heroLoginBtn].filter(Boolean);
  const originalLabels = new Map(
    loginButtons.map((btn) => [btn, btn.querySelector("span:last-child")?.textContent || btn.textContent])
  );

  const setAuthLoading = (loading) => {
    isSigningIn = loading;
    loginButtons.forEach((btn) => {
      btn.disabled = loading;
      const labelSpan = btn.querySelector("span:last-child");
      if (labelSpan) {
        labelSpan.textContent = loading ? "Signing in..." : originalLabels.get(btn);
      } else {
        btn.textContent = loading ? "Signing in..." : originalLabels.get(btn);
      }
    });
  };

  const renderModalUserHeader = (prefill = {}) => {
    if (!modalUserHeader) return;
    const displayName = prefill.fullName || activeUser?.displayName || "";
    const email = activeUser?.email || "";
    const photoURL = prefill.photoURL || activeUser?.photoURL || "";

    if (!displayName && !photoURL && !email) {
      modalUserHeader.hidden = true;
      return;
    }

    if (modalAvatar) {
      modalAvatar.innerHTML = "";
      if (photoURL) {
        const img = document.createElement("img");
        img.src = photoURL;
        img.alt = displayName || "Google User";
        img.referrerPolicy = "no-referrer";
        modalAvatar.appendChild(img);
      } else {
        modalAvatar.textContent = getInitials(displayName);
      }
    }
    if (modalGoogleName) modalGoogleName.textContent = displayName || "Google Account";
    if (modalGoogleEmail) modalGoogleEmail.textContent = email;
    modalUserHeader.hidden = false;
  };

  const showProfileModal = (prefill = {}) => {
    if (!modal || !form) return;
    renderModalUserHeader(prefill);
    if (nameInput) {
      nameInput.value = prefill.fullName || activeUser?.displayName || "";
    }
    if (dobInput) dobInput.value = prefill.dob || "";
    if (countrySelect) countrySelect.value = prefill.country || "India";
    if (stateSelect) stateSelect.value = prefill.state || "";
    if (targetExamSelect) targetExamSelect.value = prefill.targetExam || "";
    modal.classList.remove("hidden");
  };

  const hideProfileModal = () => {
    if (!modal) return;
    modal.classList.add("hidden");
  };

  // Guarantee modal starts hidden on initial load before sign-in
  hideProfileModal();

  const updateNavbarAuthButtons = (user) => {
    if (loginBtn) loginBtn.hidden = Boolean(user);
    if (logoutBtn) logoutBtn.hidden = !user;
  };

  // Mandatory Profile Setup Form submit -> Firestore users/{uid} + localStorage cache
  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!activeUser) return;
      if (!form.checkValidity()) {
        form.reportValidity();
        return;
      }

      const profileData = {
        uid: activeUser.uid,
        email: activeUser.email || "",
        photoURL: activeUser.photoURL || "",
        fullName: nameInput.value.trim(),
        dob: dobInput.value,
        country: countrySelect.value,
        state: stateSelect.value,
        targetExam: String(targetExamSelect.value || "").toLowerCase(),
        updatedAt: new Date().toISOString()
      };

      const originalLabel = saveBtn ? saveBtn.textContent : "Save Profile";
      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = "Saving...";
      }

      try {
        const cacheKey = `${PROFILE_CACHE_PREFIX}${activeUser.uid}`;
        writeCachedProfile(cacheKey, profileData);

        if (db && fb) {
          const { doc, setDoc } = fb.fsMod;
          const userRef = doc(db, CONFIG.authSettings.firestoreUsersCollection, activeUser.uid);
          await setDoc(userRef, { profile: profileData, ...profileData }, { merge: true });
        }

        activeProfileComplete = true;
        hideProfileModal();
        if (onNotify) onNotify("Profile saved!");
        if (onProfileReady) onProfileReady(profileData);
      } catch (err) {
        console.warn("[TestPro Profile] Firestore write fallback:", err?.message || err);
        activeProfileComplete = true;
        hideProfileModal();
        if (onProfileReady) onProfileReady(profileData);
      } finally {
        if (saveBtn) {
          saveBtn.disabled = false;
          saveBtn.textContent = originalLabel;
        }
      }
    });
  }

  // Only allow backdrop click to dismiss when editing an already completed profile
  if (modal) {
    modal.addEventListener("click", (e) => {
      if (e.target === modal && activeProfileComplete) {
        hideProfileModal();
      }
    });
  }

  // Initialize Firebase Modular v10 if credentials are configured in js/config.js
  const fbCfg = CONFIG.firebase || {};
  const hasKeys = Boolean(
    CONFIG.features.enableGoogleLogin &&
    fbCfg.apiKey &&
    fbCfg.authDomain &&
    fbCfg.projectId &&
    fbCfg.appId
  );

  if (hasKeys) {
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

      auth = authMod.getAuth(app);
      db = fsMod.getFirestore(app);
      provider = new authMod.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      fb = { appMod, authMod, fsMod };
      isFirebaseReady = true;

      try {
        await authMod.getRedirectResult(auth);
      } catch (redirectErr) {
        console.warn("[TestPro Profile] Redirect check notice:", redirectErr?.message || redirectErr);
      }

      authMod.onAuthStateChanged(auth, async (user) => {
        setAuthLoading(false);

        activeUser = user
          ? {
              uid: user.uid,
              displayName: user.displayName || "TestPro Learner",
              email: user.email || "",
              photoURL: user.photoURL || ""
            }
          : null;

        updateNavbarAuthButtons(activeUser);

        if (!activeUser) {
          activeProfileComplete = false;
          hideProfileModal();
          if (onAuthUserChanged) onAuthUserChanged(null, null);
          return;
        }

        const cacheKey = `${PROFILE_CACHE_PREFIX}${activeUser.uid}`;
        let profile = readCachedProfile(cacheKey);

        try {
          const userRef = fsMod.doc(db, CONFIG.authSettings.firestoreUsersCollection, activeUser.uid);
          const snap = await fsMod.getDoc(userRef);
          if (snap.exists()) {
            const data = snap.data();
            const cloudProfile = data.profile || data;
            if (isProfileComplete(cloudProfile)) {
              profile = {
                ...cloudProfile,
                photoURL: cloudProfile.photoURL || activeUser.photoURL || ""
              };
              writeCachedProfile(cacheKey, profile);
            }
          }
        } catch (err) {
          console.warn("[TestPro Profile] Firestore profile fetch fallback:", err?.message || err);
        }

        if (isProfileComplete(profile)) {
          activeProfileComplete = true;
          hideProfileModal();
          if (onAuthUserChanged) onAuthUserChanged(activeUser, profile);
          if (onProfileReady) onProfileReady(profile);
        } else {
          activeProfileComplete = false;
          if (onAuthUserChanged) onAuthUserChanged(activeUser, null);
          showProfileModal({
            fullName: activeUser.displayName,
            photoURL: activeUser.photoURL
          });
        }
      });
    } catch (err) {
      console.warn("[TestPro Profile] Firebase unavailable:", err?.message || err);
      isFirebaseReady = false;
    }
  }

  if (!isFirebaseReady) {
    updateNavbarAuthButtons(null);
  }

  const triggerDirectGoogleLogin = async () => {
    if (!CONFIG.features.enableGoogleLogin || isSigningIn) return;

    if (!isFirebaseReady || !auth || !provider || !fb) {
      if (onUnconfigured) onUnconfigured();
      return;
    }

    setAuthLoading(true);
    try {
      await fb.authMod.signInWithPopup(auth, provider);
    } catch (err) {
      const code = err?.code || "";
      if (
        code === "auth/popup-blocked" ||
        code === "auth/operation-not-supported-in-this-browser" ||
        code === "auth/cancelled-popup-request"
      ) {
        try {
          await fb.authMod.signInWithRedirect(auth, provider);
          return;
        } catch (redirectErr) {
          if (onNotify) onNotify(redirectErr?.message || "Google Sign-In redirect failed.");
        }
      } else if (code !== "auth/popup-closed-by-user" && onNotify) {
        onNotify(err?.message || "Google Sign-In failed.");
      }
    } finally {
      setAuthLoading(false);
    }
  };

  loginButtons.forEach((btn) => {
    btn.addEventListener("click", triggerDirectGoogleLogin);
  });

  const performLogout = async () => {
    const prevUid = activeUser?.uid;
    activeProfileComplete = false;
    hideProfileModal();

    if (auth && fb) {
      try {
        await fb.authMod.signOut(auth);
      } catch (err) {
        console.warn("[TestPro Profile] Sign-out warning:", err?.message || err);
      }
    }

    if (prevUid) removeCachedProfile(`${PROFILE_CACHE_PREFIX}${prevUid}`);
    activeUser = null;
    updateNavbarAuthButtons(null);

    if (onAuthUserChanged) onAuthUserChanged(null, null);
    if (onNotify) onNotify("Signed out.");
  };

  if (logoutBtn) {
    logoutBtn.addEventListener("click", performLogout);
  }

  return {
    triggerGoogleLogin: triggerDirectGoogleLogin,
    logout: performLogout,
    openProfileModal: () => {
      if (!activeUser) return;
      const key = `${PROFILE_CACHE_PREFIX}${activeUser.uid}`;
      showProfileModal(readCachedProfile(key) || {
        fullName: activeUser.displayName,
        photoURL: activeUser.photoURL
      });
    },
    getProfile: () => {
      if (!activeUser) return null;
      const key = `${PROFILE_CACHE_PREFIX}${activeUser.uid}`;
      const p = readCachedProfile(key);
      return isProfileComplete(p) ? p : null;
    }
  };
}
