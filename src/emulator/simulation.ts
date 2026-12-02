// Profile-driven simulation layer: an init script injected before any page script runs.
// Every simulation is listed in the run report; --raw turns the layer off for comparison.
import { loadCatalog, type Profile } from "../data.js";

export interface AppliedSimulation {
  featureId: string;
  kind: "throw-on-access" | "downgrade-input-type" | "remove-global";
  detail: string;
}

export interface SimulationPlan {
  /** Source of the init script, or "" when nothing is simulated. */
  script: string;
  applied: AppliedSimulation[];
  /** Features that are fail/degraded/blocked in the profile but have no simulation: the emulator will be more permissive than the target here. */
  notSimulated: string[];
}

/** Name of the hidden page global the init script logs events to. */
export const EVENTS_GLOBAL = "__onecHtmlEmulatorEvents";

interface ThrowConfig {
  featureId: string;
  name: string;
  errorName: string;
  message: string;
}

/** Storage-like globals: feature ID → window property. */
const GLOBAL_FOR_FEATURE: Record<string, string> = {
  "storage.localStorage": "localStorage",
  "storage.sessionStorage": "sessionStorage",
  "legacy.attachEvent": "attachEvent",
};

/** Globals the target lacks (status fail) that modern WebKit has: removed so feature checks take the fallback path. */
const REMOVE_WHEN_FAIL: Record<string, string> = {
  "js-api.fetch": "fetch",
  "js-api.resizeObserver": "ResizeObserver",
  "js-api.intersectionObserver": "IntersectionObserver",
  "js-api.customElements": "customElements",
};

/** Failing features that modern WebKit lacks as well, so the emulator already matches the target. */
const ABSENT_IN_EMULATOR = new Set(["legacy.attachEvent", "legacy.fireEvent", "legacy.parentWindow", "legacy.documentMode"]);

const INPUT_TYPES_FOR_FEATURE: Record<string, string[]> = {
  "html.input.date": ["date", "datetime-local"],
};

export function planSimulation(profile: Profile): SimulationPlan {
  const applied: AppliedSimulation[] = [];
  const notSimulated: string[] = [];
  const throws: ThrowConfig[] = [];
  const removes: { featureId: string; name: string }[] = [];
  const downgrades: { featureId: string; from: string[]; to: string }[] = [];

  const knownIds = new Set(loadCatalog().features.map((f) => f.id));
  for (const [featureId, result] of Object.entries(profile.features)) {
    if (!knownIds.has(featureId)) continue;
    const sim = result.simulate ?? {};
    const name = GLOBAL_FOR_FEATURE[featureId];
    if (typeof sim.throw === "string" && name) {
      const message = typeof sim.message === "string" ? sim.message : "The operation is insecure.";
      throws.push({ featureId, name, errorName: sim.throw, message });
      applied.push({ featureId, kind: "throw-on-access", detail: `window.${name} throws ${sim.throw}: ${message}` });
    } else if (sim.absent === true && name) {
      removes.push({ featureId, name });
      applied.push({ featureId, kind: "remove-global", detail: `window.${name} removed` });
    } else if (typeof sim.downgradeInputType === "string" && INPUT_TYPES_FOR_FEATURE[featureId]) {
      const from = INPUT_TYPES_FOR_FEATURE[featureId]!;
      downgrades.push({ featureId, from, to: sim.downgradeInputType });
      applied.push({ featureId, kind: "downgrade-input-type", detail: `<input type="${from.join("|")}"> becomes type="${sim.downgradeInputType}"` });
    } else if (result.status === "fail" && REMOVE_WHEN_FAIL[featureId]) {
      const global = REMOVE_WHEN_FAIL[featureId]!;
      removes.push({ featureId, name: global });
      applied.push({ featureId, kind: "remove-global", detail: `window.${global} removed (missing on the target)` });
    } else if (ABSENT_IN_EMULATOR.has(featureId)) {
      continue;
    } else if (result.status === "fail" || result.status === "degraded" || result.status === "blocked-by-host") {
      notSimulated.push(featureId);
    }
  }

  if (!applied.length) return { script: "", applied, notSimulated };
  const config = JSON.stringify({ events: EVENTS_GLOBAL, throws, removes, downgrades });
  return { script: `(${INIT_SCRIPT})(${config});`, applied, notSimulated };
}

/**
 * Runs inside the page before any page script. Kept as a plain ES5 string: serializing a
 * compiled function breaks under bundlers that inject helpers (e.g. esbuild's __name).
 */
const INIT_SCRIPT = String.raw`function (config) {
  var w = window;
  var events = [];
  Object.defineProperty(w, config.events, { value: events, enumerable: false });
  function stack() {
    var s = new Error().stack || "";
    return s.split("\n").slice(2, 5).join("\n");
  }

  config.throws.forEach(function (t) {
    try {
      Object.defineProperty(w, t.name, {
        configurable: true,
        enumerable: false,
        get: function () {
          events.push({ type: "throw-on-access", featureId: t.featureId, name: t.name, stack: stack() });
          throw new DOMException(t.message, t.errorName);
        }
      });
    } catch (e) {
      events.push({ type: "simulation-failed", featureId: t.featureId, message: String(e) });
    }
  });

  config.removes.forEach(function (r) {
    try {
      delete w[r.name];
      if (r.name in w) Object.defineProperty(w, r.name, { configurable: true, enumerable: false, value: undefined });
    } catch (e) {
      events.push({ type: "simulation-failed", featureId: r.featureId, message: String(e) });
    }
  });

  if (!config.downgrades.length) return;
  function fix(el) {
    if (el.tagName !== "INPUT") return;
    var type = (el.getAttribute("type") || "").toLowerCase();
    config.downgrades.forEach(function (d) {
      if (d.from.indexOf(type) === -1) return;
      el.setAttribute("data-onec-emulator-original-type", type);
      el.setAttribute("type", d.to);
      events.push({ type: "downgrade-input-type", featureId: d.featureId, from: type, to: d.to, id: el.id || undefined });
    });
  }
  new MutationObserver(function (records) {
    records.forEach(function (rec) {
      if (rec.type === "attributes") fix(rec.target);
      for (var i = 0; i < rec.addedNodes.length; i++) {
        var n = rec.addedNodes[i];
        if (n.nodeType !== 1) continue;
        fix(n);
        var inputs = n.querySelectorAll("input");
        for (var j = 0; j < inputs.length; j++) fix(inputs[j]);
      }
    });
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["type"] });
}`;
