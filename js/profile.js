window.PF = window.PF || {};

// Which app this page is: the personal app (index.html) or the joint-account
// app (joint.html). A page sets window.PF_PROFILE before loading the scripts;
// everything that differs between the two apps reads it from here. The
// defaults are the personal app, exactly as it always was.
PF.profile = Object.assign({
  id: "personal",
  title: "ניהול כספים",
  fileName: "personal-finance.json",
  defaultPath: "G:\\My Drive\\finance\\personal-finance.json",
  handleKey: "last",          // IndexedDB key of the remembered data file
  pickerId: "pf-data",        // the file picker remembers its folder per id
  prefsPrefix: "",            // prefix for per-device settings in localStorage
  people: null                // the joint app: [{id, name}]
}, window.PF_PROFILE || {});

PF.isJoint = PF.profile.id === "joint";

PF.profile.personName = function (id) {
  const p = (PF.profile.people || []).find(x => x.id === id);
  return p ? p.name : id || "";
};
