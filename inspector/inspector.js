import { renderGraph } from "./graph.js";
import { renderOverview } from "./overview.js";

// Database text is untrusted; render it as text, never as markup.
function element(tag, value, className) {
  const node = document.createElement(tag);
  if (value != null) node.textContent = value;
  if (className) node.className = className;
  return node;
}

function link(kind, id, label) {
  const anchor = element("a", label);
  anchor.href = `#${new URLSearchParams({ [kind]: id })}`;
  return anchor;
}

function meta(...parts) {
  return element("p", parts.filter(Boolean).join(" · "), "label");
}

function section(title, { items, more }, render, empty) {
  const result = element("section");
  result.append(element("h3", title));
  if (!items.length) result.append(element("p", empty));
  else result.append(...items.map(render));
  if (more) result.append(meta(`Showing the first ${items.length}.`));
  return result;
}

const databaseId = new URLSearchParams(location.search).get("db");

async function api(kind, params, signal) {
  const query = new URLSearchParams(params);
  if (databaseId !== null) query.set("db", databaseId);
  const response = await fetch(`/api/${kind}?${query}`, {
    headers: { "x-weft-inspector": "1" },
    signal,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

const sessions = document.querySelector("#sessions");
const status = document.querySelector("#sessions-status");
const moreSessions = document.querySelector("#more-sessions");
const detail = document.querySelector("#detail");
let offset = 0;
let activeSession;
function markSession(id) {
  activeSession = id;
  for (const anchor of sessions.querySelectorAll("a")) {
    if (anchor.dataset.id === id) anchor.setAttribute("aria-current", "page");
    else anchor.removeAttribute("aria-current");
  }
}

async function loadSessions() {
  moreSessions.disabled = true;
  status.textContent = "Loading sessions…";
  try {
    const { items, more } = await api("sessions", { offset });
    for (const session of items) {
      const item = element("li");
      const anchor = link("session", session.id, session.preview || session.id);
      anchor.dataset.id = session.id;
      item.append(anchor, meta(session.startedAt, session.cwd));
      sessions.append(item);
    }
    markSession(activeSession);
    offset += items.length;
    moreSessions.hidden = !more;
    moreSessions.textContent = "Load older sessions";
    status.textContent = offset
      ? ""
      : "No sessions yet. Import a reviewed session to explore its graph.";
  } catch (error) {
    status.textContent = error.message;
    moreSessions.hidden = false;
    moreSessions.textContent = "Retry";
  } finally {
    moreSessions.disabled = false;
  }
}

function renderSession(session) {
  const takeawayList = section(
    "Takeaways",
    session.takeaways,
    (takeaway) => {
      const item = element("article");
      item.append(link("graph", takeaway.id, takeaway.preview || takeaway.id));
      return item;
    },
    "This session has no imported takeaways.",
  );
  return [
    element("p", "Source record", "eyebrow"),
    element("h2", "Session"),
    meta(session.id, session.startedAt, session.cwd),
    element("p", session.passage || "No session passage.", "prose"),
    ...(session.passageClipped ? [meta("Passage shortened for display.")] : []),
    takeawayList,
  ];
}

const percent = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 2,
});

function probabilities(values, displayName) {
  const panel = element("details", null, "link-scores");
  panel.append(element("summary", "Link probabilities"));
  if (!values || !Object.keys(values).length)
    panel.append(element("p", "No distribution recorded for this link."));
  else
    for (const [label, score] of Object.entries(values)) {
      if (!displayName) {
        panel.append(element("p", `${label} · ${percent.format(score)}`));
        continue;
      }
      const row = element("p", null, "wo-score");
      row.append(
        element("span", displayName(label)),
        element("strong", percent.format(score)),
      );
      panel.append(row);
    }
  return panel;
}

function takeawayProperties(t) {
  const box = element("section", null, "takeaway-props");
  box.append(
    element("h3", "Takeaway properties"),
    element("p", `Luna scope label: ${t.scope ?? "Not recorded"}`),
    element("h4", "Luna classification · P(yes)"),
  );
  for (const [label, field] of [
    ["Event", "eventScore"],
    ["Fact", "factScore"],
    ["How-to", "howToScore"],
    ["Preference", "preferenceScore"],
  ]) {
    const row = element("div", null, "score-row");
    row.append(
      element("span", label),
      element(
        "strong",
        Number.isFinite(t[field]) ? percent.format(t[field]) : "Not recorded",
      ),
    );
    if (Number.isFinite(t[field])) {
      const bar = element("meter");
      bar.min = 0;
      bar.max = 1;
      bar.value = t[field];
      bar.setAttribute("aria-label", label);
      row.append(bar);
    }
    box.append(row);
  }
  box.append(
    element(
      "p",
      "Each score is independent. It measures whether a category applies, not whether the claim is true.",
      "score-note",
    ),
  );
  for (const [label, items] of [
    ["Entities", t.entities],
    ["Open questions", t.openQuestions],
  ]) {
    box.append(element("h4", label));
    if (!items?.length)
      box.append(element("p", items ? "None listed" : "Not recorded"));
    else {
      const list = element("ul");
      for (const item of items) list.append(element("li", item));
      box.append(list);
    }
  }
  return box;
}

function renderTakeaway(takeaway, graph) {
  const evidence = new Map();
  const citations = section(
    "Cited messages",
    takeaway.citations,
    (citation) => {
      const item = element("article");
      item.tabIndex = -1;
      evidence.set(citation.nodeId, item);
      item.append(
        meta(
          citation.role,
          citation.timestamp,
          `Entry ${citation.id}`,
          `Session ${citation.sessionId}`,
        ),
        element("p", citation.text || "No message text.", "prose"),
      );
      if (citation.clipped) item.append(meta("Message shortened for display."));
      return item;
    },
    "This takeaway has no citations.",
  );
  function related(title, neighbors) {
    return section(
      title,
      neighbors,
      (neighbor) => {
        const item = element("article");
        item.append(
          meta(neighbor.relation),
          link("takeaway", neighbor.id, neighbor.preview || neighbor.id),
          probabilities(neighbor.probabilities),
        );
        return item;
      },
      "No relationships in this direction.",
    );
  }
  const source = element("p");
  if (takeaway.sessionId)
    source.append(
      link("session", takeaway.sessionId, "Back to source session"),
    );
  else source.textContent = "No source session linked.";
  const views = element("nav", null, "view-nav");
  views.setAttribute("aria-label", "Takeaway views");
  for (const [kind, title] of [
    ["graph", "Takeaway graph"],
    ["takeaway", "Details"],
  ]) {
    const anchor = link(kind, takeaway.id, title);
    anchor.className = "control";
    if ((kind === "graph") === Boolean(graph))
      anchor.setAttribute("aria-current", "page");
    views.append(anchor);
  }
  return [
    element("p", "Memory explorer", "eyebrow"),
    element("h2", graph ? "Memory graph" : "Takeaway details"),
    views,
    ...(graph
      ? [
          renderGraph(graph, takeaway.id, (id) => {
            const item = evidence.get(id);
            if (item) item.focus();
            else {
              const preview = graph.nodes.find(
                (node) => node.kind === "entry" && node.id === id,
              );
              const notice = element("article", preview?.label || id);
              notice.prepend(
                meta("Evidence preview · Outside the displayed citations"),
              );
              notice.tabIndex = -1;
              citations.append(notice);
              evidence.set(id, notice);
              notice.focus();
            }
          }),
          element("h3", "Selected takeaway"),
        ]
      : []),
    source,
    meta(takeaway.id),
    element("p", takeaway.text || "No takeaway text.", "prose"),
    takeawayProperties(takeaway),
    citations,
    related("Outgoing relationships", takeaway.outgoing),
    related("Incoming relationships", takeaway.incoming),
  ];
}

let selection;
async function showSelection() {
  selection?.abort();
  selection = new AbortController();
  const { signal } = selection;
  const [kind, id] =
    new URLSearchParams(location.hash.slice(1)).entries().next().value ?? [];
  markSession(kind === "session" ? id : undefined);
  const overview = kind === "graph" && !id;
  const launch = document.querySelector("#open-graph");
  if (overview) launch.setAttribute("aria-current", "page");
  else launch.removeAttribute("aria-current");
  if (!overview && (!id || !["session", "takeaway", "graph"].includes(kind))) {
    const welcome = element("div", null, "welcome");
    welcome.append(
      element("p", "Workspace / Project memory", "eyebrow"),
      element("h2", "Memory explorer"),
      element(
        "p",
        "Explore the whole database as a graph, or choose a session to trace one takeaway back to its evidence.",
      ),
    );
    const open = element("a", "Open graph view →", "graph-launch");
    open.href = "#graph";
    welcome.append(open);
    detail.replaceChildren(welcome);
    return;
  }
  detail.replaceChildren(element("p", "Loading…"));
  try {
    if (overview) {
      const data = await api("overview", {}, signal);
      if (signal.aborted) return;
      detail.replaceChildren(
        renderOverview(data, takeawayProperties, probabilities),
      );
      detail.focus();
      return;
    }
    const [data, graph] = await Promise.all([
      api(kind === "graph" ? "takeaway" : kind, { id }, signal),
      kind === "graph" ? api("graph", { id }, signal) : null,
    ]);
    if (signal.aborted) return;
    markSession(kind === "session" ? id : data.sessionId);
    detail.replaceChildren(
      ...(kind === "session"
        ? renderSession(data)
        : renderTakeaway(data, graph)),
    );
    detail.focus();
  } catch (error) {
    if (!signal.aborted)
      detail.replaceChildren(element("p", error.message, "prose"));
  }
}

const databasePicker = document.querySelector("#database");
async function loadDatabases() {
  try {
    const databases = await api("databases");
    const options = databases.map(({ id, label }) => new Option(label, id));
    if (databaseId !== null && !databases.some(({ id }) => id === databaseId)) {
      const unavailable = new Option("Database unavailable", databaseId);
      unavailable.disabled = true;
      options.unshift(unavailable);
    }
    databasePicker.replaceChildren(...options);
    databasePicker.value = databaseId ?? databases[0].id;
    databasePicker.disabled = false;
  } catch {
    databasePicker.replaceChildren(new Option("Could not load databases"));
  }
}

databasePicker.addEventListener("change", () => {
  const url = new URL(location.href);
  url.searchParams.set("db", databasePicker.value);
  // Open a fresh page so the old session list, graph and item IDs don't carry over.
  url.hash = "";
  location.assign(url);
});
loadDatabases();
moreSessions.addEventListener("click", loadSessions);
window.addEventListener("hashchange", showSelection);
loadSessions();
showSelection();
