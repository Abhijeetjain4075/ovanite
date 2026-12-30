/**
 * Recruitment dashboard assets, served by the intake Worker at
 * `/admin/recruitment` (and `/admin/recruitment#reviewer=<token>` for a
 * one-time reviewer invitation).
 *
 * Like the submissions console, the shell holds no data: every value is fetched
 * from `/api/admin/careers/*` after a session check, inserted with `textContent`
 * only (never `innerHTML`), and rendered under a strict CSP with external
 * script and stylesheet assets.
 */

export const RECRUITMENT_PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export const RECRUITMENT_PAGE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow, noarchive" />
    <meta name="referrer" content="no-referrer" />
    <title>Ovanite recruitment dashboard</title>
    <link rel="stylesheet" href="/admin/assets/recruitment.css" />
    <script src="/admin/assets/recruitment.js" defer></script>
  </head>
  <body>
    <main class="shell">
      <header class="masthead">
        <p class="eyebrow">Ovanite &middot; Restricted</p>
        <h1>Recruitment dashboard</h1>
        <p class="lede">Vacancies, applications, assessments, independent reviews, interviews, decisions, offers, staff access, privacy requests and audit records. <a href="/admin">Submissions console</a></p>
      </header>

      <section id="gate-view" class="panel">
        <h2>Sign in required</h2>
        <p id="gate-message" class="muted">Checking your session&hellip;</p>
        <p class="muted"><a href="/admin">Sign in at the owner console</a></p>
      </section>

      <section id="app-view" hidden>
        <div class="toolbar">
          <div>
            <p class="eyebrow">Signed in as <span id="session-email"></span> &middot; <span id="session-role"></span></p>
            <h2 id="view-title">Overview</h2>
          </div>
          <div class="toolbar-actions">
            <button type="button" id="refresh-button" class="secondary">Refresh</button>
            <button type="button" id="logout-button" class="secondary">Sign out</button>
          </div>
        </div>
        <nav id="tabs" aria-label="Recruitment sections" class="tabs"></nav>
        <p id="app-error" class="error" role="alert" hidden></p>
        <p id="app-notice" class="notice" role="status" hidden></p>
        <div id="view-root" class="stack"></div>
      </section>
    </main>
  </body>
</html>
`;

export const RECRUITMENT_PAGE_CSS = `:root {
  color-scheme: light;
  --ink: #101210;
  --muted: #5b625c;
  --line: #d9ddd9;
  --paper: #f6f7f5;
  --card: #ffffff;
  --accent: #004fb1;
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
.shell { max-width: 1180px; margin: 0 auto; padding: 32px 20px 64px; }
.masthead { border-top: 2px solid var(--ink); padding-top: 16px; margin-bottom: 24px; }
.eyebrow {
  margin: 0;
  font: 600 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--muted);
}
h1 { margin: 10px 0 8px; font-size: 32px; letter-spacing: -0.02em; }
h2 { margin: 4px 0 10px; font-size: 20px; letter-spacing: -0.01em; }
h3 { margin: 0 0 4px; font-size: 16px; }
h4 { margin: 10px 0 4px; font-size: 14px; }
.lede { margin: 0; max-width: 70ch; color: var(--muted); }
.lede a, .panel a, .card a { color: var(--accent); }
.muted { color: var(--muted); font-size: 13px; }
.panel { background: var(--card); border: 1px solid var(--line); padding: 20px; margin-bottom: 20px; }
.toolbar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 12px; }
.toolbar-actions { display: flex; gap: 8px; }
.tabs { display: flex; flex-wrap: wrap; gap: 6px; margin: 16px 0 8px; border-bottom: 1px solid var(--line); padding-bottom: 8px; }
.tabs button { background: transparent; color: var(--ink); border: 1px solid var(--line); margin: 0; }
.tabs button[aria-current="page"] { background: var(--accent); color: #fff; border-color: var(--accent); }
.stack { display: grid; gap: 14px; margin-top: 12px; }
.grid-cards { display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); }
.stat { background: var(--card); border: 1px solid var(--line); padding: 14px; }
.stat strong { display: block; font-size: 26px; letter-spacing: -0.02em; }
.card { background: var(--card); border: 1px solid var(--line); padding: 16px; }
.card-head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 10px; align-items: flex-start; }
.meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 4px 16px; margin: 10px 0; font-size: 13px; }
.meta span { color: var(--muted); }
.message { white-space: pre-wrap; overflow-wrap: anywhere; background: var(--paper); border: 1px solid var(--line); padding: 8px 10px; margin: 8px 0; font-size: 13px; }
.badge {
  display: inline-block;
  padding: 1px 8px;
  border-radius: 999px;
  font: 600 11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  border: 1px solid var(--line);
  background: var(--paper);
  color: var(--muted);
}
.badge.ok { color: var(--ok); background: var(--ok-bg); border-color: var(--ok); }
.badge.bad { color: var(--bad); background: var(--bad-bg); border-color: var(--bad); }
.badge.wait { color: var(--wait); background: var(--wait-bg); border-color: var(--wait); }
label { display: block; margin: 10px 0 4px; font-size: 12px; font-weight: 600; }
input, textarea, select {
  width: 100%;
  max-width: 460px;
  padding: 8px 10px;
  font: inherit;
  font-size: 13px;
  border: 1px solid var(--line);
  background: var(--paper);
  color: var(--ink);
  border-radius: 2px;
}
textarea { min-height: 70px; max-width: 720px; }
input[type="checkbox"] { width: auto; max-width: none; }
input:focus-visible, textarea:focus-visible, select:focus-visible, button:focus-visible, a:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
button, .button {
  display: inline-block;
  margin-top: 10px;
  padding: 7px 12px;
  border: 1px solid var(--accent);
  background: var(--accent);
  color: #fff;
  font: 600 12px/1.2 inherit;
  cursor: pointer;
  border-radius: 2px;
  text-decoration: none;
}
button.secondary, .button.secondary { margin-top: 0; background: transparent; color: var(--ink); border-color: var(--line); }
button.small { margin-top: 0; padding: 4px 8px; font-size: 11px; }
button:disabled { opacity: 0.55; cursor: progress; }
button.danger { background: transparent; color: var(--bad); border-color: var(--bad); }
button.approve { background: transparent; color: var(--ok); border-color: var(--ok); }
.error { margin: 10px 0; padding: 10px 12px; border: 1px solid var(--bad); background: var(--bad-bg); color: var(--bad); font-size: 13px; }
.notice { margin: 10px 0; padding: 10px 12px; border: 1px solid var(--ok); background: var(--ok-bg); color: var(--ok); font-size: 13px; overflow-wrap: anywhere; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 8px; }
.actions button, .actions .button { margin-top: 0; }
.row { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
.row > div { flex: 0 1 220px; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; overflow-wrap: anywhere; }
th { font: 600 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); }
.choice { display: flex; align-items: center; gap: 8px; margin: 8px 0; }
.choice input { width: auto; }
.list-button { display: block; width: 100%; text-align: left; background: var(--card); color: var(--ink); border: 1px solid var(--line); margin: 0; padding: 10px 12px; cursor: pointer; }
.list-button[aria-current="true"] { border-color: var(--accent); box-shadow: inset 3px 0 0 var(--accent); }
.sub { border-top: 1px solid var(--line); margin-top: 12px; padding-top: 10px; }
code { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
pre.output { background: var(--paper); border: 1px solid var(--line); padding: 10px; overflow-wrap: anywhere; white-space: pre-wrap; font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
.apps-layout { display: grid; gap: 14px; grid-template-columns: minmax(0, 340px) minmax(0, 1fr); align-items: start; }
@media (max-width: 760px) { .apps-layout { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 640px) { .shell { padding: 20px 12px 48px; } h1 { font-size: 26px; } }
`;

export const RECRUITMENT_PAGE_JS = `(() => {
  "use strict";

  var byId = function (id) { return document.getElementById(id); };
  var gateView = byId("gate-view");
  var gateMessage = byId("gate-message");
  var appView = byId("app-view");
  var viewRoot = byId("view-root");
  var viewTitle = byId("view-title");
  var tabsRoot = byId("tabs");
  var appError = byId("app-error");
  var appNotice = byId("app-notice");
  var sessionEmail = byId("session-email");
  var sessionRole = byId("session-role");

  var me = null;
  var state = { tab: "overview", selectedApplicationId: null, selectedVacancyId: null, selectedRunId: null };
  var cached = {};

  function setMessage(node, text) {
    node.textContent = text || "";
    node.hidden = !text;
  }
  function clearMessages() { setMessage(appError, ""); setMessage(appNotice, ""); }

  function h(tag, props) {
    var node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (key) {
        var value = props[key];
        if (value === undefined || value === null) return;
        if (key === "text") node.textContent = String(value);
        else if (key === "className") node.className = value;
        else if (key === "checked") node.checked = Boolean(value);
        else if (key === "value") node.value = value;
        else if (key === "disabled") node.disabled = Boolean(value);
        else if (key.indexOf("on") === 0 && typeof value === "function") {
          node.addEventListener(key.slice(2).toLowerCase(), value);
        } else if (key === "dataset") {
          Object.keys(value).forEach(function (dk) { node.dataset[dk] = value[dk]; });
        } else {
          node.setAttribute(key, value === true ? "" : String(value));
        }
      });
    }
    for (var i = 2; i < arguments.length; i += 1) {
      var child = arguments[i];
      if (child === undefined || child === null) continue;
      if (Array.isArray(child)) {
        child.forEach(function (c) { if (c !== undefined && c !== null) node.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
      } else {
        node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
      }
    }
    return node;
  }

  async function api(path, options) {
    var opts = options || {};
    var init = {
      method: opts.method || "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: {}
    };
    if (init.method !== "GET") {
      init.headers["x-ovanite-admin"] = "1";
      init.headers["content-type"] = "application/json";
      init.body = JSON.stringify(opts.body || {});
    }
    var response = await fetch(path, init);
    var data = null;
    try { data = await response.json(); } catch (e) { data = null; }
    return { status: response.status, ok: response.ok, data: data };
  }

  function errorText(result) {
    if (result.status === 429) return "Too many attempts. Wait a few minutes and try again.";
    if (result.status === 403) {
      var code = result.data && result.data.error;
      if (code === "forbidden") return "Your role does not allow this action.";
      if (code === "not_assigned") return "You are not assigned to this assessment run.";
      return "This request was refused.";
    }
    if (result.status === 401) return "Your session ended. Sign in again.";
    if (result.status === 404) return "Not found.";
    if (result.data && result.data.error === "version_conflict") return "Someone changed this record. Refresh and try again.";
    if (result.data && result.data.error === "invalid_transition") return "That status change is not allowed from the current state.";
    if (result.data && result.data.error === "amendment_required") return "You already submitted a scorecard. Amend it instead of submitting a new one.";
    if (result.data && result.data.error === "critical_gate_confirmed") return "A confirmed critical gate blocks a hire recommendation until adjudication is recorded.";
    if (result.data && result.data.error === "evaluation_required") return "Record at least one submitted scorecard before a decision.";
    if (result.data && result.data.error === "invalid_scorecard") return "Scorecard invalid: " + ((result.data.details || []).join(", ") || "check ratings and evidence.");
    if (result.data && result.data.error === "invalid") {
      var fields = result.data.fields || {};
      var keys = Object.keys(fields);
      if (keys.length > 0) return keys.map(function (k) { return k + ": " + fields[k]; }).join(" | ");
    }
    if (result.data && typeof result.data.error === "string") return "Action failed: " + result.data.error + ".";
    return "The action failed. Try again.";
  }

  function can(permission) {
    if (!me) return false;
    var list = me.permissions || [];
    return list.indexOf("*") !== -1 || list.indexOf(permission) !== -1;
  }

  function fmtDate(value) {
    if (!value) return "-";
    var d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    return d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
  }
  function fmtBytes(value) {
    var b = Number(value || 0);
    if (b < 1024) return b + " B";
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + " KB";
    return (b / (1024 * 1024)).toFixed(1) + " MB";
  }
  function badge(status) {
    var key = String(status || "").toLowerCase();
    var cls = "badge";
    if (key === "published" || key === "approved" || key === "active" || key === "completed" || key === "accepted" || key === "strong_evidence" || key === "hire") cls += " ok";
    else if (key === "rejected" || key === "declined" || key === "revoked" || key === "confirmed" || key === "below_threshold") cls += " bad";
    else if (key === "pending" || key === "pending_approval" || key === "draft" || key === "submitted" || key === "invited" || key === "open" || key === "hold") cls += " wait";
    return h("span", { className: cls, text: String(status || "-").replace(/_/g, " ") });
  }

  function labelInput(labelText, input) {
    var id = "f-" + Math.random().toString(36).slice(2, 9);
    input.id = id;
    return h("div", null, h("label", { for: id, text: labelText }), input);
  }
  function textInput(name, value, type) {
    return h("input", { type: type || "text", dataset: { field: name }, value: value === undefined || value === null ? "" : String(value) });
  }
  function textArea(name, value, rows) {
    var el = h("textarea", { dataset: { field: name } });
    el.value = value === undefined || value === null ? "" : (Array.isArray(value) ? value.join("\\n") : String(value));
    if (rows) el.rows = rows;
    return el;
  }
  function selectInput(name, value, options) {
    var el = h("select", { dataset: { field: name } });
    options.forEach(function (opt) {
      var o = h("option", { value: opt.value, text: opt.label });
      if (String(opt.value) === String(value)) o.selected = true;
      el.appendChild(o);
    });
    return el;
  }
  function collectFields(container) {
    var out = {};
    var nodes = container.querySelectorAll("[data-field]");
    for (var i = 0; i < nodes.length; i += 1) {
      var el = nodes[i];
      var name = el.dataset.field;
      if (el.type === "checkbox") out[name] = el.checked;
      else out[name] = el.value;
    }
    return out;
  }
  function linesToList(value) {
    return String(value || "").split("\\n").map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; });
  }
  function numberOrNull(value) {
    if (value === "" || value === null || value === undefined) return null;
    var n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  async function run(fn, button) {
    clearMessages();
    if (button) button.disabled = true;
    try {
      await fn();
    } catch (error) {
      setMessage(appError, error && error.message ? error.message : "The action failed. Try again.");
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function call(path, options, button) {
    clearMessages();
    if (button) button.disabled = true;
    var result = await api(path, options);
    if (button) button.disabled = false;
    if (result.status === 401) {
      clearSessionState("Your session ended. Sign in again.");
      return null;
    }
    if (!result.ok) {
      setMessage(appError, errorText(result));
      return null;
    }
    return result;
  }

  function showGate(message) {
    appView.hidden = true;
    gateView.hidden = false;
    setMessage(gateMessage, message || "Sign in at the owner console to continue.");
  }

  function tabDefinitions() {
    var tabs = [
      { id: "overview", label: "Overview" },
      { id: "vacancies", label: "Vacancies" },
      { id: "applications", label: "Applications" }
    ];
    if (can("template:manage") || can("rubric:manage") || can("read")) tabs.push({ id: "settings", label: "Rubrics & templates" });
    if (can("staff:manage")) tabs.push({ id: "staff", label: "Staff" });
    if (can("privacy:manage")) tabs.push({ id: "privacy", label: "Privacy" });
    if (can("audit:read")) tabs.push({ id: "audit", label: "Audit" });
    return tabs;
  }

  function renderTabs() {
    tabsRoot.textContent = "";
    tabDefinitions().forEach(function (tab) {
      var button = h("button", { type: "button", text: tab.label, onClick: function () { switchTab(tab.id); } });
      if (state.tab === tab.id) button.setAttribute("aria-current", "page");
      tabsRoot.appendChild(button);
    });
  }

  async function switchTab(tab) {
    state.tab = tab;
    clearMessages();
    renderTabs();
    viewRoot.textContent = "";
    var titles = {
      overview: "Overview",
      vacancies: "Vacancies",
      applications: "Applications",
      settings: "Rubrics & assessment templates",
      staff: "Staff access",
      privacy: "Privacy requests",
      audit: "Audit log"
    };
    viewTitle.textContent = titles[tab] || tab;
    if (tab === "overview") await renderOverview();
    else if (tab === "vacancies") await renderVacancies();
    else if (tab === "applications") await renderApplications();
    else if (tab === "settings") await renderSettings();
    else if (tab === "staff") await renderStaff();
    else if (tab === "privacy") await renderPrivacy();
    else if (tab === "audit") await renderAudit();
  }

  function statCard(label, value, detail) {
    return h("div", { className: "stat" }, h("p", { className: "eyebrow", text: label }), h("strong", { text: String(value) }), detail ? h("p", { className: "muted", text: detail }) : null);
  }

  async function renderOverview() {
    var result = await call("/api/admin/careers/overview");
    if (!result) return;
    var d = result.data;
    var a = d.applications;
    viewRoot.appendChild(h("div", { className: "grid-cards" },
      statCard("Active vacancies", d.vacancies.active, d.vacancies.draft + " draft, " + d.vacancies.pendingApproval + " awaiting approval"),
      statCard("Applications", a.total, "all stages"),
      statCard("Awaiting initial review", a.awaitingInitialReview, ""),
      statCard("Evidence reviews pending", a.evidenceReviewsPending, a.evidenceReview + " in evidence review"),
      statCard("Assessments invited", a.assessmentsInvited, a.assessmentsSubmitted + " submitted runs"),
      statCard("Technical reviews pending", a.technicalReviewsPending, ""),
      statCard("Interviews scheduled", a.interviewsScheduled, ""),
      statCard("Decisions pending", a.decisionsPending, ""),
      statCard("Offers issued", a.offersIssued, ""),
      statCard("Onboarding", a.onboarding, ""),
      statCard("Requiring attention", a.requiringAttention, "on hold or unchanged for 7 days")
    ));
    var byStatus = a.byStatus || {};
    var table = h("table", null,
      h("thead", null, h("tr", null, h("th", { text: "Stage" }), h("th", { text: "Applications" }))),
      h("tbody", null, Object.keys(byStatus).sort().map(function (key) {
        return h("tr", null, h("td", { text: key }), h("td", { text: String(byStatus[key]) }));
      }))
    );
    viewRoot.appendChild(h("section", { className: "card" }, h("h3", { text: "Applications by stage" }), Object.keys(byStatus).length === 0 ? h("p", { className: "muted", text: "No applications yet." }) : table));
  }

  function vacancyForm(vacancy, onSaved) {
    var form = h("div", { className: "card" });
    form.appendChild(h("h3", { text: vacancy.id ? "Edit vacancy" : "New vacancy draft" }));
    form.appendChild(labelInput("Title", textInput("title", vacancy.title)));
    form.appendChild(labelInput("Summary", textArea("summary", vacancy.summary, 2)));
    form.appendChild(labelInput("Role purpose", textArea("rolePurpose", vacancy.rolePurpose, 2)));
    form.appendChild(labelInput("Responsibilities (one per line)", textArea("responsibilities", vacancy.responsibilities, 6)));
    form.appendChild(labelInput("Required skills (one per line)", textArea("requiredSkills", vacancy.requiredSkills, 5)));
    form.appendChild(labelInput("Preferred skills (one per line)", textArea("preferredSkills", vacancy.preferredSkills, 4)));
    form.appendChild(labelInput("Evidence expectations (one per line)", textArea("evidenceExpectations", vacancy.evidenceExpectations, 4)));
    form.appendChild(labelInput("Qualification criteria (one per line)", textArea("qualificationCriteria", vacancy.qualificationCriteria, 4)));
    form.appendChild(labelInput("Assessment expectations", textArea("assessmentExpectations", vacancy.assessmentExpectations, 2)));
    form.appendChild(labelInput("Compensation amount (whole number)", textInput("compensationAmount", vacancy.compensationAmount, "number")));
    form.appendChild(labelInput("Compensation currency", textInput("compensationCurrency", vacancy.compensationCurrency || "")));
    form.appendChild(labelInput("Compensation note", textArea("compensationNote", vacancy.compensationNote, 2)));
    form.appendChild(h("div", { className: "choice" },
      (function () { var c = h("input", { type: "checkbox", dataset: { field: "compensationConfirmed" }, checked: Boolean(vacancy.compensationConfirmed) }); form._cc = c; return c; })(),
      h("span", { text: "Compensation confirmed for public display" })
    ));
    form.appendChild(labelInput("Employment type (leave blank if unconfirmed)", textInput("employmentType", vacancy.employmentType || "")));
    form.appendChild(labelInput("Location (leave blank if unconfirmed)", textInput("location", vacancy.location || "")));
    form.appendChild(labelInput("Work model (leave blank if unconfirmed)", textInput("workModel", vacancy.workModel || "")));
    form.appendChild(labelInput("Priority (1 highest)", textInput("priority", vacancy.priority || 99, "number")));
    var save = h("button", { type: "button", text: "Save vacancy" });
    save.addEventListener("click", function () {
      void run(async function () {
        var fields = collectFields(form);
        fields.compensationAmount = numberOrNull(fields.compensationAmount);
        fields.priority = Number(fields.priority || 99);
        ["responsibilities", "requiredSkills", "preferredSkills", "evidenceExpectations", "qualificationCriteria"].forEach(function (name) {
          fields[name] = linesToList(fields[name]);
        });
        var path = vacancy.id ? "/api/admin/careers/vacancies/" + encodeURIComponent(vacancy.id) : "/api/admin/careers/vacancies";
        if (vacancy.id) fields.version = vacancy.version;
        var result = await call(path, { method: "POST", body: fields }, save);
        if (!result) return;
        setMessage(appNotice, "Vacancy saved.");
        await onSaved();
      }, save);
    });
    form.appendChild(save);
    return form;
  }

  async function renderVacancies() {
    var result = await call("/api/admin/careers/vacancies");
    if (!result) return;
    cached.vacancies = result.data.vacancies || [];
    if (!can("vacancy:write")) {
      cached.vacancies.forEach(function (vacancy) { viewRoot.appendChild(vacancyCard(vacancy, [])); });
      return;
    }
    var add = h("button", { type: "button", text: "New vacancy draft" });
    add.addEventListener("click", function () {
      void run(async function () {
        var body = {
          title: "New role draft", summary: "Describe the role in at least twenty characters.", rolePurpose: "Describe the purpose of the role in at least twenty characters.",
          responsibilities: ["Add responsibilities"], requiredSkills: ["Add required skills"], preferredSkills: [], evidenceExpectations: ["Add evidence expectations"], qualificationCriteria: ["Add qualification criteria"],
          assessmentExpectations: "Describe the assessment expectations for this role.", priority: 50
        };
        var created = await call("/api/admin/careers/vacancies", { method: "POST", body: body }, add);
        if (!created) return;
        state.selectedVacancyId = created.data.vacancy.id;
        setMessage(appNotice, "Draft created. Edit it below.");
        await renderVacancies();
      }, add);
    });
    viewRoot.appendChild(add);
    cached.vacancies.forEach(function (vacancy) {
      var transitions = [];
      var defs = {
        draft: [["submit", "Submit for approval"]],
        pending_approval: [["return_to_draft", "Return to draft"], ["approve", "Approve and publish"]],
        published: [["pause", "Pause"], ["close", "Close"]],
        paused: [["resume", "Resume"], ["close", "Close"]],
        closed: [["archive", "Archive"]],
        draft_archive: [["archive", "Archive"]]
      };
      var actions = defs[vacancy.status] || [];
      if (vacancy.status === "draft" || vacancy.status === "pending_approval") actions.push(["archive", "Archive"]);
      if (vacancy.status === "draft" && actions.length > 1) actions = [actions[0], ["archive", "Archive"]];
      actions.forEach(function (pair) {
        var permission = pair[0] === "submit" ? "vacancy:submit" : "vacancy:publish";
        if (!can(permission)) return;
        transitions.push(pair);
      });
      viewRoot.appendChild(vacancyCard(vacancy, transitions));
      if (state.selectedVacancyId === vacancy.id) {
        viewRoot.appendChild(vacancyForm(vacancy, renderVacancies));
      }
    });
  }

  function vacancyCard(vacancy, transitions) {
    var card = h("article", { className: "card" });
    var head = h("div", { className: "card-head" },
      h("div", null, h("h3", { text: vacancy.title }), h("p", { className: "muted", text: vacancy.slug + " · " + vacancy.code + " · priority " + vacancy.priority })),
      badge(vacancy.status)
    );
    card.appendChild(head);
    card.appendChild(h("p", { className: "message", text: vacancy.summary }));
    var meta = h("div", { className: "meta" },
      h("div", null, h("span", { text: "Version: " }), String(vacancy.version)),
      h("div", null, h("span", { text: "Compensation: " }), vacancy.compensationAmount === null ? "not set" : (vacancy.compensationCurrency || "") + " " + vacancy.compensationAmount + (vacancy.compensationConfirmed ? " (confirmed)" : " (unconfirmed - hidden publicly)")),
      h("div", null, h("span", { text: "Updated: " }), fmtDate(vacancy.updatedAt) + " by " + (vacancy.updatedBy || "-"))
    );
    card.appendChild(meta);
    var events = vacancy.events || [];
    if (events.length > 0) {
      card.appendChild(h("h4", { text: "History" }));
      card.appendChild(h("table", null, h("tbody", null, events.map(function (ev) {
        return h("tr", null, h("td", { text: fmtDate(ev.createdAt) }), h("td", { text: ev.action }), h("td", { text: (ev.fromStatus || "-") + " -> " + ev.toStatus }), h("td", { text: ev.actorEmail }));
      }))));
    }
    var actions = h("div", { className: "actions" });
    if (can("vacancy:write") && vacancy.status !== "archived") {
      var edit = h("button", { type: "button", className: "secondary small", text: "Edit" });
      edit.addEventListener("click", function () {
        state.selectedVacancyId = state.selectedVacancyId === vacancy.id ? null : vacancy.id;
        void renderVacancies();
      });
      actions.appendChild(edit);
    }
    transitions.forEach(function (pair) {
      var button = h("button", { type: "button", className: "small", text: pair[1] });
      button.addEventListener("click", function () {
        void run(async function () {
          var result = await call("/api/admin/careers/vacancies/" + encodeURIComponent(vacancy.id) + "/transition", { method: "POST", body: { action: pair[0] } }, button);
          if (!result) return;
          setMessage(appNotice, "Vacancy moved to " + result.data.vacancy.status + ".");
          await renderVacancies();
        }, button);
      });
      actions.appendChild(button);
    });
    if (actions.childNodes.length > 0) card.appendChild(actions);
    return card;
  }

  var APPLICATION_STATUS_OPTIONS = ["submitted","under_initial_review","evidence_review","assessment_invited","assessment_in_progress","assessment_submitted","technical_review","interview_scheduled","interview_completed","decision_pending","hold","offer","offer_accepted","offer_declined","declined","withdrawn","onboarding_in_progress","joined","closed"];

  async function renderApplications() {
    var filter = cached.appFilter || { status: "", vacancyId: "", q: "" };
    var queue = h("div", { className: "card" });
    var statusSelect = selectInput("status", filter.status, [{ value: "", label: "All stages" }].concat(APPLICATION_STATUS_OPTIONS.map(function (s) { return { value: s, label: s.replace(/_/g, " ") }; })));
    var query = textInput("q", filter.q);
    var search = h("button", { type: "button", text: "Search" });
    var vacancySelect = h("select", { dataset: { field: "vacancyId" } });
    vacancySelect.appendChild(h("option", { value: "", text: "All vacancies" }));
    (cached.vacancies || []).forEach(function (v) {
      var o = h("option", { value: v.id, text: v.title });
      if (v.id === filter.vacancyId) o.selected = true;
      vacancySelect.appendChild(o);
    });
    search.addEventListener("click", function () {
      cached.appFilter = { status: statusSelect.value, vacancyId: vacancySelect.value, q: query.value.trim() };
      void renderApplications();
    });
    queue.appendChild(h("div", { className: "row" },
      h("div", null, h("label", { text: "Stage" }), statusSelect),
      h("div", null, h("label", { text: "Vacancy" }), vacancySelect),
      h("div", null, h("label", { text: "Search reference, name, email, text" }), query),
      h("div", null, search)
    ));
    viewRoot.appendChild(queue);

    var params = [];
    if (filter.status) params.push("status=" + encodeURIComponent(filter.status));
    if (filter.vacancyId) params.push("vacancyId=" + encodeURIComponent(filter.vacancyId));
    if (filter.q) params.push("q=" + encodeURIComponent(filter.q));
    var epoch = sessionEpoch;
    var result = await call("/api/admin/careers/applications?limit=200" + (params.length ? "&" + params.join("&") : ""));
    if (!result || epoch !== sessionEpoch || !me) return;
    var apps = result.data.applications || [];
    var layout = h("div", { className: "apps-layout" });
    var list = h("div", { className: "stack" });
    list.appendChild(h("p", { className: "muted", text: apps.length + " shown of " + result.data.total + " total." }));
    if (apps.length === 0) list.appendChild(h("p", { className: "muted", text: "No applications match." }));
    apps.forEach(function (app) {
      var button = h("button", { type: "button", className: "list-button" });
      if (app.id === state.selectedApplicationId) button.setAttribute("aria-current", "true");
      button.appendChild(h("strong", { text: app.fullName + " - " + app.reference }));
      button.appendChild(h("div", { className: "muted", text: (app.vacancyTitle || "vacancy") + " · " + app.stageLabel + " · " + app.artifactCount + " file(s) · " + fmtDate(app.createdAt) }));
      button.addEventListener("click", function () {
        state.selectedApplicationId = app.id;
        state.selectedRunId = null;
        void renderApplications();
      });
      list.appendChild(button);
    });
    layout.appendChild(list);
    var detail = h("div", { className: "stack" });
    if (state.selectedApplicationId) {
      renderApplicationDetail(detail, state.selectedApplicationId);
    } else {
      detail.appendChild(h("p", { className: "muted", text: "Select an application to open its full record." }));
    }
    layout.appendChild(detail);
    viewRoot.appendChild(layout);
  }

  async function renderApplicationDetail(root, id) {
    var result = await call("/api/admin/careers/applications/" + encodeURIComponent(id));
    if (!result || state.selectedApplicationId !== id || !root.isConnected) return;
    var d = result.data;
    var app = d.application;
    var card = h("article", { className: "card" });
    var head = h("div", { className: "card-head" },
      h("div", null, h("h3", { text: app.fullName }), h("p", { className: "muted", text: app.reference + " · " + app.email + (app.phone ? " · " + app.phone : "") })),
      badge(app.status)
    );
    card.appendChild(head);
    card.appendChild(h("div", { className: "meta" },
      h("div", null, h("span", { text: "Vacancy: " }), (d.vacancy && d.vacancy.title) || "-"),
      h("div", null, h("span", { text: "Received: " }), fmtDate(app.createdAt)),
      h("div", null, h("span", { text: "Updated: " }), fmtDate(app.updatedAt)),
      h("div", null, h("span", { text: "Assessment route: " }), app.assessmentRoute || "not chosen"),
      h("div", null, h("span", { text: "Availability: " }), app.availability || "-"),
      h("div", null, h("span", { text: "Compensation expectation: " }), app.compensationExpectation || "-")
    ));
    [["Portfolio", app.portfolioUrl], ["Repository", app.repositoryUrl], ["Demo", app.demoUrl]].forEach(function (pair) {
      if (pair[1]) card.appendChild(h("p", { className: "muted" }, h("span", { text: pair[0] + ": " }), h("code", { text: pair[1] })));
    });
    card.appendChild(h("h4", { text: "Project description" }));
    card.appendChild(h("div", { className: "message", text: app.projectDescription }));
    card.appendChild(h("h4", { text: "Contribution" }));
    card.appendChild(h("div", { className: "message", text: app.contribution }));
    if (app.collaborationContext) {
      card.appendChild(h("h4", { text: "Team / collaboration context" }));
      card.appendChild(h("div", { className: "message", text: app.collaborationContext }));
    }
    card.appendChild(h("h4", { text: "Technical explanation" }));
    card.appendChild(h("div", { className: "message", text: app.technicalExplanation }));

    card.appendChild(h("h4", { text: "Files (" + d.artifacts.length + ")" }));
    if (d.artifacts.length === 0) card.appendChild(h("p", { className: "muted", text: "No files attached." }));
    d.artifacts.forEach(function (file) {
      var row = h("div", { className: "actions" },
        h("strong", { text: file.name }),
        h("span", { className: "muted", text: fmtBytes(file.size) + " · " + file.contentType }),
        h("a", { className: "button secondary small", href: "/api/admin/careers/files/" + encodeURIComponent(file.id) + "?inline=1", target: "_blank", rel: "noopener noreferrer", text: "Open" }),
        h("a", { className: "button secondary small", href: "/api/admin/careers/files/" + encodeURIComponent(file.id), download: file.name, text: "Download" })
      );
      card.appendChild(row);
    });

    if (can("application:transition")) {
      var transitionBox = h("div", { className: "sub" });
      transitionBox.appendChild(h("h4", { text: "Move stage" }));
      var nextStatus = selectInput("status", "", APPLICATION_STATUS_OPTIONS.map(function (s) { return { value: s, label: s.replace(/_/g, " ") }; }));
      var note = textInput("note", "", "text");
      var internal = textInput("internalNote", "", "text");
      transitionBox.appendChild(h("div", { className: "row" },
        h("div", null, h("label", { text: "New stage" }), nextStatus),
        h("div", null, h("label", { text: "Candidate-visible note" }), note),
        h("div", null, h("label", { text: "Internal note (never shown to candidate)" }), internal)
      ));
      var move = h("button", { type: "button", text: "Update stage" });
      move.addEventListener("click", function () {
        void run(async function () {
          var r = await call("/api/admin/careers/applications/" + encodeURIComponent(id) + "/transition", { method: "POST", body: { status: nextStatus.value, note: note.value, internalNote: internal.value } }, move);
          if (!r) return;
          setMessage(appNotice, "Stage updated to " + r.data.status + ".");
          await renderApplications();
        }, move);
      });
      transitionBox.appendChild(move);
      card.appendChild(transitionBox);
    }

    card.appendChild(h("h4", { text: "History (" + d.events.length + ")" }));
    card.appendChild(h("table", null, h("tbody", null, d.events.map(function (ev) {
      return h("tr", null,
        h("td", { text: fmtDate(ev.createdAt) }),
        h("td", { text: (ev.fromStatus || "-") + " -> " + ev.toStatus }),
        h("td", { text: ev.note || ev.action }),
        h("td", { text: ev.internalNote ? "Internal: " + ev.internalNote : "" }),
        h("td", { text: ev.actorEmail })
      );
    }))));

    root.appendChild(card);

    root.appendChild(h("section", { className: "card" },
      h("h3", { text: "Assessments" }),
      d.runs.length === 0 ? h("p", { className: "muted", text: "No assessment run yet." }) : null,
      d.runs.map(function (runDetail) { return renderRun(d, runDetail); }),
      can("assessment:write") ? renderInviteForm(id, d) : null
    ));

    root.appendChild(h("section", { className: "card" },
      h("h3", { text: "Interviews" }),
      d.interviews.length === 0 ? h("p", { className: "muted", text: "No interviews recorded." }) : null,
      d.interviews.map(function (interview) { return renderInterview(interview); }),
      can("interview:write") ? renderInterviewForm(id) : null
    ));

    root.appendChild(h("section", { className: "card" },
      h("h3", { text: "Decisions" }),
      d.decisions.length === 0 ? h("p", { className: "muted", text: "No decision recorded." }) : null,
      d.decisions.map(function (decision) {
        return h("div", { className: "message", text: fmtDate(decision.createdAt) + " · " + decision.recommendation + " · " + decision.approverEmail + "\\n" + decision.rationale });
      }),
      can("application:decision") ? renderDecisionForm(id) : null
    ));

    root.appendChild(h("section", { className: "card" },
      h("h3", { text: "Offers" }),
      d.offers.length === 0 ? h("p", { className: "muted", text: "No offer recorded." }) : null,
      d.offers.map(function (offer) { return renderOffer(offer); }),
      can("application:decision") ? renderOfferForm(id) : null
    ));

    root.appendChild(h("section", { className: "card" },
      h("h3", { text: "Communications (in-portal messages)" }),
      h("p", { className: "muted", text: "No email service is configured. Messages are stored for the candidate status page and their email delivery is marked not_sent truthfully." }),
      d.communications.length === 0 ? h("p", { className: "muted", text: "No messages yet." }) : h("table", null,
        h("thead", null, h("tr", null, h("th", { text: "When" }), h("th", { text: "Template" }), h("th", { text: "Subject" }), h("th", { text: "Email delivery" }))),
        h("tbody", null, d.communications.map(function (c) {
          return h("tr", null, h("td", { text: fmtDate(c.createdAt) }), h("td", { text: c.template }), h("td", { text: c.subject }), h("td", { text: c.deliveryStatus + (c.failureReason ? " (" + c.failureReason + ")" : "") }));
        }))
      )
    ));

    if (can("application:delete")) {
      var erase = h("button", { type: "button", className: "danger", text: "Erase application and files" });
      erase.addEventListener("click", function () {
        if (!window.confirm("Permanently erase this application, its files and its review records? The audit line keeps only the reference.")) return;
        void run(async function () {
          var r = await call("/api/admin/careers/applications/" + encodeURIComponent(id) + "/erase", { method: "POST", body: {} }, erase);
          if (!r) return;
          state.selectedApplicationId = null;
          setMessage(appNotice, "Application erased.");
          await renderApplications();
        }, erase);
      });
      root.appendChild(h("section", { className: "card" }, h("h3", { text: "Erasure" }), h("p", { className: "muted", text: "Removes the application, its files and review records. The audit trail keeps the reference only." }), erase));
    }
  }

  function renderInviteForm(applicationId, d) {
    var box = h("div", { className: "sub" });
    box.appendChild(h("h4", { text: "Invite to assessment" }));
    var route = selectInput("route", "existing_product", [{ value: "existing_product", label: "Route A - existing product" }, { value: "controlled_build", label: "Route B - controlled build" }]);
    var due = textInput("dueAt", "", "datetime-local");
    box.appendChild(h("div", { className: "row" }, h("div", null, h("label", { text: "Route" }), route), h("div", null, h("label", { text: "Deadline (optional)" }), due)));
    var button = h("button", { type: "button", text: "Invite to assessment" });
    button.addEventListener("click", function () {
      void run(async function () {
        var body = { route: route.value };
        if (due.value) body.dueAt = new Date(due.value).toISOString();
        var r = await call("/api/admin/careers/applications/" + encodeURIComponent(applicationId) + "/assessment", { method: "POST", body: body }, button);
        if (!r) return;
        setMessage(appNotice, "Assessment run created.");
        state.selectedApplicationId = applicationId;
        await renderApplications();
      }, button);
    });
    box.appendChild(button);
    return box;
  }

  function renderRun(applicationDetail, detail) {
    var run = detail.run;
    var box = h("div", { className: "sub" });
    box.appendChild(h("div", { className: "card-head" },
      h("div", null, h("h4", { text: (detail.template && detail.template.title) || "Assessment" }), h("p", { className: "muted", text: "Run " + run.id + " · " + run.route + " · rubric v" + (detail.rubric ? detail.rubric.version : "?") + (run.dueAt ? " · due " + fmtDate(run.dueAt) : "") })),
      badge(run.status)
    ));
    if (detail.template) {
      box.appendChild(h("p", { className: "message", text: "Scope: " + detail.template.scope + "\\n\\nRules: " + detail.template.rules }));
    }

    box.appendChild(h("h4", { text: "Summary" }));
    var s = detail.summary;
    box.appendChild(h("p", { className: "muted", text: "Active scorecards: " + s.scorecardCount + " · average: " + (s.average === null ? "-" : s.average) + " · band: " + (s.band ? s.band.description : "-") + " (advisory only)" }));
    if (s.flags.length > 0) {
      box.appendChild(h("div", { className: "message", text: "Flags requiring adjudication:\\n" + s.flags.map(function (f) { return "- " + f.code + ": " + f.detail; }).join("\\n") }));
    }
    if (s.gates.confirmed.length > 0) {
      box.appendChild(h("div", { className: "message", text: "Confirmed critical gates: " + s.gates.confirmed.join(", ") }));
    }

    box.appendChild(h("h4", { text: "Reviewers" }));
    if (detail.assignments.length === 0) box.appendChild(h("p", { className: "muted", text: "No reviewer assigned yet." }));
    detail.assignments.forEach(function (a) {
      box.appendChild(h("p", { className: "muted", text: a.reviewerEmail + " · " + a.assignmentRole + " · assigned by " + a.assignedBy }));
    });
    if (can("reviewer:assign") && run.status !== "completed" && run.status !== "cancelled") {
      var reviewerEmail = textInput("reviewerEmail", "", "email");
      var role = selectInput("assignmentRole", "reviewer", [{ value: "reviewer", label: "reviewer" }, { value: "adjudicator", label: "adjudicator" }]);
      var assignButton = h("button", { type: "button", className: "small", text: "Assign reviewer" });
      assignButton.addEventListener("click", function () {
        void run(async function () {
          var r = await call("/api/admin/careers/runs/" + encodeURIComponent(run.id) + "/assignments", { method: "POST", body: { reviewerEmail: reviewerEmail.value, assignmentRole: role.value } }, assignButton);
          if (!r) return;
          setMessage(appNotice, "Reviewer assigned.");
          await renderApplications();
        }, assignButton);
      });
      box.appendChild(h("div", { className: "row" }, h("div", null, h("label", { text: "Reviewer email (owner or active editor)" }), reviewerEmail), h("div", null, h("label", { text: "Role" }), role), h("div", null, assignButton)));
    }

    if (can("assessment:write") && ["invited", "in_progress"].includes(run.status)) {
      var summaryInput = textArea("submissionSummary", "", 2);
      var actions = h("div", { className: "actions" });
      var start = h("button", { type: "button", className: "secondary small", text: "Mark in progress" });
      start.addEventListener("click", function () {
        void run(async function () {
          var r = await call("/api/admin/careers/runs/" + encodeURIComponent(run.id) + "/status", { method: "POST", body: { status: "in_progress" } }, start);
          if (!r) return;
          await renderApplications();
        }, start);
      });
      actions.appendChild(start);
      box.appendChild(h("div", { className: "sub" }, h("h4", { text: "Record assessment submission" }), labelInput("Submission summary", summaryInput), actions));
      var submit = h("button", { type: "button", className: "small", text: "Mark submitted" });
      submit.addEventListener("click", function () {
        void run(async function () {
          var r = await call("/api/admin/careers/runs/" + encodeURIComponent(run.id) + "/status", { method: "POST", body: { status: "submitted", submissionSummary: summaryInput.value } }, submit);
          if (!r) return;
          setMessage(appNotice, "Assessment marked submitted.");
          await renderApplications();
        }, submit);
      });
      actions.appendChild(submit);
    }
    if (can("assessment:write") && run.status === "reviewing") {
      var completeRun = h("button", { type: "button", className: "small", text: "Mark assessment completed" });
      completeRun.addEventListener("click", function () {
        void run(async function () {
          var r = await call("/api/admin/careers/runs/" + encodeURIComponent(run.id) + "/status", { method: "POST", body: { status: "completed" } }, completeRun);
          if (!r) return;
          await renderApplications();
        }, completeRun);
      });
      box.appendChild(completeRun);
    }
    if (run.submissionSummary) box.appendChild(h("p", { className: "message", text: "Submission summary: " + run.submissionSummary }));

    box.appendChild(h("h4", { text: "Scorecards (" + detail.scorecards.length + " active)" }));
    detail.scorecards.forEach(function (cardScore) {
      var lines = [];
      var criteriaList = detail.rubric && Array.isArray(detail.rubric.criteria) ? detail.rubric.criteria : [];
      criteriaList.forEach(function (criterion) {
        lines.push(criterion.label + ": " + (cardScore.ratings[criterion.key] === undefined ? "-" : cardScore.ratings[criterion.key]) + "/5 - " + (cardScore.evidence[criterion.key] || ""));
      });
      box.appendChild(h("div", { className: "message", text: cardScore.reviewerEmail + " · revision " + cardScore.revision + " · total " + cardScore.total + "/100\\n" + lines.join("\\n") + (cardScore.notes ? "\\nNotes: " + cardScore.notes : "") }));
    });

    var myAssignment = detail.assignments.some(function (a) { return a.reviewerEmail === me.actor.email && a.assignmentRole === "reviewer"; });
    if (can("scorecard:write") && myAssignment && detail.rubric && ["submitted", "reviewing"].includes(run.status)) {
      box.appendChild(renderScorecardForm(run, detail));
    }

    box.appendChild(h("h4", { text: "Critical gates (" + detail.gates.length + ")" }));
    detail.gates.forEach(function (gate) {
      var wrap = h("div", { className: "message", text: gate.code + " · " + gate.severity + " · " + gate.status + " · " + gate.reviewerEmail + "\\nFinding: " + gate.finding + "\\nEvidence: " + gate.evidence + (gate.resolutionNote ? "\\nResolution: " + gate.resolutionNote : "") });
      if (can("gate:write") && myAssignment) {
        var statusSel = selectInput("status", gate.status, ["open", "confirmed", "cleared", "dismissed"].map(function (v) { return { value: v, label: v }; }));
        var noteInput = textInput("resolutionNote", gate.resolutionNote || "");
        var update = h("button", { type: "button", className: "small", text: "Update gate" });
        update.addEventListener("click", function () {
          void run(async function () {
            var r = await call("/api/admin/careers/gates/" + encodeURIComponent(gate.id), { method: "POST", body: { status: statusSel.value, resolutionNote: noteInput.value } }, update);
            if (!r) return;
            await renderApplications();
          }, update);
        });
        wrap.appendChild(h("div", { className: "row" }, h("div", null, h("label", { text: "Status" }), statusSel), h("div", null, h("label", { text: "Resolution note" }), noteInput), h("div", null, update)));
      }
      box.appendChild(wrap);
    });

    if (can("gate:write") && myAssignment && run.status !== "cancelled") {
      var code = selectInput("code", "fabricated_evidence", ["unauthorised_data_access", "secret_exposure", "severe_security_weakness", "nonfunctional_primary_workflow", "fabricated_evidence", "misrepresented_ownership", "confidential_third_party_work"].map(function (v) { return { value: v, label: v }; }));
      var severity = selectInput("severity", "high", ["low", "medium", "high", "critical"].map(function (v) { return { value: v, label: v }; }));
      var finding = textArea("finding", "", 2);
      var evidence = textArea("evidence", "", 2);
      var verification = textInput("verification", "");
      var addGate = h("button", { type: "button", className: "small", text: "Record critical gate" });
      addGate.addEventListener("click", function () {
        void run(async function () {
          var r = await call("/api/admin/careers/runs/" + encodeURIComponent(run.id) + "/gates", { method: "POST", body: { code: code.value, severity: severity.value, finding: finding.value, evidence: evidence.value, verification: verification.value } }, addGate);
          if (!r) return;
          setMessage(appNotice, "Gate recorded.");
          await renderApplications();
        }, addGate);
      });
      box.appendChild(h("div", { className: "sub" },
        h("h4", { text: "Add critical gate" }),
        h("div", { className: "row" }, h("div", null, h("label", { text: "Code" }), code), h("div", null, h("label", { text: "Severity" }), severity)),
        labelInput("Finding", finding), labelInput("Evidence", evidence), labelInput("Verification / reproduction", verification), addGate
      ));
    }

    box.appendChild(h("h4", { text: "Adjudication (" + detail.adjudications.length + ")" }));
    detail.adjudications.forEach(function (adj) {
      box.appendChild(h("div", { className: "message", text: adj.adjudicatorEmail + " · " + adj.outcome + " · final " + (adj.finalScore === null ? "-" : adj.finalScore) + "\\n" + adj.rationale }));
    });
    if (can("application:decision") && detail.summary.requiresAdjudication) {
      var adjEmail = textInput("adjudicatorEmail", "", "email");
      var outcome = selectInput("outcome", "reviewed", ["reviewed", "progress", "progress_with_conditions", "hold", "decline"].map(function (v) { return { value: v, label: v }; }));
      var rationale = textArea("rationale", "", 2);
      var recordAdj = h("button", { type: "button", className: "small", text: "Record adjudication" });
      recordAdj.addEventListener("click", function () {
        void run(async function () {
          var r = await call("/api/admin/careers/runs/" + encodeURIComponent(run.id) + "/adjudicate", { method: "POST", body: { adjudicatorEmail: adjEmail.value, outcome: outcome.value, rationale: rationale.value } }, recordAdj);
          if (!r) return;
          setMessage(appNotice, "Adjudication recorded.");
          await renderApplications();
        }, recordAdj);
      });
      box.appendChild(h("div", { className: "sub" }, h("h4", { text: "Record third-reviewer adjudication" }), h("div", { className: "row" }, h("div", null, h("label", { text: "Adjudicator email (assigned adjudicator)" }), adjEmail), h("div", null, h("label", { text: "Outcome" }), outcome)), labelInput("Rationale", rationale), recordAdj));
    }
    return box;
  }

  function renderScorecardForm(run, detail) {
    var box = h("div", { className: "sub" });
    var existing = detail.scorecards.filter(function (cardScore) { return cardScore.reviewerEmail === me.actor.email; }).pop() || null;
    box.appendChild(h("h4", { text: existing ? "Amend your scorecard (revision " + (existing.revision + 1) + ")" : "Submit your independent scorecard" }));
    var criteria = detail.rubric && Array.isArray(detail.rubric.criteria) ? detail.rubric.criteria : [];
    var ratingSelects = {};
    var evidenceInputs = {};
    criteria.forEach(function (criterion) {
      var opts = [0, 1, 2, 3, 4, 5].map(function (n) { return { value: String(n), label: n + " - " + ["Not demonstrated", "Poor", "Partial", "Competent", "Strong", "Exceptional"][n] }; });
      var current = existing && existing.ratings[criterion.key] !== undefined ? String(existing.ratings[criterion.key]) : "3";
      ratingSelects[criterion.key] = selectInput("rating_" + criterion.key, current, opts);
      evidenceInputs[criterion.key] = textArea("evidence_" + criterion.key, existing ? (existing.evidence[criterion.key] || "") : "", 2);
      box.appendChild(h("div", { className: "sub" }, h("label", { text: criterion.label + " (weight " + criterion.weight + ")" }), ratingSelects[criterion.key], evidenceInputs[criterion.key]));
    });
    var notes = textArea("notes", existing ? (existing.notes || "") : "", 2);
    box.appendChild(labelInput("Overall notes", notes));
    var button = h("button", { type: "button", text: existing ? "Submit amendment" : "Submit scorecard" });
    button.addEventListener("click", function () {
      void run(async function () {
        var ratings = {};
        var evidence = {};
        criteria.forEach(function (criterion) {
          ratings[criterion.key] = Number(ratingSelects[criterion.key].value);
          evidence[criterion.key] = evidenceInputs[criterion.key].value;
        });
        var body = { ratings: ratings, evidence: evidence, notes: notes.value };
        if (existing) body.amendsId = existing.id;
        var r = await call("/api/admin/careers/runs/" + encodeURIComponent(run.id) + "/scorecards", { method: "POST", body: body }, button);
        if (!r) return;
        setMessage(appNotice, "Scorecard submitted. Total: " + (r.data.summary ? r.data.summary.average : "-") + ".");
        await renderApplications();
      }, button);
    });
    box.appendChild(button);
    return box;
  }

  function renderInterview(interview) {
    var wrap = h("div", { className: "sub" });
    wrap.appendChild(h("p", { className: "muted", text: interview.stage + " · " + interview.interviewerEmail + " · " + (interview.scheduledAt ? fmtDate(interview.scheduledAt) : "time not set") + " · " + interview.status }));
    interview.feedback.forEach(function (f) {
      wrap.appendChild(h("div", { className: "message", text: f.interviewerEmail + " · recommendation: " + f.recommendation + (f.strengths ? "\\nStrengths: " + f.strengths : "") + (f.concerns ? "\\nConcerns: " + f.concerns : "") + (f.followUp ? "\\nFollow-up: " + f.followUp : "") }));
    });
    if (can("interview:write") && interview.status !== "completed") {
      var complete = h("button", { type: "button", className: "small", text: "Mark interview completed" });
      complete.addEventListener("click", function () {
        void run(async function () {
          var r = await call("/api/admin/careers/interviews/" + encodeURIComponent(interview.id) + "/complete", { method: "POST", body: {} }, complete);
          if (!r) return;
          await renderApplications();
        }, complete);
      });
      var rec = selectInput("recommendation", "advance", [{ value: "advance", label: "advance" }, { value: "hold", label: "hold" }, { value: "not_progressing", label: "not progressing" }]);
      var strengths = textArea("strengths", "", 1);
      var concerns = textArea("concerns", "", 1);
      var followUp = textArea("followUp", "", 1);
      var saveFeedback = h("button", { type: "button", className: "small", text: "Record feedback" });
      saveFeedback.addEventListener("click", function () {
        void run(async function () {
          var r = await call("/api/admin/careers/interviews/" + encodeURIComponent(interview.id) + "/feedback", { method: "POST", body: { recommendation: rec.value, strengths: strengths.value, concerns: concerns.value, followUp: followUp.value } }, saveFeedback);
          if (!r) return;
          await renderApplications();
        }, saveFeedback);
      });
      wrap.appendChild(h("div", { className: "row" }, h("div", null, h("label", { text: "Recommendation" }), rec)));
      wrap.appendChild(labelInput("Strengths", strengths));
      wrap.appendChild(labelInput("Concerns", concerns));
      wrap.appendChild(labelInput("Follow-up", followUp));
      wrap.appendChild(h("div", { className: "actions" }, saveFeedback, complete));
    }
    return wrap;
  }

  function renderInterviewForm(applicationId) {
    var box = h("div", { className: "sub" });
    box.appendChild(h("h4", { text: "Schedule interview" }));
    var stage = textInput("stage", "Technical interview");
    var interviewer = textInput("interviewerEmail", "", "email");
    var when = textInput("scheduledAt", "", "datetime-local");
    var button = h("button", { type: "button", className: "small", text: "Schedule interview" });
    button.addEventListener("click", function () {
      void run(async function () {
        var body = { stage: stage.value, interviewerEmail: interviewer.value };
        if (when.value) body.scheduledAt = new Date(when.value).toISOString();
        var r = await call("/api/admin/careers/applications/" + encodeURIComponent(applicationId) + "/interviews", { method: "POST", body: body }, button);
        if (!r) return;
        setMessage(appNotice, "Interview scheduled.");
        await renderApplications();
      }, button);
    });
    box.appendChild(h("div", { className: "row" }, h("div", null, h("label", { text: "Stage" }), stage), h("div", null, h("label", { text: "Interviewer email" }), interviewer), h("div", null, h("label", { text: "Scheduled at" }), when), h("div", null, button)));
    return box;
  }

  function renderDecisionForm(applicationId) {
    var box = h("div", { className: "sub" });
    box.appendChild(h("h4", { text: "Record hiring decision" }));
    var recommendation = selectInput("recommendation", "hire", [{ value: "hire", label: "Hire" }, { value: "reject", label: "Reject" }, { value: "hold", label: "Hold" }]);
    var rationale = textArea("rationale", "", 3);
    var button = h("button", { type: "button", text: "Record decision" });
    button.addEventListener("click", function () {
      void run(async function () {
        var r = await call("/api/admin/careers/applications/" + encodeURIComponent(applicationId) + "/decisions", { method: "POST", body: { recommendation: recommendation.value, rationale: rationale.value } }, button);
        if (!r) return;
        setMessage(appNotice, "Decision recorded.");
        await renderApplications();
      }, button);
    });
    box.appendChild(h("div", { className: "row" }, h("div", null, h("label", { text: "Recommendation" }), recommendation)));
    box.appendChild(labelInput("Rationale (required, at least 20 characters)", rationale));
    box.appendChild(button);
    return box;
  }

  function renderOffer(offer) {
    var wrap = h("div", { className: "sub" });
    wrap.appendChild(h("p", { className: "muted", text: "Version " + offer.version + " · " + offer.status + " · " + (offer.compensationAmount === null ? "compensation not set" : (offer.compensationCurrency || "") + " " + offer.compensationAmount) + (offer.engagementType ? " · " + offer.engagementType : "") + (offer.issuedAt ? " · issued " + fmtDate(offer.issuedAt) : "") }));
    if (can("application:decision")) {
      if (offer.status === "draft") {
        var issue = h("button", { type: "button", className: "small", text: "Issue offer" });
        issue.addEventListener("click", function () {
          void run(async function () {
            var r = await call("/api/admin/careers/offers/" + encodeURIComponent(offer.id) + "/issue", { method: "POST", body: {} }, issue);
            if (!r) return;
            setMessage(appNotice, "Offer issued.");
            await renderApplications();
          }, issue);
        });
        wrap.appendChild(issue);
      }
      if (offer.status === "issued") {
        var accept = h("button", { type: "button", className: "approve small", text: "Record accepted" });
        var decline = h("button", { type: "button", className: "danger small", text: "Record declined" });
        accept.addEventListener("click", function () {
          void run(async function () {
            var r = await call("/api/admin/careers/offers/" + encodeURIComponent(offer.id) + "/respond", { method: "POST", body: { response: "accepted" } }, accept);
            if (!r) return;
            setMessage(appNotice, "Offer acceptance recorded.");
            await renderApplications();
          }, accept);
        });
        decline.addEventListener("click", function () {
          void run(async function () {
            var r = await call("/api/admin/careers/offers/" + encodeURIComponent(offer.id) + "/respond", { method: "POST", body: { response: "declined" } }, decline);
            if (!r) return;
            setMessage(appNotice, "Offer decline recorded.");
            await renderApplications();
          }, decline);
        });
        wrap.appendChild(h("div", { className: "actions" }, accept, decline));
      }
    }
    return wrap;
  }

  function renderOfferForm(applicationId) {
    var box = h("div", { className: "sub" });
    box.appendChild(h("h4", { text: "Create offer version" }));
    var amount = textInput("compensationAmount", "", "number");
    var currency = textInput("compensationCurrency", "INR");
    var engagement = textInput("engagementType", "");
    var button = h("button", { type: "button", className: "small", text: "Create offer draft" });
    button.addEventListener("click", function () {
      void run(async function () {
        var body = { compensationAmount: numberOrNull(amount.value), compensationCurrency: currency.value, engagementType: engagement.value };
        var r = await call("/api/admin/careers/applications/" + encodeURIComponent(applicationId) + "/offers", { method: "POST", body: body }, button);
        if (!r) return;
        setMessage(appNotice, "Offer draft created.");
        await renderApplications();
      }, button);
    });
    box.appendChild(h("div", { className: "row" }, h("div", null, h("label", { text: "Compensation amount" }), amount), h("div", null, h("label", { text: "Currency" }), currency), h("div", null, h("label", { text: "Engagement type" }), engagement), h("div", null, button)));
    return box;
  }

  async function renderSettings() {
    var rubricsResult = await call("/api/admin/careers/rubrics");
    if (rubricsResult) {
      var rubrics = rubricsResult.data.rubrics || [];
      var section = h("section", { className: "card" });
      section.appendChild(h("h3", { text: "Rubric versions" }));
      rubrics.forEach(function (rubric) {
        var wrap = h("div", { className: "sub" });
        wrap.appendChild(h("div", { className: "card-head" }, h("div", null, h("h4", { text: "Version " + rubric.version + " · " + rubric.roleFamily }), h("p", { className: "muted", text: rubric.criteria.map(function (c) { return c.label + " (" + c.weight + ")"; }).join(", ") })), badge(rubric.status)));
        if (can("rubric:manage") && rubric.status !== "published") {
          var publish = h("button", { type: "button", className: "small", text: "Publish this rubric" });
          publish.addEventListener("click", function () {
            if (!window.confirm("Publish rubric version " + rubric.version + "? Existing runs keep their original rubric version.")) return;
            void run(async function () {
              var r = await call("/api/admin/careers/rubrics/" + encodeURIComponent(rubric.id) + "/publish", { method: "POST", body: {} }, publish);
              if (!r) return;
              setMessage(appNotice, "Rubric published.");
              await renderSettings();
            }, publish);
          });
          wrap.appendChild(publish);
        }
        section.appendChild(wrap);
      });
      if (can("rubric:manage")) {
        var versionInput = textInput("version", String((rubrics[0] ? rubrics[0].version : 0) + 1), "number");
        var criteriaInput = textArea("criteria", rubrics[0] ? rubrics[0].criteria.map(function (c) { return c.key + " | " + c.label + " | " + c.weight; }).join("\\n") : "", 9);
        var createRubric = h("button", { type: "button", className: "small", text: "Create rubric draft" });
        createRubric.addEventListener("click", function () {
          void run(async function () {
            var criteria = linesToList(criteriaInput.value).map(function (line) {
              var parts = line.split("|").map(function (p) { return p.trim(); });
              return { key: parts[0], label: parts[1], weight: Number(parts[2]) };
            });
            var r = await call("/api/admin/careers/rubrics", { method: "POST", body: { version: Number(versionInput.value), criteria: criteria } }, createRubric);
            if (!r) return;
            setMessage(appNotice, "Rubric draft created.");
            await renderSettings();
          }, createRubric);
        });
        section.appendChild(h("div", { className: "sub" }, h("h4", { text: "New rubric version" }), labelInput("Version", versionInput), labelInput("Criteria (key | label | weight, one per line)", criteriaInput), createRubric));
      }
      viewRoot.appendChild(section);
    }

    var templatesResult = await call("/api/admin/careers/templates");
    if (templatesResult) {
      var templates = templatesResult.data.templates || [];
      var section2 = h("section", { className: "card" });
      section2.appendChild(h("h3", { text: "Assessment templates" }));
      templates.forEach(function (template) {
        var wrap = h("div", { className: "sub" });
        wrap.appendChild(h("div", { className: "card-head" }, h("div", null, h("h4", { text: template.title + " · v" + template.version }), h("p", { className: "muted", text: template.route + " · " + template.key })), badge(template.status)));
        wrap.appendChild(h("p", { className: "message", text: template.scope }));
        if (can("template:manage") && template.status !== "published") {
          var publish = h("button", { type: "button", className: "small", text: "Publish template" });
          publish.addEventListener("click", function () {
            void run(async function () {
              var r = await call("/api/admin/careers/templates/" + encodeURIComponent(template.id) + "/publish", { method: "POST", body: {} }, publish);
              if (!r) return;
              setMessage(appNotice, "Template published.");
              await renderSettings();
            }, publish);
          });
          wrap.appendChild(publish);
        }
        section2.appendChild(wrap);
      });
      if (can("template:manage")) {
        var t = {
          route: selectInput("route", "controlled_build", [{ value: "existing_product", label: "existing_product" }, { value: "controlled_build", label: "controlled_build" }]),
          key: textInput("key", ""),
          title: textInput("title", ""),
          version: textInput("version", "1", "number"),
          scope: textArea("scope", "", 2),
          workflows: textArea("workflows", "", 2),
          acceptanceCriteria: textArea("acceptanceCriteria", "", 2),
          technicalExpectations: textArea("technicalExpectations", "", 2),
          securityExpectations: textArea("securityExpectations", "", 2),
          requiredArtifacts: textArea("requiredArtifacts", "", 2),
          rules: textArea("rules", "", 2)
        };
        var createTemplate = h("button", { type: "button", className: "small", text: "Create template draft" });
        createTemplate.addEventListener("click", function () {
          void run(async function () {
            var body = {
              route: t.route.value, key: t.key.value, title: t.title.value, version: Number(t.version.value),
              scope: t.scope.value, rules: t.rules.value,
              workflows: linesToList(t.workflows.value), acceptanceCriteria: linesToList(t.acceptanceCriteria.value),
              technicalExpectations: linesToList(t.technicalExpectations.value), securityExpectations: linesToList(t.securityExpectations.value),
              requiredArtifacts: linesToList(t.requiredArtifacts.value)
            };
            var r = await call("/api/admin/careers/templates", { method: "POST", body: body }, createTemplate);
            if (!r) return;
            setMessage(appNotice, "Template draft created.");
            await renderSettings();
          }, createTemplate);
        });
        section2.appendChild(h("div", { className: "sub" },
          h("h4", { text: "New assessment template version" }),
          h("div", { className: "row" }, h("div", null, h("label", { text: "Route" }), t.route), h("div", null, h("label", { text: "Key" }), t.key), h("div", null, h("label", { text: "Title" }), t.title), h("div", null, h("label", { text: "Version" }), t.version)),
          labelInput("Scope", t.scope), labelInput("Workflows (one per line)", t.workflows), labelInput("Acceptance criteria (one per line)", t.acceptanceCriteria),
          labelInput("Technical expectations (one per line)", t.technicalExpectations), labelInput("Security expectations (one per line)", t.securityExpectations),
          labelInput("Required artifacts (one per line)", t.requiredArtifacts), labelInput("Rules and IP terms", t.rules), createTemplate
        ));
      }
      viewRoot.appendChild(section2);
    }
  }

  async function renderStaff() {
    var result = await call("/api/admin/careers/staff");
    if (!result) return;
    var staff = result.data.staff || [];
    var section = h("section", { className: "card" });
    section.appendChild(h("h3", { text: "Staff access" }));
    section.appendChild(h("p", { className: "muted", text: "Owner: " + me.actor.email + " (fixed, TOTP sign-in). Editors can review applications and assessments; viewers are read-only. Each reviewer gets a one-time link valid for 72 hours." }));
    section.appendChild(h("table", null,
      h("thead", null, h("tr", null, h("th", { text: "Email" }), h("th", { text: "Role" }), h("th", { text: "Status" }), h("th", { text: "Actions" }))),
      h("tbody", null, staff.map(function (member) {
        var actions = h("div", { className: "actions" });
        if (member.status === "active") {
          var invite = h("button", { type: "button", className: "secondary small", text: "Create invite link" });
          invite.addEventListener("click", function () {
            void run(async function () {
              var r = await call("/api/admin/careers/staff/" + encodeURIComponent(member.id) + "/invite", { method: "POST", body: {} }, invite);
              if (!r) return;
              setMessage(appNotice, "One-time link for " + member.email + " (expires " + fmtDate(r.data.expiresAt) + "): " + r.data.link + " - Give it over a trusted channel. No email was sent.");
            }, invite);
          });
          actions.appendChild(invite);
          var revoke = h("button", { type: "button", className: "danger small", text: "Revoke" });
          revoke.addEventListener("click", function () {
            if (!window.confirm("Revoke access for " + member.email + " and end their sessions?")) return;
            void run(async function () {
              var r = await call("/api/admin/careers/staff/" + encodeURIComponent(member.id) + "/revoke", { method: "POST", body: {} }, revoke);
              if (!r) return;
              setMessage(appNotice, "Access revoked.");
              await renderStaff();
            }, revoke);
          });
          actions.appendChild(revoke);
        }
        return h("tr", null, h("td", { text: member.email }), h("td", { text: member.role }), h("td", null, badge(member.status)), h("td", null, actions));
      }))
    ));
    var email = textInput("email", "", "email");
    var role = selectInput("role", "viewer", [{ value: "viewer", label: "viewer (read-only)" }, { value: "editor", label: "editor (review)" }]);
    var add = h("button", { type: "button", text: "Add staff" });
    add.addEventListener("click", function () {
      void run(async function () {
        var r = await call("/api/admin/careers/staff", { method: "POST", body: { email: email.value, role: role.value } }, add);
        if (!r) return;
        setMessage(appNotice, "Staff added.");
        await renderStaff();
      }, add);
    });
    section.appendChild(h("div", { className: "sub" }, h("h4", { text: "Add reviewer" }), h("div", { className: "row" }, h("div", null, h("label", { text: "Email" }), email), h("div", null, h("label", { text: "Role" }), role), h("div", null, add))));
    viewRoot.appendChild(section);
  }

  async function renderPrivacy() {
    var result = await call("/api/admin/careers/privacy");
    if (!result) return;
    var requests = result.data.requests || [];
    var section = h("section", { className: "card" });
    section.appendChild(h("h3", { text: "Privacy requests" }));
    section.appendChild(h("p", { className: "muted", text: "Record access, correction, withdrawal and deletion requests. Erasing an application is done from its detail view." }));
    requests.forEach(function (req) {
      var wrap = h("div", { className: "sub" });
      wrap.appendChild(h("p", { className: "muted", text: req.requestType + " · " + req.requesterEmail + " · " + req.status + " · received " + fmtDate(req.createdAt) + (req.note ? " · " + req.note : "") }));
      var status = selectInput("status", req.status, ["received", "in_progress", "completed", "refused"].map(function (v) { return { value: v, label: v }; }));
      var note = textInput("resolutionNote", req.resolutionNote || "");
      var update = h("button", { type: "button", className: "small", text: "Update request" });
      update.addEventListener("click", function () {
        void run(async function () {
          var r = await call("/api/admin/careers/privacy/" + encodeURIComponent(req.id), { method: "POST", body: { status: status.value, resolutionNote: note.value } }, update);
          if (!r) return;
          await renderPrivacy();
        }, update);
      });
      wrap.appendChild(h("div", { className: "row" }, h("div", null, h("label", { text: "Status" }), status), h("div", null, h("label", { text: "Resolution note" }), note), h("div", null, update)));
      section.appendChild(wrap);
    });
    var reqEmail = textInput("requesterEmail", "", "email");
    var reqType = selectInput("requestType", "access", ["access", "correction", "withdrawal", "deletion"].map(function (v) { return { value: v, label: v }; }));
    var reqNote = textInput("note", "");
    var create = h("button", { type: "button", className: "small", text: "Record request" });
    create.addEventListener("click", function () {
      void run(async function () {
        var r = await call("/api/admin/careers/privacy", { method: "POST", body: { requesterEmail: reqEmail.value, requestType: reqType.value, note: reqNote.value } }, create);
        if (!r) return;
        setMessage(appNotice, "Privacy request recorded.");
        await renderPrivacy();
      }, create);
    });
    section.appendChild(h("div", { className: "sub" }, h("h4", { text: "New privacy request" }), h("div", { className: "row" }, h("div", null, h("label", { text: "Requester email" }), reqEmail), h("div", null, h("label", { text: "Type" }), reqType), h("div", null, h("label", { text: "Note" }), reqNote), h("div", null, create))));
    viewRoot.appendChild(section);
  }

  async function renderAudit() {
    var result = await call("/api/admin/careers/audit?limit=200");
    if (!result) return;
    var events = result.data.events || [];
    var section = h("section", { className: "card" });
    section.appendChild(h("h3", { text: "Audit log (hash-chained, newest first)" }));
    section.appendChild(h("p", { className: "muted", text: events.length + " events shown." }));
    section.appendChild(h("table", null,
      h("thead", null, h("tr", null, h("th", { text: "When" }), h("th", { text: "Actor" }), h("th", { text: "Action" }), h("th", { text: "Entity" }), h("th", { text: "Payload" }), h("th", { text: "Hash" }))),
      h("tbody", null, events.map(function (ev) {
        return h("tr", null, h("td", { text: fmtDate(ev.createdAt) }), h("td", { text: ev.actorEmail + " (" + ev.actorRole + ")" }), h("td", { text: ev.action }), h("td", { text: ev.entityType + ":" + ev.entityId }), h("td", { text: ev.payload ? JSON.stringify(ev.payload) : "" }), h("td", null, h("code", { text: String(ev.hash).slice(0, 12) })));
      }))
    ));
    viewRoot.appendChild(section);
  }

  var sessionEpoch = 0;

  function clearSessionState(message) {
    sessionEpoch += 1;
    me = null;
    cached = { vacancies: null };
    state.selectedApplicationId = null;
    clearMessages();
    viewRoot.textContent = "";
    sessionEmail.textContent = "";
    sessionRole.textContent = "";
    showGate(message || "");
  }

  function showReviewerConfirm(token) {
    clearSessionState("You have a reviewer invitation link. Click below to accept it and start your session.");
    var btn = h("button", { type: "button", className: "primary", text: "Accept reviewer invitation" });
    var holder = h("div", { className: "invite-confirm" }, btn);
    btn.addEventListener("click", async function () {
      btn.disabled = true;
      var exchanged = await api("/api/admin/careers/reviewer/exchange", { method: "POST", body: { token: token } });
      holder.remove();
      if (!exchanged.ok) {
        clearSessionState(exchanged.status === 429 ? "Too many attempts. Wait a few minutes and try again." : "This invitation link is invalid, used or expired. Ask the owner for a new link.");
        return;
      }
      await loadMeAndStart();
    });
    gateView.appendChild(holder);
  }

  async function loadMeAndStart() {
    var result = await api("/api/admin/careers/me");
    if (!result.ok || !result.data || !result.data.actor) {
      clearSessionState(result.status === 404 ? "Recruitment dashboard is not configured on this deployment." : "");
      return;
    }
    me = result.data;
    sessionEmail.textContent = me.actor.email;
    sessionRole.textContent = me.actor.role;
    gateView.hidden = true;
    appView.hidden = false;
    renderTabs();
    switchTabWhenReady();
  }

  async function boot() {
    var hash = window.location.hash || "";
    var match = hash.match(/^#reviewer=([A-Za-z0-9_-]{16,200})$/);
    if (match) {
      var token = match[1];
      if (window.history && window.history.replaceState) {
        window.history.replaceState(null, "", window.location.pathname);
      }
      showReviewerConfirm(token);
      return;
    }
    await loadMeAndStart();
  }

  async function switchTabWhenReady() {
    var epoch = sessionEpoch;
    // Load vacancies once so the applications filter can use them.
    if (!cached.vacancies && can("read")) {
      var result = await api("/api/admin/careers/vacancies");
      if (epoch !== sessionEpoch) return;
      if (result.status === 401) {
        clearSessionState("Your session ended. Sign in again.");
        return;
      }
      if (result.ok && result.data) cached.vacancies = result.data.vacancies || [];
    }
    if (epoch !== sessionEpoch) return;
    await switchTab(state.tab);
  }

  byId("refresh-button").addEventListener("click", function () { cached.vacancies = null; void switchTab(state.tab); });
  byId("logout-button").addEventListener("click", async function () {
    var res;
    try {
      res = await api("/api/admin/logout", { method: "POST", body: {} });
    } catch (_err) {
      viewRoot.prepend(h("p", { className: "error", text: "Could not end session on the server. Please retry." }));
      return;
    }
    if (!res.ok && res.status !== 401) {
      viewRoot.prepend(h("p", { className: "error", text: "Could not end session on the server. Please retry." }));
      return;
    }
    clearSessionState("Signed out.");
  });

  void boot();
})();
`;
