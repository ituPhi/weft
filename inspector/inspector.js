import { classification } from "./classification.js";
import { markdown } from "./markdown.js";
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

const dates = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeZone: "UTC",
});
function displayDate(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : dates.format(date);
}

function sessionTitle(text, id) {
  // Make descriptive slugs readable, without rewriting UUIDs or stored text.
  const slug = /^[a-z]+(?:-[a-z0-9]+)+$/.test(id) && !/^[0-9a-f-]+$/.test(id);
  const line =
    text?.trim().split("\n", 1)[0] ||
    (slug ? id[0].toUpperCase() + id.slice(1).replaceAll("-", " ") : id);
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

function disclosure(title, ...content) {
  const panel = element("details", null, "disclosure");
  panel.append(element("summary", title), ...content);
  return panel;
}

function back(href, label) {
  const anchor = element("a", `← ${label}`, "back");
  anchor.href = href;
  return anchor;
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
  status.textContent = "Loading sources…";
  try {
    const { items, more } = await api("sessions", { offset });
    for (const session of items) {
      const item = element("li");
      const anchor = link("session", session.id);
      anchor.dataset.id = session.id;
      anchor.append(
        element(
          "span",
          sessionTitle(session.preview, session.id),
          "session-name",
        ),
        element("span", displayDate(session.startedAt), "label"),
      );
      item.append(anchor);
      sessions.append(item);
    }
    markSession(activeSession);
    offset += items.length;
    moreSessions.hidden = !more;
    moreSessions.textContent = "Load older sources";
    status.textContent = offset
      ? ""
      : "No sources yet. Import reviewed material to explore it here.";
  } catch (error) {
    status.textContent = error.message;
    moreSessions.hidden = false;
    moreSessions.textContent = "Retry";
  } finally {
    moreSessions.disabled = false;
  }
}

const relationshipQuestions = {
  ADDS_DETAIL: "What does this clarify?",
  ANSWERS: "What does this answer?",
  CORRECTS: "What does this correct?",
  SUPERSEDES: "What does this replace?",
  CONFLICTS_WITH: "What does this disagree with?",
  REPEATS: "Where else is this mentioned?",
};

function acrossSessions(pairs) {
  const panel = element("section", null, "across");
  panel.append(element("h3", "Related insights"));
  if (!pairs.length) {
    panel.append(
      meta(
        "No related insights from different sources yet. Browse a source below to read its insights.",
      ),
    );
    return panel;
  }
  panel.append(
    meta(
      "Select an insight to read its evidence. Expand a question to see the related insight.",
    ),
  );
  const list = element("ul");
  function insight(id, text, date) {
    const preview =
      text?.length > 240 ? text.slice(0, 240).trimEnd() + "…" : text;
    const block = element("div");
    block.append(
      link("takeaway", id, preview || id),
      meta(displayDate(date) || "Undated source"),
    );
    return block;
  }
  for (const group of Map.groupBy(pairs, (pair) => pair.fromId).values()) {
    const { fromId, fromText, fromDate } = group[0];
    const row = element("li");
    row.append(insight(fromId, fromText, fromDate));
    for (const [relation, targets] of Map.groupBy(
      group,
      (pair) => pair.relation,
    )) {
      const fold = element("details");
      fold.append(
        element(
          "summary",
          relationshipQuestions[relation] ?? "Which insights are related?",
        ),
      );
      for (const { toId, toText, toDate } of targets)
        fold.append(insight(toId, toText, toDate));
      row.append(fold);
    }
    list.append(row);
  }
  panel.append(list);
  return panel;
}

async function loadDashboard(signal) {
  const panel = document.querySelector("#dashboard-data");
  try {
    const totals = await api("dashboard", {}, signal);
    if (signal.aborted) return;
    const counts = element("dl", null, "dash-counts");
    const number = new Intl.NumberFormat();
    for (const [label, count] of [
      ["Sources", totals.sessions],
      ["Insights", totals.insights],
      ["Parts", totals.entries],
    ]) {
      const metric = element("div");
      metric.append(element("dt", label), element("dd", number.format(count)));
      counts.append(metric);
    }
    const coverage = element("div", null, "coverage");
    coverage.append(element("h3", "Evidence coverage"));
    if (totals.insights) {
      const bar = element("progress");
      bar.max = totals.insights;
      bar.value = totals.citedInsights;
      bar.setAttribute("aria-label", "Insights with cited evidence");
      coverage.append(
        bar,
        element(
          "p",
          `${number.format(totals.citedInsights)} of ${number.format(totals.insights)} insights cite at least one part.`,
        ),
      );
    } else {
      coverage.append(element("p", "No insights to check yet."));
    }
    const band = element("div", null, "dash-band");
    band.append(counts, coverage);
    panel.replaceChildren(band, acrossSessions(totals.connections));
  } catch {
    if (signal.aborted) return;
    const retry = element("button", "Retry dashboard");
    retry.onclick = () => {
      retry.disabled = true;
      loadDashboard(signal);
    };
    panel.replaceChildren(meta("The dashboard is unavailable."), retry);
  }
}

function renderSession(session) {
  const takeawayList = section(
    "Insights",
    session.takeaways,
    (takeaway) => {
      const item = element("article", null, "insight-row");
      item.append(
        link("takeaway", takeaway.id, takeaway.preview || takeaway.id),
      );
      return item;
    },
    "No insights were imported for this source.",
  );
  return [
    back("#", "Sources"),
    element("p", "Source", "eyebrow"),
    element("h2", sessionTitle(session.passage, session.id)),
    meta(displayDate(session.startedAt)),
    takeawayList,
    disclosure(
      "Source record",
      meta(session.id, session.startedAt, session.cwd),
      markdown(session.passage || "No source summary."),
      ...(session.passageClipped
        ? [meta("Summary shortened for display.")]
        : []),
    ),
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
    element("h3", "Classification"),
    element("p", `Scope label: ${t.scope ?? "Not recorded"}`),
  );
  const categories = classification(t);
  if (categories.kind === "labels") {
    box.append(
      element("h4", "Category labels"),
      element("p", categories.labels.join(", ") || "No categories selected."),
      element("p", "Labels are not probability scores.", "score-note"),
    );
  } else if (categories.kind === "scores") {
    box.append(element("h4", "Luna classification · P(yes)"));
    for (const [label, score] of categories.scores) {
      const row = element("div", null, "score-row");
      row.append(
        element("span", label),
        element(
          "strong",
          Number.isFinite(score) ? percent.format(score) : "Not recorded",
        ),
      );
      if (Number.isFinite(score)) {
        const bar = element("meter");
        bar.min = 0;
        bar.max = 1;
        bar.value = score;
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
  } else {
    box.append(element("p", "No category classification recorded."));
  }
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
    "Source evidence",
    takeaway.citations,
    (citation) => {
      const item = element("article");
      item.tabIndex = -1;
      evidence.set(citation.nodeId, item);
      item.append(
        meta(citation.role || "Part", displayDate(citation.timestamp)),
        markdown(citation.text || "No message text."),
        disclosure(
          "Citation details",
          meta(
            `Part ${citation.id}`,
            `Source ${citation.sessionId}`,
            citation.timestamp,
          ),
          disclosure(
            "Original text",
            element("pre", citation.text || "", "source-original"),
          ),
        ),
      );
      if (citation.clipped) item.append(meta("Message shortened for display."));
      return item;
    },
    "This insight has no cited parts.",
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
  const source = takeaway.sessionId
    ? back(`#${new URLSearchParams({ session: takeaway.sessionId })}`, "Source")
    : back("#", "Sources");
  const views = element("nav", null, "view-nav");
  views.setAttribute("aria-label", "Insight views");
  for (const [kind, title] of [
    ["takeaway", "Evidence"],
    ["graph", "Connections"],
  ]) {
    const anchor = link(kind, takeaway.id, title);
    anchor.className = "control";
    if ((kind === "graph") === Boolean(graph))
      anchor.setAttribute("aria-current", "page");
    views.append(anchor);
  }
  return [
    source,
    element("p", "Insight", "eyebrow"),
    element("h2", takeaway.text || "No insight text.", "claim"),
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
        ]
      : []),
    citations,
    disclosure(
      "Related insights",
      related("Outgoing", takeaway.outgoing),
      related("Incoming", takeaway.incoming),
    ),
    disclosure(
      "Insight properties",
      meta(takeaway.id),
      takeawayProperties(takeaway),
    ),
  ];
}

let selection;
async function showSelection() {
  const selectionChanged = Boolean(selection);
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
  const index =
    !overview && (!id || !["session", "takeaway", "graph"].includes(kind));
  document.body.classList.toggle("index-view", index);
  if (index) {
    detail.replaceChildren();
    if (selectionChanged) document.querySelector(".rail").focus();
    await loadDashboard(signal);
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
    detail.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  } catch (error) {
    if (!signal.aborted)
      detail.replaceChildren(
        back("#", "Sources"),
        element("p", error.message, "prose"),
      );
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
