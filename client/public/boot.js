// Pre-warm the cloud backend immediately as the landing HTML loads
if (typeof window !== "undefined") {
  try {
    var pfHost = window.location.hostname;
    var pfApiBase =
      pfHost.indexOf("onrender.com") !== -1 ||
      pfHost === "localhost" ||
      pfHost === "127.0.0.1"
        ? window.location.origin
        : "https://pathfinder-backend-sg.onrender.com";
    window.__PF_LANDING_HEALTH_PING_AT__ = Date.now();
    fetch(pfApiBase + "/api/health", { cache: "no-store", keepalive: true }).catch(function () {
      // Ignore pre-warm network errors
    });
  } catch {
    // Ignore bootstrap environment errors
  }

  // Disable and remove Vercel Toolbar, Live Feedback, and INP debug overlay
  window.__VERCEL_TOOLBAR_HIDDEN__ = true;
  try {
    document.cookie = "__vercel_toolbar=0; path=/; max-age=31536000";
    sessionStorage.setItem("__vercel_toolbar_hidden", "1");
    localStorage.setItem("__vercel_toolbar_hidden", "1");
    localStorage.setItem("vercel-toolbar-hidden", "true");
  } catch {
    // Ignore storage restrictions
  }

  var killVercelOverlay = function () {
    document.querySelectorAll("script[src*='vercel.live']").forEach(function (s) {
      s.remove();
    });
    var els = document.querySelectorAll(
      "vercel-live-feedback, vercel-toolbar, #vercel-toolbar, #__next-live-feedback, [data-vercel-toolbar], [data-testid='vercel-toolbar'], [class*='vercel-toolbar'], div[data-testid='indicator'], aside[class*='vercel'], div[class*='live_feedback']"
    );
    els.forEach(function (el) {
      try {
        el.remove();
      } catch {
        el.style.display = "none";
      }
    });
  };

  killVercelOverlay();
  window.addEventListener("DOMContentLoaded", killVercelOverlay);
  var overlayRaf = 0;
  var scheduleKill = function () {
    if (overlayRaf) return;
    overlayRaf = window.requestAnimationFrame(function () {
      overlayRaf = 0;
      killVercelOverlay();
    });
  };
  var obs = new MutationObserver(scheduleKill);
  obs.observe(document.documentElement, { childList: true, subtree: true });
  window.setTimeout(function () {
    obs.disconnect();
    if (overlayRaf) window.cancelAnimationFrame(overlayRaf);
  }, 10000);
}
