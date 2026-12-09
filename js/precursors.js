// Precursors: a force-directed graph of where things were discovered and how
// they personally connect. Reads data/precursors.json (the graph) and
// data/posts.json — a node lists every post whose workId equals the node's id.
//
// The graph shows discoveries: every node that has a discovered_via, plus the
// nodes named as their discovered_via.source, with source → node edges.
// (Authorship connections still feed creator bylines and node sizing.)
//
// All colors are set through the site's CSS custom properties (--accent, --accent2,
// --rel-*, --ink, --muted, …), so the graph follows the light/dark theme toggle
// automatically — no hardcoded hex values here.

// ── "Learn more" cards ──────────────────────────────────────────────────────
// Copy for the two cards revealed by the "Learn more" toggle under the tagline.
// Edit the wording here directly — one entry per card: a short label (rendered
// as the green uppercase heading) and the serif body text. Leave a blank line
// between paragraphs and each becomes its own <p>.
const LEARN_MORE_CARDS = [
  {
    label: "Why “precursors”",
    callout: true,   // warm tint + green left-border, so it reads as a distinct aside
    body: `In 1951, Jorge Luis Borges wrote an essay titled <em>Kafka and His Precursors</em>, arguing that while works influence their successors, they also retroactively create their own precursors.

This tracker visualizes my personal journey through film, art, and literature, with each node representing when I first engaged with the work. The discoveries here run forward and backwards in time, "modif[ying] our conceptions of the past, as it will modify the future."`,
  },
];

// ── Tunable ────────────────────────────────────────────────────────────────
// Label density and node/label sizing. Edit these defaults, or adjust them live
// via the "Tuning" panel on the page (toggle button in the toolbar) — handy for
// troubleshooting without an edit-and-refresh loop.
const TUNING = {
  // ── Hub tier ──────────────────────────────────────────────────────────────
  hubThreshold: 3,       // growth (outgoing connections) at/above which a node is a "hub":
                         // permanent label + pale fill with a solid ring. Fixed value, not a
                         // percentile — so equally-sized nodes never split across the boundary.
  growthStep: 5,         // + hub radius per point of downstream influence (uncapped)
  hubFont: 13,           // hub label font (screen px — labels hold this size at any zoom)
  hubMaxLabelWidth: 170, // hub label pixel width (world units) before ellipsis
  hubLabelThreshold: 6,  // size a hub must reach (relative to the normal view, see labelVisible) to show its label
  // ── Leaf tier ─────────────────────────────────────────────────────────────
  nodeBase: 11,          // base node radius (world units): every node grows from this base
  leafStep: 3,           // + leaf radius per point of downstream influence (hubs use growthStep)
  leafFont: 11.5,         // leaf hover-label font (screen px — constant at any zoom)
  leafMaxLabelWidth: 130,// leaf label pixel width (world units) before ellipsis
  leafLabelThreshold: 6, // same for leaves
  // ── Shared (whole simulation) ───────────────────────────────────────────────
  charge: -340,        // many-body repulsion (more negative = nodes push apart harder)
  linkDistance: 105,   // preferred edge length
  collidePad: 22,      // extra spacing beyond each node's radius (collision force)
  gravity: 0.012,      // pull toward the centre, so separate clusters sit close to the main one
  linkWidth: 3,         // edge stroke width (world units); directional edges draw a touch thicker
};
// ─────────────────────────────────────────────────────────────────────────────

const svg = d3.select("#graph");
const wrap = document.getElementById("graph-wrap");
const detail = document.getElementById("node-detail");
const graphArea = document.querySelector(".graph-area");
const legend = document.getElementById("graph-legend");
const status = document.getElementById("status");
const threadFilter = document.getElementById("thread-filter");
const threadToggle = document.getElementById("thread-dropdown-toggle");
const threadMenu = document.getElementById("thread-dropdown-menu");
const threadLabel = document.getElementById("thread-dropdown-label");
const fsBtn = document.getElementById("graph-fs");
const tuningBtn = document.getElementById("graph-tuning-btn");
const tuningPanel = document.getElementById("tuning-panel");            // bottom bar: Overall / Hub / Leaf
const resetBtn = document.getElementById("graph-reset");
// Timeline scrubber (Discovery only)
const timelineBtn = document.getElementById("timeline-btn");
const timelineRow = document.getElementById("timeline-row");
const timelinePlay = document.getElementById("timeline-play");
const timelineTrack = document.getElementById("timeline-track");
const timelineThumb = document.getElementById("timeline-thumb");
const timelineFill = document.getElementById("timeline-fill");
const timelineMinEl = document.getElementById("timeline-min");
const timelineMaxEl = document.getElementById("timeline-max");
const timelineCurEl = document.getElementById("timeline-current");

// Fill the "Learn more" cards from LEARN_MORE_CARDS (see top of file). Each
// card is a green uppercase label plus serif paragraphs split on blank lines.
(function renderLearnMore() {
  const host = document.getElementById("learn-more-cards");
  if (!host) return;
  host.innerHTML = LEARN_MORE_CARDS.map((card) => {
    const paras = card.body.trim().split(/\n\s*\n/).map((p) => {
      const text = p.trim();
      return `<p>${text}</p>`;
    }).join("");
    const cls = card.callout ? "precursors-card precursors-card--callout" : "precursors-card";
    return `<article class="${cls}">` +
      `<div class="precursors-card-label">${escapeHTML(card.label)}</div>` +
      paras +
    `</article>`;
  }).join("");
})();

let rawData = null;      // parsed precursors.json
let allPosts = [];       // every post, for matching a node's workId to its posts
let nodeById = {};        // node id -> raw node, for the detail card's lookups
let growthById = {};      // node id -> growth in the current view (nodeById holds
                          // raw nodes, which never carry the computed growth)
let simulation = null;
let detailNodeId = null;  // id of the node whose detail card is open, or null

// Remember where each node settled (by id) so switching modes doesn't reshuffle
// everything — nodes that persist across modes keep roughly their position.
const posCache = new Map();

// The <g> everything is drawn into; d3.zoom transforms this, leaving the <svg>
// itself (and its event surface) fixed.
const zoomLayer = svg.append("g").attr("class", "zoom-layer");
const linkLayer = zoomLayer.append("g").attr("class", "links");
const nodeLayer = zoomLayer.append("g").attr("class", "nodes");
// Labels live in their own layer above every node, so a title is always drawn in
// front of the circles (its own and its neighbours'), never hidden behind them.
// It sits OUTSIDE the zoom layer, in plain screen coordinates: positionLabels
// maps each node through the zoom transform. Text inside a scaled group gets
// re-rasterised at every zoom step and Chrome snaps its width back and forth,
// which made labels shimmer while the camera moved; unscaled text stays put.
const labelLayer = svg.append("g").attr("class", "node-labels");

// Line types drawn on the graph. Only discovery edges remain (source → the
// thing it led to): an arrow, its colour and legend label. Connections aren't
// drawn on the graph; they show on cards and the timeline.
const RELATIONSHIP_TYPES = {
  // Discovery is the Discovery view's only edge (source → discovered thing). It
  // reuses the exact directional treatment (arrow, colour, sizing) but is kept
  // out of the Connections legend via discoveryOnly.
  discovery:  { directional: true,  label: "Discovery",  color: "var(--rel-discovery)", discoveryOnly: true },
};

// One arrowhead marker per directional relationship type, coloured to match its
// line. markerUnits "strokeWidth" scales the arrow with its line's stroke width,
// so the Line-thickness tuning drives the arrowheads too.
const defs = svg.append("defs");
Object.entries(RELATIONSHIP_TYPES).forEach(([name, t]) => {
  if (!t.directional) return;
  defs.append("marker")
    .attr("id", `arrow-${name}`)
    .attr("viewBox", "0 0 10 10")
    .attr("refX", 10).attr("refY", 5)
    .attr("markerWidth", 4).attr("markerHeight", 4)
    .attr("markerUnits", "strokeWidth")
    .attr("orient", "auto")
    .append("path")
    .attr("d", "M0,0 L10,5 L0,10 Z")
    .style("fill", t.color);
});

// Faint dot-grid backdrop: a tiled dot pattern on a full-viewport rect behind the
// graph. Its patternTransform tracks the zoom transform, so the dots pan and
// scale *with* the graph (reinforcing the pannable-canvas feel) rather than
// sticking to the screen. A radial mask fades the dots out toward the panel edges
// so the grid never boxes the area in.
const GRID_TILE = 38;
const gridPattern = defs.append("pattern")
  .attr("id", "dot-grid")
  .attr("patternUnits", "userSpaceOnUse")
  .attr("width", GRID_TILE).attr("height", GRID_TILE);
gridPattern.append("circle")
  .attr("class", "grid-dot")
  .attr("cx", GRID_TILE / 2).attr("cy", GRID_TILE / 2).attr("r", 2.5);
const gridFade = defs.append("radialGradient")
  .attr("id", "grid-fade").attr("cx", "50%").attr("cy", "50%").attr("r", "62%");
gridFade.append("stop").attr("offset", "50%").attr("stop-color", "#fff");
gridFade.append("stop").attr("offset", "100%").attr("stop-color", "#000");
defs.append("mask").attr("id", "grid-mask")
  .append("rect").attr("width", "100%").attr("height", "100%").attr("fill", "url(#grid-fade)");
svg.append("rect")
  .attr("class", "grid-bg")
  .attr("width", "100%").attr("height", "100%")
  .attr("fill", "url(#dot-grid)")
  .attr("mask", "url(#grid-mask)")
  .attr("pointer-events", "none")
  .lower();   // behind the zoom layer

// While auto-fit is on, the camera reframes the graph each tick. A hand
// pan/zoom (a real gesture → event.sourceEvent set) or a node drag turns it off
// so we don't fight the user; resize, full screen, mode switch, and
// double-click turn it back on.
let autoFit = true;
let lastFitScale = 1;      // the zoom the whole graph frames at (base for click zoom)
let activeThread = null;   // the thread currently highlighted (null = none)
let hoverKeep = null;      // Set of ids lit while hovering a node (it + its neighbours), else null
let hoverNear = null;      // Set of ids two steps from the focus (partly faded), else null
let threadKeep = null;     // Set of node ids kept lit for the active thread/scrub (else null)
// Timeline scrubber state (shares threadKeep + the .is-thread-dim fade — the two
// are mutually exclusive overlays).
let scrubOpen = false;
let scrubStops = [];       // [{ key, label }] — sorted distinct discovery months
let scrubIndex = 0;        // current position into scrubStops
let scrubPlaying = false;
let scrubPlayTimer = null;
let currentScale = 1;  // live zoom scale, drives size-based label visibility
// Labels stay hidden until a fresh layout has settled enough that the camera
// has stopped zooming (alpha below this), then fade in.
let labelsSettled = true;
const LABEL_REVEAL_ALPHA = 0.15;
function revealLabels() {
  if (labelsSettled) return;
  labelsSettled = true;
  // A CSS transition rather than a d3 one: it can't be interrupted or stalled
  // by d3's timer, which once left the labels stuck invisible.
  labelLayer.style("transition", "opacity 0.35s ease").style("opacity", 1);
}
// Camera transitions use interpolateZoom — the "flyover" that zooms out, arcs
// across, and zooms back in on longer moves. rho controls how aggressive that
// arc is (default √2 ≈ 1.41); a lower rho flattens it. Tune rho below, or swap
// to .interpolate(d3.interpolate) for plain linear transitions.
const zoom = d3.zoom().scaleExtent([0.1, 4]).interpolate(d3.interpolateZoom.rho(0.75)).on("zoom", (event) => {
  zoomLayer.attr("transform", event.transform);
  // Pan/scale the dot grid with the graph so the backdrop moves with the content.
  gridPattern.attr("patternTransform",
    `translate(${event.transform.x},${event.transform.y}) scale(${event.transform.k})`);
  currentScale = event.transform.k;
  if (event.sourceEvent) autoFit = false;
  // Labels are counter-scaled to stay a constant screen size, so re-place them
  // (their scale(1/zoom) transform) on every zoom change.
  const labelSel = labelLayer.selectAll("text.node-label");
  positionLabels(labelSel.data(), labelSel);
});
svg.call(zoom);

// Track the last two pointer presses (capture phase, so d3-zoom can't swallow
// them) — enough to tell whether either half of a double-click landed on a node.
let lastDownOnNode = false;
let prevDownOnNode = false;
let bgDownXY = null;
document.addEventListener("pointerdown", (e) => {
  bgDownXY = [e.clientX, e.clientY];
  prevDownOnNode = lastDownOnNode;
  lastDownOnNode = !!(e.target.closest && e.target.closest("g.node"));
}, true);

// Double-click reframes the graph and re-enables auto-fit — but only when the
// whole gesture was on blank canvas. If either press hit a node, skip it.
svg.on("dblclick.zoom", null);
svg.on("dblclick", () => {
  if (lastDownOnNode || prevDownOnNode) return;
  autoFit = true;
  fitView(true);
});

// Tap/click inside the graph but outside the open detail card to dismiss it.
// Listens in the capture phase on the document so d3-zoom (which swallows the
// svg's own click via preventDefault) can't stop it. A small movement guard
// means panning the canvas doesn't count as a click, and node taps are left to
// the node's own toggle handler.
document.addEventListener("pointerup", (e) => {
  if (!bgDownXY) return;
  const moved = Math.hypot(e.clientX - bgDownXY[0], e.clientY - bgDownXY[1]);
  bgDownXY = null;
  if (detailNodeId === null && !activeThread) return;  // nothing to dismiss
  if (moved > 6) return;                             // a drag/pan, not a tap
  const t = e.target;
  if (!wrap.contains(t)) return;                     // outside the graph entirely
  if (detail.contains(t)) return;                    // inside the card
  if (t.closest && t.closest(".list-view")) return;  // the list view handles its own taps
  if (t.closest && t.closest(".timeline-view")) return;  // so does the timeline view
  if (t.closest && t.closest("g.node")) return;      // a node — it toggles itself
  if (detailNodeId !== null) closeDetail();
  if (activeThread) selectThread(null);              // empty tap clears the thread
}, true);

function size() {
  const rect = wrap.getBoundingClientRect();
  // The detail panel is docked on the right and always present; the usable
  // canvas is everything left of it, so auto-fit/centering never frames nodes
  // into the panel's reserved space.
  const panelW = detail ? detail.getBoundingClientRect().width : 0;
  return { w: rect.width - panelW, h: rect.height };
}

const FIT_PADDING = 100;   // generous breathing room around the graph, world units
const PLAY_FIT_PADDING = 240; // extra breathing room while the timeline plays
const MAX_FIT_SCALE = 1.75; // don't zoom a small/sparse graph in too aggressively
let fitPad = FIT_PADDING;  // current padding (bumped up during timeline playback)

// Frame the camera on the nodes' actual bounding box — expanded by each node's
// radius (hub nodes are larger, so their centre isn't enough) plus generous
// padding — so nothing clips at the edge. Applied through d3.zoom so the pan/zoom
// state stays consistent.
function fitView(animate, subset) {
  if (!simulation) return;
  // `subset` (optional) frames only those nodes — used to zoom in on a thread's
  // highlighted members + origin; otherwise the whole graph is framed.
  const nodes = (subset && subset.length) ? subset : simulation.nodes();
  if (!nodes.length) return;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) {
    if (n.x == null || n.y == null) continue;
    const r = nodeRadius(n);
    minX = Math.min(minX, n.x - r); maxX = Math.max(maxX, n.x + r);
    minY = Math.min(minY, n.y - r); maxY = Math.max(maxY, n.y + r);
  }
  if (!isFinite(minX)) return;
  const { w, h } = size();
  const boxW = (maxX - minX) + fitPad * 2;
  const boxH = (maxY - minY) + fitPad * 2;
  const scale = Math.max(0.1, Math.min(MAX_FIT_SCALE, w / boxW, h / boxH));
  if (!(subset && subset.length)) lastFitScale = scale;   // remember the base (whole-graph) zoom
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const t = d3.zoomIdentity.translate(w / 2 - scale * cx, h / 2 - scale * cy).scale(scale);
  (animate ? svg.transition().duration(400) : svg).call(zoom.transform, t);
}

// A node's current on-screen position within the graph wrap (its world x/y run
// through the live zoom transform; the svg fills the wrap, so these are also
// wrap-relative pixels).
function nodeScreenXY(node) {
  const t = d3.zoomTransform(svg.node());
  return { x: t.applyX(node.x), y: t.applyY(node.y) };
}

// Whether a node sits comfortably inside the viewport (with a small margin).
function nodeInView(node, margin) {
  if (node.x == null || node.y == null) return false;
  const { w, h } = size();
  const s = nodeScreenXY(node);
  return s.x >= margin && s.x <= w - margin && s.y >= margin && s.y <= h - margin;
}

// Zoom level to settle at when moving to a node (e.g. following a discovery
// chain). Only zooms IN toward this — if you're already closer it keeps your
// zoom — so repeated hops don't keep zooming in or ever zoom out.
const PAN_ZOOM = 1.3;            // absolute zoom floor when following a connection from the card
const DIRECT_ZOOM_FACTOR = 3; // a direct graph click frames at this × the base fit zoom

// Center a node in the viewport at absolute zoom `targetK` (defaults to the
// current zoom = recenter only). Callers decide the zoom level.
function panToNode(node, animate, targetK) {
  const { w, h } = size();
  const k = targetK != null ? targetK : d3.zoomTransform(svg.node()).k;
  const t = d3.zoomIdentity.translate(w / 2 - k * node.x, h / 2 - k * node.y).scale(k);
  (animate ? svg.transition().duration(400) : svg).call(zoom.transform, t);
  autoFit = false;  // the user drove the camera here; don't auto-reframe over it
}

// --- graph builders -------------------------------------------------------

// The node a work's `creator` names: the node whose label matches it exactly
// (ignoring case and spaces at the ends), or null if the creator is just a name.
function creatorNodeOf(node, nodes) {
  const name = typeof node.creator === "string" ? node.creator.trim().toLowerCase() : "";
  if (!name) return null;
  return nodes.find((n) => n.id !== node.id && String(n.label || "").trim().toLowerCase() === name) || null;
}

// Prettify an id/slug for display, dropping a leading {type} segment, e.g.
// "platform-letterboxd" -> "Letterboxd". Used as a fallback label.
function humanizeId(id) {
  const parts = String(id).split("-");
  const rest = parts.slice(1).length ? parts.slice(1) : parts;
  return rest.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(" ");
}

// A node's discovered_via as a normalized array of
// { source, note?, awareDate?, engagedDate? }. Each entry is ONE discovery event
// carrying an awareDate (when you first heard of it), an engagedDate (when you
// sat down with it), or both. Tolerates the old single-object form as well as a
// missing field. Entries need not carry a source — a source-less entry (date/note
// only) means the thing entered awareness with no traceable origin; it draws no
// edge but still counts as a discovery (the node shows as an orphan in Discovery
// view).
function discoveredVia(node) {
  const dv = node.discovered_via;
  const arr = Array.isArray(dv) ? dv : (dv ? [dv] : []);
  return arr.filter((d) => d && (d.source || d.note || d.awareDate || d.engagedDate));
}

// Format a discovery date at whatever precision it was given: "2024" (year),
// "2026-03" (→ "Mar 2026"), or a full "2026-03-14" (→ "Mar 14, 2026"). The card
// composes the aware/engaged labels around this (see dvDate in openDetail).
function formatDiscoveryDate(s) {
  if (!s) return "";
  // "pre-2022" = before you started logging. It has no position in time, so
  // the timeline and list treat it like an undated entry (the "Pre-2022"
  // column / heading); the card just names it.
  if (String(s).toLowerCase() === "pre-2022") return "Pre-2022";
  const parts = String(s).split("-");
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) {
    const d = new Date(+parts[0], +parts[1] - 1, 1);
    return isNaN(d) ? String(s) : d.toLocaleDateString(undefined, { year: "numeric", month: "short" });
  }
  return formatDate(s);  // full ISO date — shared helper from utils.js
}

// Discovery view: only the nodes involved in discovery — every node that has a
// discovered_via, plus every node named as a discovered_via source — wired by
// directional source → discovered-thing edges. Sources are ordinary nodes now:
// a `source` is just another node id, so it must exist in the data (an unknown
// id draws no edge).
//
// discovered_via is an ARRAY of { source, note?, date? } (a node can be
// discovered through more than one independent path at once), so we draw one
// edge per entry. Edges are typed "discovery", so they reuse the Connections
// view's directional treatment wholesale (arrow marker, colour, width,
// out-degree sizing). Sources grow with out-degree via the same nodeRadius
// growth function, and carry the list of what they led to for their detail card.
// Which lines the graph draws when an item came to you through more than one
// place (set in the Tuning panel):
//   "first"   — first contact: the line with the earliest date (aware or
//               engaged) — where it came from. The default.
//   "all"     — every line.
//   "engaged" — the line you actually got into it through (earliest engaged);
//               items not yet engaged fall back to first contact.
// Undated ("up next") lines are drawn only when an item has nothing else.
// With "Faint second lines" on, the lines not chosen are drawn as pale threads
// (no arrow, gentle pull) instead of being left out.
// Dot sizes don't depend on this: they always count engaged discoveries.
let GRAPH_LINES = "first";
let SHOW_FAINT = false;
function graphLineEntries(entries) {
  if (GRAPH_LINES === "all" || entries.length <= 1) return new Set(entries);
  const key = (s) => (String(s).toLowerCase() === "pre-2022" ? -Infinity : dayKey(s));
  const earliest = (list, dateOf) => {
    const dated = list.filter((d) => dateOf(d));
    if (!dated.length) return null;
    return dated.reduce((best, d) => (key(dateOf(d)) < key(dateOf(best)) ? d : best));
  };
  const first = (d) => d.awareDate || d.engagedDate;
  const pick = (GRAPH_LINES === "engaged" && earliest(entries, (d) => d.engagedDate))
    || earliest(entries, first)
    || entries[0];   // all undated: the first "up next" line
  return new Set([pick]);
}

function buildDiscovery(data) {
  const byId = new Map(data.nodes.map((n) => [n.id, n]));
  const included = new Map();  // graph node id -> node object
  const links = [];
  const ledTo = new Map();     // source node id -> [{ to, note }]

  const include = (id) => {
    if (!included.has(id)) included.set(id, { ...byId.get(id), growth: 0 });
    return included.get(id);
  };

  const consciousnessOut = new Map();  // node id -> # direct "consciousness" (engaged) discovery children
  const engagedTo = new Map();         // node id -> ids it led to with an engaged discovery

  data.nodes.forEach((n) => {
    const entries = discoveredVia(n);
    if (!entries.length) return;
    include(n.id);  // every node with a discovered_via appears — orphan if all its entries are source-less
    // Which of this node's lines the graph draws (see GRAPH_LINES); the card
    // and the timeline always keep every line.
    const drawn = graphLineEntries(entries.filter((dv) => dv.source && dv.source !== n.id && byId.has(dv.source)));
    entries.forEach((dv) => {
      const src = dv.source;
      if (!src || src === n.id) return;  // source-less (or self): no edge, node stays as an orphan
      if (!byId.has(src)) {              // source isn't a defined node: skip (no magic hub)
        console.warn(`precursors: discovered_via source "${src}" on "${n.id}" is not a node; no edge drawn.`);
        return;
      }
      const note = dv.note || "";
      const thread = dv.thread || "";
      // One entry = one discovery event = one edge, whether it carries an
      // awareDate (just heard of it), an engagedDate (sat down with it), or both.
      // An engagedDate wins visually: the edge reads as "engaged" (solid) whenever
      // it's present, and only "aware" (dashed) when there's an awareDate alone.
      const engaged = !!dv.engagedDate;
      const strength = engaged ? "engaged" : "aware";
      include(src);
      // Lines not chosen for this view stay in as faint threads (no arrow,
      // gentle pull), so origins that meet stay together on the graph.
      links.push({ source: src, target: n.id, type: "discovery", directional: true, note, strength, faint: !drawn.has(dv) });
      // The source's "Led to" row shows the thread (the pull), not the story note.
      // One row per entry (per discovered thing) — never split by date.
      if (!ledTo.has(src)) ledTo.set(src, []);
      ledTo.get(src).push({ to: n.id, thread });
      // Only "consciousness" (engaged) discoveries count toward size — once per
      // entry that carries an engagedDate, even if it also carries an awareDate.
      if (engaged) {
        consciousnessOut.set(src, (consciousnessOut.get(src) || 0) + 1);
        if (!engagedTo.has(src)) engagedTo.set(src, []);
        engagedTo.get(src).push(n.id);
      }
    });
  });

  // Each source carries its direct "led to" list for the card's "Led to" section.
  ledTo.forEach((list, sourceId) => { included.get(sourceId).discoveryOut = list; });

  // growth = a node's own direct consciousness (engaged) out-degree, plus (one
  // hop) that of each work whose `creator` names this node. Drives node size
  // and the row "+N" badge.
  const authored = new Map();   // creator id -> [ids of their works]
  data.nodes.forEach((n) => {
    const c = creatorNodeOf(n, data.nodes);
    if (!c) return;
    if (!authored.has(c.id)) authored.set(c.id, []);
    authored.get(c.id).push(n.id);
  });
  included.forEach((node, id) => {
    let g = consciousnessOut.get(id) || 0;
    // A work's discoveries count toward its author, except the author
    // themself (Pickpocket led to Bresson; that mustn't count as Bresson
    // leading somewhere).
    (authored.get(id) || []).forEach((workId) => {
      g += (engagedTo.get(workId) || []).filter((t) => t !== id).length;
    });
    node.growth = g;
  });

  // Second lines are drawn faintly only when "Faint second lines" is on;
  // otherwise they're left out.
  const drawn = links.filter((l) => SHOW_FAINT || !l.faint);

  // Islands (a group of islandMaxSize items or fewer, not linked to anything
  // else) are left off the graph so it stays one readable web. They still
  // appear in the Timeline, the List and on cards. They're judged on the lines
  // actually drawn: with First contact, a group joined to the rest only by a
  // second line is an island too, since nothing on screen links it.
  const adj = new Map([...included.keys()].map((id) => [id, []]));
  drawn.forEach((l) => { adj.get(l.source).push(l.target); adj.get(l.target).push(l.source); });
  const hidden = new Set(), seen = new Set();
  included.forEach((_, start) => {
    if (seen.has(start)) return;
    const group = [start], stack = [start];
    seen.add(start);
    while (stack.length) {
      adj.get(stack.pop()).forEach((next) => {
        if (!seen.has(next)) { seen.add(next); group.push(next); stack.push(next); }
      });
    }
    if (!showIslands && group.length <= islandMaxSize) group.forEach((id) => hidden.add(id));
  });

  return {
    nodes: [...included.values()].filter((n) => !hidden.has(n.id)),
    links: drawn.filter((l) => !hidden.has(l.source)),
  };
}
// Largest group that still counts as an island (the "Island size" slider).
let islandMaxSize = 4;
// Unticking "Hide islands" at the top of the Tuning panel puts them back
// (see initTuningPanel).
let showIslands = false;

// --- rendering ------------------------------------------------------------

// A node is a "hub" once its downstream influence (out-degree) reaches the
// tunable cutoff; anything below is a "leaf". A fixed cutoff (not a rank) means
// equally-sized nodes always fall on the same side of the line.
function isHub(d) {
  return (d.growth || 0) >= TUNING.hubThreshold;
}

// Node size: every node grows from the shared base by its downstream influence
// (out-degree, uncapped), so more-influential nodes read as larger — leaves
// included. Leaves and hubs each have their own per-connection growth step
// (leafStep / growthStep), so the two tiers can be tuned independently.
function nodeRadius(d) {
  const step = isHub(d) ? TUNING.growthStep : TUNING.leafStep;
  return TUNING.nodeBase + (d.growth || 0) * step;
}

// Label font size and truncation width, per tier, in *screen* px. Labels are drawn at this fixed font size
// and shrunk/grown as a whole with a scale(1/zoom) transform (see
// positionLabels). Changing font-size every frame instead makes the browser
// re-snap glyph widths, so labels shimmer while the camera moves.
function labelPx(d) { return isHub(d) ? TUNING.hubFont : TUNING.leafFont; }
function labelMaxPx(d) { return isHub(d) ? TUNING.hubMaxLabelWidth : TUNING.leafMaxLabelWidth; }

// Collision radius for the layout. Hub labels sit centred on the hub and are
// usually much wider than its circle, so a hub claims room for half its label
// width too; otherwise two hubs settle close enough that their names collide.
function collideRadius(d) {
  const r = nodeRadius(d) + TUNING.collidePad;
  if (!isHub(d)) return r;
  const w = measureTextWidth(truncateLabel(graphLabel(d), labelPx(d), labelMaxPx(d)), labelPx(d)) * 1.03;   // small margin (labels are regular weight)
  return Math.max(r, w / 2 + 10);
}

// Label tiers each have their own reveal threshold: a label shows on hover, or
// once its on-screen radius (size × zoom) clears the tier's threshold. Hubs
// default to 0 (always shown); leaves reveal as you zoom in.
// A name shows once its dot is big enough on screen — measured relative to
// the normal (fitted) view, not raw pixels, so a phone (where the whole graph
// is drawn small) shows the same names as a laptop. At the normal view a dot
// counts as its radius × LABEL_REF_SCALE; zooming in or out scales that.
const LABEL_REF_SCALE = 0.25;
function labelVisible(d) {
  const thr = isHub(d) ? TUNING.hubLabelThreshold : TUNING.leafLabelThreshold;
  const size = nodeRadius(d) * (currentScale / (lastFitScale || 1)) * LABEL_REF_SCALE;
  return d.__hover === true || size >= thr;
}
// Re-run label placement (hover/selection/thread changes alter which labels win
// a contested spot), which also applies each label's opacity.
function updateLabelVisibility() {
  const sel = labelLayer.selectAll("text.node-label");
  positionLabels(sel.data(), sel);
}

// Heard of it but not engaged with it yet: it has an aware date somewhere and
// no engaged date anywhere. Shown grey + italic in the Graph and List (the
// Timeline does the same for its aware dots).
function isAwareOnly(n) {
  const dvs = discoveredVia(n || {});
  return dvs.some((d) => d.awareDate) && !dvs.some((d) => d.engagedDate);
}

// A label like "Le Samouraï (1967)": the title in ink, the year smaller and
// grey, so the date reads as a quiet aside. (A shortened "…" label stays plain.)
function setLabelText(sel, text) {
  sel.text(null);
  const m = /^(.*\S)\s+(\(\d{4}\))$/.exec(text);
  if (!m) { sel.text(text); return; }
  sel.append("tspan").text(m[1] + " ");
  sel.append("tspan").attr("class", "label-year").text(m[2]);
}

// Re-apply label text/size/width/position in place (no simulation restart), so
// font/width/threshold tuning updates the labels without moving the layout.
function refreshLabels() {
  const sel = labelLayer.selectAll("text.node-label");
  sel.each(function (d) { setLabelText(d3.select(this), truncateLabel(graphLabel(d), labelPx(d), labelMaxPx(d))); })
     .style("font-size", (d) => labelPx(d) + "px")
     .style("font-weight", "400");   // hubs stand out by size, not bold
  positionLabels(sel.data(), sel);
}

// Dot styling, shared by the first render and live tuning. Every dot takes its
// category's colour (see the categories block in precursors.txt):
//   normal      → solid
//   hub         → bigger, pale fill inside a solid ring
//   aware only  → empty circle (heard of it, not yet got into it)
// `sel` is the node <g> selection.
function styleDots(sel) {
  const aware = (d) => isAwareOnly(nodeById[d.id] || d);
  sel.select("circle.node-dot")
    .attr("r", nodeRadius)
    .style("fill", (d) => isHub(d) ? `color-mix(in srgb, ${nodeColor(d)} 22%, var(--bg))`
      : aware(d) ? "var(--bg)"
      : nodeColor(d))
    .style("stroke", (d) => isHub(d) || aware(d) ? nodeColor(d) : `color-mix(in srgb, ${nodeColor(d)} 75%, black)`)
    .style("stroke-width", (d) => (isHub(d) ? 2.5 : aware(d) ? 1.5 : 1))
    .style("stroke-dasharray", null);
}

// Re-apply node/link/label appearance in place, without rebuilding the graph or
// restarting the force simulation — so tuning visual knobs never shifts the
// layout. Only the true force knobs (see LAYOUT_KEYS) trigger a re-layout.
function refreshVisuals() {
  nodeLayer.selectAll("g.node")
    .attr("class", (d) => `node${isHub(d) ? " is-hub" : ""}`)
    .call(styleDots);
  linkLayer.selectAll("line.link")
    .style("stroke-width", (d) => (d.directional ? TUNING.linkWidth + 0.6 : TUNING.linkWidth));
  refreshLabels();
}

// Measure a string's rendered width (world units) at a given font size, using an
// offscreen canvas with the site's sans stack. Cached context, so it's cheap.
const _measureCtx = document.createElement("canvas").getContext("2d");
function measureTextWidth(s, fs) {
  _measureCtx.font = `${fs}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`;
  return _measureCtx.measureText(s).width;
}

// Cut a label to `max` *pixels* (not characters) with an ellipsis, trimming from
// the end until it fits. The full, untruncated name shows in the detail card.
function truncateLabel(s, fs, max) {
  s = String(s);
  if (measureTextWidth(s, fs) <= max) return s;
  let out = s;
  while (out.length > 1 && measureTextWidth(out + "…", fs) > max) {
    out = out.slice(0, -1);
  }
  return out.trimEnd() + "…";
}

// The label as drawn in the graph: always the full name (people's names are
// never shortened to initials). Long labels still truncate with "…".
function graphLabel(d) {
  return String(d.label || "");
}

// The line color for an edge: its line type's color, or the neutral
// "thematic" color for an untyped connection.
function edgeColor(d) {
  if (d.type && RELATIONSHIP_TYPES[d.type]) return RELATIONSHIP_TYPES[d.type].color;
  return "var(--rel-discovery)";
}

// The hover label for a typed connection. Discovery edges read by strength —
// "Engagement" (engaged) vs "Awareness" (aware) — matching the legend.
function edgeLabel(d) {
  if (d.type === "discovery") return d.strength === "aware" ? "Awareness" : "Engagement";
  return d.type && RELATIONSHIP_TYPES[d.type] ? RELATIONSHIP_TYPES[d.type].label : "";
}

// Whether an edge is drawn dashed: "aware" discovery
// edges (a weaker, "just heard of it" link) — same dashed style for both.
function edgeDashed(d) {
  if (d.strength === "aware") return true;
  return !!(d.type && RELATIONSHIP_TYPES[d.type] && RELATIONSHIP_TYPES[d.type].dashed);
}

// Where a directional line should stop: the target node's centre pulled back by
// its radius (plus a gap), leaving room for the arrowhead at the node's edge.
function edgeEnd(d) {
  const gap = nodeRadius(d.target) + 3;
  const dx = d.target.x - d.source.x;
  const dy = d.target.y - d.source.y;
  const dist = Math.hypot(dx, dy) || 1;
  return { x: d.target.x - (dx / dist) * gap, y: d.target.y - (dy / dist) * gap };
}


// --- node detail card ------------------------------------------------------
// Click a node to open a persistent card with its full details. It's a plain
// surface floated in the graph's corner (quiet style: thin dividers, no shadow)
// and doesn't capture events over the rest of the graph, so the graph stays
// pannable/hoverable around it. Escape or the × dismisses it; clicking the same
// node toggles it shut.

// The creator node (author/director) for this work, or null when its
// `creator` is just a name with no node of its own.
function creatorOf(node) {
  return creatorNodeOf(node, rawData.nodes);
}

// The label for a work's creator, decided by the *work's* kind (not the maker's).
// One place to extend later (e.g. album → "Musician").
function creatorRole(kind) {
  return kind === "film" ? "Director" : "Author";
}
// The short credit prefix for a role — "dir." for a Director, "by" otherwise.
function creatorCredit(role) {
  return role === "Director" ? "dir." : "by";
}

// The creator for a node: the creator node if `creator` matches one, else the
// plain `creator` string. Either way the role comes
// from this work's kind (see creatorRole). Returns { name, role } or null.
function creatorInfo(node) {
  const role = creatorRole(node.kind);
  const creatorNode = creatorOf(node);
  if (creatorNode) return { name: creatorNode.label, role };
  if (typeof node.creator === "string" && node.creator.trim()) return { name: node.creator.trim(), role };
  return null;
}

// How many items a card list shows before "Show all (N)".
const CARD_LIST_CAP = 3;
// "Show all (N)" / "Show less" on a card list: toggles the hidden extra items.
detail.addEventListener("click", (e) => {
  const btn = e.target.closest(".detail-more");
  if (!btn) return;
  const open = btn.parentElement.classList.toggle("is-expanded");
  btn.textContent = open ? "Show less" : `Show all (${btn.dataset.total})`;
});

// Every connection touching this node, from either end (a connection is written
// on one item but belongs to both), merged per other item:
// [{ other, notes, date }] — date is the earliest optional connection date.
function connectedTo(node) {
  const byOther = new Map();
  const add = (otherId, note, date) => {
    const other = nodeById[otherId];
    if (!other || other.id === node.id) return;
    if (!byOther.has(other.id)) byOther.set(other.id, { other, notes: [], date: "" });
    const e = byOther.get(other.id);
    if (note && !e.notes.includes(note)) e.notes.push(note);
    if (date && (!e.date || date < e.date)) e.date = date;
  };
  (node.connections || []).forEach((c) => add(c.to, c.note, c.date));
  rawData.nodes.forEach((n) => (n.connections || []).forEach((c) => { if (c.to === node.id) add(n.id, c.note, c.date); }));
  return [...byOther.values()];
}

// Capitalize the first letter, leaving the rest as written.
function capFirst(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

// Threads are written in sentence case in precursors.txt ("Existential fiction",
// "Robert Mitchum"). Two spellings that differ only in capitals or spacing are
// the SAME thread: threadKey() is what gets compared, and threadName() is how a
// thread is always shown — its first spelling in the data, first letter capped.
function threadKey(t) {
  return String(t || "").trim().replace(/\s+/g, " ").toLowerCase();
}
let threadSpellings = null;   // key -> first spelling seen in the data
let threadSpellingsFor = null;
function threadName(t) {
  if (threadSpellingsFor !== rawData) {
    threadSpellings = new Map();
    (rawData && rawData.nodes ? rawData.nodes : []).forEach((n) =>
      discoveredVia(n).forEach((d) => {
        if (d.thread && !threadSpellings.has(threadKey(d.thread))) {
          threadSpellings.set(threadKey(d.thread), String(d.thread).trim().replace(/\s+/g, " "));
        }
      }));
    threadSpellingsFor = rawData;
  }
  return capFirst(threadSpellings.get(threadKey(t)) || String(t || "").trim());
}

// A thread name rendered as a bold, clickable link — clicking (or Enter/Space)
// selects that thread, highlighting it in the graph just like the thread menu.
function threadLink(thread) {
  const label = escapeHTML(threadName(thread));
  return `<span class="detail-thread-link" data-thread="${escapeHTML(threadName(thread))}" role="button" tabindex="0" title="Highlight the ${label} thread">${label}</span>`;
}

// The "↳ Thread: X" sub-line, shown under a source's "Led to" rows. The ↳ is
// nudged up in CSS so it aligns with the text.
// Each row's own thread, on its own line under the name (lined up with it).
function threadLine(thread) {
  if (!thread) return "";
  return `<div class="detail-conn-thread">Thread: ${threadLink(thread)}</div>`;
}

// One connection row: relationship label (coloured to match its edge) with a
// direction glyph for directional types, the other node's name, and any note.
function connectionRowHTML(c) {
  const t = c.rel && RELATIONSHIP_TYPES[c.rel];
  const relLabel = t ? t.label : "Connection";
  const relColor = t ? t.color : "var(--rel-discovery)";
  // Directional types get an arrow; a typed non-directional one (thematic) gets
  // a dash to mark the symmetric link, mirroring the arrow's slot.
  const glyph = t ? (t.directional ? (c.dir === "out" ? " →" : " ←") : " —") : "";
  // For outgoing links, show how much the target influenced on its own — this is
  // the same downstream count that rolls up into this node's "outgoing" total
  // (e.g. an authored work's own influence), so the number is explained without
  // listing every derivative. Shown on the relationship row.
  const onward = c.dir === "out" ? (growthById[c.other.id] || 0) : 0;
  // After the title: the target's own downstream count. Both modes prefix it with
  // an arrow — Connections = downstream influence, Discovery = onward discoveries.
  const onwardText = `→ ${onward}`;
  const onwardTitle = `leads to ${onward} more discover${onward === 1 ? "y" : "ies"} downstream`;
  // Discovery rows drop the "Discovery →" relationship prefix — it's redundant
  // under the "Led to N discoveries" heading — and instead show the name itself
  // in the discovery blue + bold (see .detail-conn.is-discovery in the CSS).
  const isDiscovery = c.rel === "discovery";
  let html = `<div class="detail-conn${isDiscovery ? " is-discovery" : ""}">`;
  // The relationship label + the name together are the link (opens the other
  // node's card). The "→N" badge and any sub-lines stay outside it, so only the
  // relationship + name is clickable — not the trailing count.
  html += `<span class="detail-conn-main" data-node-id="${escapeHTML(c.other.id)}" role="button" tabindex="0" title="Open ${escapeHTML(c.other.label)}">`;
  if (!isDiscovery) html += `<span class="detail-conn-rel" style="color:${relColor}">${escapeHTML(relLabel)}${glyph}</span>`;
  // Names wear their category's colour (same as their dot on the graph/timeline).
  html += `<span class="detail-conn-name" style="color:${nodeColor(c.other)}">${escapeHTML(c.other.label)}</span>`;
  html += `</span>`;
  // The onward marker sits after the link, not part of it.
  if (onward) html += ` <span class="detail-conn-onward" title="${escapeHTML(onwardTitle)}">${onwardText}</span>`;
  // Discovery rows show the thread (the pull); Connections rows show the
  // connection note. (A row only ever carries one of the two.)
  html += threadLine(c.thread);
  if (c.note) html += `<div class="detail-conn-note">${escapeHTML(c.note)}</div>`;
  html += `</div>`;
  return html;
}

// The card's list section: "Led to" (the node's outgoing discovery edges).
// Returns { rows, label }. The "+N" on a row = that node's own onward
// discoveries; the list is ordered by it, most-downstream first.
function onwardOf(c) {
  return c.dir === "out" ? (growthById[c.other.id] || 0) : 0;
}
function byOnwardDesc(a, b) {
  return onwardOf(b) - onwardOf(a);
}
function cardConnections(node) {
  // discoveryOut is computed for items on the graph; an item left off it (a
  // small unlinked group) gets the same list straight from the data.
  const out = node.discoveryOut || rawData.nodes.flatMap((n) =>
    discoveredVia(n).filter((d) => d.source === node.id).map((d) => ({ to: n.id, thread: d.thread || "" })));
  const rows = out
    .map((d) => ({ other: nodeById[d.to], rel: "discovery", thread: d.thread || "", dir: "out" }))
    .filter((r) => r.other)
    .sort(byOnwardDesc);
  return { rows, label: `Led to (${rows.length})` };
}

function openDetail(node, event, skipCamera) {
  detailNodeId = node.id;
  // On phones the panel is hidden until something is selected (see CSS); show
  // it before any camera move so size() already accounts for its width.
  if (graphArea) graphArea.classList.add("has-detail");

  // Header block: kind as a small uppercase eyebrow above the serif title, then
  // the creator as a byline on its own line, then a hairline before the meta.
  let head = `<button type="button" class="detail-close" aria-label="Close detail">×</button>`;
  if (node.kind) head += `<div class="detail-eyebrow">${escapeHTML(node.kind)}</div>`;
  head += `<h2 class="detail-title">${escapeHTML(node.label)}</h2>`;
  const creator = creatorInfo(node);
  if (creator) {
    head += `<div class="detail-byline">${creatorCredit(creator.role)} ${escapeHTML(creator.name)}</div>`;
  }

  // Everything below the header goes in a scrollable body, so the header stays
  // fixed while the content fills (and scrolls within) the panel's height.
  let body = "";

  // "Discovered via" section. One
  // entry reads as a single line; more than one becomes a small list (same
  // pattern as Posts). A source-less entry shows an em-dash; its note still
  // explains the untraceable origin.
  const dvs = discoveredVia(node);
  // A discovery source is just a node: when it resolves to one, its label
  // becomes a button that opens its card; an unknown id stays plain text.
  const dvLabel = (d) => {
    if (!d.source) return "—";
    const other = nodeById[d.source];
    if (!other) return escapeHTML(humanizeId(d.source));
    const label = escapeHTML(other.label);
    return `<span class="detail-source-link" style="color:${nodeColor(other)}" data-node-id="${escapeHTML(d.source)}" role="button" tabindex="0" title="Open ${label}">${label}</span>`;
  };
  // The date rides inline on the "Discovered via" (source) line; only the thread
  // drops to its own line below. The engaged date shows bare (the usual reading);
  // an aware date is labelled "Aware <date>" (no colon) so the distinction reads
  // as text on the card (the graph edge's dash style isn't visible from here).
  // With both, in time order with an arrow: heard of it, then got to it.
  // Every card uses this one row shape (one source or several):
  //   both        → "· Aware 2023 → Apr 2026"
  //   engaged only→ "· Apr 2026"
  //   aware only  → "· Aware 2024"
  // The leading separator "·" is glued to the source with a non-breaking space, so
  // a wrapped date drops to the next line WITHOUT the dot ever starting the line;
  // the date itself is one nowrap unit (see CSS). Empty when the entry carries no
  // date / no thread.
  const dvDate = (d) => {
    const parts = [];
    if (d.awareDate) parts.push(`Aware ${escapeHTML(formatDiscoveryDate(d.awareDate))}`);
    if (d.engagedDate) parts.push(escapeHTML(formatDiscoveryDate(d.engagedDate)));
    return parts.length ? `&nbsp;· <span class="detail-dv-date">${parts.join(" → ")}</span>` : "";
  };
  // A note is a pull-quote whose bar takes the colour of the source it's about.
  const dvNote = (d) => {
    const src = d.source && nodeById[d.source];
    const bar = src ? ` style="border-left-color:${nodeColor(src)}"` : "";
    return `<div class="detail-meta-note"${bar}>${escapeHTML(d.note)}</div>`;
  };
  // Thread rides inline too, same rules as the date: a nowrap unit whose leading
  // "·" is glued to the preceding text, so it wraps whole and never leads a line.
  const dvThread = (d) => (d.thread ? `&nbsp;· <span class="detail-dv-thread">Thread: ${threadLink(d.thread)}</span>` : "");
  // Hairline separating the title block from the metadata (Discovery only — in
  // Connections the connections section's own top border does the separating).
  if (dvs.length) head += `<hr class="detail-rule">`;
  // Every card uses the same "DISCOVERED VIA" section (like "LED TO" and
  // "POSTS"), one row per source — a single source is just a one-row list.
  if (dvs.length) {
    // "Discovered via": one row per source, oldest first. The label says what
    // the row is —
    //   • a row with a source: "Discovered via <source>" ("Aware via <source>"
    //     when it was only heard of — then the date drops its "Aware"), its
    //     dates on their own smaller line, then its thread and note;
    //   • a row with no source: just its date ("Aware Feb 14, 2023"), or
    //     "Discovered Aug 2023" when it's an engaged date.
    const firstDate = (d) => [d.awareDate, d.engagedDate].filter(Boolean).sort()[0] || "9999";
    const label = (t) => `<span class="detail-meta-label">${t}</span> `;
    const row = (d) => {
      const dates = dvDate(d).replace(/^&nbsp;·\s*/, "");
      let li = `<li>`;
      if (d.source) {
        const heardOnly = d.awareDate && !d.engagedDate;
        // No date at all = pending: it pointed you toward this, but you haven't
        // got to it yet.
        const pending = !d.awareDate && !d.engagedDate;
        li += `<div class="detail-dv-name">${label(pending ? "Up next via" : heardOnly ? "Aware via" : "Discovered via")}${dvLabel(d)}</div>`;
        const when = heardOnly ? dates.replace(/(^|>)Aware /, "$1") : dates;   // the label already says "Aware"
        // Date and thread share one small line ("Nov 12, 2026 · Thread: Poetry").
        // The thread is a nowrap unit with its "·" glued to the date, so if the
        // line is too long the whole thread drops to the next line.
        const thread = d.thread ? `<span class="detail-dv-thread">Thread: ${threadLink(d.thread)}</span>` : "";
        const sub = when && thread ? `${when}&nbsp;· ${thread}` : (when || thread);
        if (sub) li += `<div class="detail-dv-when detail-dv-sub">${sub}</div>`;
      } else if (dates) {
        li += `<div class="detail-dv-name">${d.awareDate ? "" : label("Discovered")}<span class="detail-dv-when">${dates}</span></div>`;
        li += threadLine(d.thread);
      } else {
        li += threadLine(d.thread);
      }
      if (d.note) li += dvNote(d);
      return li + `</li>`;
    };
    const items = dvs.slice().sort((a, b) => firstDate(a).localeCompare(firstDate(b))).map(row).join("");
    body += `<div class="detail-discovered"><ul class="detail-dv-list">${items}</ul></div>`;
  }

  // Card lists (Led to, Connections, Posts) show their first CARD_LIST_CAP
  // items; the rest are hidden behind a "Show all (N)" toggle, so one long
  // list never pushes the sections below it out of sight.
  const capped = (items) => items.map((html, i) =>
    i < CARD_LIST_CAP ? html : html.replace(/^<(\w+) class="/, '<$1 class="is-extra ').replace(/^<li>/, '<li class="is-extra">'));
  const moreButton = (n) => n > CARD_LIST_CAP
    ? `<button type="button" class="detail-more" data-total="${n}">Show all (${n})</button>` : "";

  // "Led to" — what this item led you to (see cardConnections).
  const { rows: conns, label: connLabel } = cardConnections(node);
  // Same heading format as "Connections (N)" and "Posts (N)", even for one.
  if (conns.length) {
    body += `<div class="detail-conn-section">` +
            `<div class="detail-section-label">${connLabel}</div>` +
            `<div class="detail-connections">${capped(conns.map(connectionRowHTML)).join("")}</div>` +
            moreButton(conns.length) +
            `</div>`;
  }

  // Connected to — the node's connections, written on either end (a connection
  // has no direction: it shows on both items' cards), each with its note.
  const linked = connectedTo(node);
  if (linked.length) {
    // Same row format as the "Discovered via" list above: the name in its
    // category colour, then the note as a quote bar in that colour.
    // An optional connection date (when you noticed it) rides after the name,
    // styled like a discovery row's date.
    const rows = linked.map(({ other, notes, date }) =>
      `<li><div class="detail-dv-name">` +
        `<span class="detail-source-link" style="color:${nodeColor(other)}" data-node-id="${escapeHTML(other.id)}" role="button" tabindex="0" title="Open ${escapeHTML(other.label)}">${escapeHTML(other.label)}</span>` +
        (date ? `&nbsp;· <span class="detail-dv-date">${escapeHTML(formatDiscoveryDate(date))}</span>` : "") +
      `</div>` +
      notes.map((n) => `<div class="detail-meta-note" style="border-left-color:${nodeColor(other)}">${escapeHTML(n)}</div>`).join("") +
      `</li>`);
    body += `<div class="detail-connected"><div class="detail-section-label">Connections (${linked.length})</div>` +
            `<ul class="detail-dv-list">${capped(rows).join("")}</ul>${moreButton(linked.length)}</div>`;
  }

  // Posts — every post whose workId matches this node's id (the node id IS the
  // work identifier; posts point back to it via their own data-only workId, a
  // single id or an array of them — a post can belong to several works),
  // newest first, each a link to the post.
  const matchedPosts = allPosts
    .filter((p) => !isDraft(p))   // drafts stay private: never listed on a card
    .filter((p) => Array.isArray(p.workId) ? p.workId.includes(node.id) : p.workId === node.id)
    .slice()
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  if (matchedPosts.length) {
    const items = matchedPosts.map((p) =>
      `<li><a class="detail-post-link" href="post.html?id=${encodeURIComponent(p.id)}" target="_blank" rel="noopener" title="${escapeHTML(p.title)}">${escapeHTML(p.title)}</a></li>`
    );
    body += `<div class="detail-posts"><div class="detail-section-label">Posts (${matchedPosts.length})</div>` +
            `<ul class="detail-post-list">${capped(items).join("")}</ul>${moreButton(matchedPosts.length)}</div>`;
  }

  // Fixed footer under the scrolling body: "See in  Timeline  Graph  List",
  // jumping to this item in another view. CSS hides the view you're already in.
  // No "Graph" link for an item left off the graph (a small island).
  const onGraph = !simulation || simulation.nodes().some((n) => n.id === node.id);
  const foot = `<div class="detail-foot"><span class="detail-foot-label">See in</span>` +
    `<button type="button" class="detail-goto" data-goto="timeline">Timeline</button>` +
    (onGraph ? `<button type="button" class="detail-goto" data-goto="graph">Graph</button>` : "") +
    `<button type="button" class="detail-goto" data-goto="list">List</button>` +
    `</div>`;
  detail.innerHTML = head + `<div class="detail-body">${body}</div>` + foot;
  // Soft fade at the bottom edge while there's more to scroll to, so a section
  // cut off by the panel's edge reads as "scroll for more" rather than clipped.
  const bodyEl = detail.querySelector(".detail-body");
  const syncFade = () => bodyEl.classList.toggle("has-more", bodyEl.scrollTop + bodyEl.clientHeight < bodyEl.scrollHeight - 2);
  bodyEl.addEventListener("scroll", syncFade, { passive: true });
  requestAnimationFrame(syncFade);

  // The header stays fixed; the body fills the panel height and its connections
  // list scrolls (CSS). The panel is docked, so there's no positioning to do.

  // Recenter on the node when its card opens (skipped when the caller drives the
  // camera, e.g. a thread selection). A direct graph click zooms to a fixed
  // level a little above the base fit (absolute floor — first click nudges in,
  // later clicks don't add more); following a connection from the card zooms in
  // to at least PAN_ZOOM so the next node reads up close.
  if (!skipCamera && node.x != null && node.y != null) {
    const curK = d3.zoomTransform(svg.node()).k;
    const clickZoom = Math.max(curK, lastFitScale * DIRECT_ZOOM_FACTOR);
    panToNode(node, true, event ? clickZoom : Math.max(curK, PAN_ZOOM));
  }

  detail.querySelector(".detail-close").addEventListener("click", closeDetail);
  updateNodeSelection();
}

// Empty-state shown in the docked panel when nothing is selected.
function renderPlaceholder() {
  if (!detail) return;
  detail.innerHTML = `<div class="detail-placeholder">Select a node to see how it connects.</div>`;
}

// "Close" = deselect. The panel is permanent (docked), so this just clears the
// selection and drops back to the placeholder — nothing is hidden. `immediate`
// is kept for existing callers but no longer changes anything.
function closeDetail(immediate) {
  if (!detail) return;
  detailNodeId = null;
  if (graphArea) graphArea.classList.remove("has-detail");
  renderPlaceholder();
  updateNodeSelection();
}
renderPlaceholder();   // start empty

// Highlight the node whose card is open (a gentle scale-up — see CSS), and clear
// it from every other node.
function updateNodeSelection() {
  nodeLayer.selectAll("g.node").classed("is-selected", (d) => d.id === detailNodeId);
  applyFocus();
  if (typeof timelinePaint === "function") timelinePaint();   // timeline view's chain highlight
}

// Click a node to open its card near the cursor; clicking it again dismisses it.
function toggleDetail(node, event) {
  if (detailNodeId === node.id) closeDetail();
  else openDetail(node, event);
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && detail) closeDetail();
});

if (detail) {
  // Clicking a connection row (or a linked discovery source) opens that node in
  // the docked panel. Delegated once here since the panel's innerHTML is rebuilt
  // on every open. Enter/Space activate keyboard focus too.
  const openLinked = (el) => {
    const id = el.getAttribute("data-node-id");
    // Resolve the built view node (it carries growth / discoveryOut that the raw
    // node from nodeById doesn't), so the opened card renders in full.
    const other = (simulation ? simulation.nodes().find((n) => n.id === id) : null) || nodeById[id];
    if (other) openDetail(other);   // no event → pan the camera to trace to it
  };
  // Clicking a thread name selects that thread (highlights it in the graph, same
  // as the thread menu). Checked before the node link so a thread sub-line inside
  // a row never falls through to opening a node.
  detail.addEventListener("click", (e) => {
    const go = e.target.closest(".detail-goto");
    if (go) {
      const id = detailNodeId;
      const where = go.dataset.goto;
      if (where === "list") { showInList(id); return; }
      setView(where);
      if (where === "graph") {
        const node = (simulation ? simulation.nodes().find((n) => n.id === id) : null) || nodeById[id];
        if (node) openDetail(node);   // re-pans the camera to it
      } else if (where === "timeline" && typeof timelineReveal === "function") {
        timelineReveal(id);           // scroll the timeline to it
      }
      return;
    }
    const threadEl = e.target.closest("[data-thread]");
    if (threadEl && detail.contains(threadEl)) { selectThread(threadEl.getAttribute("data-thread")); return; }
    const link = e.target.closest("[data-node-id]");
    if (link && detail.contains(link)) openLinked(link);
  });
  detail.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const threadEl = e.target.closest("[data-thread]");
    if (threadEl && detail.contains(threadEl)) { e.preventDefault(); selectThread(threadEl.getAttribute("data-thread")); return; }
    const link = e.target.closest("[data-node-id]");
    if (link && detail.contains(link)) { e.preventDefault(); openLinked(link); }
  });
}

function render() {
  closeDetail(true);  // node objects are rebuilt here; drop any stale open card at once

  const graph = buildDiscovery(rawData);

  const { w, h } = size();
  autoFit = true;  // reframe this fresh layout as it settles
  // Hide labels while a fresh layout settles: the camera is still zooming out,
  // so constant-size labels would flash on, jump around, then blink off.
  // They fade in once the layout has mostly settled (see the tick handler).
  labelsSettled = false;
  labelLayer.style("transition", "none").style("opacity", 0);

  // Count each node's connections in this view (edges touching it), for the
  // hover card. Done now, while link endpoints are still plain ids.
  const degree = new Map();
  graph.links.forEach((l) => {
    const s = idOf(l.source), t = idOf(l.target);
    degree.set(s, (degree.get(s) || 0) + 1);
    degree.set(t, (degree.get(t) || 0) + 1);
  });
  graph.nodes.forEach((n) => { n.degree = degree.get(n.id) || 0; });

  // Expose this view's growth by id so the detail card (whose rows resolve
  // through nodeById → raw nodes) can show each target's own downstream count.
  growthById = {};
  graph.nodes.forEach((n) => { growthById[n.id] = n.growth || 0; });

  // Seed positions from the cache (or the center) so the layout doesn't jump
  // when toggling modes.
  graph.nodes.forEach((n) => {
    const cached = posCache.get(n.id);
    if (cached) { n.x = cached.x; n.y = cached.y; }
    else { n.x = w / 2 + (Math.random() - 0.5) * 80; n.y = h / 2 + (Math.random() - 0.5) * 80; }
  });

  // --- links ---
  const link = linkLayer.selectAll("line.link")
    .data(graph.links, linkKey);
  link.exit().remove();
  const linkEnter = link.enter().append("line").attr("class", "link");
  const linkAll = linkEnter.merge(link)
    .attr("class", (d) => (d.faint ? "link is-faint" : "link"))
    .attr("marker-end", (d) => (d.directional && !d.faint ? `url(#arrow-${d.type})` : null))
    .style("stroke", edgeColor)
    // Faint = a second way an item came to you (see GRAPH_LINES): a pale
    // thread with no arrow, so the main line into each item reads first.
    .style("stroke-opacity", (d) => (d.faint ? 0.16 : d.type ? 0.85 : 0.4))
    .style("stroke-width", (d) => (d.directional ? TUNING.linkWidth + 0.6 : TUNING.linkWidth))
    .style("stroke-dasharray", (d) => (edgeDashed(d) ? "5 4" : null));

  // Discovery lines fade from the source's category colour to the target's
  // (same as the Timeline), with the arrowhead in the target's colour. Each
  // line gets its own gradient, kept in line with it on every tick.
  defs.selectAll("linearGradient.link-grad, marker.cat-arrow").remove();
  const catArrow = new Map();   // colour -> marker id
  const arrowFor = (color) => {
    if (!catArrow.has(color)) {
      const id = `arrow-cat-${catArrow.size}`;
      defs.append("marker").attr("class", "cat-arrow").attr("id", id)
        .attr("viewBox", "0 0 10 10").attr("refX", 10).attr("refY", 5)
        .attr("markerWidth", 4).attr("markerHeight", 4)
        .attr("markerUnits", "strokeWidth").attr("orient", "auto")
        .append("path").attr("d", "M0,0 L10,5 L0,10 Z").style("fill", color);
      catArrow.set(color, id);
    }
    return catArrow.get(color);
  };
  linkAll.each(function (d, i) {
    d._grad = null;
    if (d.type !== "discovery") return;
    const sc = nodeColor(nodeById[idOf(d.source)] || {}), tc = nodeColor(nodeById[idOf(d.target)] || {});
    const g = defs.append("linearGradient").attr("class", "link-grad").attr("id", `link-grad-${i}`)
      .attr("gradientUnits", "userSpaceOnUse");
    g.append("stop").attr("offset", 0).style("stop-color", sc);
    g.append("stop").attr("offset", 1).style("stop-color", tc);
    d._grad = g;
    d3.select(this).style("stroke", `url(#link-grad-${i})`).attr("marker-end", d.faint ? null : `url(#${arrowFor(tc)})`);
  });

  // Transparent, thick hit lines so thin edges are still easy to hover.
  const hit = linkLayer.selectAll("line.link-hit")
    .data(graph.links, linkKey);
  hit.exit().remove();
  const hitAll = hit.enter().append("line")
    .attr("class", "link-hit")
    .style("stroke", "transparent")
    .style("stroke-width", 12)
    .merge(hit);

  // --- nodes ---
  const node = nodeLayer.selectAll("g.node")
    .data(graph.nodes, (d) => d.id);
  node.exit().remove();

  const nodeEnter = node.enter().append("g").attr("class", "node");
  nodeEnter.append("circle").attr("class", "node-dot");

  const nodeAll = nodeEnter.merge(node)
    .attr("class", (d) => `node${isHub(d) ? " is-hub" : ""}`)
    .call(styleDots);

  // Labels live in the top layer (not in the node groups) so they always paint in
  // front. Position (x/y/anchor) is set per tick by positionLabels.
  const label = labelLayer.selectAll("text.node-label").data(graph.nodes, (d) => d.id);
  label.exit().remove();
  const labelAll = label.enter().append("text").attr("class", "node-label").merge(label)
    .classed("is-aware-only", (d) => isAwareOnly(nodeById[d.id] || d));   // heard of, not yet engaged: grey italic
  labelAll
    .each(function (d) { setLabelText(d3.select(this), truncateLabel(graphLabel(d), labelPx(d), labelMaxPx(d))); })
    .style("fill", "var(--ink)")
    .style("font-family", "var(--font-sans)")
    .style("font-size", (d) => labelPx(d) + "px")
    .style("font-weight", "400");   // hubs stand out by size, not bold

  nodeAll
    // Hovering reveals the node's own label; clicking opens the detail panel.
    .on("mouseenter", (event, d) => { d.__hover = true; setHoverHighlight(d); })
    .on("mouseleave", (event, d) => { d.__hover = false; setHoverHighlight(null); })
    .on("click", (event, d) => { event.stopPropagation(); toggleDetail(d, event); })
    // clickDistance lets a tiny pointer jitter still register as a click (open the
    // card) rather than being swallowed as a drag gesture.
    .call(d3.drag()
      .clickDistance(6)
      .on("start", dragStart)
      .on("drag", dragMove)
      .on("end", dragEnd));

  // --- simulation ---
  // No containment wall: centering + repulsion keep a reasonable natural spread,
  // and the camera auto-fits to wherever the nodes actually settle.
  if (simulation) simulation.stop();
  simulation = d3.forceSimulation(graph.nodes)
    // Faint lines barely pull at all: they're drawn, but each origin keeps
    // its own tree shape and position.
    .force("link", d3.forceLink(graph.links).id((d) => d.id).distance(TUNING.linkDistance).strength((d) => (d.faint ? 0.005 : 0.5)))
    .force("charge", d3.forceManyBody().strength(TUNING.charge))
    .force("center", d3.forceCenter(w / 2, h / 2))
    // Gentle pull toward the middle. forceCenter only shifts the whole graph, so
    // without this a cluster with no links to the rest drifts far away and the
    // auto-fit has to zoom way out to keep it in frame.
    .force("x", d3.forceX(w / 2).strength(TUNING.gravity))
    .force("y", d3.forceY(h / 2).strength(TUNING.gravity))
    .force("collide", d3.forceCollide().radius(collideRadius))
    .force("labels", forceLabelSeparation())
    .on("tick", () => {
      linkAll
        .attr("x1", (d) => d.source.x).attr("y1", (d) => d.source.y)
        // Directional lines stop at the node's edge to make room for the arrow;
        // plain lines run to the centre (the node circle covers the join).
        .attr("x2", (d) => (d.directional ? edgeEnd(d).x : d.target.x))
        .attr("y2", (d) => (d.directional ? edgeEnd(d).y : d.target.y))
        .each((d) => { if (d._grad) d._grad.attr("x1", d.source.x).attr("y1", d.source.y).attr("x2", d.target.x).attr("y2", d.target.y); });
      hitAll
        .attr("x1", (d) => d.source.x).attr("y1", (d) => d.source.y)
        .attr("x2", (d) => d.target.x).attr("y2", (d) => d.target.y);
      nodeAll.attr("transform", (d) => {
        posCache.set(d.id, { x: d.x, y: d.y });
        return `translate(${d.x},${d.y})`;
      });
      positionLabels(graph.nodes, labelAll);
      if (autoFit) fitView(false);
      if (!labelsSettled && simulation.alpha() < LABEL_REVEAL_ALPHA) revealLabels();
    })
    // One more fit once it settles, in case the last tick lagged the final layout.
    .on("end", () => { if (autoFit) fitView(false); revealLabels(); });
  // Cool down about half as fast as d3's default (0.0228), so the layout gets
  // more ticks to untangle crossings before it freezes. Labels stay hidden
  // until it's mostly settled, so the longer settle isn't visible as motion.
  simulation.alphaDecay(0.012);
  // Run the first, most chaotic part of the layout instantly (before anything
  // is drawn), then animate only the final settle — so labels appear in about
  // a second instead of three.
  simulation.alpha(0.9).stop();
  simulation.tick(90);
  simulation.restart();

  renderLegend();
  applyFocus();   // also refreshes labels; re-derives the click/hover fade
}

// Place each node's label toward its most open side — the direction away from
// the surrounding crowd of nearby nodes/labels — rather than always fanning out
// from the centre. The open-space direction (d.__ldx/__ldy) is computed once per
// tick by forceLabelSeparation, reusing that scan; here we just read it. Falls
// back to the outward-from-centroid direction before the first scan has run.
// Focus highlight: light up one node and its direct neighbours, fade the rest
// (nodes, links and labels). The focus is the hovered node if any, else the node
// whose card is open — so a click keeps the fade while you read the card, and
// works on touch screens too. A thread / timeline fade (threadKeep) takes over
// from the click fade; hovering still works on top of it.
let hoverNode = null;
function setHoverHighlight(d) {
  hoverNode = d || null;
  applyFocus();
}
function applyFocus() {
  const focusId = hoverNode ? hoverNode.id : (threadKeep ? null : detailNodeId);
  hoverKeep = null; hoverNear = null;
  if (focusId !== null && focusId !== undefined &&
      nodeLayer.selectAll("g.node").filter((n) => n.id === focusId).size()) {
    const links = linkLayer.selectAll("line.link").data();
    // Ring 1: the focus + direct neighbours (fully lit).
    hoverKeep = new Set([focusId]);
    for (const l of links) {
      const s = idOf(l.source), t = idOf(l.target);
      if (s === focusId) hoverKeep.add(t);
      if (t === focusId) hoverKeep.add(s);
    }
    // Ring 2: neighbours of neighbours (partly faded, for context).
    hoverNear = new Set();
    for (const l of links) {
      const s = idOf(l.source), t = idOf(l.target);
      if (hoverKeep.has(s) && !hoverKeep.has(t)) hoverNear.add(t);
      if (hoverKeep.has(t) && !hoverKeep.has(s)) hoverNear.add(s);
    }
  }
  const ring = (id) => (!hoverKeep ? 0 : hoverKeep.has(id) ? 1 : hoverNear.has(id) ? 2 : 3);
  nodeLayer.selectAll("g.node")
    .classed("is-hover-near", (n) => ring(n.id) === 2)
    .classed("is-hover-dim", (n) => ring(n.id) === 3);
  linkLayer.selectAll("line.link")
    // Links touching the focus stay lit; links out to ring 2 are partly faded.
    .classed("is-hover-near", (l) => {
      if (!hoverKeep) return false;
      const s = idOf(l.source), t = idOf(l.target);
      return s !== focusId && t !== focusId && ring(s) <= 2 && ring(t) <= 2;
    })
    .classed("is-hover-dim", (l) => {
      if (!hoverKeep) return false;
      const s = idOf(l.source), t = idOf(l.target);
      return s !== focusId && t !== focusId && (ring(s) === 3 || ring(t) === 3);
    });
  // Lit lines draw over faded ones, and the focus's own lines over everything,
  // so faded lines that cross them pass underneath.
  if (hoverKeep) {
    linkLayer.selectAll("line.link.is-hover-near").raise();
    linkLayer.selectAll("line.link")
      .filter((l) => idOf(l.source) === focusId || idOf(l.target) === focusId)
      .raise();
  }
  svg.classed("has-focus", !!(hoverKeep || threadKeep));
  updateLabelVisibility();
}

function positionLabels(nodes, labelSel) {
  if (!nodes.length) return;
  let sx = 0, sy = 0;
  for (const n of nodes) { sx += n.x || 0; sy += n.y || 0; }
  const cx = sx / nodes.length, cy = sy / nodes.length;
  // Labels sit in their own top layer in *screen* coordinates, so each node's
  // world x/y goes through the live zoom transform.
  const t = d3.zoomTransform(svg.node());

  // Screen-space circle of every node: leaf labels may not cover another node.
  const circles = nodes.map((n) => {
    const [px, py] = t.apply([n.x || 0, n.y || 0]);
    return { n, x: px, y: py, r: nodeRadius(n) * t.k };
  });
  const circleOf = new Map(circles.map((c) => [c.n, c]));

  // Who gets first pick of space: hovered, then the open card, then the active
  // thread, then hubs before leaves, then the more influential node.
  const offThread = (d) => !!(threadKeep && !threadKeep.has(d.id));
  const hoverDim = (d) => !!(hoverKeep && !hoverKeep.has(d.id) && !hoverNear.has(d.id));
  const hoverNearOf = (d) => !!(hoverNear && hoverNear.has(d.id));
  // While hovering, the hovered node's neighbours get next pick, so their names
  // show around it.
  const rank = (d) =>
    (d.__hover ? 1e6 : 0) + (d.id === detailNodeId ? 5e5 : 0) +
    (hoverKeep && hoverKeep.has(d.id) ? 2.5e5 : 0) +
    (offThread(d) ? 0 : 1e5) + (isHub(d) ? 1e4 : 0) + (d.growth || 0) * 10 + nodeRadius(d);

  const elById = new Map();
  labelSel.each(function (d) { elById.set(d, this); });
  const order = nodes.filter((d) => elById.has(d)).sort((a, b) => rank(b) - rank(a));

  const placed = [];          // boxes of labels already shown this pass
  const PAD = 3;              // min screen px between two labels
  const hits = (b) => {
    for (const o of placed) {
      if (b.x0 < o.x1 + PAD && b.x1 > o.x0 - PAD && b.y0 < o.y1 + PAD && b.y1 > o.y0 - PAD) return true;
    }
    return false;
  };
  const coversNode = (b, self) => {
    for (const c of circles) {
      if (c.n === self) continue;
      const nx = Math.max(b.x0, Math.min(c.x, b.x1)), ny = Math.max(b.y0, Math.min(c.y, b.y1));
      if ((c.x - nx) ** 2 + (c.y - ny) ** 2 < c.r * c.r) return true;
    }
    return false;
  };
  // Screen-space segment of every drawn line. Labels prefer a spot no line
  // runs through (a softer rule than labels and dots: if every spot has a
  // line, the label still shows).
  const segs = linkLayer.selectAll("line.link").data()
    .filter((l) => l.source && l.target && l.source.x != null && l.target.x != null)
    .map((l) => {
      const [x1, y1] = t.apply([l.source.x, l.source.y]);
      const [x2, y2] = t.apply([l.target.x, l.target.y]);
      return { a: l.source, b: l.target, x1, y1, x2, y2 };
    });
  // Does segment s pass through box b? (Clip the segment against the box.)
  const segInBox = (sg, b) => {
    const dx = sg.x2 - sg.x1, dy = sg.y2 - sg.y1;
    let t0 = 0, t1 = 1;
    for (const [p, q] of [[-dx, sg.x1 - b.x0], [dx, b.x1 - sg.x1], [-dy, sg.y1 - b.y0], [dy, b.y1 - sg.y1]]) {
      if (p === 0) { if (q < 0) return false; continue; }
      const r = q / p;
      if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
      else { if (r < t0) return false; if (r < t1) t1 = r; }
    }
    return true;
  };
  // A line through the label. Shrunk a pixel so a line grazing an edge is OK;
  // a hub's own lines are ignored when its name sits on its own dot.
  const crossesLine = (b, self, onDot) => {
    const inner = { x0: b.x0 + 1, y0: b.y0 + 1, x1: b.x1 - 1, y1: b.y1 - 1 };
    for (const sg of segs) {
      if (onDot && (sg.a === self || sg.b === self)) continue;
      if (segInBox(sg, inner)) return true;
    }
    return false;
  };

  for (const d of order) {
    const el = elById.get(d);
    // The hovered node and the open card's node show their name in full;
    // everyone else keeps the shortened "…" version (cached per size).
    const shortKey = labelPx(d) + "|" + labelMaxPx(d);
    if (d.__shortKey !== shortKey) { d.__short = truncateLabel(graphLabel(d), labelPx(d), labelMaxPx(d)); d.__shortKey = shortKey; }
    const want = (d.__hover === true || d.id === detailNodeId) ? String(graphLabel(d)) : d.__short;
    if (el.textContent !== want) setLabelText(d3.select(el), want);
    const h = labelPx(d);
    // Width only changes with the text/font, so measure once and cache it.
    const key = el.textContent + "|" + h;
    if (d.__lwKey !== key) { d.__lw = el.getComputedTextLength(); d.__lwKey = key; }
    const w = d.__lw;
    const c = circleOf.get(d);
    const gap = c.r + 5;

    // Candidate spots, best first. Hubs sit on their own node, else just above
    // or below it. Leaves try the open side the layout picked, then the rest.
    const spots = [];
    if (isHub(d)) {
      spots.push([0, 0, 0], [0, -1, gap], [0, 1, gap], [1, 0, gap], [-1, 0, gap],
                 [0.7, -0.7, gap], [-0.7, -0.7, gap], [0.7, 0.7, gap], [-0.7, 0.7, gap]);
    } else {
      let ux = d.__ldx, uy = d.__ldy;
      if (ux === undefined) {
        const dx = (d.x || 0) - cx, dy = (d.y || 0) - cy;
        const len = Math.hypot(dx, dy) || 1;
        ux = dx / len; uy = dy / len;
      }
      spots.push([ux, uy, gap], [1, 0, gap], [-1, 0, gap], [0, 1, gap], [0, -1, gap],
                 [0.7, -0.7, gap], [-0.7, -0.7, gap], [0.7, 0.7, gap], [-0.7, 0.7, gap]);
    }

    // Best spot that's clear of labels, dots and lines; failing that, the best
    // one clear of labels and dots (a line through it is allowed).
    let chosen = null, lined = null, first = null;
    for (const [ux, uy, g] of spots) {
      const x = c.x + ux * g, y = c.y + uy * g;
      const anchor = ux > 0.25 ? "start" : ux < -0.25 ? "end" : "middle";
      const base = uy > 0.25 ? "hanging" : uy < -0.25 ? "auto" : "middle";
      const x0 = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
      const y0 = base === "hanging" ? y : base === "auto" ? y - h : y - h / 2;
      const box = { x, y, anchor, base, x0, y0, x1: x0 + w, y1: y0 + h };
      if (!first) first = box;
      if (hits(box) || (!isHub(d) && coversNode(box, d))) continue;
      if (!crossesLine(box, d, g === 0)) { chosen = box; break; }
      if (!lined) lined = box;
    }
    if (!chosen) chosen = lined;

    // Eligible = hub, or a leaf big enough on screen (see labelVisible), or
    // hovered. A label with no free spot is hidden, unless it's hovered or its
    // card is open — then it takes its best spot regardless.
    const forced = d.__hover === true || d.id === detailNodeId;
    if (!chosen && forced) chosen = first;
    const show = labelVisible(d) && !!chosen;
    const box = chosen || first;
    if (show) placed.push(box);

    d3.select(el)
      .attr("x", box.x).attr("y", box.y)
      .attr("text-anchor", box.anchor)
      .attr("dominant-baseline", box.base)
      // Off-thread labels fade with the rest of the graph (kept here rather than
      // in CSS because this inline opacity is re-applied on every zoom).
      .style("opacity", !show ? 0 : offThread(d) ? 0.12 : hoverDim(d) ? 0.4 : hoverNearOf(d) ? 0.75 : 1);
  }
}

// For each node, gather nearby nodes/labels (weighted by distance, labels heavier),
// sum into one "crowd vector," and point the label the opposite way (its emptiest
// side). Also nudges any node sitting inside a label's box back out. One per-tick
// scan; the direction is stored on d.__ldx/__ldy for positionLabels to read.
const LABEL_CROWD_RANGE = 100;   // world units: neighbours nearer than this crowd
function forceLabelSeparation() {
  let nodes = [];
  function force(alpha) {
    if (nodes.length < 2) return;
    let sx = 0, sy = 0;
    for (const n of nodes) { sx += n.x || 0; sy += n.y || 0; }
    const cx = sx / nodes.length, cy = sy / nodes.length;

    const boxes = [];
    for (const L of nodes) {
      if (!labelVisible(L)) continue;
      // Box size is the label at zoom 1 (screen px = world units). Using the live
      // zoom here would make the layout depend on the camera, and the camera
      // depends on the layout (auto-fit) — a loop that keeps nodes twitching.
      const fs = labelPx(L);
      const w = Math.max(measureTextWidth(truncateLabel(graphLabel(L), fs, labelMaxPx(L)), fs), fs);
      const h = fs;
      const gap = nodeRadius(L) + 5;
      // Direction chosen last tick (or outward-from-centroid until one exists).
      let ux = L.__ldx, uy = L.__ldy;
      if (ux === undefined) {
        const dx = (L.x || 0) - cx, dy = (L.y || 0) - cy;
        const len = Math.hypot(dx, dy) || 1;
        ux = dx / len; uy = dy / len;
      }
      const ax = (L.x || 0) + ux * gap, ay = (L.y || 0) + uy * gap;
      const x0 = ux > 0.25 ? ax : ux < -0.25 ? ax - w : ax - w / 2;
      const y0 = uy > 0.25 ? ay : uy < -0.25 ? ay - h : ay - h / 2;
      boxes.push({ node: L, x0, y0, x1: x0 + w, y1: y0 + h, mx: x0 + w / 2, my: y0 + h / 2 });
    }
    if (!boxes.length) return;

    const strength = 0.6 * alpha;
    const R2 = LABEL_CROWD_RANGE * LABEL_CROWD_RANGE;
    for (const b of boxes) {
      const L = b.node;
      let crx = 0, cry = 0;  // crowd vector: weighted sum pointing toward neighbours
      for (const n of nodes) {
        if (n === L) continue;
        // (2) Open-space: accumulate this neighbour's contribution to L's crowd.
        const ndx = (n.x || 0) - (L.x || 0), ndy = (n.y || 0) - (L.y || 0);
        const nd2 = ndx * ndx + ndy * ndy;
        if (nd2 > 0 && nd2 < R2) {
          const nd = Math.sqrt(nd2);
          // Nearer neighbours weigh more; visible labels occupy space, so weigh extra.
          const wgt = (1 - nd / LABEL_CROWD_RANGE) * (labelVisible(n) ? 1.6 : 1);
          crx += (ndx / nd) * wgt;
          cry += (ndy / nd) * wgt;
        }
        // (1) Separation: nudge any node sitting inside this label's box.
        const r = nodeRadius(n) + 2;
        if (n.x > b.x0 - r && n.x < b.x1 + r && n.y > b.y0 - r && n.y < b.y1 + r) {
          let dx = n.x - b.mx, dy = n.y - b.my;
          if (dx === 0 && dy === 0) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; }
          const d = Math.hypot(dx, dy) || 1;
          n.vx += (dx / d) * strength * 4;
          n.vy += (dy / d) * strength * 4;
        }
      }
      // Open side = opposite the crowd; fall back to outward-from-centroid when
      // there's no nearby crowd to push against.
      const clen = Math.hypot(crx, cry);
      if (clen > 1e-3) {
        L.__ldx = -crx / clen; L.__ldy = -cry / clen;
      } else {
        const dx = (L.x || 0) - cx, dy = (L.y || 0) - cy;
        const len = Math.hypot(dx, dy) || 1;
        L.__ldx = dx / len; L.__ldy = dy / len;
      }
    }
  }
  force.initialize = (n) => { nodes = n; };
  return force;
}

// forceLink replaces source/target ids with node objects after init, so read
// the id whichever form it's in.
function idOf(endpoint) {
  return typeof endpoint === "object" ? endpoint.id : endpoint;
}

// Stable data-join key for an edge. Strength is folded in so two edges between
// the same pair (e.g. an "aware" and an "engaged" discovery of one node) are
// kept distinct rather than collapsed by the join.
function linkKey(d) {
  return `${idOf(d.source)}->${idOf(d.target)}:${d.strength || ""}`;
}

function renderLegend() {
  legend.setAttribute("aria-hidden", "false");
  // Hollow/dashed swatch = a hub (high out-degree); shown in both modes.
  // One coloured dot per category (only those with something on the graph).
  const used = new Set((rawData && rawData.nodes ? rawData.nodes : []).map((n) => nodeColor(n)));
  const cats = [...categoryColor.entries()].filter(([, c]) => used.has(c));
  if (used.has(OTHER_COLOR)) cats.push(["Other", OTHER_COLOR]);
  const catItems = cats.map(([name, c]) =>
    `<span class="legend-item"><span class="legend-swatch swatch-dot" style="background:${c}"></span>${escapeHTML(name)}</span>`).join("");
  const hubItem = catItems + `<span class="legend-item"><span class="legend-swatch swatch-hub"></span>Hub</span>`;
  // Kept short: the categories, then one row for the two kinds of line. (Hubs
  // explain themselves: bigger, ringed, always labelled.)
  const dc = "var(--muted)";   // lines take their categories' colours, so the key is neutral
  legend.innerHTML =
    catItems +
    `<span class="legend-divider"></span>` +
    `<span class="legend-row">` +
      `<span class="legend-item"><span class="legend-swatch" style="border-top-color:${dc}"></span>Engaged</span>` +
      `<span class="legend-item"><span class="legend-swatch" style="border-top-color:${dc};border-top-style:dashed"></span>Aware</span>` +
    `</span>`;
}

// --- drag -----------------------------------------------------------------

let dragDist = 0;          // total pointer travel this gesture, to tell drag from click
let dragDismissed = false; // whether this gesture already dismissed the cards
function dragStart(event, d) {
  autoFit = false;  // hand off framing control to the user once they grab a node
  dragDist = 0;
  dragDismissed = false;
  // NOTE: don't dismiss the cards or reheat the simulation here — dragStart also
  // fires on a plain click. Clearing the card would make the click's toggle
  // reopen it, and restarting the sim would make the whole layout drift on every
  // click. Both wait until the pointer actually moves (dragMove). Pin the node
  // in place so a click alone doesn't nudge it.
  d.fx = d.x; d.fy = d.y;
}
function dragMove(event, d) {
  dragDist += Math.hypot(event.dx || 0, event.dy || 0);
  // Past the click threshold it's a genuine drag — dismiss both cards and reheat
  // the simulation once (a real drag suppresses the click event, so this won't
  // fight the toggle).
  if (!dragDismissed && dragDist > 6) {
    closeDetail();
    // Reheat once for a genuine drag. (No !event.active guard: event.active is
    // only 0 in start/end, so it would never be true here and the reheat would
    // never fire — leaving the whole graph frozen.)
    simulation.alphaTarget(0.3).restart();
    dragDismissed = true;
  }
  d.fx = event.x; d.fy = event.y;
}
function dragEnd(event, d) {
  // Only cool the simulation if this gesture actually reheated it (a real drag).
  if (dragDismissed && !event.active) simulation.alphaTarget(0);
  // Release the node so the layout can breathe again after repositioning.
  d.fx = null; d.fy = null;
}

// --- graph reset --------------------------------------------------------

function resetGraph() {
  // A rebuilt graph drops any thread highlight; clear the state and any classes
  // lingering on reused elements (the node join resets node classes, but labels
  // and links are merged and keep theirs).
  activeThread = null;
  threadKeep = null;
  syncThreadMenu();
  // Close the scrubber (state only — the dim/classes are cleared just below).
  stopPlay();
  scrubOpen = false;
  if (timelineRow) timelineRow.hidden = true;
  if (timelineBtn) timelineBtn.setAttribute("aria-pressed", "false");
  nodeLayer.selectAll("g.node").classed("is-thread-dim", false).classed("is-thread-origin", false);
  linkLayer.selectAll("line.link").classed("is-thread-dim", false);
  if (rawData) render();
}

// --- Threads highlight -----------------------------------------------------
// A "thread" is the through-line label on discovered_via entries. Selecting one
// highlights every node tagged with it (plus the origin node those members were
// discovered via), fading everything else, and frames the camera on that subset.

// Distinct threads across all nodes, with a count of everything the thread lights
// up (its tagged members PLUS the origin node, which needn't carry the thread),
// most first.
function collectThreads() {
  const threads = new Map();   // key -> display name, so "folk" and "Folk" are one thread
  (rawData && rawData.nodes ? rawData.nodes : []).forEach((n) => {
    discoveredVia(n).forEach((d) => { if (d.thread) threads.set(threadKey(d.thread), threadName(d.thread)); });
  });
  // Count only what's on the graph right now: with "Hide islands" on, items
  // left off the graph don't count, and a thread with nothing visible is left
  // out of the menu altogether.
  const visible = new Set(buildDiscovery(rawData).nodes.map((n) => n.id));
  return [...threads.values()]
    .map((thread) => {
      const { members, origins } = threadSets(thread);
      const count = [...new Set([...members, ...origins])].filter((id) => visible.has(id)).length;
      return { thread, count };
    })
    .filter((t) => t.count > 0)
    .sort((a, b) => b.count - a.count || a.thread.localeCompare(b.thread, undefined, { sensitivity: "base" }));
}

// Members = nodes tagged with the thread. Origins = the source nodes those
// members were discovered via (an origin needn't carry the thread itself).
function threadSets(thread) {
  const members = new Set();
  const origins = new Set();
  (rawData && rawData.nodes ? rawData.nodes : []).forEach((n) => {
    const dvs = discoveredVia(n);
    const k = threadKey(thread);
    if (!dvs.some((d) => d.thread && threadKey(d.thread) === k)) return;
    members.add(n.id);
    // Only the lines in this thread count (a member's other discovery lines
    // aren't part of it).
    dvs.forEach((d) => { if (d.thread && threadKey(d.thread) === k && d.source && nodeById[d.source]) origins.add(d.source); });
  });
  return { members, origins };
}

// Where a thread starts: a source that isn't itself part of the thread (e.g.
// The Parallax View for 70s paranoia). If there are several, the one that led
// to the most of it.
function threadStart(thread) {
  const { members, origins } = threadSets(thread);
  const led = (id) => (rawData.nodes || []).filter((n) =>
    discoveredVia(n).some((d) => d.thread && threadKey(d.thread) === threadKey(thread) && d.source === id)).length;
  const roots = [...origins].filter((id) => !members.has(id));
  return (roots.length ? roots : [...origins]).sort((a, b) => led(b) - led(a))[0];
}

function buildThreadMenu() {
  if (!threadMenu) return;
  const threads = collectThreads();
  const list = threads.length
    ? threads.map(({ thread, count }) => `
        <button type="button" class="thread-option" data-thread="${escapeHTML(thread)}">
          <span class="thread-option-name">${escapeHTML(threadName(thread))}</span>
          <span class="thread-option-count">${count}</span>
        </button>`).join("")
    : `<div class="thread-empty">No threads yet.</div>`;
  // "Clear all" pinned at the top (like the homepage tag filter); list scrolls.
  threadMenu.innerHTML =
    `<button type="button" class="tag-clear" id="thread-clear">Clear all</button>
     <div class="tag-dropdown-divider"></div>
     <div class="thread-dropdown-scroll">${list}</div>`;
  syncThreadMenu();
}

function syncThreadMenu() {
  if (threadMenu) {
    threadMenu.querySelectorAll(".thread-option").forEach((btn) => {
      btn.classList.toggle("is-selected", !!activeThread && threadKey(btn.dataset.thread) === threadKey(activeThread));
    });
    const clear = threadMenu.querySelector("#thread-clear");
    if (clear) clear.disabled = !activeThread;
  }
  if (threadToggle) threadToggle.classList.toggle("is-active", !!activeThread);
  if (threadLabel) threadLabel.textContent = activeThread ? threadName(activeThread) : "Threads";
}

// Dim everything except the thread's members + origin; glow/outline the origin;
// frame the camera on the kept subset. Passing null reverts to normal.
function applyThreadHighlight() {
  if (!activeThread) {
    threadKeep = null;
    nodeLayer.selectAll("g.node").classed("is-thread-dim", false).classed("is-thread-origin", false);
    linkLayer.selectAll("line.link").classed("is-thread-dim", false);
    applyFocus();   // also refreshes labels; re-derives the click/hover fade
    autoFit = false;
    fitView(true);   // reframe the whole graph
    return;
  }
  const { members, origins } = threadSets(activeThread);
  const keep = new Set([...members, ...origins]);
  threadKeep = keep;
  nodeLayer.selectAll("g.node")
    .classed("is-thread-dim", (d) => !keep.has(d.id))
    .classed("is-thread-origin", (d) => origins.has(d.id));
  // A link stays lit only if BOTH its endpoints are in the kept set (origin↔
  // member or member↔member); any link touching a faded node fades.
  linkLayer.selectAll("line.link").classed("is-thread-dim", (d) => {
    const s = (d.source && d.source.id) || d.source;
    const t = (d.target && d.target.id) || d.target;
    return !(keep.has(s) && keep.has(t));
  });
  applyFocus();   // also refreshes labels; re-derives the click/hover fade
  autoFit = false;
  const subset = simulation ? simulation.nodes().filter((n) => keep.has(n.id)) : [];
  fitView(true, subset);
}

// Select a thread (or null to clear). Selecting the active one clears it.
// On select, open the origin (source) node's card too — without moving the
// camera, since applyThreadHighlight already frames the subset.
function selectThread(thread) {
  // The timeline scrubber and thread highlight share the same fade; close the
  // scrubber row (state only) when a thread takes over.
  if (thread && scrubOpen) {
    stopPlay();
    scrubOpen = false;
    if (timelineRow) timelineRow.hidden = true;
    if (timelineBtn) timelineBtn.setAttribute("aria-pressed", "false");
  }
  activeThread = thread || null;
  syncThreadMenu();
  applyThreadHighlight();
  if (!activeThread) { closeDetail(); return; }
  const originId = threadStart(activeThread);
  if (!originId) return;
  const node = (simulation ? simulation.nodes().find((n) => n.id === originId) : null) || nodeById[originId];
  if (node) openDetail(node, null, true);   // true = don't move the camera
}

if (threadToggle && threadMenu) {
  const openMenu = () => { threadMenu.hidden = false; threadToggle.setAttribute("aria-expanded", "true"); };
  const closeMenu = () => { threadMenu.hidden = true; threadToggle.setAttribute("aria-expanded", "false"); };
  threadToggle.addEventListener("click", () => (threadMenu.hidden ? openMenu() : closeMenu()));
  threadMenu.addEventListener("click", (e) => {
    if (e.target.closest("#thread-clear")) { selectThread(null); closeMenu(); return; }
    const btn = e.target.closest(".thread-option");
    if (!btn) return;
    const t = btn.dataset.thread;
    selectThread(activeThread && threadKey(t) === threadKey(activeThread) ? null : t);   // re-selecting clears it
    closeMenu();                                    // close immediately after selecting
  });
  document.addEventListener("click", (e) => {
    if (threadFilter && !threadFilter.contains(e.target)) closeMenu();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });
}

// --- Timeline scrubber -----------------------------------------------------
// Discovery-only. Steps through the actual discovered_via dates (month
// granularity): nodes discovered after the current position fade to gray (same
// treatment as a thread highlight), and the camera reframes to the visible set.

const PLAY_DURATION = 4500;   // total ms for the play button to sweep min→max

// A month key for sorting/comparison: year*12 + (month-1). "2024" → January of
// that year; "2026-03" / "2026-03-14" → that month. null if unparseable.
function dateKey(s) {
  const parts = String(s).split("-");
  const y = parseInt(parts[0], 10);
  if (isNaN(y)) return null;
  const m = parts.length >= 2 ? parseInt(parts[1], 10) : 1;
  return y * 12 + (m - 1);
}

// A single representative date for a discovery entry: its engagedDate if present,
// otherwise its awareDate. The timeline reads as an engagement history, only
// falling back to awareness when there's no engagement date.
function entryTimelineDate(d) {
  return d.engagedDate || d.awareDate || null;
}

// The month a node was first discovered (see nodeFirstDate), as a month key, or
// null if it has no dated discovery (those stay visible at every position).
function nodeDiscoveryKey(node) {
  const s = nodeFirstDate(node);
  return s ? dateKey(s) : null;
}

// Day-precision sort key: YYYYMMDD as a number, with a missing month or day
// as 00 — so within a month, day-dated items sort ahead of month-only ones
// (newest first), and a year-only date sorts below that year's months.
function dayKey(s) {
  if (!s) return null;
  const parts = String(s).split("-");
  const y = parseInt(parts[0], 10);
  if (isNaN(y)) return null;
  const m = parts.length >= 2 ? parseInt(parts[1], 10) || 0 : 0;
  const d = parts.length >= 3 ? parseInt(parts[2], 10) || 0 : 0;
  return y * 10000 + m * 100 + d;
}

// The one date that stands for a node (timeline, list, "By date"): its
// EARLIEST ENGAGED date across all its discovery entries; only when it has no
// engaged date at all does it fall back to its earliest aware date. (So a
// separate, earlier "aware" entry never pulls a node's date back.)
function nodeFirstDate(node) {
  const earliest = (dates) => dates.reduce((best, s) => (best == null || dayKey(s) < dayKey(best) ? s : best), null);
  const dvs = discoveredVia(node);
  const engaged = earliest(dvs.map((d) => d.engagedDate).filter(Boolean));
  return engaged || earliest(dvs.map((d) => d.awareDate).filter(Boolean));
}

// Every calendar month from the earliest to the latest discovery, inclusive —
// continuous, not just the months where something was discovered. Scrubbing
// through an empty month simply produces the same visible set as the month
// before it (no change), so the real pacing/gaps between discoveries show.
function collectTimeline() {
  let min = Infinity, max = -Infinity;
  (rawData && rawData.nodes ? rawData.nodes : []).forEach((n) => {
    discoveredVia(n).forEach((d) => {
      const date = entryTimelineDate(d);
      if (!date) return;
      const k = dateKey(date);
      if (k == null) return;
      if (k < min) min = k;
      if (k > max) max = k;
    });
  });
  if (!isFinite(min)) return [];
  const stops = [];
  for (let k = min; k <= max; k++) {
    const y = Math.floor(k / 12);
    const m = (k % 12) + 1;
    stops.push({ key: k, label: formatDiscoveryDate(`${y}-${String(m).padStart(2, "0")}`) });
  }
  return stops;
}

// Fade every node discovered after the current stop; keep undated + on-or-before
// nodes full colour. Reuses threadKeep + .is-thread-dim, and reframes the camera
// on the visible set (like a thread selection).
function applyScrub(skipCamera) {
  if (!scrubStops.length || !simulation) return;
  const cutoff = scrubStops[scrubIndex].key;
  const keep = new Set();
  simulation.nodes().forEach((n) => {
    const k = nodeDiscoveryKey(nodeById[n.id] || n);
    if (k == null || k <= cutoff) keep.add(n.id);
  });
  threadKeep = keep;
  nodeLayer.selectAll("g.node")
    .classed("is-thread-dim", (d) => !keep.has(d.id))
    .classed("is-thread-origin", false);
  linkLayer.selectAll("line.link").classed("is-thread-dim", (d) => {
    const s = (d.source && d.source.id) || d.source;
    const t = (d.target && d.target.id) || d.target;
    return !(keep.has(s) && keep.has(t));
  });
  applyFocus();   // also refreshes labels; re-derives the click/hover fade
  autoFit = false;
  // Only drag/playback moves the camera; opening the scrubber leaves it put.
  if (!skipCamera) {
    const subset = simulation.nodes().filter((n) => keep.has(n.id));
    if (subset.length) fitView(true, subset);
  }
  updateScrubUI();
}

// Reflect scrubIndex on the track fill, thumb position, and current-date label.
function updateScrubUI() {
  const n = scrubStops.length;
  const frac = n > 1 ? scrubIndex / (n - 1) : 1;
  const pct = (frac * 100) + "%";
  if (timelineFill) timelineFill.style.width = pct;
  if (timelineThumb) timelineThumb.style.left = pct;
  if (timelineCurEl) timelineCurEl.textContent = scrubStops[scrubIndex] ? scrubStops[scrubIndex].label : "";
}

// Clear the scrub fade and reframe the whole graph (mirrors the thread clear).
function clearScrubFade() {
  threadKeep = null;
  nodeLayer.selectAll("g.node").classed("is-thread-dim", false).classed("is-thread-origin", false);
  linkLayer.selectAll("line.link").classed("is-thread-dim", false);
  applyFocus();   // also refreshes labels; re-derives the click/hover fade
}

function openTimeline() {
  scrubStops = collectTimeline();
  scrubOpen = true;
  if (timelineRow) timelineRow.hidden = false;
  if (timelineBtn) timelineBtn.setAttribute("aria-pressed", "true");
  // Mutually exclusive with a thread highlight.
  if (activeThread) { activeThread = null; syncThreadMenu(); }
  if (!scrubStops.length) {
    if (timelineCurEl) timelineCurEl.textContent = "No dated discoveries";
    if (timelineMinEl) timelineMinEl.textContent = "";
    if (timelineMaxEl) timelineMaxEl.textContent = "";
    return;
  }
  if (timelineMinEl) timelineMinEl.textContent = Math.floor(scrubStops[0].key / 12);
  if (timelineMaxEl) timelineMaxEl.textContent = Math.floor(scrubStops[scrubStops.length - 1].key / 12);
  scrubIndex = scrubStops.length - 1;   // start at the latest date (everything visible)
  applyScrub(true);                     // reveal the scrubber without moving the camera
}

function closeTimeline() {
  stopPlay();
  scrubOpen = false;
  if (timelineRow) timelineRow.hidden = true;
  if (timelineBtn) timelineBtn.setAttribute("aria-pressed", "false");
  clearScrubFade();
  autoFit = false;   // leave the camera where it is (closing shouldn't jump it)
}

// Fade the legend back while the timeline is actively playing or being dragged,
// so it doesn't compete with the moving graph.
function setLegendDim(on) {
  const card = legend ? legend.closest(".graph-legend-card") : null;
  if (card) card.classList.toggle("is-scrub-dim", on);
}

function startPlay() {
  if (!scrubStops.length) return;
  scrubPlaying = true;
  if (timelineRow) timelineRow.classList.add("is-playing");
  setLegendDim(true);
  fitPad = PLAY_FIT_PADDING;   // more breathing room while it plays
  // Resume from where the scrubber sits; only replay from the start if we're
  // already parked at the end.
  if (scrubIndex >= scrubStops.length - 1) { scrubIndex = 0; applyScrub(); }
  const steps = Math.max(1, scrubStops.length - 1);
  scrubPlayTimer = setInterval(() => {
    if (scrubIndex >= scrubStops.length - 1) { stopPlay(); return; }
    scrubIndex++;
    applyScrub();
  }, PLAY_DURATION / steps);
}

function stopPlay() {
  scrubPlaying = false;
  if (timelineRow) timelineRow.classList.remove("is-playing");
  if (scrubPlayTimer) { clearInterval(scrubPlayTimer); scrubPlayTimer = null; }
  setLegendDim(false);
  fitPad = FIT_PADDING;
}

if (timelineBtn && timelineRow) {
  timelineBtn.addEventListener("click", () => (scrubOpen ? closeTimeline() : openTimeline()));
  if (timelinePlay) timelinePlay.addEventListener("click", () => (scrubPlaying ? stopPlay() : startPlay()));

  // Drag anywhere on the track to scrub; snaps to the nearest discovery stop.
  let scrubbing = false;
  const scrubToPointer = (e) => {
    if (scrubStops.length < 2) return;
    const r = timelineTrack.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const idx = Math.round(frac * (scrubStops.length - 1));
    if (idx !== scrubIndex) { scrubIndex = idx; applyScrub(); }
  };
  timelineTrack.addEventListener("pointerdown", (e) => {
    if (!scrubStops.length) return;
    stopPlay();
    scrubbing = true;
    setLegendDim(true);
    try { timelineTrack.setPointerCapture(e.pointerId); } catch (_) {}
    scrubToPointer(e);
  });
  timelineTrack.addEventListener("pointermove", (e) => { if (scrubbing) scrubToPointer(e); });
  const endScrub = (e) => {
    scrubbing = false;
    setLegendDim(false);
    try { timelineTrack.releasePointerCapture(e.pointerId); } catch (_) {}
  };
  timelineTrack.addEventListener("pointerup", endScrub);
  timelineTrack.addEventListener("pointercancel", endScrub);
}

// Reset button: respawn the map — drop remembered positions so the layout
// re-seeds and settles fresh, and re-enable auto-fit to reframe it.
if (resetBtn) {
  resetBtn.addEventListener("click", () => {
    posCache.clear();
    autoFit = true;
    if (rawData) render();
  });
}

// Recenter the layout and reframe the camera when the container size changes
// (window resize, or entering/leaving full screen). Turns auto-fit back on so
// the graph is reframed to the new viewport.
function relayout() {
  if (!simulation) return;
  const { w, h } = size();
  simulation.force("center", d3.forceCenter(w / 2, h / 2));
  simulation.force("x", d3.forceX(w / 2).strength(TUNING.gravity));
  simulation.force("y", d3.forceY(h / 2).strength(TUNING.gravity));
  simulation.alpha(0.3).restart();
  autoFit = true;
  fitView(true);
}
window.addEventListener("resize", relayout);

// Full-screen toggle for the graph canvas.
if (fsBtn) {
  // The full-screen target is the frame (toolbar + graph), so the mode toggle
  // stays visible in full screen. iOS Safari has no element Fullscreen API, so
  // fall back to a fixed overlay (see .is-faux-fullscreen in the CSS).
  const frame = document.getElementById("graph-frame") || wrap;
  const reqFs = frame.requestFullscreen || frame.webkitRequestFullscreen;
  const exitFs = document.exitFullscreen || document.webkitExitFullscreen;
  const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement;

  function setFsUI(on) {
    const label = on ? "Exit full screen" : "Full screen";
    fsBtn.setAttribute("aria-label", label);
    fsBtn.setAttribute("title", label);
    fsBtn.setAttribute("aria-pressed", on ? "true" : "false");
    // Let the browser apply the new element size, then re-fit the layout.
    requestAnimationFrame(relayout);
  }

  fsBtn.addEventListener("click", () => {
    if (reqFs) {
      if (fsEl()) exitFs.call(document);
      else reqFs.call(frame);
    } else {
      // No Fullscreen API (iOS): toggle the CSS overlay ourselves.
      const on = frame.classList.toggle("is-faux-fullscreen");
      document.body.classList.toggle("is-graph-faux-fs", on);
      setFsUI(on);
    }
  });

  const onFsChange = () => setFsUI(fsEl() === frame);
  document.addEventListener("fullscreenchange", onFsChange);
  document.addEventListener("webkitfullscreenchange", onFsChange);
}

// --- List view ---------------------------------------------------------------
// The Graph / List switch in the toolbar flips the graph box to a ranked list of
// every item in the graph. The list has its own category dropdown (built like
// the Threads menu) and a sort. Threads and the clock are graph-only. Tapping a row
// opens that item's card in the side panel; the card's "View in graph" flips over.
// `var` so the hoisted guard in renderList() is safe if it's called early.
var listState = { view: "graph", category: "all", sort: "recent", collapsedYears: new Set() };   // "recent" = By date (the default)

// The category dropdown is built straight from the `kind` values in
// precursors.txt — no hand-made grouping to maintain. A new kind (say
// "poem") shows up in the dropdown on its own the next time the page loads.
// Kinds can be grouped into named categories in the "## categories" block at
// the top of data/precursors.txt ("People: writer, person, director,
// philosopher"), which the build copies into precursors.json as
// { "People": ["writer", …] }. Any kind not listed there is its own category,
// so a brand-new kind still shows up on its own.
let kindToCategory = new Map();   // "writer" -> "People"
// Category colours (from the "| #colour" part of each categories line), in
// the file's order. A category without a colour gets one from this palette;
// a kind in no category is "Other" (grey). Shared with the Timeline.
const CATEGORY_PALETTE = ["#c96a3b", "#8a6fc9", "#2f9c78", "#3b82c4", "#b8892f", "#c2547a", "#4f9fa8"];
const OTHER_COLOR = "#9a958a";
let categoryColor = new Map();    // "Films" -> "#3b82c4"
function parseCategoryColors(categories, colors) {
  const map = new Map();
  Object.keys(categories || {}).forEach((name, i) =>
    map.set(name, (colors || {})[name] || CATEGORY_PALETTE[i % CATEGORY_PALETTE.length]));
  return map;
}
// A node's dot colour on the graph: its category's colour, else grey.
function nodeColor(d) {
  const name = kindToCategory.get(String(d.kind || "").trim().toLowerCase());
  return (name && categoryColor.get(name)) || OTHER_COLOR;
}
function parseCategories(categories) {
  const map = new Map();
  Object.entries(categories || {}).forEach(([name, kinds]) => {
    (kinds || []).forEach((k) => map.set(String(k).trim().toLowerCase(), name));
  });
  return map;
}
// The category an item belongs to (its display name, also used as the key).
function listCategoryOf(node) {
  const kind = String(node.kind || "").trim().toLowerCase();
  if (!kind) return "";
  return kindToCategory.get(kind) || capFirst(kind);
}

// Every item currently in the graph (the built view nodes carry growth and
// discoveryOut, which the raw nodes don't).
function listItems() {
  return simulation ? simulation.nodes().slice() : [];
}

// The node's representative date as its original string ("2024-03"), for display.
function firstDateString(node) {
  return nodeFirstDate(node);
}

// Heading for the diary-style "By date" list: "October 2026" for a month
// date, just "2024" for a year-only date, "Pre-2022" when there's none
// (undated items and "pre-2022" dates both mean before you started logging).
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
// A date without its year, for rows under a month heading: "Apr 15" for a
// day date, "Apr" for month-only, "" for year-only or none.
function shortDate(dateStr) {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(dateStr || "");
  if (!m) return "";
  const mon = MONTH_NAMES[parseInt(m[2], 10) - 1].slice(0, 3);
  return m[3] ? `${mon} ${parseInt(m[3], 10)}` : mon;
}
function monthHeading(dateStr) {
  if (!dateStr) return "Pre-2022";
  const m = /^(\d{4})(?:-(\d{2}))?/.exec(dateStr);
  if (!m) return "Pre-2022";
  return m[2] ? `${MONTH_NAMES[parseInt(m[2], 10) - 1]} ${m[1]}` : m[1];
}

// Index-style pieces of a title for A to Z: "The Trial (1962)" →
// { base: "The Trial", year: "1962", article: "The", rest: "Trial",
//   sortKey: "Trial" }. Leading articles: The, A, An.
function indexTitle(label) {
  const s = String(label || "");
  const y = /^(.*?)\s*\((\d{4})\)\s*$/.exec(s);
  const base = y ? y[1] : s;
  const a = /^(The|A|An)\s+(.+)$/.exec(base);
  return { base, year: y ? y[2] : "", article: a ? a[1] : "", rest: a ? a[2] : base, sortKey: a ? a[2] : base };
}

// Known of but not yet engaged with: has an aware date and no engaged date.
function isAwareOnly(n) {
  const dvs = discoveredVia(nodeById[n.id] || n);
  return dvs.some((d) => d.awareDate) && !dvs.some((d) => d.engagedDate);
}

function byInfluence(a, b) {
  return (b.growth || 0) - (a.growth || 0)
    || ((b.discoveryOut || []).length - (a.discoveryOut || []).length)
    || a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
}

// Dropdown buttons carry a long and a short label; CSS shows the short one on
// phones so the List toolbar fits on one row.
function setDropdownLabel(el, long, short) {
  el.innerHTML = `<span class="lbl-long">${escapeHTML(long)}</span><span class="lbl-short">${escapeHTML(short)}</span>`;
}

function buildCategoryMenu() {
  const menu = document.getElementById("cat-menu");
  if (!menu) return;
  const counts = new Map();
  listItems().forEach((n) => {
    const k = listCategoryOf(n);
    if (k) counts.set(k, (counts.get(k) || 0) + 1);
  });
  // Most common kinds first, ties alphabetical.
  const kinds = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  // A remembered category that no longer exists falls back to "all".
  if (listState.category !== "all" && !counts.has(listState.category)) listState.category = "all";
  const options = kinds.map(([k, n]) => `
      <button type="button" class="thread-option" data-cat="${escapeHTML(k)}">
        <span class="thread-option-name">${escapeHTML(k)}</span>
        <span class="thread-option-count">${n}</span>
      </button>`).join("");
  menu.innerHTML =
    `<button type="button" class="tag-clear" id="cat-clear">All categories</button>
     <div class="tag-dropdown-divider"></div>
     <div class="thread-dropdown-scroll">${options}</div>`;
  syncCategoryMenu();
}

function syncCategoryMenu() {
  const menu = document.getElementById("cat-menu");
  const toggle = document.getElementById("cat-toggle");
  const label = document.getElementById("cat-label");
  const cat = listState.category;
  if (menu) {
    menu.querySelectorAll(".thread-option").forEach((b) => b.classList.toggle("is-selected", b.dataset.cat === cat));
    const clear = menu.querySelector("#cat-clear");
    if (clear) clear.disabled = cat === "all";
  }
  if (toggle) toggle.classList.toggle("is-active", cat !== "all");
  // Long label for wide screens, short one for phones (CSS picks which shows).
  if (label) {
    if (cat === "all") setDropdownLabel(label, "All categories", "All");
    else setDropdownLabel(label, cat, cat.split(" ")[0]);   // phones: first word ("School")
  }
}

function renderList() {
  if (!listState) return;
  const rowsEl = document.getElementById("list-rows");
  if (!rowsEl) return;
  const sort = listState.sort;
  let items = listItems();
  if (listState.category !== "all") items = items.filter((n) => listCategoryOf(n) === listState.category);
  if (sort === "az") items.sort((a, b) => indexTitle(a.label).sortKey.localeCompare(indexTitle(b.label).sortKey, undefined, { sensitivity: "base" }));
  // Diary order: months newest first (undated last). Within a month:
  //   1. engaged, with a day (newest day first)   2. engaged, month only
  //   3. aware-only (same day-then-month order)   — influence breaks ties.
  else if (sort === "recent") {
    const monthOf = (n) => { const k = dayKey(firstDateString(n)); return k == null ? -Infinity : Math.floor(k / 100); };
    items.sort((a, b) =>
      monthOf(b) - monthOf(a)
      || isAwareOnly(a) - isAwareOnly(b)
      || (dayKey(firstDateString(b)) ?? -Infinity) - (dayKey(firstDateString(a)) ?? -Infinity)
      || byInfluence(a, b));
  }
  else items.sort(byInfluence);

  if (!items.length) {
    rowsEl.innerHTML = `<li class="list-empty">Nothing matches these filters.</li>`;
    return;
  }
  // "By date" reads like a diary: a small month heading over each group
  // instead of repeating the date on every row; undated items go last.
  // Year headings, with month subheadings under them ("Pre-2022" sits at the
  // year level). A year-only date goes at the end of its year, no month line.
  // Year headings are buttons that fold their year away (open by default);
  // a folded year shows its item count.
  const yearOf = (n) => { const m = /^(\d{4})/.exec(firstDateString(n) || ""); return m ? m[1] : "Pre-2022"; };
  // A to Z gets the same collapsible headings, one per first letter
  // (accents folded, so "Él" files under E; anything else under "#").
  const letterOf = (n) => {
    const c = indexTitle(n.label).sortKey.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().charAt(0).toUpperCase();
    return /[A-Z]/.test(c) ? c : "#";
  };
  const groupOf = sort === "recent" ? yearOf : sort === "az" ? letterOf : null;
  const yearCounts = {};
  if (groupOf) items.forEach((n) => { const y = groupOf(n); yearCounts[y] = (yearCounts[y] || 0) + 1; });
  let lastYear = null, lastMonth = null;
  rowsEl.innerHTML = items.map((n, i) => {
    let heading = "";
    if (groupOf) {
      const d = sort === "recent" ? /^(\d{4})(?:-(\d{2}))?/.exec(firstDateString(n) || "") : null;
      const year = groupOf(n);
      // Year-only dates ("2023") get their own "Month unknown" subheading at the
      // end of the year, so they don't look like they belong to the month above.
      const month = d ? (d[2] ? MONTH_NAMES[parseInt(d[2], 10) - 1] : "Month unknown") : null;
      const folded = listState.collapsedYears.has(year);
      if (year !== lastYear) {
        heading += `<li class="list-yearhead"><button type="button" class="list-yeartoggle" data-year="${escapeHTML(year)}" aria-expanded="${folded ? "false" : "true"}">` +
          `<span>${escapeHTML(year)}</span>` +
          `<svg class="chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>` +
          (folded ? `<span class="list-yearcount">${yearCounts[year]}</span>` : "") +
          `</button></li>`;
        lastYear = year; lastMonth = null;
      }
      if (folded) return heading;   // folded year: heading only, no months or rows
      if (month && month !== lastMonth) {
        heading += `<li class="list-month">${escapeHTML(month)}</li>`;
        lastMonth = month;
      }
    }
    const creator = creatorInfo(n);
    // Italic byline: the type, then the credited creator.
    // The type is set in small spaced capitals (like the card's FILM / BOOK
    // label) so it reads apart from the italic name: "Peter Yates · FILM".
    // Order: TYPE · creator credited like the card ("dir." for films, "by"
    // otherwise) — e.g. "FILM · dir. Peter Yates", "WRITER".
    const by = [
      n.kind ? `<span class="list-kind">${escapeHTML(n.kind.toLowerCase())}</span>` : "",
      creator ? `${creatorCredit(creator.role)} ${escapeHTML(creator.name)}` : "",
    ].filter(Boolean).join(" · ");   // ("aware" only appears in By date, by the date)
    // Pull a trailing "(1967)" off the title so the year can sit quieter.
    // In A to Z, a leading "The / A / An" moves to the end, index style:
    // "Stranger, The", "Friends of Eddie Coyle, The (1973)".
    const it = indexTitle(n.label);
    const shown = sort === "az" && it.article ? `${it.rest}, ${it.article}` : it.base;
    const title = it.year ? `${escapeHTML(shown)} <span class="list-year">(${it.year})</span>` : escapeHTML(shown);
    // Right-hand end of the dotted leader: in "By date", the date without
    // its year (the month heading already says it) — "Apr 15" for a day date,
    // "Apr" for month-only — preceded by "aware ·" for aware-only items;
    // otherwise how many things it led to.
    let right = "";
    if (sort === "recent") {
      const d = shortDate(firstDateString(n));
      right = escapeHTML([isAwareOnly(n) ? "aware" : "", d].filter(Boolean).join(" · "));
    } else {
      const led = (n.discoveryOut || []).length;
      right = led ? `led to ${led}` : "";
    }
    return `${heading}<li><button type="button" class="list-row${isAwareOnly(nodeById[n.id] || n) ? " is-aware-only" : ""}" data-node-id="${escapeHTML(n.id)}">
        ${sort === "influence" ? `<span class="list-rank">${i + 1}</span>` : ""}
        <span class="list-main">
          <span class="list-title">${title}</span>
          ${by ? `<span class="list-by">${by}</span>` : ""}
        </span>
        <span class="list-leader" aria-hidden="true"></span>
        <span class="list-count">${right}</span>
      </button></li>`;
  }).join("");
}

// Flip to the List view and scroll this item's row into view (the card stays
// open beside it). If a filter or a folded group hides the row, clear them first.
function showInList(id) {
  setView("list");
  const rowsEl = document.getElementById("list-rows");
  const find = () => rowsEl && [...rowsEl.querySelectorAll(".list-row")].find((r) => r.dataset.nodeId === id);
  let row = find();
  if (!row) {
    listState.category = "all";
    listState.collapsedYears.clear();
    syncCategoryMenu();
    renderList();
    row = find();
  }
  if (row && rowsEl) {
    // Scroll only the list box (not the page) so the row sits mid-list.
    const lr = rowsEl.getBoundingClientRect(), rr = row.getBoundingClientRect();
    rowsEl.scrollTop += (rr.top - lr.top) - (lr.height - rr.height) / 2;
    row.classList.add("is-flash");
    setTimeout(() => row.classList.remove("is-flash"), 1200);
  }
}

function setView(view) {
  listState.view = view;
  const listEl = document.getElementById("list-view");
  document.querySelectorAll(".view-btn").forEach((b) => {
    const on = b.dataset.view === view;
    b.classList.toggle("is-active", on);
    b.setAttribute("aria-pressed", on ? "true" : "false");
  });
  // The timeline scrubber only means something on the graph: close it and hide the clock.
  const offGraph = view !== "graph";
  if (offGraph && scrubOpen) closeTimeline();
  if (timelineBtn) timelineBtn.classList.toggle("is-list-hidden", offGraph);
  // Threads is graph-only too.
  if (threadFilter) threadFilter.classList.toggle("is-list-hidden", offGraph);
  if (listEl) listEl.hidden = view !== "list";
  if (graphArea) graphArea.classList.toggle("in-list", view === "list");
  const tlEl = document.getElementById("timeline-view");
  if (tlEl) tlEl.hidden = view !== "timeline";
  if (graphArea) graphArea.classList.toggle("in-timeline", view === "timeline");
  if (view === "timeline" && typeof renderTimeline === "function") renderTimeline();
  const tools = document.getElementById("list-tools");
  if (tools) tools.hidden = view !== "list";
  const tlTools = document.getElementById("tl-tools");
  if (tlTools) tlTools.hidden = view !== "timeline";
  if (view === "list") { buildCategoryMenu(); renderList(); }
}

(function initListView() {
  document.querySelectorAll(".view-btn").forEach((b) => {
    b.addEventListener("click", () => setView(b.dataset.view));
  });
  const rowsEl = document.getElementById("list-rows");
  if (rowsEl) rowsEl.addEventListener("click", (e) => {
    const yt = e.target.closest(".list-yeartoggle");
    if (yt) {
      const y = yt.dataset.year;
      if (listState.collapsedYears.has(y)) listState.collapsedYears.delete(y);
      else listState.collapsedYears.add(y);
      renderList();
      return;
    }
    const row = e.target.closest(".list-row");
    if (!row) return;
    const id = row.dataset.nodeId;
    // Stay in the list: open the item's card in the side panel. (The camera
    // still pans to it behind the list; the card's "View in graph" flips over.)
    const node = (simulation ? simulation.nodes().find((n) => n.id === id) : null) || nodeById[id];
    if (node) openDetail(node);
  });
  // Sort dropdown.
  const sortFilter = document.getElementById("sort-filter");
  const sortToggle = document.getElementById("sort-toggle");
  const sortMenu = document.getElementById("sort-menu");
  const sortLabel = document.getElementById("sort-label");
  if (sortFilter && sortToggle && sortMenu) {
    const openSort = () => { sortMenu.hidden = false; sortToggle.setAttribute("aria-expanded", "true"); };
    const closeSort = () => { sortMenu.hidden = true; sortToggle.setAttribute("aria-expanded", "false"); };
    sortToggle.addEventListener("click", () => (sortMenu.hidden ? openSort() : closeSort()));
    sortMenu.addEventListener("click", (e) => {
      const b = e.target.closest(".thread-option");
      if (!b) return;
      listState.sort = b.dataset.sort;
      sortMenu.querySelectorAll(".thread-option").forEach((o) => o.classList.toggle("is-selected", o === b));
      if (sortLabel) setDropdownLabel(sortLabel, b.textContent.trim(), b.dataset.short || b.textContent.trim());
      renderList();
      closeSort();
    });
    document.addEventListener("click", (e) => { if (!sortFilter.contains(e.target)) closeSort(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSort(); });
  }
  const filter = document.getElementById("cat-filter");
  const toggle = document.getElementById("cat-toggle");
  const menu = document.getElementById("cat-menu");
  if (!filter || !toggle || !menu) return;
  const openMenu = () => { menu.hidden = false; toggle.setAttribute("aria-expanded", "true"); };
  const closeMenu = () => { menu.hidden = true; toggle.setAttribute("aria-expanded", "false"); };
  toggle.addEventListener("click", () => (menu.hidden ? openMenu() : closeMenu()));
  menu.addEventListener("click", (e) => {
    if (e.target.closest("#cat-clear")) listState.category = "all";
    else {
      const b = e.target.closest(".thread-option");
      if (!b) return;
      listState.category = listState.category === b.dataset.cat ? "all" : b.dataset.cat;
    }
    syncCategoryMenu();
    renderList();
    closeMenu();
  });
  document.addEventListener("click", (e) => { if (!filter.contains(e.target)) closeMenu(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });
})();

// --- tuning panel (troubleshooting) ---------------------------------------

// Controls grouped into titled sections: the shared group renders in the left
// panel, the tier-specific (Hub/Leaf) groups in the right. Each row is
// [key, label, min, max, step, description] — the description is a hover tooltip.
const TUNING_GROUPS = [
  { side: "left", title: "Overall", controls: [
    ["charge", "Charge (repulsion)", -800, 0, 10, "How hard nodes push apart — more negative spreads the graph out."],
    ["linkDistance", "Link distance", 20, 240, 5, "Preferred length of each connection line."],
    ["collidePad", "Collision padding", 0, 80, 1, "Extra empty space kept around every node so they don't overlap."],
    ["gravity", "Centre pull", 0, 0.3, 0.01, "How strongly everything is pulled toward the middle — higher keeps separate clusters close."],
    ["linkWidth", "Line thickness", 0.5, 6, 0.1, "Stroke width of the connection lines (arrowheads scale with it)."],
  ] },
  { side: "right", title: "Hub", controls: [
    ["hubThreshold", "Hub threshold", 0, 20, 1, "Outgoing connections a node needs to count as a hub (bigger, always labelled, pale fill with a ring)."],
    ["growthStep", "Hub growth step", 0, 10, 0.5, "How much a hub's radius grows per outgoing connection."],
    ["hubFont", "Hub font", 8, 40, 1, "Font size of hub labels."],
    ["hubMaxLabelWidth", "Hub max label width", 40, 400, 5, "Pixel width before a hub label is trimmed with an ellipsis."],
    ["hubLabelThreshold", "Hub label threshold", 0, 40, 1, "On-screen size a hub must reach before its label shows (0 = always shown)."],
  ] },
  { side: "right", title: "Leaf", controls: [
    ["nodeBase", "Leaf base radius", 4, 30, 1, "Base radius every node grows from."],
    ["leafStep", "Leaf growth step", 0, 10, 0.5, "How much a leaf's radius grows per outgoing connection."],
    ["leafFont", "Leaf font", 8, 40, 1, "Font size of leaf labels (shown on hover / zoom)."],
    ["leafMaxLabelWidth", "Leaf max label width", 40, 400, 5, "Pixel width before a leaf label is trimmed with an ellipsis."],
    ["leafLabelThreshold", "Leaf label threshold", 0, 40, 1, "On-screen size a leaf must reach before its label appears as you zoom in."],
  ] },
];

// Only these knobs feed the force simulation, so only they re-lay-out the graph.
// Everything else is visual (sizes/labels/colours) and updates in place — the
// layout stays frozen so you can compare settings without it drifting.
const LAYOUT_KEYS = new Set(["charge", "linkDistance", "collidePad", "gravity"]);

// Snapshot of the baked-in defaults, so the Reset button can restore them.
const TUNING_DEFAULTS = { ...TUNING };

// How far along its track a slider is, for the filled part of the track (CSS
// reads --fill; Firefox draws it itself with ::-moz-range-progress).
function sliderFill(input) {
  const min = +input.min, max = +input.max;
  input.style.setProperty("--fill", `${((+input.value - min) / (max - min || 1)) * 100}%`);
}

// One slider row: name and value on a line, the slider under them.
// onChange gets the new number on every move.
function sliderRow(label, min, max, step, value, desc, onChange) {
  const row = document.createElement("label");
  row.className = "tuning-row";
  if (desc) row.title = desc;   // brief explanation on hover
  const head = document.createElement("div");
  head.className = "tuning-head";
  const name = document.createElement("span");
  name.className = "tuning-name";
  name.textContent = label;
  const val = document.createElement("span");
  val.className = "tuning-val";
  val.textContent = value;
  head.append(name, val);
  const input = document.createElement("input");
  input.type = "range";
  input.min = min; input.max = max; input.step = step;
  input.value = value;
  sliderFill(input);
  input.addEventListener("input", () => {
    const v = parseFloat(input.value);
    val.textContent = v;
    sliderFill(input);
    onChange(v);
  });
  row.append(head, input);
  return { row, input, val };
}

function initTuningPanel() {
  if (!tuningPanel || !tuningBtn) return;
  tuningPanel.innerHTML = "";
  // The panel opens in the card's place: docked on the right of the graph,
  // over the card, scrolling on its own.
  if (detail && detail.parentNode) detail.parentNode.appendChild(tuningPanel);

  const setOpen = (open) => {
    tuningPanel.hidden = !open;
    tuningBtn.setAttribute("aria-pressed", open ? "true" : "false");
    if (graphArea) graphArea.classList.toggle("has-tuning", open);
  };

  // Header: title + close.
  const top = document.createElement("div");
  top.className = "tuning-top";
  top.innerHTML = `<span class="tuning-title">Tuning</span>` +
    `<button type="button" class="detail-close tuning-close" aria-label="Close tuning">×</button>`;
  top.querySelector(".tuning-close").addEventListener("click", () => setOpen(false));
  tuningPanel.appendChild(top);

  // Every block in the panel is a titled section with the same spacing:
  // Show, Graph lines, then the slider groups (Overall / Hub / Leaf).
  const makeSection = (titleText) => {
    const section = document.createElement("div");
    section.className = "tuning-section";
    const title = document.createElement("div");
    title.className = "tuning-group-title";
    title.textContent = titleText;
    section.appendChild(title);
    return section;
  };
  // Any graph option change rebuilds the graph and the Threads menu (whose
  // counts follow what's on the graph).
  const rebuild = () => { if (rawData) { resetGraph(); buildThreadMenu(); } };
  const checkbox = (label, title, checked, onChange) => {
    const row = document.createElement("label");
    row.className = "tuning-check";
    row.title = title;
    row.innerHTML = `<input type="checkbox"> ${label}`;
    const input = row.querySelector("input");
    input.checked = checked;
    input.addEventListener("change", () => { onChange(input.checked); rebuild(); });
    return { row, input };
  };

  // Show — what's on the graph.
  const show = makeSection("Show");
  const islands = checkbox("Hide islands", "Leave off small groups not linked to the rest (they stay in the Timeline and List)",
    !showIslands, (on) => { showIslands = !on; syncIslands(); });
  const faint = checkbox("Faint second lines",
    "With First contact or Engaged: draw an item's other lines as pale threads instead of leaving them out",
    SHOW_FAINT, (on) => { SHOW_FAINT = on; });
  // Island size: the biggest group that still counts as an island. Greyed out
  // while "Hide islands" is off, since nothing is hidden then.
  const islandSize = sliderRow("Island size", 1, 10, 1, islandMaxSize,
    "Groups this size or smaller, not linked to the rest, count as islands and are hidden",
    (v) => { islandMaxSize = v; rebuild(); });
  const syncIslands = () => {
    islandSize.input.disabled = showIslands;
    islandSize.row.classList.toggle("is-disabled", showIslands);
  };
  syncIslands();
  show.append(islands.row, islandSize.row, faint.row);
  tuningPanel.appendChild(show);

  // Graph lines — which line to draw when an item came through more than one
  // place (see GRAPH_LINES). "Faint second lines" only matters when it isn't
  // "All lines", so it's greyed out then.
  const lines = makeSection("Graph lines");
  lines.insertAdjacentHTML("beforeend",
    [["all", "All lines"], ["first", "First contact"], ["engaged", "Engaged"]].map(([v, label]) =>
      `<label class="tuning-check"><input type="radio" name="graph-lines" value="${v}"${GRAPH_LINES === v ? " checked" : ""}> ${label}</label>`).join(""));
  const syncFaint = () => {
    faint.input.disabled = GRAPH_LINES === "all";
    faint.row.classList.toggle("is-disabled", faint.input.disabled);
  };
  syncFaint();
  lines.addEventListener("change", (e) => {
    if (e.target.name !== "graph-lines") return;
    GRAPH_LINES = e.target.value;
    syncFaint();
    rebuild();
  });
  tuningPanel.appendChild(lines);

  const rows = [];  // { key, input, val } for the Reset button
  const buildRow = (parent, [key, label, min, max, step, desc]) => {
    const r = sliderRow(label, min, max, step, TUNING[key], desc, (v) => {
      TUNING[key] = v;
      if (!rawData) return;
      // Force knobs re-lay-out; visual knobs update in place (layout stays put).
      if (LAYOUT_KEYS.has(key)) render();
      else refreshVisuals();
    });
    parent.appendChild(r.row);
    rows.push({ key, input: r.input, val: r.val });
  };

  // The slider groups (Overall / Hub / Leaf), each its own section.
  TUNING_GROUPS.forEach((group) => {
    const section = makeSection(group.title);
    group.controls.forEach((ctrl) => buildRow(section, ctrl));
    tuningPanel.appendChild(section);
  });

  // Reset every control back to the baked-in defaults.
  const reset = document.createElement("button");
  reset.type = "button";
  reset.className = "tuning-reset";
  reset.textContent = "Reset to defaults";
  reset.addEventListener("click", () => {
    rows.forEach(({ key, input, val }) => {
      TUNING[key] = TUNING_DEFAULTS[key];
      input.value = TUNING_DEFAULTS[key];
      val.textContent = TUNING_DEFAULTS[key];
      sliderFill(input);
    });
    if (rawData) render();
  });
  tuningPanel.appendChild(reset);

  tuningBtn.addEventListener("click", () => setOpen(tuningPanel.hidden));
}
initTuningPanel();

// --- "last updated" stamp -------------------------------------------------
// Ask the GitHub API for the most recent commit that touched the graph data,
// and show its date under the intro. Best-effort: any failure (offline, rate
// limit, API down) just leaves the line hidden — the graph is unaffected.
(function showLastUpdated() {
  const el = document.getElementById("precursors-updated");
  if (!el) return;
  const url =
    "https://api.github.com/repos/sourfruits/sourfruits.github.io/commits" +
    "?path=data/precursors.json&per_page=1";
  fetch(url)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status))))
    .then((commits) => {
      const iso = commits && commits[0] && commits[0].commit &&
        commits[0].commit.committer && commits[0].commit.committer.date;
      if (!iso) return;
      const d = new Date(iso);
      const nice = d.toLocaleDateString(undefined, {
        year: "numeric", month: DATE_MONTH_STYLE, day: "numeric",
      });
      el.textContent = "Updated " + nice;
      el.hidden = false;
    })
    .catch(() => { /* leave it hidden */ });
})();

// --- boot -----------------------------------------------------------------

Promise.all([
  fetch("data/precursors.json").then((r) => {
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  }),
  // Posts are only needed to list a node's matching posts in the card; a failure
  // there shouldn't sink the whole graph, so swallow it and carry on.
  fetchPosts().catch(() => []),
])
  .then(([graph, posts]) => {
    // Optional category grouping (from precursors.txt); if absent, every kind
    // is simply its own category.
    kindToCategory = parseCategories(graph.categories);
    categoryColor = parseCategoryColors(graph.categories, graph.categoryColors);
    rawData = graph;
    allPosts = posts;
    // A node may omit `label`; derive it from the id so the label stays coupled
    // to the id (e.g. "class-intro-to-film-noir" → "Intro To Film Noir").
    graph.nodes.forEach((n) => { if (!n.label) n.label = humanizeId(n.id); });
    graph.nodes.forEach((n) => { nodeById[n.id] = n; });
    status.textContent = "";
    buildThreadMenu();
    resetGraph();
    setView("graph");   // the page opens on the Graph view (Timeline / List one click away)
  })
  .catch((err) => {
    status.textContent = "Couldn't load the graph. If you opened this file directly, run a local server (see the README).";
    status.classList.add("error");
    console.error(err);
  });
