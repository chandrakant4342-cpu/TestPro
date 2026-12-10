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

  const triggerEntrance = () => {
    if (!landingSection) return;
    const nodes = landingSection.querySelectorAll(".mg-enter");
    nodes.forEach((el) => {
      el.classList.remove("mg-ready");
      void el.offsetWidth;
      el.classList.add("mg-ready");
    });
  };

  const setGateUnlocked = (unlocked) => {
    const isUnlocked = Boolean(unlocked);
    if (landingSection) landingSection.hidden = isUnlocked;
    if (heroBand) heroBand.hidden = !isUnlocked;
    if (testsSection) testsSection.hidden = !isUnlocked;
    document.body.classList.toggle("is-landing-gated", !isUnlocked);

    if (isUnlocked) {
      if (onAfterUnlock) window.requestAnimationFrame(() => onAfterUnlock());
    } else {
      window.requestAnimationFrame(triggerEntrance);
    }
  };

  setGateUnlocked(false);

  return { setGateUnlocked };
}
