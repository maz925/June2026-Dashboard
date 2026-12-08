const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { handlePnlCostModel } = require("../api/pnl-cost-model.js");

function dummyToken(exp) {
  const payload = Buffer.from(JSON.stringify({ exp, email: "owner@example.com" }), "utf8").toString("base64url");
  return `aaa.${payload}.bbb`;
}

function response() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    end() { return this; }
  };
}

function loadAuth({ credential = "", profile = null, fetchImpl, googleCallback }) {
  const storage = new Map();
  if (credential) storage.set("ufcgym_google_credential", credential);
  if (profile) storage.set("ufcgym_google_profile", JSON.stringify(profile));
  const sessionStorage = {
    getItem: (key) => storage.get(key) || null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key)
  };
  const elements = [];
  function descendants(nodes) {
    const all = [];
    function walk(node) {
      all.push(node);
      (node.children || []).forEach(walk);
    }
    nodes.forEach(walk);
    return all;
  }
  function matches(element, selector) {
    if (selector.startsWith("#")) return element.id === selector.slice(1);
    if (selector.startsWith(".")) return String(element.className || "").split(/\s+/).includes(selector.slice(1));
    return false;
  }
  function queryAll(roots, selector) {
    const parts = selector.trim().split(/\s+/);
    let matched = descendants(roots);
    parts.forEach((part, index) => {
      matched = index === 0
        ? matched.filter((element) => matches(element, part))
        : matched.flatMap((element) => descendants(element.children || []).filter((child) => matches(child, part)));
    });
    return matched;
  }
  function makeElement(tag) {
    const element = {
      tag,
      id: "",
      className: "",
      children: [],
      parent: null,
      textContent: "",
      value: "",
      dataset: {},
      appendChild(child) {
        child.parent = element;
        element.children.push(child);
        return child;
      },
      remove() {
        if (!element.parent) return;
        element.parent.children = element.parent.children.filter((child) => child !== element);
        element.parent = null;
      },
      set innerHTML(value) {
        element.children = [];
        const ids = [...String(value).matchAll(/id="([^"]+)"/g)];
        ids.forEach((match) => {
          const child = makeElement("div");
          child.id = match[1];
          element.appendChild(child);
        });
      }
    };
    elements.push(element);
    return element;
  }
  const body = makeElement("body");
  const document = {
    body,
    createElement: makeElement,
    querySelector: (selector) => queryAll([body], selector)[0] || null,
    querySelectorAll: (selector) => queryAll([body], selector)
  };
  const context = {
    sessionStorage,
    document,
    fetch: fetchImpl,
    Headers,
    atob,
    decodeURIComponent,
    Date,
    Promise,
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    console
  };
  context.window = context;
  context.window.google = {
    accounts: {
      id: {
        initialize(options) { googleCallback.current = options.callback; },
        renderButton() {}
      }
    }
  };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../auth.js"), "utf8"), context);
  return context;
}

async function waitFor(read) {
  const started = Date.now();
  while (Date.now() - started < 1000) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for sign-in");
}

test("an expired credential is not sent, including inside the 60 second skew", async () => {
  const now = Math.floor(Date.now() / 1000);
  const expired = dummyToken(now + 30);
  const fresh = dummyToken(now + 3600);
  const seen = [];
  const googleCallback = { current: null };
  const context = loadAuth({
    credential: expired,
    profile: { exp: now + 30, email: "owner@example.com" },
    googleCallback,
    fetchImpl: async (url, options) => {
      seen.push({
        url: String(url),
        authorization: options?.headers?.get?.("Authorization") || ""
      });
      if (String(url).includes("auth-config")) {
        return { ok: true, status: 200, json: async () => ({ enabled: true, clientId: "test-client" }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
  });
  const callback = await waitFor(() => googleCallback.current);
  callback({ credential: fresh });
  await context.window.dashboardAuth.ready;
  await context.window.dashboardAuth.fetch("/api/pnl-cost-model", { method: "POST", body: "{}" });
  assert.equal(seen.some((call) => call.authorization.includes(expired)), false);
  const posted = seen.find((call) => call.url.includes("/api/pnl-cost-model"));
  assert.equal(posted.authorization, `Bearer ${fresh}`);
});

test("a 401 signs in once and retries the original request once", async () => {
  const now = Math.floor(Date.now() / 1000);
  const current = dummyToken(now + 3600);
  const renewed = dummyToken(now + 7200);
  const authorizations = [];
  const googleCallback = { current: null };
  const context = loadAuth({
    credential: current,
    profile: { exp: now + 3600, email: "owner@example.com" },
    googleCallback,
    fetchImpl: async (url, options) => {
      if (String(url).includes("auth-config")) {
        return { ok: true, status: 200, json: async () => ({ enabled: true, clientId: "test-client" }) };
      }
      authorizations.push(options?.headers?.get?.("Authorization") || "");
      const status = authorizations.length === 1 ? 401 : 200;
      return { ok: status === 200, status, json: async () => ({ stored: status === 200 }) };
    }
  });
  await context.window.dashboardAuth.ready;
  const pending = context.window.dashboardAuth.fetch("/api/pnl-cost-model", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{\"amount\":7}"
  });
  const callback = await waitFor(() => googleCallback.current);
  callback({ credential: renewed });
  const result = await pending;
  assert.equal(result.status, 200);
  assert.deepEqual(authorizations, [`Bearer ${current}`, `Bearer ${renewed}`]);
});

test("an expired admin token gets a distinct 401 and other verify errors stay generic", async () => {
  const previous = process.env.GOOGLE_CLIENT_ID;
  process.env.GOOGLE_CLIENT_ID = "test-client";
  try {
    const expired = response();
    await handlePnlCostModel({
      method: "POST",
      headers: { authorization: "Bearer dummy" },
      body: {}
    }, expired, {
      verify: async () => {
        const error = new Error("Google sign-in has expired");
        error.statusCode = 401;
        throw error;
      }
    });
    assert.equal(expired.statusCode, 401);
    assert.equal(expired.body.error, "Sign-in expired. Sign in again and retry.");

    const other = response();
    await handlePnlCostModel({
      method: "POST",
      headers: { authorization: "Bearer dummy" },
      body: {}
    }, other, {
      verify: async () => {
        const error = new Error("Invalid Google token audience");
        error.statusCode = 401;
        throw error;
      }
    });
    assert.equal(other.statusCode, 401);
    assert.equal(other.body.error, "Sign in required");
    assert.equal(JSON.stringify(other.body).includes("audience"), false);
  } finally {
    if (previous == null) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = previous;
  }
});

function pageDom() {
  const nodes = [];
  function matches(element, selector) {
    if (selector.startsWith("#")) return element.id === selector.slice(1);
    if (selector.startsWith(".")) return String(element.className || "").split(/\s+/).includes(selector.slice(1));
    const attribute = selector.match(/^\[data-field="([^"]+)"\]$/);
    if (attribute) return element.dataset.field === attribute[1];
    return element.tagName === selector;
  }
  function walk(node, all) {
    all.push(node);
    (node.children || []).forEach((child) => walk(child, all));
  }
  function descendants(roots) {
    const all = [];
    roots.forEach((root) => (root.children || []).forEach((child) => walk(child, all)));
    return all;
  }
  function queryAll(roots, selector) {
    const parts = selector.trim().split(/\s+/);
    let matched = descendants(roots);
    parts.forEach((part, index) => {
      matched = index === 0
        ? matched.filter((element) => matches(element, part))
        : matched.flatMap((element) => descendants([element]).filter((child) => matches(child, part)));
    });
    return matched;
  }
  function make(tag) {
    const element = {
      tagName: tag,
      id: "",
      className: "",
      hidden: false,
      value: "",
      textContent: "",
      children: [],
      parent: null,
      dataset: {},
      options: [],
      listeners: {},
      attributes: {},
      classList: null,
      appendChild(child) {
        child.parent = element;
        element.children.push(child);
        return child;
      },
      remove() {
        if (!element.parent) return;
        element.parent.children = element.parent.children.filter((child) => child !== element);
        element.parent = null;
      },
      addEventListener(type, handler) {
        element.listeners[type] = element.listeners[type] || [];
        element.listeners[type].push(handler);
      },
      setAttribute(name, value) { element.attributes[name] = String(value); },
      removeAttribute(name) { delete element.attributes[name]; },
      querySelector(selector) { return queryAll([element], selector)[0] || null; },
      querySelectorAll(selector) { return queryAll([element], selector); },
      set innerHTML(value) { element.children = []; element.html = value; }
    };
    element.classList = {
      names() {
        return new Set(String(element.className || "").split(/\s+/).filter(Boolean));
      },
      toggle(name, force) {
        const names = this.names();
        const next = force === undefined ? !names.has(name) : Boolean(force);
        if (next) names.add(name);
        else names.delete(name);
        element.className = [...names].join(" ");
        return next;
      },
      remove(...dropped) {
        const names = this.names();
        dropped.forEach((name) => names.delete(name));
        element.className = [...names].join(" ");
      }
    };
    nodes.push(element);
    return element;
  }
  const body = make("body");
  const document = {
    body,
    createElement: make,
    addEventListener() {},
    querySelector: (selector) => queryAll([body], selector)[0] || null,
    querySelectorAll: (selector) => queryAll([body], selector)
  };
  function add(id, tag = "div", extras = {}) {
    const element = make(tag);
    element.id = id;
    Object.assign(element, extras);
    body.appendChild(element);
    return element;
  }
  add("clubFilter", "select", { options: [{ value: "All Clubs" }, { value: "Bankstown" }] });
  add("weekRange", "select", {
    value: "12",
    options: ["week", "4", "12", "26", "fytd", "all"].map((value) => ({ value }))
  });
  add("pnlView", "select", { value: "weekly", options: [{ value: "weekly" }, { value: "monthly" }] });
  add("monthFilter", "select", { value: "all", options: [{ value: "all" }] });
  ["copyStatement", "downloadStatement", "copyOperating", "downloadOperating"].forEach((id) => add(id, "button"));
  ["pnlEmpty", "pnlApp", "operatingBlock", "viewFilterLabel", "monthFilterLabel", "modelledBlock", "modelledSummary", "pnlInputsBanner", "pnlAdmin", "connectionStatus", "sourceName"].forEach((id) => add(id));
  const xeroPull = add("pnlXeroPull");
  xeroPull.hidden = true;
  const pullXero = add("pullXero", "button");
  pullXero.disabled = false;
  add("xeroPullWeeks", "select", {
    value: "8",
    options: ["8", "12", "26", "52"].map((value) => ({ value }))
  });
  add("pnlXeroStatus", "p");
  add("pnlAdminForm", "form");
  const ownerForm = add("pnlOwnerForm", "form");
  add("pnlOwnerStatus", "p");
  add("pnlAudPerUsd", "input");
  add("pnlOwnerClubs", "div");
  add("pnlOwnerSubscriptions", "div");
  add("pnlOwnerRecharges", "div");
  add("pnlAdminJson", "textarea");
  add("pnlAdminStatus", "p");
  return { document, ownerForm };
}

function subscriptionRow(document, { label, amount }) {
  const row = document.createElement("div");
  row.className = "owner-repeat";
  ["club", "label", "amount", "frequency", "gst"].forEach((name) => {
    const input = document.createElement("input");
    input.dataset.field = name;
    input.value = name === "club" ? "Bankstown" : name === "label" ? label : name === "amount" ? amount : name === "frequency" ? "weekly" : "inc";
    row.appendChild(input);
  });
  document.querySelector("#pnlOwnerSubscriptions").appendChild(row);
  return row;
}

async function bootOwnerPage(fetchImpl, email = "maz@pp5holdings.com.au") {
  const { document, ownerForm } = pageDom();
  const storage = new Map([["ufcgym_google_profile", JSON.stringify({ email })]]);
  const context = {
    document,
    sessionStorage: {
      getItem: (key) => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key)
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    fetch: fetchImpl,
    Headers,
    Intl,
    console,
    setTimeout,
    clearTimeout
  };
  context.window = context;
  context.window.PnlLogic = require("../pnl-logic.js");
  context.window.PnlOperating = require("../pnl-operating.js");
  context.window.PnlAdmin = require("../pnl-admin.js");
  context.window.dashboardAuth = {
    ready: Promise.resolve({ email: "maz@pp5holdings.com.au" }),
    logView() {},
    fetch: fetchImpl
  };
  context.window.DashboardUI = {
    showStatus() {},
    hideStatus() {},
    paintFreshness() {},
    installClubFilter() {},
    fetch: fetchImpl
  };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../pnl.js"), "utf8"), context, { filename: "pnl.js" });
  await new Promise((resolve) => setTimeout(resolve, 30));
  return { document, ownerForm };
}

function modelFetch(onPost) {
  return async (url, options = {}) => {
    const href = String(url);
    if (href.includes("pnl-cost-model") && options.method === "POST") {
      if (onPost) onPost(options);
      return { ok: false, status: 401, json: async () => ({ error: "Sign in required" }) };
    }
    if (href.includes("pnl-cost-model")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ loaded: false, asAt: "2026-01-01", sourceNote: "", sets: [{ effectiveFrom: "2026-01-01" }] })
      };
    }
    if (href.includes("pnl-xero")) return { ok: true, status: 200, json: async () => ({ clubs: {} }) };
    return { ok: true, status: 200, json: async () => ({ rolling: [] }) };
  };
}

test("a failed save leaves the owner form values in place", async () => {
  let posts = 0;
  const { document, ownerForm } = await bootOwnerPage(modelFetch(() => { posts += 1; }));
  const row = subscriptionRow(document, { label: "Example", amount: "7" });
  const amount = row.querySelector("[data-field=\"amount\"]");
  await ownerForm.listeners.submit[0]({ preventDefault() {} });
  assert.equal(posts, 1);
  assert.equal(amount.value, "7");
  assert.equal(row.parent.id, "pnlOwnerSubscriptions");
  assert.match(document.querySelector("#pnlOwnerStatus").textContent, /still on the form/);
  assert.match(document.querySelector("#pnlOwnerStatus").textContent, /Sign in and click Store again/);
});

test("a subscription amount without a name stays on the form and is not submitted", async () => {
  let posts = 0;
  const { document, ownerForm } = await bootOwnerPage(modelFetch(() => { posts += 1; }));
  const row = subscriptionRow(document, { label: "", amount: "7" });
  await ownerForm.listeners.submit[0]({ preventDefault() {} });
  assert.equal(posts, 0);
  assert.equal(row.querySelector("[data-field=\"amount\"]").value, "7");
  assert.equal(row.parent.id, "pnlOwnerSubscriptions");
  assert.match(row.querySelector(".owner-row-error").textContent, /1 to 60 characters/);
});

test("an admin can pull eight weeks of Xero data with the signed-in fetch", async () => {
  let release;
  const started = new Promise((resolve) => { release = resolve; });
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const href = String(url);
    calls.push({ href, method: options.method || "GET" });
    if (href.includes("pnl-xero") && href.includes("weeks=") && !href.includes("stored=1")) {
      if (calls.filter((call) => call.href.includes("weeks=")).length === 1) await started;
      return {
        ok: false,
        status: 207,
        json: async () => ({
          stored: true,
          updated: "2026-01-11T01:00:00.000Z",
          clubs: ["Bankstown", "580G"],
          failures: [{ club: "Woolooware", error: "Xero token request failed (400)" }]
        })
      };
    }
    if (href.includes("pnl-cost-model")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ loaded: false, asAt: "2026-01-01", sourceNote: "", sets: [{ effectiveFrom: "2026-01-01" }] })
      };
    }
    if (href.includes("stored=1")) {
      return { ok: true, status: 200, json: async () => ({ clubs: { Bankstown: { payRuns: [], weeks: {} } }, updated: "2026-01-11T01:00:00.000Z", failures: [] }) };
    }
    return { ok: true, status: 200, json: async () => ({ rolling: [] }) };
  };
  const { document } = await bootOwnerPage(fetchImpl);
  const button = document.querySelector("#pullXero");
  const status = document.querySelector("#pnlXeroStatus");
  assert.equal(document.querySelector("#pnlXeroPull").hidden, false);
  assert.equal(button.disabled, false);
  const storedBefore = calls.filter((call) => call.href.includes("stored=1")).length;
  const pending = button.listeners.click[0]();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(document.querySelector("#xeroPullWeeks").value, "12");
  assert.equal(button.disabled, true);
  assert.match(status.textContent, /Pulling from Xero… batch 1 of 2/);
  release();
  await pending;
  assert.equal(button.disabled, false);
  assert.equal(calls.filter((call) => call.method === "POST" && call.href.includes("weeks=8&skip=0")).length, 1);
  assert.equal(calls.filter((call) => call.method === "POST" && call.href.includes("weeks=4&skip=8")).length, 1);
  assert.equal(calls.filter((call) => call.href.includes("stored=1")).length, storedBefore + 1);
  assert.match(status.textContent, /Bankstown, 580G/);
  assert.match(status.textContent, /Woolooware: Xero token request failed \(400\)/);
});

test("someone who is not a P&L admin does not see the Xero pull", async () => {
  const { document } = await bootOwnerPage(modelFetch(), "person@example.com");
  assert.equal(document.querySelector("#pnlXeroPull").hidden, true);
  assert.equal(document.querySelector("#pullXero").listeners.click, undefined);
});
