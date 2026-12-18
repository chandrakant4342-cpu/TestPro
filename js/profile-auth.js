/**
 * TestPro Candidate Profile & Auth UI Wiring (js/profile-auth.js)
 * ---------------------------------------------------------------------------
 * Subscribes to js/auth.js (single Firebase Auth + GoogleAuthProvider +
 * signInWithPopup source) and syncs candidate profile directly with
 * Firestore users/{uid} across devices.
 */

import { CONFIG } from "./config.js";
import { authService } from "./auth.js";
import { isAppOnline, reportOffline } from "./online-only.js";

function normalizeCloudProfile(raw, activeUser = null) {
  if (!raw || typeof raw !== "object") return null;
  const src = raw.profile && typeof raw.profile === "object" ? { ...raw, ...raw.profile } : raw;
  const targetExam = String(src.targetExam || src.exam || "").trim().toLowerCase();
  const fullName = String(src.fullName || src.name || "").trim();
  const dob = String(src.dob || "").trim();
  const country = String(src.country || "India").trim();
  const state = String(src.state || "").trim();
  const profileCompleted = Boolean(src.profileCompleted);

  return {
    uid: src.uid || activeUser?.uid || "",
    email: src.email || activeUser?.email || "",
    photoURL: src.photoURL || activeUser?.photoURL || "",
    fullName,
    dob,
    country,
    state,
    targetExam,
    profileCompleted,
    updatedAt: src.updatedAt || null
  };
}

function isProfileComplete(profile) {
  if (!profile) return false;
  const validExam =
    profile.targetExam === "ssc" ||
    profile.targetExam === "railway" ||
    profile.targetExam === "state-exams";
  return Boolean(profile.fullName && profile.state && validExam);
}

const PROFILE_CACHE_PREFIX = "testpro_profile_cache_v1_";

export function readCachedProfileForUid(uid) {
  if (!uid) return null;
  try {
    const raw = localStorage.getItem(`${PROFILE_CACHE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.uid === uid && isProfileComplete(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeCachedProfileForUid(uid, profile) {
  if (!uid || !profile) return;
  try {
    localStorage.setItem(`${PROFILE_CACHE_PREFIX}${uid}`, JSON.stringify(profile));
  } catch {
    // Ignore storage write restriction
  }
}

function clearCachedProfileForUid(uid) {
  if (!uid) return;
  try {
    localStorage.removeItem(`${PROFILE_CACHE_PREFIX}${uid}`);
  } catch {
    // Ignore storage delete restriction
  }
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
  const modalTitle = document.getElementById("profileModalTitle");
  const modalSubtitle = document.getElementById("profileModalSubtitle");
  const editProfileViewBtn = document.getElementById("editProfileViewBtn");
  const closeProfileViewBtn = document.getElementById("closeProfileViewBtn");
  const readOnlyView = document.getElementById("profileReadOnlyView");
  const pvName = document.getElementById("pvName");
  const pvEmail = document.getElementById("pvEmail");
  const pvTargetExam = document.getElementById("pvTargetExam");
  const pvState = document.getElementById("pvState");
  const pvCountry = document.getElementById("pvCountry");
  const pvDob = document.getElementById("pvDob");
  const cancelEditBtn = document.getElementById("cancelProfileEditBtn");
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
  let activeProfile = null;
  let activeProfileComplete = false;
  let lastHandledUid = undefined;
  let authCheckSeq = 0;
  let isSigningIn = false;
  let isModalOpenedAsOverlay = false;
  let modalMode = "setup";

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

  const formatExamLabel = (examId) => {
    const val = String(examId || "").trim().toLowerCase();
    if (val === "ssc") return "SSC";
    if (val === "railway") return "Railway";
    if (val === "state-exams") return "State Exams";
    return examId ? String(examId).toUpperCase() : "-";
  };

  const renderReadOnlyDetails = (profile = {}) => {
    if (pvName) pvName.textContent = profile.fullName || activeUser?.displayName || "-";
    if (pvEmail) pvEmail.textContent = profile.email || activeUser?.email || "-";
    if (pvTargetExam) pvTargetExam.textContent = formatExamLabel(profile.targetExam);
    if (pvState) pvState.textContent = profile.state || "-";
    if (pvCountry) pvCountry.textContent = profile.country || "-";
    if (pvDob) pvDob.textContent = profile.dob || "-";
  };

  const fillProfileForm = (prefill = {}) => {
    if (nameInput) nameInput.value = prefill.fullName || activeUser?.displayName || "";
    if (dobInput) dobInput.value = prefill.dob || "";
    if (countrySelect) countrySelect.value = prefill.country || "India";
    if (stateSelect) stateSelect.value = prefill.state || "";
    if (targetExamSelect) targetExamSelect.value = prefill.targetExam || "";
  };

  const setModalMode = (mode, profileData = {}) => {
    modalMode = mode;
    renderModalUserHeader(profileData);
    renderReadOnlyDetails(profileData);
    fillProfileForm(profileData);

    const isView = mode === "view";
    const isEdit = mode === "edit";

    if (modalTitle) {
      modalTitle.textContent = isView
        ? "My Profile"
        : isEdit
          ? "Edit Profile"
          : "Complete Your Profile";
    }
    if (modalSubtitle) {
      modalSubtitle.textContent = isView
        ? "Your saved account and exam details synced with Firestore."
        : isEdit
          ? "Update your details below and click Save to sync."
          : "Apni basic details fill karein taaki aapka dashboard aur test experience set ho sake.";
    }
    if (editProfileViewBtn) editProfileViewBtn.hidden = !isView;
    if (closeProfileViewBtn) closeProfileViewBtn.hidden = !(isView || isEdit);
    if (readOnlyView) readOnlyView.hidden = !isView;
    if (form) form.hidden = isView;
    if (cancelEditBtn) cancelEditBtn.hidden = !isEdit;
    if (saveBtn) saveBtn.textContent = isEdit ? "Save" : "Save Profile";
  };

  const showProfileModal = (prefill = {}, mode = "setup") => {
    if (!modal || !form) return;
    setModalMode(mode, prefill);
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

  // Mandatory Profile Setup Form submit -> Firestore users/{uid}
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
        targetExam: String(targetExamSelect.value || "").trim().toLowerCase(),
        profileCompleted: true,
        updatedAt: new Date().toISOString()
      };

      const originalLabel = saveBtn ? saveBtn.textContent : "Save";
      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = "Saving...";
      }

      try {
        await authService.saveUserProfile(activeUser.uid, profileData);

        const wasEditingOverlay = isModalOpenedAsOverlay;
        activeProfile = profileData;
        activeProfileComplete = true;
        writeCachedProfileForUid(activeUser.uid, profileData);

        if (wasEditingOverlay) {
          setModalMode("view", profileData);
          if (onNotify) onNotify("Profile updated!");
          if (onProfileReady) onProfileReady(profileData, { wasEditingOverlay: true, keepModalOpen: true });
        } else {
          hideProfileModal();
          if (onNotify) onNotify("Profile saved!");
          if (onProfileReady) onProfileReady(profileData, { wasEditingOverlay: false });
        }
      } catch (err) {
        console.error("[TestPro Profile] Failed to save profile to Firestore:", err?.message || err);
        if (onNotify) onNotify("Unable to save profile to Firestore. Please check connection and try again.");
      } finally {
        if (saveBtn) {
          saveBtn.disabled = false;
          saveBtn.textContent = originalLabel;
        }
      }
    });
  }

  const dismissEditableModal = () => {
    if (!activeProfileComplete) return;
    if (isModalOpenedAsOverlay && onOverlayChange?.("profile", false)) {
      return;
    }
    hideProfileModal();
  };

  if (editProfileViewBtn) {
    editProfileViewBtn.addEventListener("click", () => {
      if (!activeUser) return;
      setModalMode("edit", activeProfile || {
        fullName: activeUser.displayName,
        email: activeUser.email,
        photoURL: activeUser.photoURL
      });
    });
  }

  if (cancelEditBtn) {
    cancelEditBtn.addEventListener("click", () => {
      if (!activeProfileComplete || !activeProfile) return;
      setModalMode("view", activeProfile);
    });
  }

  if (closeProfileViewBtn) {
    closeProfileViewBtn.addEventListener("click", dismissEditableModal);
  }

  // Only allow backdrop click to dismiss when viewing/editing an already completed profile
  if (modal) {
    modal.addEventListener("click", (e) => {
      if (e.target === modal && activeProfileComplete) {
        dismissEditableModal();
      }
    });
  }

  const handleAuthState = async (authState) => {
    if (!authState?.isReady) {
      return;
    }

    const user = authState?.isLoggedIn ? authState.user : null;
    const nextUid = user?.uid || null;

    setAuthLoading(false);
    updateNavbarAuthButtons(user);

    if (nextUid === lastHandledUid) {
      return;
    }
    lastHandledUid = nextUid;
    const seq = ++authCheckSeq;

    activeUser = user
      ? {
          uid: user.uid,
          displayName: user.displayName || "TestPro Learner",
          email: user.email || "",
          photoURL: user.photoURL || ""
        }
      : null;

    if (!activeUser) {
      if (!authState?.isReady || authService._offlineInitError) {
        console.warn("[TestPro Profile] Skipping auth clear while auth is unhydrated/offline.");
        return;
      }
      activeProfile = null;
      activeProfileComplete = false;
      hideProfileModal();
      try {
        console.warn("[TestPro RedirectTrace] profile-auth onAuthUserChanged(null) -> no active Firebase user");
        if (onAuthUserChanged) onAuthUserChanged(null, null);
      } catch (err) {
        console.warn("[TestPro Profile] Auth clear callback notice:", err?.message || err);
      }
      return;
    }

    const targetUid = activeUser.uid;
    const cachedProfile = readCachedProfileForUid(targetUid);

    const syncFromFirestore = async ({ unlockedFromCache = false } = {}) => {
      let profile = null;
      let partialCloudProfile = null;
      let fetchOk = false;
      let serverConfirmed = false;

      try {
        if (typeof authService.getUserProfileWithStatus === "function") {
          const res = await authService.getUserProfileWithStatus(targetUid);
          if (seq !== authCheckSeq || activeUser?.uid !== targetUid) return;
          fetchOk = Boolean(res?.ok);
          serverConfirmed = Boolean(res?.ok && res?.source === "server");
          if (res?.data) {
            const normalized = normalizeCloudProfile(res.data, activeUser);
            partialCloudProfile = normalized;
            if (isProfileComplete(normalized)) {
              profile = normalized;
            }
          }
        } else {
          const data = await authService.getUserProfile(targetUid);
          if (seq !== authCheckSeq || activeUser?.uid !== targetUid) return;
          fetchOk = true;
          serverConfirmed = true;
          if (data) {
            const normalized = normalizeCloudProfile(data, activeUser);
            partialCloudProfile = normalized;
            if (isProfileComplete(normalized)) {
              profile = normalized;
            }
          }
        }
      } catch (err) {
        console.warn("[TestPro Profile] Firestore profile fetch notice:", err?.message || err);
      }

      if (seq !== authCheckSeq || activeUser?.uid !== targetUid) return;

      try {
        if (isProfileComplete(profile)) {
          const changed =
            !unlockedFromCache ||
            !activeProfile ||
            activeProfile.fullName !== profile.fullName ||
            activeProfile.state !== profile.state ||
            activeProfile.targetExam !== profile.targetExam ||
            activeProfile.dob !== profile.dob ||
            activeProfile.country !== profile.country;

          activeProfile = profile;
          activeProfileComplete = true;
          authService._profileFullName = profile.fullName || "";
          writeCachedProfileForUid(targetUid, profile);
          hideProfileModal();

          if (!unlockedFromCache) {
            if (onAuthUserChanged) onAuthUserChanged(activeUser, profile);
            if (onProfileReady) onProfileReady(profile, { isInitialLoad: true });
          } else if (changed) {
            if (onAuthUserChanged) onAuthUserChanged(activeUser, profile);
            if (onProfileReady) onProfileReady(profile, { silent: true, isBackgroundSync: true });
          }
          return;
        }

        if (unlockedFromCache && !serverConfirmed) {
          // Transient offline/timeout: keep the verified localStorage profile active
          return;
        }
        if (!fetchOk || !serverConfirmed) {
          console.warn("[TestPro Profile] Skipping profile reset while Firestore profile check is incomplete.", {
            fetchOk,
            serverConfirmed
          });
          return;
        }

        activeProfile = null;
        activeProfileComplete = false;
        if (fetchOk && serverConfirmed) {
          clearCachedProfileForUid(targetUid);
        }
        if (onAuthUserChanged) onAuthUserChanged(activeUser, null);
        showProfileModal(
          partialCloudProfile || {
            fullName: activeUser.displayName,
            email: activeUser.email,
            photoURL: activeUser.photoURL
          },
          "setup"
        );
      } catch (err) {
        console.warn("[TestPro Profile] Auth UI transition notice:", err?.message || err);
      }
    };

    if (cachedProfile) {
      activeProfile = cachedProfile;
      activeProfileComplete = true;
      authService._profileFullName = cachedProfile.fullName || "";
      hideProfileModal();
      try {
        if (onAuthUserChanged) onAuthUserChanged(activeUser, cachedProfile);
        if (onProfileReady) onProfileReady(cachedProfile, { silent: true, isInitialLoad: true });
      } catch (err) {
        console.warn("[TestPro Profile] Cached profile transition notice:", err?.message || err);
      }
      // Refresh cross-device profile in background without blocking load or flashing login
      syncFromFirestore({ unlockedFromCache: true }).catch(() => {});
      return;
    }

    await syncFromFirestore({ unlockedFromCache: false });
  };

  const unsubAuth = authService.onAuthChange((authState) => {
    if (!authState?.isReady) return;
    handleAuthState(authState).catch((err) => {
      console.warn("[TestPro Profile] Auth state handler error:", err?.message || err);
    });
  });
  // Wait for initial Firebase/local auth state hydration before allowing any landing/dashboard redirect
  if (typeof authService.waitUntilReady === "function" && !authService.getAuthState()?.isReady) {
    await authService.waitUntilReady().catch((err) => {
      console.warn("[TestPro Profile] Auth hydration wait notice:", err?.message || err);
    });
  }
  await handleAuthState(authService.getAuthState());

  const triggerGoogleLogin = async () => {
    if (!CONFIG.features.enableGoogleLogin || isSigningIn) return;
    if ((typeof navigator !== "undefined" && navigator.onLine === false) || !isAppOnline()) {
      reportOffline();
      return;
    }

    setAuthLoading(true);
    try {
      if (typeof authService.waitUntilReady === "function") {
        await authService.waitUntilReady();
      }
      const authState = authService.getAuthState();
      if (authService._offlineInitError || (typeof navigator !== "undefined" && navigator.onLine === false)) {
        reportOffline();
        return;
      }
      if (!authState.isConfigured) {
        if (onUnconfigured) onUnconfigured();
        return;
      }

      const res = await authService.signInWithGoogle();
      if (!res.ok) {
        if (res.reason === "offline") {
          reportOffline();
        } else if (res.reason === "firebase_unconfigured") {
          if (onUnconfigured) onUnconfigured();
        } else if (res.reason === "error" && onNotify) {
          onNotify(res.message || "Google Sign-In failed.");
        }
      }
    } catch (err) {
      console.warn("[TestPro Profile] Sign-in error:", err?.message || err);
      if (onNotify) onNotify(err?.message || "Google Sign-In failed.");
    } finally {
      setAuthLoading(false);
    }
  };

  loginButtons.forEach((btn) => {
    btn.addEventListener("click", triggerGoogleLogin);
  });

  const performLogout = async () => {
    const prevUid = activeUser?.uid;
    authCheckSeq += 1;
    activeProfile = null;
    activeProfileComplete = false;
    lastHandledUid = null;
    if (prevUid) clearCachedProfileForUid(prevUid);
    hideProfileModal();

    try {
      await authService.signOutUser();
    } catch (err) {
      console.warn("[TestPro Profile] Sign-out warning:", err?.message || err);
    } finally {
      activeUser = null;
      updateNavbarAuthButtons(null);
      if (onAuthUserChanged) onAuthUserChanged(null, null);
      if (onNotify) onNotify("Signed out.");
    }
  };

  if (logoutBtn) {
    logoutBtn.addEventListener("click", performLogout);
  }

  return {
    triggerGoogleLogin,
    logout: performLogout,
    openProfileModal: async () => {
      if (!activeUser) return;
      const initialMode = activeProfileComplete ? "view" : "setup";
      showProfileModal(
        activeProfile || {
          fullName: activeUser.displayName,
          email: activeUser.email,
          photoURL: activeUser.photoURL
        },
        initialMode
      );
      if (activeProfileComplete) {
        isModalOpenedAsOverlay = true;
        onOverlayChange?.("profile", true);
      }
      try {
        const cloudData = await authService.getUserProfile(activeUser.uid);
        if (cloudData) {
          const normalized = normalizeCloudProfile(cloudData, activeUser);
          if (normalized && (normalized.fullName || normalized.state || normalized.targetExam)) {
            if (isProfileComplete(normalized)) activeProfile = normalized;
            if (modal && !modal.classList.contains("hidden") && modalMode === "view") {
              setModalMode("view", normalized);
            }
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
    destroy: () => {
      unsubAuth?.();
    },
    getProfile: () => (isProfileComplete(activeProfile) ? activeProfile : null)
  };
}
