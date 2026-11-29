window.PF = window.PF || {};

PF.app = (function () {
  let currentRoute = "dashboard";

  function navigate(route) {
    currentRoute = route;
    document.querySelectorAll("#main-nav button").forEach(b => b.classList.toggle("active", b.dataset.route === route));
    render();
  }

  function render() {
    const root = document.getElementById("view");
    root.innerHTML = "";
    if (!PF.store.data) {
      PF.views.start(root);
      return;
    }
    // The joint app can replace a page with its own version ("joint_<route>").
    const view = (PF.isJoint && PF.views["joint_" + currentRoute]) || PF.views[currentRoute] || PF.views.dashboard;
    view(root);
  }

  function init() {
    document.querySelectorAll("#main-nav button").forEach(btn => {
      btn.addEventListener("click", () => navigate(btn.dataset.route));
    });
    // Deliberately no global store.onChange -> render() here: every view
    // triggers its own refresh after a mutation (full render(), or a local
    // DOM update when it holds state that must survive a mutation — e.g. the
    // import view's queue of not-yet-committed files). A blanket auto-render
    // on every store change would remount the current view and wipe that
    // kind of in-progress, not-yet-saved local state.

    // Personal app: the joint file's summary (read-only), before the first render.
    const link = PF.jointLink ? PF.jointLink.init().catch(() => false) : Promise.resolve(false);
    Promise.all([PF.persistence.tryReopenLast(), link]).then(() => {
      render();
    });

    // Changes saved elsewhere (another tab, the other computer, the other
    // person in the joint app) are merged in when this tab comes back.
    const recheck = () => {
      if (document.visibilityState !== "visible") return;
      PF.persistence.checkForChanges();
      if (PF.jointLink) PF.jointLink.check().then(changed => { if (changed && PF.store.data && ["dashboard", "simulate"].includes(currentRoute)) render(); });
    };
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
  }

  // The data file was changed elsewhere and merged into this tab. Re-render,
  // except on the import page, which holds files not yet added.
  function onExternalChange() {
    PF.ui.toast("הקובץ עודכן במקום אחר — השינויים מוזגו");
    if (currentRoute !== "import") render();
  }

  return { navigate, render, init, onExternalChange, route: () => currentRoute };
})();

document.addEventListener("DOMContentLoaded", PF.app.init);
