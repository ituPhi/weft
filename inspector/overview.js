import { kindName, readableName } from "./graph.js";

const KINDS = {
  session: ["Sources", "#77e2ce", "M-7 0 0-7 7 0 0 7Z"],
  takeaway: ["Insights", "#ffd382", "M0-7A7 7 0 1 0 0 7A7 7 0 1 0 0-7"],
  entry: ["Parts", "#cbb8ff", "M-5-5H5V5H-5Z"],
  finding: ["Findings", "#ff9fae", "M0-7 7 6H-7Z"],
};
const SVG = "http://www.w3.org/2000/svg";
const key = ({ kind, id }) => JSON.stringify([kind, String(id)]);
const label = (node) => node.label || String(node.id);

const styles = `
body:has(.weft-overview) { overflow:hidden; }
body:has(.weft-overview) :is(.mast,.rail) { display:none; }
section.weft-overview { --rule:var(--line); --text:var(--ink); --pad:clamp(16px,2vw,32px); color-scheme:dark; position:fixed; inset:0; z-index:1; display:grid; grid-template-rows:auto minmax(0,1fr); background:var(--surface); color:var(--text); font:14px/1.5 var(--sans, Arial, sans-serif); }
.weft-overview :is(button,select,summary,a):focus-visible { outline:2px solid #88dac8; outline-offset:2px; }
.weft-overview button,.weft-overview select { color:var(--text); background:#1b252d; border:1px solid var(--rule); border-radius:6px; padding:6px 12px; font:inherit; }
.weft-overview button:hover,.weft-overview select:hover { background:#25313a; }
.weft-overview summary,.weft-overview label { cursor:pointer; }
.weft-overview .wo-head { position:relative; z-index:1; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px 24px; padding:14px var(--pad); border-bottom:1px solid var(--rule); }
.weft-overview .wo-title { display:flex; align-items:baseline; flex-wrap:wrap; gap:4px 16px; }
.weft-overview .wo-crumb { width:100%; color:var(--muted); font-size:12px; }
.weft-overview .wo-crumb b { color:#c5dad6; font-weight:600; }
.weft-overview .wo-crumb a { color:inherit; text-decoration:none; }
.weft-overview .wo-crumb a:hover { text-decoration:underline; }
.weft-overview .wo-crumb span { margin:0 8px; color:#677783; }
.weft-overview .wo-title h2 { margin:0; font-size:24px; font-weight:600; letter-spacing:-.035em; }
.weft-overview .wo-note { color:var(--muted); font-size:13px; }
.weft-overview .wo-title p,.weft-overview .wo-head>p { margin:0; }
.weft-overview .wo-head>p { width:100%; }
.weft-overview .wo-tools,.weft-overview .wo-zoom,.weft-overview .wo-legend { display:flex; align-items:center; gap:8px; }
.weft-overview .wo-tools select { min-width:0; width:clamp(12rem,22vw,20rem); height:36px; }
.weft-overview .wo-filter-menu>summary { display:flex; align-items:center; gap:10px; height:36px; padding:0 12px; border:1px solid var(--rule); border-radius:6px; list-style:none; }
.weft-overview .wo-filter-menu>summary::-webkit-details-marker { display:none; }
.weft-overview .wo-filter-menu>summary::after { content:""; width:6px; height:6px; border:solid currentColor; border-width:0 1.5px 1.5px 0; transform:translateY(-1px) rotate(45deg); }
.weft-overview .wo-filter-menu[open]>summary,.weft-overview .wo-filter-menu>summary:hover { background:#25313a; }
.weft-overview .wo-options { position:absolute; top:calc(100% + 6px); right:var(--pad); width:min(23rem,calc(100% - 2 * var(--pad))); max-height:55dvh; overflow:auto; display:grid; gap:16px; padding:20px; border:1px solid var(--rule); border-radius:10px; background:var(--surface); box-shadow:0 12px 36px #0006; }
.weft-overview .wo-options p { margin:0; }
.weft-overview .wo-options button { justify-self:start; }
.weft-overview .wo-filters { display:flex; flex-wrap:wrap; gap:6px 12px; }
.weft-overview .wo-options details .wo-filters { margin-top:8px; }
.weft-overview .wo-swatch { width:12px; height:12px; flex:none; vertical-align:-1px; margin-inline:3px; }
.weft-overview .wo-body { min-height:0; display:grid; grid-template: minmax(0,1fr) / minmax(0,1fr); }
.weft-overview .wo-body:has(.wo-map[data-selection]) { grid-template-columns:minmax(0,1fr) clamp(19rem,27vw,27rem); }
.weft-overview .wo-body:not(:has(.wo-map[data-selection])) .wo-detail { display:none; }
.weft-overview .wo-stage { min-width:0; min-height:0; display:grid; grid-template-rows:minmax(0,1fr) auto; }
.weft-overview .wo-map { width:100%; height:100%; min-height:0; background:radial-gradient(circle,#233039 .7px,transparent 1px) 0 0/22px 22px #0e161d; touch-action:none; cursor:grab; user-select:none; }
.weft-overview .wo-map:active { cursor:grabbing; }
.weft-overview .wo-foot { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:6px 12px; padding:7px var(--pad); border-top:1px solid var(--rule); }
.weft-overview .wo-legend { flex-wrap:wrap; gap:4px 14px; color:var(--muted); font-size:12px; }
.weft-overview .wo-legend span { display:inline-flex; align-items:center; gap:4px; }
.weft-overview .wo-zoom { gap:0; margin-inline-start:auto; }
.weft-overview .wo-zoom button { min-width:32px; border:0; padding:4px 8px; background:transparent; }
.weft-overview .wo-zoom button:hover,.weft-overview .wo-detail button:hover { background:#25313a; }
.weft-overview .wo-zoom button:last-child { margin-left:4px; border-left:1px solid var(--rule); border-radius:0; }
.weft-overview .wo-detail { min-height:0; padding:20px var(--pad); overflow:auto; border-inline-start:1px solid var(--rule); }
.weft-overview .wo-panel-head { display:flex; align-items:center; justify-content:space-between; margin-bottom:8px; }
.weft-overview .wo-panel-head button { width:32px; height:32px; padding:0; border:0; background:transparent; text-align:center; font-size:20px; color:var(--muted); }
.weft-overview .wo-kicker { color:#b5c9c7; font:600 11px/1.4 var(--sans, Arial, sans-serif); text-transform:uppercase; letter-spacing:.12em; }
.weft-overview .wo-detail>h3 { margin:0 0 20px; font-size:22px; line-height:1.3; font-weight:600; letter-spacing:-.025em; }
.weft-overview .wo-detail button { white-space:normal; overflow-wrap:anywhere; }
.weft-overview .wo-detail a { color:#9edbcf; }
.weft-overview .wo-flow { padding:18px 0; border-block:1px solid var(--rule); }
.weft-overview .wo-stop { position:relative; padding:0 0 18px 24px; }
.weft-overview .wo-stop:last-child { padding-bottom:0; }
.weft-overview .wo-stop:not(:last-child)::before { content:""; position:absolute; top:16px; bottom:0; left:6px; border-left:1px solid #46535d; }
.weft-overview .wo-stop .wo-swatch { position:absolute; left:0; top:3px; margin:0; }
.weft-overview .wo-stop .wo-note { display:block; font-size:12px; }
.weft-overview .wo-endpoint,.weft-overview .wo-row { display:block; width:100%; text-align:left; border:0; background:transparent; }
.weft-overview .wo-endpoint { position:relative; margin:2px 0 0 -4px; padding:2px 18px 2px 4px; font-weight:500; }
.weft-overview .wo-endpoint::after { content:"›"; position:absolute; right:4px; top:2px; color:var(--muted); }
.weft-overview .wo-row { display:grid; gap:4px; border-bottom:1px solid var(--rule); border-radius:0; padding:10px 4px; }
.weft-overview .wo-detail>details { margin:14px 0; font-size:13px; }
.weft-overview .wo-detail summary { padding:4px 0; }
.weft-overview .wo-score { display:flex; justify-content:space-between; align-items:baseline; gap:12px; margin:4px 0 0; padding:5px 0; color:var(--muted); }
.weft-overview .wo-score strong { font-variant-numeric:tabular-nums; color:var(--text); font-weight:600; }
.weft-overview .wo-edge { fill:none; stroke:#829db4; stroke-opacity:.39; stroke-width:1; vector-effect:non-scaling-stroke; pointer-events:none; }
.weft-overview .wo-edge[data-related] { stroke:#f9d490; stroke-opacity:.92; stroke-width:1.6; }
.weft-overview .wo-edge-hit { fill:none; stroke:transparent; stroke-width:14; vector-effect:non-scaling-stroke; pointer-events:stroke; cursor:pointer; }
.weft-overview .wo-edge-caption { pointer-events:none; font:600 12px var(--sans, Arial, sans-serif); fill:#ffe1a6; stroke:#0b141f; stroke-width:5px; stroke-linejoin:round; paint-order:stroke; }
.weft-overview .wo-node { cursor:pointer; }
.weft-overview .wo-node .wo-mark { stroke:#0b141f; stroke-width:1.3; }
.weft-overview .wo-node .wo-ring { fill:transparent; }
.weft-overview .wo-node:hover .wo-ring,.weft-overview .wo-node[data-selected] .wo-ring { stroke:#dee8f0; stroke-width:1.5; vector-effect:non-scaling-stroke; }
.weft-overview .wo-map[data-selection] .wo-node:not([data-related]) { opacity:.54; }
.weft-overview .wo-map[data-selection] .wo-edge:not([data-related]) { stroke-opacity:.30; }
.weft-overview .wo-map .wo-connection:hover .wo-edge,.weft-overview .wo-edge[data-pinned] { stroke:#ffe1a6; stroke-opacity:1; stroke-width:2.3; }
@media(max-width:48rem) {
  .weft-overview .wo-head { padding-block:10px; gap:10px; }
  .weft-overview .wo-tools { flex:1 1 100%; }
  .weft-overview .wo-tools select { flex:1; }
  .weft-overview .wo-title h2 { font-size:21px; }
  .weft-overview .wo-body:has(.wo-map[data-selection]) { grid-template-columns:1fr; grid-template-rows:minmax(0,1fr) minmax(0,.85fr); }
  .weft-overview .wo-detail { border-inline-start:0; border-top:1px solid var(--rule); padding-block:12px; }
  .weft-overview .wo-detail>h3 { margin-bottom:12px; font-size:20px; }
  .weft-overview .wo-foot { padding:4px 10px; }
  .weft-overview .wo-legend { gap:3px 6px; font-size:11px; }
}
`;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG, tag);
  for (const [attr, value] of Object.entries(attrs))
    node.setAttribute(attr, value);
  return node;
}

// Settle connected islands independently, then pack their bounding boxes.
// Isolates get their own regular grid instead of distorting the topology.
function layout(nodes) {
  const unseen = new Set(nodes);
  const islands = [];
  const isolates = [];
  for (const root of nodes) {
    if (!unseen.delete(root)) continue;
    if (!root.edges.some(({ a, b }) => a !== b)) {
      isolates.push(root);
      continue;
    }
    const island = [root];
    const pairs = [];
    for (const node of island) {
      for (const edge of node.edges) {
        const other = edge.a === node ? edge.b : edge.a;
        if (unseen.delete(other)) island.push(other);
        if (edge.a === node && other !== node) pairs.push(edge);
      }
    }
    settle(island, pairs);
    islands.push(island);
  }
  if (isolates.length) {
    const columns = Math.ceil(Math.sqrt(isolates.length * 1.6));
    isolates.forEach((node, i) => {
      node.x = (i % columns) * 28;
      node.y = Math.floor(i / columns) * 28;
    });
    islands.push(isolates);
  }
  const boxes = islands.map((island) => ({ island, ...bounds(island, 22) }));
  const target = Math.sqrt(
    boxes.reduce((area, box) => area + box.w * box.h, 0) * 1.6,
  );
  let x = 0;
  let y = 0;
  let row = 0;
  for (const box of boxes) {
    if (x && x + box.w > target) {
      x = 0;
      y += row;
      row = 0;
    }
    for (const node of box.island) {
      node.x += x - box.x;
      node.y += y - box.y;
    }
    x += box.w;
    row = Math.max(row, box.h);
  }
}

function settle(nodes, edges) {
  nodes.forEach((node, i) => {
    const radius = Math.sqrt(i + 1) * 18;
    node.x = radius * Math.cos(i * 2.39996);
    node.y = radius * Math.sin(i * 2.39996);
  });
  for (let step = 0; step < 110; step++) {
    for (const node of nodes) {
      node.dx = -node.x * 0.005;
      node.dy = -node.y * 0.005;
    }
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      // Sample repulsion on large islands; visit every stored link each pass.
      const stride = Math.ceil(nodes.length / 600);
      for (let j = i + 1 + (step % stride); j < nodes.length; j += stride) {
        const b = nodes[j];
        const x = b.x - a.x;
        const y = b.y - a.y;
        const d2 = Math.max(x * x + y * y, 1);
        const force = (8000 * stride) / (d2 * Math.sqrt(d2));
        a.dx -= force * x;
        a.dy -= force * y;
        b.dx += force * x;
        b.dy += force * y;
      }
    }
    for (const { a, b } of edges) {
      const x = b.x - a.x;
      const y = b.y - a.y;
      const force = (1 - 58 / Math.max(1, Math.hypot(x, y))) * 0.09;
      a.dx += force * x;
      a.dy += force * y;
      b.dx -= force * x;
      b.dy -= force * y;
    }
    const speed = 0.95 - step / 125;
    for (const node of nodes) {
      const scale =
        speed * Math.min(1, 20 / (Math.hypot(node.dx, node.dy) || 1));
      node.x += node.dx * scale;
      node.y += node.dy * scale;
    }
  }
}

function bounds(nodes, pad) {
  if (!nodes.length) return { x: 0, y: 0, w: 400, h: 260 };
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const { x, y } of nodes) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return {
    x: left - pad,
    y: top - pad,
    w: right - left + pad * 2,
    h: bottom - top + pad * 2,
  };
}

// Use the actual font width rather than a character count; preserve IDs that
// have no word boundary by shortening only when a single token will not fit.
function nodeCaption(node, measure, expanded = false) {
  const lines = [];
  const width = expanded ? 224 : 160;
  const limit = expanded ? 2 : 1;
  let rest = label(node).trim().replace(/\s+/g, " ");
  while (lines.length < limit) {
    if (measure.measureText(rest).width <= width) {
      lines.push(rest);
      break;
    }
    const suffix = lines.length === limit - 1 ? "…" : "";
    let prefix = "";
    for (const word of rest.split(" ")) {
      const next = prefix ? `${prefix} ${word}` : word;
      if (measure.measureText(next + suffix).width > width) break;
      prefix = next;
    }
    if (!prefix) {
      for (const char of rest) {
        if (measure.measureText(prefix + char + suffix).width > width) break;
        prefix += char;
      }
    }
    lines.push(prefix + suffix);
    rest = rest.slice(prefix.length).trimStart();
  }
  const w =
    Math.ceil(
      Math.max(...lines.map((line) => measure.measureText(line).width)),
    ) + 4;
  return { lines, w, h: 18 + (lines.length - 1) * 16 };
}

function drawNodeLabels(group, map, orderedNodes, reservedBox, measure) {
  group.replaceChildren();
  if (!orderedNodes.length) return;
  const ctm = group.getScreenCTM();
  const { left, top, width, height } = map.getBoundingClientRect();
  if (!ctm || !width || !height) return;
  const { a: scale, e, f } = ctm;
  if (!scale || !measure) return;
  const { fontSize, fontFamily } = getComputedStyle(group);
  measure.font = `${fontSize} ${fontFamily}`;

  // Cancel the graph transform once, so placement, text and halo use CSS pixels.
  const layer = svg("g", {
    transform: `translate(${(left - e) / scale} ${(top - f) / scale}) scale(${1 / scale})`,
    fill: "#dae6ee",
    stroke: "#0b141f",
    "stroke-width": 2,
    "stroke-linejoin": "round",
    "paint-order": "stroke",
    "pointer-events": "none",
    "aria-hidden": "true",
  });

  const cell = 32;
  const columns = Math.ceil(width / cell);
  const grid = new Map();
  function occupied(box, insert = false) {
    for (
      let y = Math.floor(Math.max(0, box.top) / cell);
      y < Math.min(height, box.bottom) / cell;
      y++
    ) {
      for (
        let x = Math.floor(Math.max(0, box.left) / cell);
        x < Math.min(width, box.right) / cell;
        x++
      ) {
        const key = y * columns + x;
        const bucket = grid.get(key);
        if (insert) {
          if (bucket) bucket.push(box);
          else grid.set(key, [box]);
        } else if (
          bucket?.some(
            (other) =>
              box.left < other.right &&
              box.right > other.left &&
              box.top < other.bottom &&
              box.bottom > other.top,
          )
        )
          return true;
      }
    }
    return false;
  }
  if (reservedBox) occupied(reservedBox, true);

  // Register every visible marker before placing labels, regardless of priority.
  // Use the outer radius of the hover/selection ring, plus a small gap.
  const radius = 11 * scale + 3;
  const points = [];
  for (const node of orderedNodes) {
    const x = scale * node.x + e - left;
    const y = scale * node.y + f - top;
    occupied(
      {
        left: x - radius,
        top: y - radius,
        right: x + radius,
        bottom: y + radius,
      },
      true,
    );
    if (x >= 0 && x < width && y >= 0 && y < height)
      points.push({ node, x, y });
  }

  function place(caption, x, y, related) {
    const { lines, w, h } = caption;
    // Above/below labels may slide along the edge of a narrow viewport.
    const centered = Math.max(0, Math.min(x - w / 2, width - w));
    for (const [l, t] of [
      [x + radius, y - h / 2],
      [x - radius - w, y - h / 2],
      [centered, y + radius],
      [centered, y - radius - h],
    ]) {
      const box = { left: l, top: t, right: l + w, bottom: t + h };
      if (
        l < 0 ||
        t < 0 ||
        box.right > width ||
        box.bottom > height ||
        occupied(box)
      )
        continue;
      occupied(box, true);
      const mark = svg("text", { x: l + 2, y: t + 13 });
      if (map.hasAttribute("data-selection") && !related)
        mark.setAttribute("fill", "#8d9eaf");
      if (lines.length === 1) mark.textContent = lines[0];
      else
        for (const [i, line] of lines.entries()) {
          const span = svg("tspan", { x: l + 2, dy: i ? 16 : 0 });
          span.textContent = line;
          mark.append(span);
        }
      layer.append(mark);
      return true;
    }
    return false;
  }

  for (const { node, x, y } of points) {
    const related = node.mark.hasAttribute("data-related");
    if (related) {
      node.expandedCaption ??= nodeCaption(node, measure, true);
      if (place(node.expandedCaption, x, y, related)) continue;
    }
    node.caption ??= nodeCaption(node, measure);
    place(node.caption, x, y, related);
  }
  group.append(layer);
}

export function renderOverview(graph, takeawayProperties, linkProbabilities) {
  const nodes = graph.nodes.map((node, i) => ({ ...node, i, edges: [] }));
  const byKey = new Map(nodes.map((node) => [key(node), node]));
  const edges = [];
  for (const { source, target, relation, probabilities } of graph.edges) {
    const a = byKey.get(key(source));
    const b = byKey.get(key(target));
    if (!a || !b) continue;
    const edge = { a, b, relation, probabilities };
    edges.push(edge);
    a.edges.push(edge);
    if (a !== b) b.edges.push(edge);
  }
  layout(nodes);

  const root = el("section", null, "weft-overview");
  root.setAttribute("aria-label", "Project graph");
  const head = el("header", null, "wo-head");
  const tools = el("div", null, "wo-tools");
  const kinds = el("div", null, "wo-filters");
  const layers = el("details");
  const relationFilters = el("div", null, "wo-filters");
  const stats = el("p", null, "wo-note");
  stats.setAttribute("role", "status");
  const picker = el("select");
  picker.setAttribute("aria-label", "Select a graph node");
  const body = el("div", null, "wo-body");
  const detail = el("aside", null, "wo-detail");
  detail.setAttribute("aria-label", "Graph inspector");
  const map = svg("svg", {
    class: "wo-map",
    tabindex: "0",
    role: "img",
    "aria-label":
      "Graph map. Arrow keys pan, plus and minus zoom, Home fits. Use Select a graph node to explore with the keyboard.",
  });
  const edgeGroup = svg("g");
  const nodeGroup = svg("g");
  const measure = document.createElement("canvas").getContext("2d");
  const labels = svg("g", {
    "pointer-events": "none",
    "aria-hidden": "true",
    "font-size": 13,
  });
  const caption = svg("g", { class: "wo-edge-caption", "aria-hidden": "true" });
  const verb = svg("text", { "text-anchor": "middle", y: -9 });
  const arrow = svg("path", { d: "M-4-3 4 0 -4 3Z" });
  caption.append(verb, arrow);
  map.append(edgeGroup, nodeGroup, labels, caption);
  const stage = el("div", null, "wo-stage");
  const foot = el("div", null, "wo-foot");
  const legend = el("div", null, "wo-legend");
  const zoomTools = el("div", null, "wo-zoom");
  foot.append(legend, zoomTools);
  stage.append(map, foot);
  body.append(stage, detail);
  layers.append(el("summary", "Relationship layers"), relationFilters);
  const title = el("div", null, "wo-title");
  const crumb = el("div", null, "wo-crumb");
  const exit = el("a", "Sources");
  exit.href = "#";
  crumb.append(el("b", "Weft"), el("span", "/"), exit);
  title.append(crumb, el("h2", "Project graph"), stats);
  const options = el("div", null, "wo-options");
  options.append(el("strong", "Node types", "wo-kicker"), kinds, layers);
  if (document.fullscreenEnabled) {
    const full = control(
      "Full screen",
      async () => {
        try {
          if (document.fullscreenElement) await document.exitFullscreen();
          else await root.requestFullscreen();
        } catch {
          /* The viewport explorer still works if the browser denies fullscreen. */
        }
      },
      "Toggle browser full screen",
    );
    root.addEventListener("fullscreenchange", () => {
      full.textContent =
        document.fullscreenElement === root
          ? "Exit full screen"
          : "Full screen";
    });
    options.append(full);
  }
  head.append(title, tools);
  if (graph.truncated)
    head.append(
      el(
        "p",
        "This overview is capped; counts describe the loaded slice, not the whole database.",
        "wo-note",
      ),
    );
  const filters = el("details", null, "wo-filter-menu");
  const summary = el("summary", "View options");
  options.append(
    el(
      "p",
      "Drag or use arrow keys to pan. Use + / − to zoom. Select a node or line to inspect it.",
      "wo-note",
    ),
  );
  filters.append(summary, options);
  tools.append(picker, filters);
  root.addEventListener("pointerdown", (event) => {
    if (filters.open && !filters.contains(event.target)) filters.open = false;
  });
  filters.addEventListener("focusout", (event) => {
    if (event.relatedTarget && !filters.contains(event.relatedTarget))
      filters.open = false;
  });
  filters.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && filters.open) {
      filters.open = false;
      summary.focus();
    }
  });
  root.append(el("style", styles), head, body);

  const hiddenKinds = new Set();
  const hiddenRelations = new Set();
  let selected = null;
  let hoveredEdge = null;
  let labelOrder = [];
  let shown = [];
  let frame;
  let camera;
  let fitWidth;

  function control(text, action, description = text) {
    const button = el("button", text);
    button.type = "button";
    button.setAttribute("aria-label", description);
    button.addEventListener("click", action);
    return button;
  }

  function filter(parent, name, value, hidden, mark) {
    const toggle = el("label");
    const input = el("input");
    input.type = "checkbox";
    input.checked = true;
    input.addEventListener("change", () => {
      if (input.checked) hidden.delete(value);
      else hidden.add(value);
      refresh();
    });
    toggle.append(input);
    if (mark) toggle.append(mark);
    toggle.append(` ${name}`);
    parent.append(toggle);
  }

  zoomTools.append(
    control("−", () => zoom(1 / 0.75), "Zoom out"),
    control("+", () => zoom(0.75), "Zoom in"),
    control("Fit", fit, "Fit visible nodes"),
  );
  const kindCounts = new Map();
  for (const { kind } of nodes)
    kindCounts.set(kind, (kindCounts.get(kind) ?? 0) + 1);
  function kindMark(kind) {
    const [, color, d] = KINDS[kind];
    const swatch = svg("svg", {
      class: "wo-swatch",
      viewBox: "-8 -8 16 16",
      "aria-hidden": "true",
    });
    swatch.append(svg("path", { d, fill: color }));
    return swatch;
  }
  for (const [kind, [name]] of Object.entries(KINDS)) {
    if (kindCounts.has(kind)) {
      const item = el("span");
      item.append(kindMark(kind), name);
      legend.append(item);
    }
    filter(
      kinds,
      `${name} (${kindCounts.get(kind) ?? 0})`,
      kind,
      hiddenKinds,
      kindMark(kind),
    );
  }
  const relations = [...new Set(edges.map(({ relation }) => relation))].sort();
  for (const relation of relations)
    filter(relationFilters, readableName(relation), relation, hiddenRelations);
  layers.hidden = !relations.length;

  // Give parallel and reciprocal relationships distinct hit targets.
  const pairs = Map.groupBy(edges, ({ a, b }) =>
    a.i < b.i ? `${a.i}:${b.i}` : `${b.i}:${a.i}`,
  );
  for (const pair of pairs.values()) {
    const gaps = Math.max(1, pair.length - 1);
    pair.forEach((edge, index) => {
      const { a, b } = edge;
      let d;
      if (a === b) {
        const r = 23 + index * Math.min(13, 42 / gaps);
        d = `M${a.x - 4} ${a.y - 5} c${-r} ${-r} ${r + 8} ${-r} 8 0`;
        edge.mid = { x: a.x, y: a.y - 5 - r * 0.75, angle: 0 };
      } else {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const length = Math.hypot(dx, dy) || 1;
        // A single link bows gently; multiple links fan out around the chord.
        const offset =
          pair.length === 1
            ? Math.min(length * 0.22, 24)
            : (index - (pair.length - 1) / 2) * Math.min(24, 96 / gaps);
        const bend = (a.i < b.i ? offset : -offset) / length;
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        d = `M${a.x} ${a.y} Q${mx - dy * bend} ${my + dx * bend} ${b.x} ${b.y}`;
        edge.mid = {
          x: mx - (dy * bend) / 2,
          y: my + (dx * bend) / 2,
          angle: (Math.atan2(dy, dx) * 180) / Math.PI,
        };
      }
      edge.group = svg("g", { class: "wo-connection" });
      edge.mark = svg("path", { class: "wo-edge", d });
      const hit = svg("path", { class: "wo-edge-hit", d });
      hit.addEventListener("pointerenter", () => {
        hoveredEdge = edge;
        scheduleLabels();
      });
      hit.addEventListener("pointerleave", () => {
        hoveredEdge = null;
        scheduleLabels();
      });
      hit.addEventListener("click", () => select(edge));
      edge.group.append(edge.mark, hit);
      edgeGroup.append(edge.group);
    });
  }
  for (const node of nodes) {
    const [, color, d] = KINDS[node.kind];
    const mark = svg("g", {
      class: "wo-node",
      transform: `translate(${node.x} ${node.y})`,
    });
    const title = svg("title");
    title.textContent = `${kindName(node.kind)}: ${label(node)}`;
    mark.append(
      title,
      svg("circle", { class: "wo-ring", r: 11 }),
      svg("path", { class: "wo-mark", d, fill: color }),
    );
    mark.addEventListener("click", () => select(node));
    node.mark = mark;
    nodeGroup.append(mark);
  }

  function visible({ a, b, relation }) {
    return (
      !hiddenKinds.has(a.kind) &&
      !hiddenKinds.has(b.kind) &&
      !hiddenRelations.has(relation)
    );
  }

  function refresh() {
    shown = nodes.filter(({ kind }) => !hiddenKinds.has(kind));
    for (const node of nodes)
      node.mark.style.display = hiddenKinds.has(node.kind) ? "none" : "";
    let count = 0;
    for (const edge of edges) {
      const show = visible(edge);
      edge.group.style.display = show ? "" : "none";
      if (show) count++;
    }
    const quantity = (n, total, noun) =>
      `${n === total ? n : `${n} of ${total}`} ${noun}${total === 1 ? "" : "s"}`;
    stats.textContent = `${quantity(shown.length, nodes.length, "node")} · ${quantity(count, edges.length, "relationship")}`;
    const placeholder = el("option", "Select a graph node…");
    placeholder.value = "";
    picker.replaceChildren(placeholder);
    picker.disabled = !shown.length;
    for (const [kind, [name]] of Object.entries(KINDS)) {
      const group = el("optgroup");
      group.label = name;
      for (const node of shown) {
        if (node.kind !== kind) continue;
        const option = el("option", label(node));
        option.value = node.i;
        group.append(option);
      }
      if (group.children.length) picker.append(group);
    }
    hoveredEdge = null;
    const keep =
      selected && (selected.a ? visible(selected) : shown.includes(selected));
    select(keep ? selected : null);
  }

  function select(item, center = false) {
    selected = item;
    const pinned = item?.a ? item : null;
    const node = pinned ? null : item;
    picker.value = node ? String(node.i) : "";
    detail.replaceChildren();
    const neighbors = new Set(node ? [node] : []);
    const incident = new Set(pinned ? [pinned] : node?.edges.filter(visible));
    map.toggleAttribute("data-selection", Boolean(item));
    for (const edge of edges) {
      edge.mark.toggleAttribute("data-related", incident.has(edge));
      edge.mark.toggleAttribute("data-pinned", edge === pinned);
    }
    for (const { a, b } of incident) {
      neighbors.add(a);
      neighbors.add(b);
    }
    for (const other of nodes) {
      other.mark.toggleAttribute("data-related", neighbors.has(other));
      other.mark.toggleAttribute("data-selected", other === node);
    }
    labelOrder = [
      ...neighbors,
      ...shown.filter((other) => !neighbors.has(other)),
    ];
    scheduleLabels();
    if (!item) return;
    const close = control(
      "×",
      () => {
        select(null);
        picker.focus();
      },
      "Close panel",
    );
    const panelHead = el("div", null, "wo-panel-head");
    const kind = el(
      "span",
      pinned ? "Relationship" : kindName(node.kind),
      "wo-kicker",
    );
    if (node) kind.style.color = KINDS[node.kind][1];
    panelHead.append(kind, close);
    detail.append(panelHead);
    detail.scrollTop = 0;
    function inspect(target) {
      select(target);
      detail.querySelector("h3").focus();
    }
    if (pinned) {
      const heading = el("h3", relationName(pinned));
      heading.tabIndex = -1;
      const flow = el("div", null, "wo-flow");
      detail.append(heading, flow);
      for (const [role, endpoint] of [
        ["From", pinned.a],
        ["To", pinned.b],
      ]) {
        const stop = el("div", null, "wo-stop");
        const kind = el(
          "span",
          `${role} · ${kindName(endpoint.kind)}`,
          "wo-note",
        );
        const button = control(label(endpoint), () => inspect(endpoint));
        button.className = "wo-endpoint";
        stop.append(kindMark(endpoint.kind), kind, button);
        flow.append(stop);
      }
      if (pinned.probabilities)
        detail.append(linkProbabilities(pinned.probabilities, readableName));
      return;
    }
    const name = label(node);
    const heading = el("h3", name);
    heading.tabIndex = -1;
    detail.append(heading);
    const route =
      node.kind === "takeaway"
        ? "graph"
        : node.kind === "session"
          ? "session"
          : null;
    if (route) {
      const link = el(
        "a",
        route === "graph" ? "Open insight graph ↗" : "Open source ↗",
      );
      link.href = `#${new URLSearchParams({ [route]: node.id })}`;
      const action = el("p");
      action.append(link);
      detail.append(action);
    }
    if (node.kind === "takeaway") {
      const properties = el("details");
      properties.append(
        el("summary", "Insight properties"),
        takeawayProperties(node),
      );
      detail.append(properties);
    }
    detail.append(el("p", `${incident.size} visible relationships`, "wo-note"));
    if (incident.size) {
      const list = el("ul");
      for (const edge of incident) {
        const other = edge.a === node ? edge.b : edge.a;
        const direction =
          edge.a === edge.b
            ? "Self-link"
            : edge.a === node
              ? "Outgoing"
              : "Incoming";
        const row = el("li");
        const button = control(
          null,
          () => inspect(edge),
          `${direction}: ${relationName(edge)} · ${label(other)}`,
        );
        button.className = "wo-row";
        button.append(
          el("span", `${direction} · ${relationName(edge)}`, "wo-note"),
          el("span", label(other)),
        );
        row.append(button);
        list.append(row);
      }
      detail.append(list);
    }
    if (center)
      setCamera({
        ...camera,
        x: node.x - camera.w / 2,
        y: node.y - camera.h / 2,
      });
  }

  function relationName(edge) {
    return readableName(edge.relation);
  }

  function scheduleLabels() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      if (!map.isConnected) return;
      const edge = hoveredEdge ?? (selected?.a ? selected : null);
      caption.style.display = edge ? "" : "none";
      let reserved;
      if (edge) {
        const { x, y, angle } = edge.mid;
        caption.setAttribute(
          "transform",
          `translate(${x} ${y}) scale(${1 / screenScale()})`,
        );
        verb.textContent = relationName(edge);
        arrow.setAttribute("transform", `rotate(${angle})`);
        const rect = caption.getBoundingClientRect();
        const origin = map.getBoundingClientRect();
        reserved = {
          left: rect.left - origin.left - 3,
          top: rect.top - origin.top - 3,
          right: rect.right - origin.left + 3,
          bottom: rect.bottom - origin.top + 3,
        };
      }
      drawNodeLabels(labels, map, labelOrder, reserved, measure);
    });
  }

  function setCamera(next) {
    camera = next;
    map.setAttribute("viewBox", `${next.x} ${next.y} ${next.w} ${next.h}`);
    scheduleLabels();
  }
  function fit() {
    const box = bounds(shown, 37);
    fitWidth = box.w;
    setCamera(box);
  }
  function zoom(
    factor,
    x = camera.x + camera.w / 2,
    y = camera.y + camera.h / 2,
  ) {
    const { w, h } = camera;
    factor = Math.max(
      (0.12 * fitWidth) / w,
      Math.min((4 * fitWidth) / w, factor),
    );
    setCamera({
      x: x + (camera.x - x) * factor,
      y: y + (camera.y - y) * factor,
      w: w * factor,
      h: h * factor,
    });
  }
  function screenScale() {
    return map.getScreenCTM()?.a || 1;
  }
  function pan(dx, dy) {
    setCamera({
      ...camera,
      x: camera.x + dx / screenScale(),
      y: camera.y + dy / screenScale(),
    });
  }

  picker.addEventListener("change", () =>
    select(picker.value ? nodes[Number(picker.value)] : null, true),
  );
  map.addEventListener("keydown", (event) => {
    switch (event.key) {
      case "ArrowLeft":
        pan(-45, 0);
        break;
      case "ArrowRight":
        pan(45, 0);
        break;
      case "ArrowUp":
        pan(0, -45);
        break;
      case "ArrowDown":
        pan(0, 45);
        break;
      case "+":
      case "=":
        zoom(0.75);
        break;
      case "-":
        zoom(1 / 0.75);
        break;
      case "Home":
        fit();
        break;
      case "Escape":
        select(null);
        break;
      default:
        return;
    }
    event.preventDefault();
  });
  map.addEventListener(
    "wheel",
    (event) => {
      if (event.ctrlKey || event.metaKey) return;
      const matrix = map.getScreenCTM();
      if (!matrix || !event.deltaY) return;
      event.preventDefault();
      zoom(
        event.deltaY < 0 ? 0.88 : 1 / 0.88,
        (event.clientX - matrix.e) / matrix.a,
        (event.clientY - matrix.f) / matrix.d,
      );
    },
    { passive: false },
  );
  let drag;
  map.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    drag = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moving: false,
    };
  });
  map.addEventListener("pointermove", (event) => {
    if (drag?.id !== event.pointerId) return;
    const dx = drag.x - event.clientX;
    const dy = drag.y - event.clientY;
    if (!drag.moving && Math.hypot(dx, dy) < 4) return;
    if (!drag.moving) map.setPointerCapture(event.pointerId);
    pan(dx, dy);
    drag = { ...drag, x: event.clientX, y: event.clientY, moving: true };
  });
  for (const event of [
    "pointerup",
    "pointercancel",
    "pointerleave",
    "lostpointercapture",
  ]) {
    map.addEventListener(event, ({ pointerId }) => {
      if (drag?.id === pointerId) drag = undefined;
    });
  }
  // A direct graph link can paint once with the fallback font. Refit cached
  // label widths after the bundled face is available.
  document.fonts.ready.then(() => {
    if (!map.isConnected) return;
    for (const node of nodes) {
      node.caption = undefined;
      node.expandedCaption = undefined;
    }
    scheduleLabels();
  });
  new ResizeObserver(scheduleLabels).observe(map);
  refresh();
  fit();
  return root;
}
