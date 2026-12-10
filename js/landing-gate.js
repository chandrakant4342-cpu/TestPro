/**
 * TestPro Auth Gate & Motion-Graphics Landing Controller (js/landing-gate.js)
 * ---------------------------------------------------------------------------
 * Controls visibility between the auth-gated landing showcase and the
 * unlocked dashboard/tests hub, and replays motion-graphics entrance states.
 */

export function initLandingGate({ onAfterUnlock } = {}) {
  const landingSection = document.getElementById("landingShowcaseSection");
  const heroBand = document.getElementById("dashboardHeroBand");
  const testsSection = document.getElementById("testsCatalogSection");

  const triggerEntrance = (container) => {
    if (!container) return;
    const nodes = container.querySelectorAll(".mg-enter");
    nodes.forEach((el) => {
      el.classList.remove("mg-ready");
      void el.offsetWidth;
      el.classList.add("mg-ready");
    });
  };

  const setGateUnlocked = (unlocked, { forceEntrance = false } = {}) => {
    const isUnlocked = Boolean(unlocked);
    const wasUnlocked = Boolean(heroBand && !heroBand.hidden);
    const wasLocked = Boolean(landingSection && !landingSection.hidden);

    if (landingSection) landingSection.hidden = isUnlocked;
    if (heroBand) heroBand.hidden = !isUnlocked;
    if (testsSection) testsSection.hidden = !isUnlocked;
    document.body.classList.toggle("is-landing-gated", !isUnlocked);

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

  setGateUnlocked(false);

  return { setGateUnlocked };
}
