const KEY = "ring-out-championship-v1";
export const DEFAULT_BINDINGS = {up:"KeyW", left:"KeyA", down:"KeyS", right:"KeyD", dash:"Space", brace:"KeyE", throw:"KeyQ", stomp:"KeyF", dodge:"KeyC", flurry:"KeyR"};
export function loadProfile() {
  const defaults = {options:{}, bindings:{...DEFAULT_BINDINGS}, stats:{matches:0,wins:0,knockouts:0,trophies:0,training:false}};
  try {
    const data = JSON.parse(localStorage.getItem(KEY) || "null");
    if (data && typeof data === "object") {
      if (data.options && typeof data.options === "object") defaults.options = data.options;
      if (data.bindings && typeof data.bindings === "object") {
        for (const key of Object.keys(DEFAULT_BINDINGS)) if (typeof data.bindings[key] === "string") defaults.bindings[key] = data.bindings[key];
      }
      if (data.stats && typeof data.stats === "object") {
        for (const key of ["matches","wins","knockouts","trophies"]) if (Number.isFinite(data.stats[key]) && data.stats[key] >= 0) defaults.stats[key] = data.stats[key];
        defaults.stats.training = data.stats.training === true;
      }
    }
  } catch (error) { /* Storage may be unavailable in private browsing. */ }
  return defaults;
}
export function saveProfile(profile) {
  try { localStorage.setItem(KEY, JSON.stringify(profile)); } catch (error) { /* Play still works if storage is blocked. */ }
}
