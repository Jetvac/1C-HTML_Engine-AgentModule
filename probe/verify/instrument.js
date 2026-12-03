/* onec-html verify: instrumentation injected as the first script of the page under test.
   Plain ES5 so it runs in any engine. It records uncaught errors, console output, failed resource
   loads, dialogs and load timing, and gives the 1C form a few helpers (window.onecVerify; BSL
   identifiers can't start with "__"). It changes the page in one way: alert/confirm/prompt don't
   block (they would stop the run). */
(function () {
  var w = window;
  if (w.onecVerify) return;
  var now = function () { return new Date().getTime(); };
  var t0 = now();
  var state = { errors: [], console: [], resources: [], dialogs: [], domContentLoadedMs: null, loadMs: null, documentComplete: [] };
  var MAX = 200;
  var push = function (list, item) { if (list.length < MAX) list.push(item); };
  var text = function (v) {
    try {
      if (typeof v === "string") return v;
      if (v instanceof Error) return String(v.message || v);
      return JSON.stringify(v);
    } catch (e) { return String(v); }
  };

  w.addEventListener("error", function (e) {
    var t = e && e.target;
    if (t && t !== w && t.tagName) {
      push(state.resources, { tag: String(t.tagName).toLowerCase(), url: String(t.src || t.href || "") });
      return;
    }
    push(state.errors, {
      message: String((e && e.message) || "error"),
      source: e && e.filename ? String(e.filename).slice(0, 200) : undefined,
      line: e && e.lineno, column: e && e.colno,
      stack: e && e.error && e.error.stack ? String(e.error.stack).slice(0, 1000) : undefined,
      t: now() - t0
    });
  }, true);
  w.addEventListener("unhandledrejection", function (e) {
    push(state.errors, { message: "Unhandled promise rejection: " + text(e && e.reason), t: now() - t0 });
  });

  var c = w.console || (w.console = {});
  var kinds = ["log", "info", "warn", "error", "debug"];
  for (var i = 0; i < kinds.length; i++) (function (k) {
    var orig = c[k];
    c[k] = function () {
      var parts = [];
      for (var j = 0; j < arguments.length; j++) parts.push(text(arguments[j]));
      push(state.console, { type: k === "warn" ? "warning" : k, text: parts.join(" ").slice(0, 1000), t: now() - t0 });
      if (typeof orig === "function") try { orig.apply(c, arguments); } catch (e) {}
    };
  })(kinds[i]);

  w.alert = function (m) { push(state.dialogs, { type: "alert", message: text(m) }); };
  w.confirm = function (m) { push(state.dialogs, { type: "confirm", message: text(m), answered: true }); return true; };
  w.prompt = function (m, d) { push(state.dialogs, { type: "prompt", message: text(m), answered: d === undefined ? "" : String(d) }); return d === undefined ? "" : String(d); };

  document.addEventListener("DOMContentLoaded", function () { state.domContentLoadedMs = now() - t0; });
  w.addEventListener("load", function () { state.loadMs = now() - t0; });

  var find = function (selector) {
    if (!selector) return document.activeElement || document.body;
    try { return document.querySelector(selector); } catch (e) { return null; }
  };
  var fire = function (el, type) {
    var ev = document.createEvent("HTMLEvents");
    ev.initEvent(type, true, true);
    el.dispatchEvent(ev);
  };
  var key = function (el, type, name) {
    var ev;
    try { ev = new KeyboardEvent(type, { key: name, bubbles: true, cancelable: true }); }
    catch (e) { ev = document.createEvent("Events"); ev.initEvent(type, true, true); ev.key = name; }
    return el.dispatchEvent(ev); // false when a listener called preventDefault()
  };

  var typeChar = function (el, ch) {
    var down = key(el, "keydown", ch);
    var press = down && key(el, "keypress", ch);
    if (press && "value" in el) {
      var v = String(el.value || ""), start = v.length, end = v.length;
      try { if (typeof el.selectionStart === "number") { start = el.selectionStart; end = el.selectionEnd; } } catch (e) { /* no selection API for this type */ }
      var max = el.maxLength;
      if (!(max >= 0 && v.length - (end - start) >= max)) {
        el.value = v.slice(0, start) + ch + v.slice(end);
        try { el.setSelectionRange(start + 1, start + 1); } catch (e) { /* ignore */ }
        fire(el, "input");
      }
    }
    key(el, "keyup", ch);
  };

  function metrics() {
    var d = document, el = d.scrollingElement || d.documentElement, dt = d.doctype;
    var doctype = "none";
    if (dt) doctype = "<!DOCTYPE " + dt.name + (dt.publicId ? ' PUBLIC "' + dt.publicId + '"' : "") + (dt.systemId ? ' "' + dt.systemId + '"' : "") + ">";
    var width = w.innerWidth, sw = el ? el.scrollWidth : 0;
    return {
      compatMode: d.compatMode, doctype: doctype, title: d.title,
      viewport: { innerWidth: w.innerWidth, innerHeight: w.innerHeight, devicePixelRatio: w.devicePixelRatio || 1 },
      scrollingElement: el ? String(el.tagName).toLowerCase() : null,
      content: { scrollWidth: sw, scrollHeight: el ? el.scrollHeight : 0 },
      horizontalOverflow: sw > width,
      userAgent: navigator.userAgent,
      timing: { domContentLoadedMs: state.domContentLoadedMs, loadMs: state.loadMs }
    };
  }

  w.onecVerify = {
    version: "1",
    /** Called by the form on ДокументСформирован: records whether DOMContentLoaded and load had fired. */
    documentComplete: function (generation) {
      state.documentComplete.push({ generation: generation, t: now() - t0, afterDomContentLoaded: state.domContentLoadedMs !== null, loadAlreadyFired: state.loadMs !== null });
      return "ok";
    },
    report: function () {
      var m;
      try { m = metrics(); } catch (e) { m = { error: String(e && e.message) }; }
      return JSON.stringify({ document: m, errors: state.errors, console: state.console, resources: state.resources, dialogs: state.dialogs, documentComplete: state.documentComplete });
    },
    /** A user action the form can't perform natively. Events are untrusted (isTrusted = false). */
    act: function (kind, selector, value) {
      var el = find(selector);
      if (!el && kind !== "keyUp") return "missing";
      try {
        switch (kind) {
          case "click": case "scriptClick": el.click(); break;
          case "dispatchClick":
            var ev = document.createEvent("MouseEvents");
            ev.initMouseEvent("click", true, true, w, 1, 0, 0, 0, 0, false, false, false, false, 0, null);
            el.dispatchEvent(ev); break;
          case "focus": el.focus(); break;
          case "fill":
            if (el.focus) el.focus();
            el.value = value;
            fire(el, "input"); fire(el, "change"); break;
          case "type":
            // Like a keyboard: key by key at the caret (replacing a selection), one input event per key.
            if (document.activeElement !== el && el.focus) el.focus();
            for (var i = 0; i < value.length; i++) typeChar(el, value.charAt(i));
            break;
          case "scroll":
            var p = JSON.parse(value || "{}");
            if (p.top !== undefined) el.scrollTop = p.top;
            if (p.left !== undefined) el.scrollLeft = p.left;
            break;
          case "press": key(el, "keydown", value); key(el, "keyup", value); break;
          case "keyDown": key(el, "keydown", value); break;
          case "keyUp": key(el || document.activeElement || document.body, "keyup", value); break;
          default: return "unknown action " + kind;
        }
        return "ok";
      } catch (e) {
        return "error: " + String(e && e.message);
      }
    },
    snapshot: function (selector) {
      var el = selector ? find(selector) : document.body;
      var a = document.activeElement;
      return JSON.stringify({
        found: !!el,
        text: el ? String(el.textContent || "").replace(/\s+/g, " ").slice(0, 300) : null,
        activeElement: a ? (a.id ? "#" + a.id : String(a.tagName).toLowerCase()) : null
      });
    }
  };
})();
