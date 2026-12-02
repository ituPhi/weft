const KINDS = {
  session: ["Sessions", "#77e2ce", "M-7 0 0-7 7 0 0 7Z"],
  takeaway: ["Takeaways", "#ffd382", "M0-7A7 7 0 1 0 0 7A7 7 0 1 0 0-7"],
  entry: ["Entries", "#cbb8ff", "M-5-5H5V5H-5Z"],
  finding: ["Findings", "#ff9fae", "M0-7 7 6H-7Z"],
};
const SVG = "http://www.w3.org/2000/svg";
const key = ({ kind, id }) => JSON.stringify([kind, String(id)]);
const label = (node) => node.label || String(node.id);

const styles = `
.weft-overview { background:#101923; color:#ecf4fb; border:1px solid #384b5c; border-radius:1rem; overflow:hidden; }
.weft-overview .wo-head,.weft-overview .wo-detail { padding:1rem; }
.weft-overview .wo-head { background:linear-gradient(120deg,#203843,#182534 65%,#202339); }
.weft-overview .wo-kicker { color:#94ded0; font:700 .72rem/1.5 ui-monospace,monospace; text-transform:uppercase; letter-spacing:.15em; }
.weft-overview .wo-note { color:#bbcbd9; font-size:.84rem; }
.weft-overview .wo-tools,.weft-overview .wo-filters { display:flex; flex-wrap:wrap; align-items:center; gap:.45rem .85rem; margin-block:.45rem; }
.weft-overview button,.weft-overview select { background:#172736; border:1px solid #536b80; color:#f0f7ff; border-radius:.4rem; padding:.3rem .55rem; font:inherit; font-size:.85rem; max-width:100%; }
.weft-overview summary,.weft-overview label { cursor:pointer; font-size:.86rem; }
.weft-overview .wo-swatch { width:1em; height:1em; vertical-align:-.12em; margin-inline:.25em; }
.weft-overview .wo-body { display:grid; grid-template-columns:minmax(0,1fr) minmax(12rem,24%); border-top:1px solid #384b5c; }
.weft-overview .wo-map { display:block; width:100%; height:clamp(23rem,60vh,42rem); background:radial-gradient(circle,#314454 1px,transparent 1.35px) 0 0/18px 18px #0b141f; touch-action:none; cursor:grab; user-select:none; }
.weft-overview .wo-map:active { cursor:grabbing; }
.weft-overview .wo-detail { border-inline-start:1px solid #384b5c; overflow:auto; max-height:clamp(23rem,60vh,42rem); }
.weft-overview .wo-detail li { border-top:1px solid #384b5c; padding:.4rem 0; }
.weft-overview .wo-detail a { color:#a1f0df; }
.weft-overview .wo-edge { fill:none; stroke:#829db4; stroke-opacity:.39; stroke-width:1; vector-effect:non-scaling-stroke; pointer-events:none; }
.weft-overview .wo-edge[data-related] { stroke:#f9d490; stroke-opacity:.92; stroke-width:1.6; }
.weft-overview .wo-node { cursor:pointer; }
.weft-overview .wo-node .wo-mark { stroke:#0b141f; stroke-width:1.3; }
.weft-overview .wo-node .wo-ring { fill:transparent; }
.weft-overview .wo-node:hover .wo-ring,.weft-overview .wo-node[data-selected] .wo-ring { stroke:#fff; stroke-width:1.2; }
.weft-overview .wo-map[data-selection] .wo-node:not([data-related]) { opacity:.54; }
.weft-overview .wo-map[data-selection] .wo-edge:not([data-related]) { stroke-opacity:.16; }
body:has(.weft-overview) { overflow:hidden; }
body:has(.weft-overview) :is(.mast,.rail) { display:none; }
section.weft-overview { position:fixed; inset:0; z-index:1; display:grid; grid-template-rows:auto minmax(0,1fr); border:0; border-radius:0; margin:0; }
.weft-overview .wo-head { padding:.65rem 1rem; max-height:42dvh; overflow:auto; }
.weft-overview .wo-title { display:flex; gap:.5rem 1rem; align-items:center; flex-wrap:wrap; }
.weft-overview .wo-title h2 { font-size:1.25rem; margin:0; }
.weft-overview .wo-title p { margin:0 auto 0 0; }
.weft-overview .wo-title a { color:#a1f0df; font-size:.85rem; }
.weft-overview .wo-tools select { flex:1; min-width:0; }
.weft-overview .wo-body { min-height:0; grid-template-rows:minmax(0,1fr); grid-template-columns:minmax(0,1fr) clamp(17rem,24vw,27rem); }
.weft-overview .wo-body:not(:has(.wo-map[data-selection])) { grid-template-columns:1fr; }
.weft-overview .wo-body:not(:has(.wo-map[data-selection])) .wo-detail { display:none; }
.weft-overview .wo-map { min-height:0; height:100%; }
.weft-overview .wo-detail { min-height:0; max-height:none; }
@media(max-width:48rem) { .weft-overview .wo-body:has(.wo-map[data-selection]) { grid-template-columns:1fr; grid-template-rows:minmax(0,1fr) minmax(0,.7fr); } .weft-overview .wo-detail { border-inline-start:0; border-top:1px solid #384b5c; } }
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
  root.setAttribute("aria-label", "Database graph");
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
  detail.setAttribute("aria-label", "Selected node");
  const map = svg("svg", {
    class: "wo-map",
    tabindex: "0",
    role: "img",
    "aria-label":
      "Graph map. Arrow keys pan, plus and minus zoom, Home fits. Use Select a graph node to explore with the keyboard.",
  });
  const edgeGroup = svg("g");
  const nodeGroup = svg("g");
  const caption = svg("text", {
    "text-anchor": "middle",
    fill: "#fff",
    stroke: "#0b141f",
    "stroke-width": 4,
    "paint-order": "stroke",
    "font-size": 14,
    "pointer-events": "none",
  });
  map.append(edgeGroup, nodeGroup, caption);
  body.append(map, detail);
  layers.append(el("summary", "Relationship layers"), relationFilters);
  const title = el("div", null, "wo-title");
  const exit = el("a", "← Sessions");
  exit.href = "#";
  title.append(el("h2", "Database graph"), stats, exit);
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
    title.append(full);
  }
  head.append(title);
  if (graph.truncated)
    head.append(
      el(
        "p",
        "This overview is capped; counts describe the loaded slice, not the whole database.",
        "wo-note",
      ),
    );
  const filters = el("details");
  filters.append(
    el("summary", "Filters & controls"),
    kinds,
    layers,
    el(
      "p",
      "Drag or use the arrow keys to pan. Use + / − to zoom. Select a node to see its connections.",
      "wo-note",
    ),
  );
  head.append(tools, filters);
  root.append(el("style", styles), head, body);

  const hiddenKinds = new Set();
  const hiddenRelations = new Set();
  let selected = null;
  let shown = [];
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

  tools.append(
    control("+", () => zoom(0.75), "Zoom in"),
    control("−", () => zoom(1 / 0.75), "Zoom out"),
    control("Fit", fit, "Fit visible nodes"),
    picker,
  );
  const kindCounts = new Map();
  for (const { kind } of nodes)
    kindCounts.set(kind, (kindCounts.get(kind) ?? 0) + 1);
  for (const [kind, [name, color, d]] of Object.entries(KINDS)) {
    const swatch = svg("svg", {
      class: "wo-swatch",
      viewBox: "-8 -8 16 16",
      "aria-hidden": "true",
    });
    swatch.append(svg("path", { d, fill: color }));
    filter(
      kinds,
      `${name} (${kindCounts.get(kind) ?? 0})`,
      kind,
      hiddenKinds,
      swatch,
    );
  }
  const relations = [...new Set(edges.map(({ relation }) => relation))].sort();
  for (const relation of relations)
    filter(relationFilters, relation, relation, hiddenRelations);
  layers.hidden = !relations.length;

  for (const edge of edges) {
    const { a, b } = edge;
    edge.mark = svg("path", {
      class: "wo-edge",
      d:
        a === b
          ? `M${a.x - 4} ${a.y - 5} c-19 -24 27 -26 10 1`
          : `M${a.x} ${a.y} L${b.x} ${b.y}`,
    });
    edgeGroup.append(edge.mark);
  }
  for (const node of nodes) {
    const [, color, d] = KINDS[node.kind];
    const mark = svg("g", {
      class: "wo-node",
      transform: `translate(${node.x} ${node.y})`,
    });
    const title = svg("title");
    title.textContent = `${node.kind}: ${label(node)}`;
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
      edge.mark.style.display = show ? "" : "none";
      if (show) count++;
    }
    stats.textContent = `${shown.length} of ${nodes.length} nodes · ${count} of ${edges.length} relationships`;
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
    select(selected && shown.includes(selected) ? selected : null);
  }

  function select(node, center = false) {
    selected = node;
    picker.value = node ? String(node.i) : "";
    detail.replaceChildren(el("p", "Node inspector", "wo-kicker"));
    const neighbors = new Set(node ? [node] : []);
    const incident = new Set(node?.edges.filter(visible));
    map.toggleAttribute("data-selection", Boolean(node));
    for (const edge of edges)
      edge.mark.toggleAttribute("data-related", incident.has(edge));
    for (const { a, b } of incident) {
      neighbors.add(a);
      neighbors.add(b);
    }
    for (const other of nodes) {
      other.mark.toggleAttribute("data-related", neighbors.has(other));
      other.mark.toggleAttribute("data-selected", other === node);
    }
    caption.textContent = "";
    if (!node) {
      detail.append(
        el(
          "p",
          shown.length
            ? "Choose a node on the map or from the selector."
            : "No nodes are visible.",
          "wo-note",
        ),
      );
      return;
    }
    const name = label(node);
    caption.textContent = name.length > 32 ? `${name.slice(0, 31)}…` : name;
    caption.setAttribute("x", node.x);
    caption.setAttribute("y", node.y - 16);
    const kind = el("p", node.kind, "wo-kicker");
    kind.style.color = KINDS[node.kind][1];
    detail.prepend(
      control("Close panel ×", () => {
        select(null);
        picker.focus();
      }),
    );
    detail.append(kind, el("h3", name));
    const route =
      node.kind === "takeaway"
        ? "graph"
        : node.kind === "session"
          ? "session"
          : null;
    if (route) {
      const link = el(
        "a",
        route === "graph" ? "Open takeaway graph ↗" : "Open session ↗",
      );
      link.href = `#${new URLSearchParams({ [route]: node.id })}`;
      const action = el("p");
      action.append(link);
      detail.append(action);
    }
    if (node.kind === "takeaway") detail.append(takeawayProperties(node));
    detail.append(el("p", `${incident.size} visible relationships`, "wo-note"));
    if (incident.size) {
      const list = el("ul");
      for (const { a, b, relation, probabilities } of incident) {
        const other = a === node ? b : a;
        const item = el("li");
        item.append(
          el(
            "p",
            `${relation} ${a === b ? "↻" : a === node ? "→" : "←"} ${other.kind}`,
            "wo-note",
          ),
          control(label(other), () => {
            select(other, true);
            picker.focus();
          }),
        );
        if (a.kind === "takeaway" && b.kind === "takeaway")
          item.append(linkProbabilities(probabilities));
        list.append(item);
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

  function setCamera(next) {
    camera = next;
    map.setAttribute("viewBox", `${next.x} ${next.y} ${next.w} ${next.h}`);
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
  refresh();
  fit();
  return root;
}
