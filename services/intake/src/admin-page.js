/**
 * Owner admin console assets.
 *
 * Served by the intake Worker at `/admin`. The page holds no data until a
 * session cookie is present; every API call is authorised server-side. Scripts
 * and styles are separate same-origin files so the page can run under a strict
 * CSP with no inline code (`script-src 'self'; style-src 'self'`).
 *
 * The browser code never uses `innerHTML` with data: every value from a
 * submission is inserted with `textContent`, so a file name or message cannot
 * become markup even if the CSP were ever relaxed.
 */

export const ADMIN_PAGE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow, noarchive" />
    <meta name="referrer" content="no-referrer" />
    <title>Ovanite admin</title>
    <link rel="stylesheet" href="/admin/assets/admin.css" />
    <script src="/admin/assets/admin.js" defer></script>
  </head>
  <body>
    <main class="shell">
      <header class="masthead">
        <p class="eyebrow">Ovanite · Restricted</p>
        <h1>Owner admin</h1>
        <p class="lede">Review participant submissions and their files. Only the configured owner account can open this page.</p>
      </header>

      <section id="login-view" class="panel" aria-labelledby="login-title">
        <h2 id="login-title">Owner sign-in</h2>
        <p class="muted">Enter the owner email and the current 6-digit code. The code comes from your authenticator, or from <code>node services/intake/scripts/admin-code.mjs --token-file &lt;path&gt;</code>.</p>
        <form id="login-form" novalidate>
          <label for="login-email">Owner email</label>
          <input id="login-email" name="email" type="email" autocomplete="username" value="" required />
          <label for="login-code">6-digit code</label>
          <input id="login-code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required />
          <button type="submit" id="login-button">Sign in</button>
          <p id="login-error" class="error" role="alert" aria-live="polite" hidden></p>
        </form>
      </section>

      <section id="app-view" hidden aria-labelledby="app-title">
        <div class="toolbar">
          <div>
            <p class="eyebrow">Signed in as <span id="session-email"></span></p>
            <h2 id="app-title">Submissions</h2>
          </div>
          <div class="toolbar-actions">
            <button type="button" id="refresh-button" class="secondary">Refresh</button>
            <button type="button" id="logout-button" class="secondary">Sign out</button>
          </div>
        </div>
        <p id="summary" class="muted" aria-live="polite"></p>
        <p id="app-error" class="error" role="alert" hidden></p>
        <div id="submissions" class="stack"></div>
        <section id="preview-panel" class="panel preview" hidden aria-labelledby="preview-title">
          <div class="toolbar">
            <h2 id="preview-title">File preview</h2>
            <button type="button" id="preview-close" class="secondary">Close</button>
          </div>
          <p id="preview-meta" class="muted"></p>
          <pre id="preview-body" tabindex="0"></pre>
        </section>
      </section>
    </main>
  </body>
</html>
`;

export const ADMIN_PAGE_CSS = `:root {
  color-scheme: light;
  --ink: #101210;
  --muted: #5b625c;
  --line: #d9ddd9;
  --paper: #f6f7f5;
  --card: #ffffff;
  --accent: #1d4d36;
  --ok: #166534;
  --ok-bg: #ecfdf3;
  --bad: #991b1b;
  --bad-bg: #fef2f2;
  --wait: #92400e;
  --wait-bg: #fffbeb;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body {
  margin: 0;
  background: var(--paper);
  color: var(--ink);
  font: 15px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
}
.shell { max-width: 1080px; margin: 0 auto; padding: 32px 20px 64px; }
.masthead { border-top: 2px solid var(--ink); padding-top: 16px; margin-bottom: 28px; }
.eyebrow {
  margin: 0;
  font: 600 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--muted);
}
h1 { margin: 10px 0 8px; font-size: 34px; letter-spacing: -0.02em; }
h2 { margin: 4px 0 10px; font-size: 20px; letter-spacing: -0.01em; }
h3 { margin: 0; font-size: 17px; }
.lede { margin: 0; max-width: 60ch; color: var(--muted); }
.muted { color: var(--muted); font-size: 13px; }
.panel {
  background: var(--card);
  border: 1px solid var(--line);
  padding: 22px;
  margin-bottom: 22px;
}
label { display: block; margin: 14px 0 6px; font-size: 13px; font-weight: 600; }
input {
  width: 100%;
  max-width: 360px;
  padding: 10px 12px;
  font: inherit;
  border: 1px solid var(--line);
  background: var(--paper);
  color: var(--ink);
  border-radius: 2px;
}
input:focus-visible, button:focus-visible, a:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
button, .button {
  display: inline-block;
  margin-top: 16px;
  padding: 9px 14px;
  border: 1px solid var(--accent);
  background: var(--accent);
  color: #fff;
  font: 600 13px/1.2 inherit;
  cursor: pointer;
  border-radius: 2px;
  text-decoration: none;
}
button.secondary, .button.secondary {
  margin-top: 0;
  background: transparent;
  color: var(--ink);
  border-color: var(--line);
}
button:disabled { opacity: 0.55; cursor: progress; }
button.danger { background: transparent; color: var(--bad); border-color: var(--bad); margin-top: 0; }
button.approve { background: transparent; color: var(--ok); border-color: var(--ok); margin-top: 0; }
.error {
  margin: 12px 0 0;
  padding: 10px 12px;
  border: 1px solid var(--bad);
  background: var(--bad-bg);
  color: var(--bad);
  font-size: 13px;
}
.toolbar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 12px; }
.toolbar-actions { display: flex; gap: 8px; }
.stack { display: grid; gap: 16px; margin-top: 16px; }
.card { background: var(--card); border: 1px solid var(--line); padding: 18px; }
.card-head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 10px; align-items: flex-start; }
.meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 6px 18px; margin: 12px 0; font-size: 13px; }
.meta span { color: var(--muted); }
.message {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: var(--paper);
  border: 1px solid var(--line);
  padding: 10px 12px;
  margin: 10px 0;
  font-size: 13px;
}
.badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 999px;
  font: 600 11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  border: 1px solid var(--line);
  background: var(--paper);
  color: var(--muted);
}
.badge[data-status="approved"] { color: var(--ok); background: var(--ok-bg); border-color: var(--ok); }
.badge[data-status="rejected"] { color: var(--bad); background: var(--bad-bg); border-color: var(--bad); }
.badge[data-status="pending"] { color: var(--wait); background: var(--wait-bg); border-color: var(--wait); }
.actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 8px; }
.actions button, .actions .button { margin-top: 0; }
.files { margin-top: 14px; border-top: 1px solid var(--line); padding-top: 12px; }
.file {
  display: grid;
  gap: 6px;
  padding: 10px 0;
  border-bottom: 1px solid var(--line);
}
.file:last-child { border-bottom: 0; }
.file-name { font-weight: 600; overflow-wrap: anywhere; }
.file-meta { font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--muted); overflow-wrap: anywhere; }
.preview { margin-top: 16px; }
#preview-body {
  margin: 10px 0 0;
  padding: 12px;
  max-height: 420px;
  overflow: auto;
  background: var(--paper);
  border: 1px solid var(--line);
  font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
code { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; }
`;

export const ADMIN_PAGE_JS = `(() => {
  "use strict";

  const byId = (id) => document.getElementById(id);
  const loginView = byId("login-view");
  const appView = byId("app-view");
  const loginForm = byId("login-form");
  const loginEmail = byId("login-email");
  const loginCode = byId("login-code");
  const loginButton = byId("login-button");
  const loginError = byId("login-error");
  const appError = byId("app-error");
  const summary = byId("summary");
  const submissionsRoot = byId("submissions");
  const sessionEmail = byId("session-email");
  const previewPanel = byId("preview-panel");
  const previewMeta = byId("preview-meta");
  const previewBody = byId("preview-body");

  let knownEmail = "";

  function setMessage(node, text) {
    node.textContent = text || "";
    node.hidden = !text;
  }

  async function api(path, options) {
    const opts = options || {};
    const init = {
      method: opts.method || "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: {},
    };
    if (init.method !== "GET") {
      init.headers["x-ovanite-admin"] = "1";
      init.headers["content-type"] = "application/json";
      init.body = JSON.stringify(opts.body || {});
    }
    const response = await fetch(path, init);
    let data = null;
    try {
      data = await response.json();
    } catch (error) {
      data = null;
    }
    return { status: response.status, ok: response.ok, data };
  }

  let renderEpoch = 0;

  function showLogin(message) {
    renderEpoch += 1;
    knownEmail = "";
    sessionEmail.textContent = "";
    submissionsRoot.textContent = "";
    summary.textContent = "";
    previewPanel.hidden = true;
    const previewBody = byId("preview-body");
    if (previewBody) previewBody.textContent = "";
    const previewFrame = previewPanel.querySelector("iframe, img");
    if (previewFrame && previewFrame.removeAttribute) previewFrame.removeAttribute("src");
    loginEmail.value = "";
    loginCode.value = "";
    setMessage(appError, "");
    appView.hidden = true;
    loginView.hidden = false;
    setMessage(loginError, message || "");
    loginCode.focus();
  }

  function showApp(email) {
    knownEmail = email || "";
    sessionEmail.textContent = knownEmail;
    loginView.hidden = true;
    appView.hidden = false;
  }

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined && text !== null) element.textContent = String(text);
    return element;
  }

  function formatBytes(value) {
    const bytes = Number(value || 0);
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  }

  function formatDate(value) {
    if (!value) return "—";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toISOString().replace("T", " ").slice(0, 19) + " UTC";
  }

  function labelFor(value) {
    const key = String(value || "pending").toLowerCase();
    if (key === "approved") return "Approved";
    if (key === "rejected") return "Rejected";
    return "Pending";
  }

  function badge(status) {
    const element = node("span", "badge", labelFor(status));
    element.dataset.status = String(status || "pending").toLowerCase();
    return element;
  }

  function errorText(result) {
    if (result.status === 429) return "Too many attempts. Wait a few minutes and try again.";
    if (result.status === 403) return "This request was refused.";
    if (result.status === 401) return "Your session ended. Sign in again.";
    if (result.status === 404) return "This deployment has no admin sign-in configured.";
    return "The action failed. Try again.";
  }

  async function review(path, decision, button) {
    button.disabled = true;
    setMessage(appError, "");
    const result = await api(path, { method: "POST", body: { decision } });
    button.disabled = false;
    if (result.status === 401) {
      showLogin("Your session ended. Sign in again.");
      return;
    }
    if (!result.ok) {
      setMessage(appError, errorText(result));
      return;
    }
    await loadSubmissions();
  }

  async function openPreview(file) {
    const type = String(file.contentType || "");
    if (type === "application/pdf") {
      window.open("/api/admin/files/" + encodeURIComponent(file.id) + "?inline=1", "_blank", "noopener,noreferrer");
      return;
    }
    const isText = type.indexOf("text/") === 0 || type === "application/json";
    if (!isText) {
      previewMeta.textContent = file.name + " · " + formatBytes(file.size) + " · preview is not available for this file type. Download it to inspect it.";
      previewBody.textContent = "";
      previewPanel.hidden = false;
      previewPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }
    previewMeta.textContent = file.name + " · loading…";
    previewBody.textContent = "";
    previewPanel.hidden = false;
    const response = await fetch("/api/admin/files/" + encodeURIComponent(file.id), {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!response.ok) {
      previewMeta.textContent = file.name + " · could not be opened.";
      return;
    }
    const text = await response.text();
    previewMeta.textContent = file.name + " · " + formatBytes(file.size);
    previewBody.textContent = text.length > 200000 ? text.slice(0, 200000) + "\\n… truncated for preview; download the file for all content." : text;
    previewPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function renderFile(file) {
    const row = node("div", "file");
    const top = node("div", "actions");
    top.appendChild(node("span", "file-name", file.name));
    top.appendChild(badge(file.reviewStatus));
    row.appendChild(top);

    const meta = node("div", "file-meta", formatBytes(file.size) + " · " + (file.contentType || "application/octet-stream") + " · received " + formatDate(file.createdAt) + (file.reviewedAt ? " · reviewed " + formatDate(file.reviewedAt) : ""));
    row.appendChild(meta);

    const actions = node("div", "actions");
    const previewButton = node("button", "secondary", "Open");
    previewButton.type = "button";
    previewButton.addEventListener("click", () => { void openPreview(file); });
    actions.appendChild(previewButton);

    const download = node("a", "button secondary", "Download");
    download.href = "/api/admin/files/" + encodeURIComponent(file.id);
    download.setAttribute("download", file.name || "attachment");
    actions.appendChild(download);

    const approve = node("button", "approve", "Approve file");
    approve.type = "button";
    approve.addEventListener("click", () => {
      void review("/api/admin/files/" + encodeURIComponent(file.id) + "/review", "approved", approve);
    });
    actions.appendChild(approve);

    const reject = node("button", "danger", "Reject file");
    reject.type = "button";
    reject.addEventListener("click", () => {
      void review("/api/admin/files/" + encodeURIComponent(file.id) + "/review", "rejected", reject);
    });
    actions.appendChild(reject);

    row.appendChild(actions);
    return row;
  }

  function renderSubmission(submission) {
    const card = node("article", "card");
    const head = node("div", "card-head");
    const title = node("div");
    title.appendChild(node("h3", "", submission.project || submission.name || "Submission"));
    title.appendChild(node("p", "muted", submission.name + " · " + submission.email));
    head.appendChild(title);
    head.appendChild(badge(submission.reviewStatus));
    card.appendChild(head);

    const meta = node("div", "meta");
    const entries = [
      ["Reference", submission.id],
      ["Kind", submission.kind],
      ["Received", formatDate(submission.createdAt)],
      ["Stage", submission.status || "—"],
      ["Stack", submission.stack || "—"],
      ["Link", submission.repository || "—"],
    ];
    for (const pair of entries) {
      const wrap = node("div");
      wrap.appendChild(node("span", "", pair[0] + ": "));
      wrap.appendChild(document.createTextNode(String(pair[1])));
      meta.appendChild(wrap);
    }
    card.appendChild(meta);

    if (submission.message) {
      card.appendChild(node("div", "message", submission.message));
    }

    const actions = node("div", "actions");
    const approve = node("button", "approve", "Approve submission");
    approve.type = "button";
    approve.addEventListener("click", () => {
      void review("/api/admin/submissions/" + encodeURIComponent(submission.id) + "/review", "approved", approve);
    });
    actions.appendChild(approve);
    const reject = node("button", "danger", "Reject submission");
    reject.type = "button";
    reject.addEventListener("click", () => {
      void review("/api/admin/submissions/" + encodeURIComponent(submission.id) + "/review", "rejected", reject);
    });
    actions.appendChild(reject);
    card.appendChild(actions);

    const filesWrap = node("div", "files");
    filesWrap.appendChild(node("p", "eyebrow", "Files · " + submission.files.length));
    if (submission.files.length === 0) {
      filesWrap.appendChild(node("p", "muted", "No files were attached to this submission."));
    }
    for (const file of submission.files) {
      filesWrap.appendChild(renderFile(file));
    }
    card.appendChild(filesWrap);
    return card;
  }

  async function loadSubmissions() {
    const epoch = renderEpoch;
    setMessage(appError, "");
    summary.textContent = "Loading…";
    const result = await api("/api/admin/submissions?limit=200");
    if (epoch !== renderEpoch) return;
    if (result.status === 401) {
      showLogin("Your session ended. Sign in again.");
      return;
    }
    if (!result.ok) {
      summary.textContent = "";
      setMessage(appError, errorText(result));
      return;
    }
    const submissions = (result.data && result.data.submissions) || [];
    summary.textContent = submissions.length + " submission(s) shown" + (result.data && Number.isFinite(result.data.total) ? " · " + result.data.total + " total" : "") + " · newest first";
    submissionsRoot.textContent = "";
    if (submissions.length === 0) {
      submissionsRoot.appendChild(node("p", "muted", "No submissions have arrived yet."));
      return;
    }
    for (const submission of submissions) {
      submissionsRoot.appendChild(renderSubmission(submission));
    }
  }

  loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    setMessage(loginError, "");
    const email = loginEmail.value.trim();
    const code = loginCode.value.trim();
    if (!email || !/^[0-9]{6}$/.test(code)) {
      setMessage(loginError, "Enter the owner email and a 6-digit code.");
      return;
    }
    loginButton.disabled = true;
    const result = await api("/api/admin/login", { method: "POST", body: { email, code } });
    loginButton.disabled = false;
    if (!result.ok) {
      loginCode.value = "";
      setMessage(loginError, result.status === 429 ? "Too many attempts. Wait a few minutes and try again." : "That email or code is not valid.");
      return;
    }
    loginCode.value = "";
    showApp((result.data && result.data.email) || email);
    await loadSubmissions();
  });

  byId("refresh-button").addEventListener("click", () => { void loadSubmissions(); });
  byId("logout-button").addEventListener("click", async () => {
    const result = await api("/api/admin/logout", { method: "POST", body: {} });
    if (!result.ok && result.status !== 401) {
      setMessage(appError, "Could not end session on server. Retry sign-out.");
      return;
    }
    showLogin("");
  });
  byId("preview-close").addEventListener("click", () => { previewPanel.hidden = true; });

  (async () => {
    const result = await api("/api/admin/session");
    if (result.ok && result.data && result.data.email) {
      showApp(result.data.email);
      await loadSubmissions();
      return;
    }
    showLogin(result.status === 404 ? "Admin sign-in is not configured on this deployment." : "");
  })();
})();
`;

export const ADMIN_PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
