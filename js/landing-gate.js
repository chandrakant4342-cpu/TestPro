/**
 * TestPro Auth Gate & Motion-Graphics Landing Controller (js/landing-gate.js)
 * ---------------------------------------------------------------------------
 * Controls visibility between the auth-gated landing showcase and the
 * unlocked dashboard/tests hub, and replays motion-graphics entrance states.
 */

export function initLandingGate({ onAfterUnlock } = {}) {
  const landingSection = document.getElementById("landingShowcaseSection");
  const dashShell = document.getElementById("dashUnlockedShell");
  const heroBand = document.getElementById("dashboardHeroBand");
  const testsSection = document.getElementById("testsCatalogSection");
  const appNavbar = document.getElementById("appNavbar");

  const triggerEntrance = (container) => {
    if (!container) return;
    const nodes = container.querySelectorAll(".mg-enter");
    nodes.forEach((el) => {
      el.classList.remove("mg-ready");
      void el.offsetWidth;
      el.classList.add("mg-ready");
    });
  };

  const clearFrame0Classes = () => {
    document.documentElement.classList.remove("tp-fast-unlocked", "tp-fast-landing");
  };

  const setGateUnlocked = (unlocked, { forceEntrance = false } = {}) => {
    const isUnlocked = Boolean(unlocked);
    const wasUnlocked = Boolean(heroBand && !heroBand.hidden);
    const wasLocked = Boolean(landingSection && !landingSection.hidden);

    clearFrame0Classes();
    if (landingSection) landingSection.hidden = isUnlocked;
    if (dashShell) dashShell.hidden = !isUnlocked;
    if (heroBand) heroBand.hidden = !isUnlocked;
    if (testsSection) testsSection.hidden = !isUnlocked;
    document.body.classList.toggle("is-landing-gated", !isUnlocked);
    const viewDash = document.getElementById("viewDashboard");
    if (appNavbar && viewDash && !viewDash.hidden) {
      appNavbar.hidden = isUnlocked;
    }

    if (isUnlocked) {
      window.requestAnimationFrame(() => {
        if (!wasUnlocked || forceEntrance || heroBand?.querySelector(".mg-enter:not(.mg-ready)")) {
          triggerEntrance(heroBand);
        }
        if (onAfterUnlock) onAfterUnlock();
      });
    } else {
      const needsLandingReveal =
        forceEntrance ||
        !wasLocked ||
        Boolean(landingSection?.querySelector(".mg-enter:not(.mg-ready)"));
      if (needsLandingReveal) {
        window.requestAnimationFrame(() => triggerEntrance(landingSection));
      }
    }
  };

  // Match frame-0 state immediately without showing a blocking "Restoring your session..." card
  if (
    document.documentElement.classList.contains("tp-resuming-exam") ||
    document.documentElement.classList.contains("tp-offline-screen")
  ) {
    if (landingSection) landingSection.hidden = true;
    if (dashShell) dashShell.hidden = true;
    if (heroBand) heroBand.hidden = true;
    if (testsSection) testsSection.hidden = true;
  } else if (document.documentElement.classList.contains("tp-fast-unlocked")) {
    setGateUnlocked(true);
  } else {
    setGateUnlocked(false);
  }

  return { setGateUnlocked };
}
