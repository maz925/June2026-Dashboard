(() => {
  const credentialKey = "ufcgym_google_credential";
  const profileKey = "ufcgym_google_profile";
  const state = {
    config: { enabled: false },
    credential: sessionStorage.getItem(credentialKey) || "",
    profile: readProfile(),
    readyResolve: null,
    signInPromise: null,
    lastLogKey: "",
    lastLogAt: 0
  };

  const ready = initAuth();
  window.dashboardAuth = {
    ready,
    logView,
    fetch: authFetch
  };

  async function authFetch(url, options = {}) {
    await ready;
    return fetchWithCredential(url, options, true);
  }

  async function fetchWithCredential(url, options, allowRetry) {
    await ensureFreshCredential();
    const headers = new Headers(options.headers || {});
    if (isExpired(state.profile)) headers.delete("Authorization");
    if (!headers.has("Authorization") && state.credential && !isExpired(state.profile)) {
      headers.set("Authorization", `Bearer ${state.credential}`);
    }
    const response = await fetch(url, { ...options, headers });
    if (allowRetry && response.status === 401 && state.config.enabled) {
      clearStoredCredential();
      await requestSignIn();
      return fetchWithCredential(url, options, false);
    }
    return response;
  }

  async function ensureFreshCredential() {
    if (!state.config.enabled) return;
    if (state.credential && state.profile && !isExpired(state.profile) && isAllowedProfile(state.profile)) return;
    clearStoredCredential();
    await requestSignIn();
  }

  function requestSignIn() {
    if (state.signInPromise) return state.signInPromise;
    state.signInPromise = new Promise((resolve) => {
      state.readyResolve = resolve;
      showGate();
      waitForGoogle().then(renderGoogleButton).catch((error) => {
        showAuthError(error.message || "Google sign-in could not load");
      });
    }).finally(() => {
      state.signInPromise = null;
    });
    return state.signInPromise;
  }

  async function initAuth() {
    state.config = await fetchAuthConfig();
    if (!state.config.enabled) return null;

    if (state.credential && state.profile && !isExpired(state.profile) && isAllowedProfile(state.profile)) {
      hideGate();
      return state.profile;
    }

    clearStoredCredential();
    return requestSignIn();
  }

  async function logView(details = {}) {
    const profile = await ready;
    if (!profile || !state.credential) return;

    const payload = {
      credential: state.credential,
      page: details.page || document.title || "Dashboard",
      view: details.view || "",
      club: details.club || ""
    };
    const key = JSON.stringify(payload);
    const now = Date.now();
    if (key === state.lastLogKey && now - state.lastLogAt < 2000) return;
    state.lastLogKey = key;
    state.lastLogAt = now;

    try {
      await fetch("/api/view-log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
    } catch (error) {
      console.warn("Dashboard view log failed.", error);
    }
  }

  async function fetchAuthConfig() {
    try {
      const response = await fetch("/api/auth-config", { headers: { "Accept": "application/json" } });
      if (!response.ok) return { enabled: false };
      return response.json();
    } catch (error) {
      console.warn("Auth config could not load.", error);
      return { enabled: false };
    }
  }

  function renderGoogleButton() {
    const target = document.querySelector("#googleSignInButton");
    if (!target || !window.google?.accounts?.id) return;
    window.google.accounts.id.initialize({
      client_id: state.config.clientId,
      callback: handleGoogleCredential
    });
    window.google.accounts.id.renderButton(target, {
      type: "standard",
      theme: "outline",
      size: "large",
      text: "signin_with",
      shape: "rectangular",
      width: 280
    });
  }

  function handleGoogleCredential(result) {
    const profile = parseJwt(result.credential);
    if (!isAllowedProfile(profile)) {
      clearStoredCredential();
      showAuthError(signInError());
      return;
    }
    state.credential = result.credential;
    state.profile = profile;
    sessionStorage.setItem(credentialKey, result.credential);
    sessionStorage.setItem(profileKey, JSON.stringify(profile));
    hideGate();
    const resolve = state.readyResolve;
    state.readyResolve = null;
    if (resolve) resolve(profile);
  }

  function showGate() {
    if (document.querySelector("#authGate")) return;
    const gate = document.createElement("div");
    gate.id = "authGate";
    gate.className = "auth-gate";
    gate.innerHTML = `
      <section class="auth-panel" role="dialog" aria-modal="true" aria-labelledby="authTitle">
        <p class="auth-kicker">UFC GYM Dashboard</p>
        <h1 id="authTitle">Sign in to continue</h1>
        <p class="auth-note">${escapeHtml(signInNote())}</p>
        <div id="googleSignInButton" class="google-sign-in"></div>
        <p id="authError" class="auth-error" role="alert"></p>
      </section>
    `;
    document.body.appendChild(gate);
  }

  function hideGate() {
    document.querySelector("#authGate")?.remove();
  }

  function showAuthError(message) {
    const node = document.querySelector("#authError");
    if (node) node.textContent = message;
  }

  function waitForGoogle() {
    if (window.google?.accounts?.id) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const interval = setInterval(() => {
        if (window.google?.accounts?.id) {
          clearInterval(interval);
          resolve();
        } else if (Date.now() - started > 10000) {
          clearInterval(interval);
          reject(new Error("Google sign-in timed out"));
        }
      }, 100);
    });
  }

  function readProfile() {
    try {
      return JSON.parse(sessionStorage.getItem(profileKey) || "null");
    } catch (error) {
      return null;
    }
  }

  function clearStoredCredential() {
    state.credential = "";
    state.profile = null;
    sessionStorage.removeItem(credentialKey);
    sessionStorage.removeItem(profileKey);
  }

  function parseJwt(token) {
    const payload = token.split(".")[1] || "";
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const decoded = decodeURIComponent(atob(padded).split("").map((char) =>
      `%${char.charCodeAt(0).toString(16).padStart(2, "0")}`
    ).join(""));
    return JSON.parse(decoded);
  }

  function isExpired(profile) {
    return !profile?.exp || profile.exp * 1000 < Date.now() + 60000;
  }

  function allowlist() {
    const logic = window.GoogleAllowlist;
    const domains = logic
      ? logic.parseAllowlist(state.config.allowedDomains || state.config.allowedDomain)
      : [];
    const emails = logic ? logic.parseAllowlist(state.config.allowedEmails) : [];
    return { logic, domains, emails };
  }

  function signInNote() {
    const { logic, domains, emails } = allowlist();
    if (state.config.signInNote) return state.config.signInNote;
    if (logic) return logic.signInNote(domains, emails);
    return "Use your authorised Google account.";
  }

  function signInError() {
    const { logic, domains, emails } = allowlist();
    if (logic) return logic.signInError(domains, emails);
    return "That Google account is not authorised.";
  }

  function isAllowedProfile(profile) {
    const { logic, domains, emails } = allowlist();
    if (!logic) return !String(state.config.allowedDomain || state.config.allowedEmails || "").trim();
    return logic.isAllowedGoogleIdentity(profile, { domains, emails });
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    }[char]));
  }
})();
