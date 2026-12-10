/**
 * TestPro Candidate Profile & Auth UI Wiring (js/profile-auth.js)
 * ---------------------------------------------------------------------------
 * Subscribes to js/auth.js (single Firebase Auth + GoogleAuthProvider +
 * signInWithPopup source), manages mandatory Firestore users/{uid} profile
 * setup (#profileSetupModal), localStorage cache per uid, and Logout.
 */

import { CONFIG } from "./config.js";
import { authService } from "./auth.js";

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
  onUnconfigured,
  onOverlayChange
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
  let lastHandledUid = undefined;
  let isSigningIn = false;
  let isModalOpenedAsOverlay = false;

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
    isModalOpenedAsOverlay = false;
    modal.classList.add("hidden");
  };

  // Guarantee modal starts hidden on initial load before sign-in
  hideProfileModal();

  const updateNavbarAuthButtons = (user) => {
    if (loginBtn) loginBtn.hidden = Boolean(user);
    if (logoutBtn) logoutBtn.hidden = false;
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

        await authService.saveUserProfile(activeUser.uid, profileData);

        const wasEditingOverlay = isModalOpenedAsOverlay;
        activeProfileComplete = true;
        hideProfileModal();
        if (onNotify) onNotify("Profile saved!");
        if (onProfileReady) onProfileReady(profileData, { wasEditingOverlay });
      } catch (err) {
        console.warn("[TestPro Profile] Firestore write fallback:", err?.message || err);
        const wasEditingOverlay = isModalOpenedAsOverlay;
        activeProfileComplete = true;
        hideProfileModal();
        if (onProfileReady) onProfileReady(profileData, { wasEditingOverlay });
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
        if (isModalOpenedAsOverlay && onOverlayChange?.("profile", false)) {
          return;
        }
        hideProfileModal();
      }
    });
  }

  const handleAuthState = async (authState) => {
    const user = authState?.isLoggedIn ? authState.user : null;
    const nextUid = user?.uid || null;

    setAuthLoading(false);
    updateNavbarAuthButtons(user);

    if (nextUid === lastHandledUid) {
      return;
    }
    lastHandledUid = nextUid;

    activeUser = user
      ? {
          uid: user.uid,
          displayName: user.displayName || "TestPro Learner",
          email: user.email || "",
          photoURL: user.photoURL || ""
        }
      : null;

    if (!activeUser) {
      activeProfileComplete = false;
      hideProfileModal();
      if (onAuthUserChanged) onAuthUserChanged(null, null);
      return;
    }

    const cacheKey = `${PROFILE_CACHE_PREFIX}${activeUser.uid}`;
    let profile = readCachedProfile(cacheKey);

    try {
      const data = await authService.getUserProfile(activeUser.uid);
      if (data) {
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
  };

  authService.onAuthChange((authState) => {
    handleAuthState(authState);
  });
  await handleAuthState(authService.getAuthState());

  const triggerGoogleLogin = async () => {
    if (!CONFIG.features.enableGoogleLogin || isSigningIn) return;

    const authState = authService.getAuthState();
    if (!authState.isConfigured) {
      if (onUnconfigured) onUnconfigured();
      return;
    }

    setAuthLoading(true);
    try {
      const res = await authService.signInWithGoogle();
      if (!res.ok) {
        if (res.reason === "firebase_unconfigured") {
          if (onUnconfigured) onUnconfigured();
        } else if (res.reason === "error" && onNotify) {
          onNotify(res.message || "Google Sign-In failed.");
        }
      }
    } finally {
      setAuthLoading(false);
    }
  };

  loginButtons.forEach((btn) => {
    btn.addEventListener("click", triggerGoogleLogin);
  });

  const performLogout = async () => {
    const prevUid = activeUser?.uid;
    activeProfileComplete = false;
    lastHandledUid = null;
    hideProfileModal();

    try {
      await authService.signOutUser();
    } catch (err) {
      console.warn("[TestPro Profile] Sign-out warning:", err?.message || err);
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
    triggerGoogleLogin,
    logout: performLogout,
    openProfileModal: async () => {
      if (!activeUser) return;
      const key = `${PROFILE_CACHE_PREFIX}${activeUser.uid}`;
      const cached = readCachedProfile(key);
      showProfileModal(cached || {
        fullName: activeUser.displayName,
        photoURL: activeUser.photoURL
      });
      if (activeProfileComplete) {
        isModalOpenedAsOverlay = true;
        onOverlayChange?.("profile", true);
      }
      try {
        const cloudData = await authService.getUserProfile(activeUser.uid);
        const cloudProfile = cloudData?.profile || cloudData;
        if (cloudProfile && (cloudProfile.fullName || cloudProfile.targetExam)) {
          const merged = {
            ...cloudProfile,
            photoURL: cloudProfile.photoURL || activeUser.photoURL || ""
          };
          writeCachedProfile(key, merged);
          if (modal && !modal.classList.contains("hidden")) {
            showProfileModal(merged);
          }
        }
      } catch (err) {
        console.warn("[TestPro Profile] Firestore prefill refresh notice:", err?.message || err);
      }
    },
    closeProfileModalIfEditable: () => {
      if (activeProfileComplete) {
        hideProfileModal();
      }
    },
    getProfile: () => {
      if (!activeUser) return null;
      const key = `${PROFILE_CACHE_PREFIX}${activeUser.uid}`;
      const p = readCachedProfile(key);
      return isProfileComplete(p) ? p : null;
    }
  };
}
