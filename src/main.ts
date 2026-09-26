import * as d3 from 'd3';
import './style.css';

interface GuestRaw {
  rowIndex?: number;
  name: string;
  surname: string;
  side: string;
  young: string;
  table: string;
}

interface GuestNode extends d3.SimulationNodeDatum {
  id: number;
  rowIndex?: number;
  name: string;
  surname: string;
  fullName: string;
  side: string;
  young: boolean;
  group: string;
  radius: number;
}

interface GuestEdge extends d3.SimulationLinkDatum<GuestNode> {
  source: GuestNode;
  target: GuestNode;
  initial: boolean;
}

const SIDE_COLORS: Record<string, string> = {
  Sara: '#e07cc5',
  Gavriel: '#4e9af1',
  Both: '#8b5cf6',
};

// Venue inventory: how many physical tables of each size exist.
const VENUE_TABLE_INVENTORY: ReadonlyArray<{ size: number; count: number }> = [
  { size: 12, count: 16 },
  { size: 14, count: 2 },
  { size: 18, count: 2 },
  { size: 24, count: 4 },
];

const VENUE_TABLE_SIZES = VENUE_TABLE_INVENTORY.map(t => t.size);

const TABLES = VENUE_TABLE_INVENTORY.flatMap(t => Array(t.count).fill(t.size));

let nodes: GuestNode[] = [];
let edges: GuestEdge[] = [];
let selectedNode: GuestNode | null = null;
let simulation: d3.Simulation<GuestNode, GuestEdge>;
let filterYoungOnly = false;
let filterAdultsOnly = false;

// Cluster names: keyed by the smallest node id in the cluster (runtime).
// For persistence we translate to/from the anchor's name-key.
const clusterNames = new Map<number, string>();

// Locked clusters: stored by anchor name-key (stable across reimports).
// lockedNodeIds is derived from it after every change.
const lockedAnchors = new Set<string>();
let lockedNodeIds = new Set<number>();

// Stable, reimport-safe id for a guest: "name|surname" lowercased.
function nodeKey(n: { name: string; surname: string }): string {
  return `${n.name.trim().toLowerCase()}|${n.surname.trim().toLowerCase()}`;
}

let nodesByKey = new Map<string, GuestNode>();

// Collapse lockedAnchors so each physical locked cluster is represented by
// exactly ONE anchor: the name-key of the lowest-id member of that cluster.
//
// Two anchors can end up in the same connected component after reimports or
// loads (runtime ids reshuffle; the original "min-id member" at lock time may
// no longer be the min-id member now). Without this, downstream code that
// iterates lockedAnchors (the export, the sidebar list, the stats counter)
// emits the same cluster multiple times — which surfaces as members of the
// cluster appearing as title rows of "their own" cluster.
//
// Unresolvable anchors (e.g., a guest removed from the sheet) are kept as-is
// so the user can still see and unlock them from the sidebar.
function canonicalizeLockedAnchors() {
  const next = new Set<string>();
  const seenClusterMinId = new Set<number>();

  for (const key of lockedAnchors) {
    const anchor = nodesByKey.get(key);
    if (!anchor) {
      next.add(key);
      continue;
    }
    const members = getClusterMembers(anchor.id);
    const minId = Math.min(...members.map(m => m.id));
    if (seenClusterMinId.has(minId)) continue;
    seenClusterMinId.add(minId);
    const canonical = members.find(m => m.id === minId)!;
    next.add(nodeKey(canonical));
  }

  if (next.size === lockedAnchors.size) {
    let identical = true;
    for (const k of next) if (!lockedAnchors.has(k)) { identical = false; break; }
    if (identical) return;
  }

  lockedAnchors.clear();
  for (const k of next) lockedAnchors.add(k);
}

function recomputeLockedIds() {
  canonicalizeLockedAnchors();
  const ids = new Set<number>();
  for (const key of lockedAnchors) {
    const anchor = nodesByKey.get(key);
    if (!anchor) continue;
    for (const m of getClusterMembers(anchor.id)) ids.add(m.id);
  }
  lockedNodeIds = ids;
}

function isLockedNode(n: GuestNode): boolean {
  return lockedNodeIds.has(n.id);
}

// d3.forceCenter shifts all nodes equally so the mean of every node ends up at
// the target. That's wrong when many nodes are hidden far away — the visible
// ones get yanked off-center. This custom force computes the mean over only
// visible nodes and shifts only those, so hidden nodes don't affect anything.
function visibleCenterForce(targetX: number, targetY: number, strength: number) {
  let allNodes: GuestNode[] = [];
  const force = function (_alpha: number) {
    let sx = 0, sy = 0, count = 0;
    for (const n of allNodes) {
      if (!isVisible(n)) continue;
      sx += n.x!;
      sy += n.y!;
      count++;
    }
    if (count === 0) return;
    const dx = (sx / count - targetX) * strength;
    const dy = (sy / count - targetY) * strength;
    for (const n of allNodes) {
      if (!isVisible(n)) continue;
      n.x! -= dx;
      n.y! -= dy;
    }
  };
  (force as unknown as { initialize: (n: GuestNode[]) => void }).initialize = (n: GuestNode[]) => {
    allNodes = n;
  };
  return force as unknown as d3.Force<GuestNode, undefined>;
}

function getClusterMembers(startId: number): GuestNode[] {
  const visited = new Set<number>();
  const queue = [startId];
  visited.add(startId);
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const e of edges) {
      const sId = (e.source as GuestNode).id;
      const tId = (e.target as GuestNode).id;
      if (sId === current && !visited.has(tId)) {
        visited.add(tId);
        queue.push(tId);
      } else if (tId === current && !visited.has(sId)) {
        visited.add(sId);
        queue.push(sId);
      }
    }
  }
  return nodes.filter(n => visited.has(n.id));
}

function getClusterKey(members: GuestNode[]): number {
  return Math.min(...members.map(n => n.id));
}

function getClusterName(members: GuestNode[]): string | undefined {
  return clusterNames.get(getClusterKey(members));
}

// BFS over edges, but only through nodes in lockedNodeIds. A single lock action
// can span multiple graph components if old anchors accumulated; exporting via
// getClusterMembers() (full graph) then produced overlapping tables and extra
// bold header rows titled after individual members.
function getLockedConnectedComponents(): GuestNode[][] {
  const lockedIds = lockedNodeIds;
  const visited = new Set<number>();
  const components: GuestNode[][] = [];

  for (const n of nodes) {
    if (!lockedIds.has(n.id) || visited.has(n.id)) continue;
    const component: GuestNode[] = [];
    const queue = [n.id];
    visited.add(n.id);
    while (queue.length > 0) {
      const current = queue.shift()!;
      const node = nodes.find(x => x.id === current)!;
      component.push(node);
      for (const e of edges) {
        const sId = (e.source as GuestNode).id;
        const tId = (e.target as GuestNode).id;
        const other = sId === current ? tId : tId === current ? sId : -1;
        if (other < 0 || !lockedIds.has(other) || visited.has(other)) continue;
        visited.add(other);
        queue.push(other);
      }
    }
    components.push(component);
  }
  return components;
}

// Prefer the name stored for the whole component; otherwise any legacy name
// keyed by a member id inside it (from when subgroups were named separately).
function getClusterNameForComponent(members: GuestNode[]): string | undefined {
  const whole = getClusterName(members);
  if (whole) return whole;
  for (const m of members) {
    const legacy = clusterNames.get(m.id);
    if (legacy) return legacy;
  }
  return undefined;
}

function memberSetKey(members: Array<{ fullName: string }>): string {
  return members.map(m => m.fullName.trim().toLowerCase()).sort().join('\0');
}

// Smallest venue table size that fits the cluster (round up).
function roundUpVenueTableSize(clusterSize: number): number {
  for (const size of VENUE_TABLE_SIZES) {
    if (clusterSize <= size) return size;
  }
  return VENUE_TABLE_SIZES[VENUE_TABLE_SIZES.length - 1]!;
}

function buildVenueTableSummary(
  clusters: Array<{ size: number }>,
): { sizes: number[]; have: Record<number, number>; needed: Record<number, number> } {
  const sizes = [...VENUE_TABLE_SIZES];
  const have: Record<number, number> = {};
  const needed: Record<number, number> = {};
  for (const { size: tableSize, count } of VENUE_TABLE_INVENTORY) {
    have[tableSize] = count;
    needed[tableSize] = 0;
  }
  for (const cluster of clusters) {
    const assigned = roundUpVenueTableSize(cluster.size);
    needed[assigned] = (needed[assigned] ?? 0) + 1;
  }
  return { sizes, have, needed };
}

function setClusterName(members: GuestNode[], name: string) {
  const key = getClusterKey(members);
  if (name.trim()) {
    clusterNames.set(key, name.trim());
  } else {
    clusterNames.delete(key);
  }
}

const svg = d3.select<SVGSVGElement, unknown>('#graph');
const container = document.getElementById('graph-container')!;

let width = container.clientWidth;
let height = container.clientHeight;

svg.attr('width', width).attr('height', height);

const g = svg.append('g');
let edgeGroup = g.append('g').attr('class', 'edges');
let nodeGroup = g.append('g').attr('class', 'nodes');
let labelGroup = g.append('g').attr('class', 'labels');

const zoom = d3.zoom<SVGSVGElement, unknown>()
  .scaleExtent([0.1, 8])
  .on('zoom', (event) => {
    g.attr('transform', event.transform);
  });

svg.call(zoom);

document.getElementById('btn-reset-zoom')!.addEventListener('click', () => {
  const k = INITIAL_ZOOM;
  const transform = d3.zoomIdentity
    .translate(width * (1 - k) / 2, height * (1 - k) / 2)
    .scale(k);
  svg.transition().duration(400).call(zoom.transform, transform);
});

document.getElementById('btn-clear-selection')!.addEventListener('click', () => {
  clearSelection();
});

document.getElementById('btn-repack')!.addEventListener('click', () => {
  repackVisible();
});

document.getElementById('btn-save')!.addEventListener('click', saveEdges);
document.getElementById('btn-export-excel')!.addEventListener('click', exportToExcel);
document.getElementById('btn-export-locked')!.addEventListener('click', exportLockedClusters);
document.getElementById('btn-load')!.addEventListener('click', () => {
  document.getElementById('file-input')!.click();
});
document.getElementById('file-input')!.addEventListener('change', loadEdges);

const filterYoungEl = document.getElementById('filter-young') as HTMLInputElement;
const filterAdultsEl = document.getElementById('filter-adults') as HTMLInputElement;

filterYoungEl.addEventListener('change', () => {
  filterYoungOnly = filterYoungEl.checked;
  if (filterYoungOnly && filterAdultsOnly) {
    filterAdultsOnly = false;
    filterAdultsEl.checked = false;
  }
  applyFilters();
});

filterAdultsEl.addEventListener('change', () => {
  filterAdultsOnly = filterAdultsEl.checked;
  if (filterAdultsOnly && filterYoungOnly) {
    filterYoungOnly = false;
    filterYoungEl.checked = false;
  }
  applyFilters();
});

function isVisible(n: GuestNode): boolean {
  if (lockedNodeIds.has(n.id)) return false;
  if (filterYoungOnly && !n.young) return false;
  if (filterAdultsOnly && n.young) return false;
  return true;
}

let lastVisibilitySignature = '';

function applyFilters() {
  nodeGroup.selectAll<SVGCircleElement, GuestNode>('circle')
    .style('display', d => isVisible(d) ? null : 'none');

  labelGroup.selectAll<SVGGElement, GuestNode>('g.label-group')
    .style('display', d => isVisible(d) ? null : 'none');

  edgeGroup.selectAll<SVGLineElement, GuestEdge>('line')
    .style('display', d => {
      const s = d.source as GuestNode;
      const t = d.target as GuestNode;
      return isVisible(s) && isVisible(t) ? null : 'none';
    });

  const signature = `${filterYoungOnly ? 'y' : '_'}${filterAdultsOnly ? 'a' : '_'}|${Array.from(lockedNodeIds).sort().join(',')}`;
  if (signature !== lastVisibilitySignature) {
    const isFirstRun = lastVisibilitySignature === '';
    lastVisibilitySignature = signature;
    reconfigureForcesForVisibility();
    if (!isFirstRun) repackVisible();
  }

  renderLockedClustersList();
  renderHiddenBridges();
  updateStats();
}

function edgeKey(a: number, b: number): string {
  return `${Math.min(a, b)}-${Math.max(a, b)}`;
}

const edgeSet = new Set<string>();

function addEdge(a: GuestNode, b: GuestNode, initial: boolean): boolean {
  if (lockedNodeIds.has(a.id) || lockedNodeIds.has(b.id)) return false;
  const key = edgeKey(a.id, b.id);
  if (edgeSet.has(key)) return false;
  edgeSet.add(key);
  const edge: GuestEdge = { source: a, target: b, initial };
  edges.push(edge);
  return true;
}

function removeEdge(a: number, b: number): boolean {
  if (lockedNodeIds.has(a) || lockedNodeIds.has(b)) return false;
  const key = edgeKey(a, b);
  if (!edgeSet.has(key)) return false;
  edgeSet.delete(key);
  edges = edges.filter(e => {
    const sId = (e.source as GuestNode).id;
    const tId = (e.target as GuestNode).id;
    return edgeKey(sId, tId) !== key;
  });
  return true;
}

function buildInitialEdges() {
  const groups = new Map<string, GuestNode[]>();
  for (const n of nodes) {
    if (!n.group) continue;
    if (!groups.has(n.group)) groups.set(n.group, []);
    groups.get(n.group)!.push(n);
  }
  for (const [, members] of groups) {
    if (members.length < 2) continue;
    for (let i = 0; i < members.length - 1; i++) {
      addEdge(members[i], members[i + 1], true);
    }
  }
}

async function init() {
  const resp = await fetch(`/guests_data.json?t=${Date.now()}`, { cache: 'no-store' });
  const raw: GuestRaw[] = await resp.json();

  nodes = raw.map((g, i) => ({
    id: i,
    rowIndex: g.rowIndex,
    name: g.name,
    surname: g.surname,
    fullName: `${g.name} ${g.surname}`.trim(),
    side: g.side || 'Both',
    young: g.young === '1',
    group: g.table,
    radius: g.young === '1' ? 8 : 11,
    x: undefined as unknown as number,
    y: undefined as unknown as number,
  }));

  nodesByKey = new Map();
  for (const n of nodes) {
    const key = nodeKey(n);
    if (nodesByKey.has(key)) {
      console.warn(`Duplicate name-key detected: "${n.fullName}". Edges to this name will only resolve to one of the duplicates. Disambiguate in the sheet.`);
    }
    nodesByKey.set(key, n);
  }

  const groupCenters = new Map<string, { x: number; y: number }>();
  const uniqueGroups = [...new Set(nodes.map(n => n.group).filter(Boolean))];
  const cols = Math.ceil(Math.sqrt(uniqueGroups.length));
  uniqueGroups.forEach((grp, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    groupCenters.set(grp, {
      x: width * 0.2 + (col / (cols - 1 || 1)) * width * 0.6,
      y: height * 0.2 + (row / (Math.ceil(uniqueGroups.length / cols) - 1 || 1)) * height * 0.6,
    });
  });

  for (const n of nodes) {
    const center = groupCenters.get(n.group) || { x: width / 2, y: height / 2 };
    n.x = center.x + (Math.random() - 0.5) * 80;
    n.y = center.y + (Math.random() - 0.5) * 80;
  }

  // NOTE: buildInitialEdges() is no longer called here. It's invoked only as
  // a fallback in the bootstrap below when there is no saved state at all.
  // Otherwise it would silently re-add chain edges that the user may have
  // intentionally removed.

  simulation = d3.forceSimulation<GuestNode>(nodes)
    .force('link', d3.forceLink<GuestNode, GuestEdge>(edges)
      .id(d => d.id)
      .distance(26)
      .strength(0.7))
    .force('charge', d3.forceManyBody<GuestNode>().strength(d => isVisible(d) ? -80 : 0))
    .force('center', visibleCenterForce(width / 2, height / 2, 0.12))
    .force('collision', d3.forceCollide<GuestNode>().radius(d => isVisible(d) ? d.radius + 3 : 0))
    // Gentle gravity so disconnected clusters don't drift apart over time.
    .force('gx', d3.forceX<GuestNode>(width / 2).strength(d => isVisible(d) ? 0.04 : 0))
    .force('gy', d3.forceY<GuestNode>(height / 2).strength(d => isVisible(d) ? 0.04 : 0))
    .alphaDecay(0.02)
    .on('tick', ticked);

  const linkForce = simulation.force<d3.ForceLink<GuestNode, GuestEdge>>('link');
  if (linkForce) {
    linkForce.strength(e => {
      const s = e.source as GuestNode;
      const t = e.target as GuestNode;
      return isVisible(s) && isVisible(t) ? 0.7 : 0;
    });
  }

  render();
  setInitialZoom();
  updateStats();
}

const INITIAL_ZOOM = 0.85;

function reconfigureForcesForVisibility() {
  if (!simulation) return;
  simulation
    .force('charge', d3.forceManyBody<GuestNode>().strength(d => isVisible(d) ? -80 : 0))
    .force('collision', d3.forceCollide<GuestNode>().radius(d => isVisible(d) ? d.radius + 3 : 0))
    .force('gx', d3.forceX<GuestNode>(width / 2).strength(d => isVisible(d) ? 0.04 : 0))
    .force('gy', d3.forceY<GuestNode>(height / 2).strength(d => isVisible(d) ? 0.04 : 0));

  const linkForce = simulation.force<d3.ForceLink<GuestNode, GuestEdge>>('link');
  if (linkForce) {
    linkForce.strength(e => {
      const s = e.source as GuestNode;
      const t = e.target as GuestNode;
      return isVisible(s) && isVisible(t) ? 0.7 : 0;
    });
  }
  simulation.alpha(0.6).restart();
}

let repackResetTimer: number | null = null;

function repackVisible() {
  if (!simulation) return;
  const visible = nodes.filter(isVisible);
  if (visible.length === 0) return;

  let sumX = 0, sumY = 0;
  for (const n of visible) {
    sumX += n.x!;
    sumY += n.y!;
  }
  const cx = sumX / visible.length;
  const cy = sumY / visible.length;

  let maxDist = 0;
  for (const n of visible) {
    const dx = n.x! - cx;
    const dy = n.y! - cy;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist > maxDist) maxDist = dist;
  }

  const targetSpread = Math.min(width, height) * 0.18;
  const scale = maxDist > 0 ? Math.min(targetSpread / maxDist, 1) : 1;
  const targetX = width / 2;
  const targetY = height / 2;

  for (const n of visible) {
    // small jitter so coincident points have somewhere to go
    const jx = (Math.random() - 0.5) * 20;
    const jy = (Math.random() - 0.5) * 20;
    n.x = targetX + (n.x! - cx) * scale + jx;
    n.y = targetY + (n.y! - cy) * scale + jy;
    n.vx = 0;
    n.vy = 0;
    // Release pins (from drag) so the layout can actually rearrange.
    n.fx = null;
    n.fy = null;
  }

  // Just enough repulsion to prevent overlap + STRONG gravity so disconnected
  // clusters collapse toward the center instead of floating in their own area.
  simulation
    .force('charge', d3.forceManyBody<GuestNode>().strength(d => isVisible(d) ? -30 : 0))
    .force('collision', d3.forceCollide<GuestNode>().radius(d => isVisible(d) ? d.radius + 2 : 0))
    .force('gx', d3.forceX<GuestNode>(width / 2).strength(d => isVisible(d) ? 0.25 : 0))
    .force('gy', d3.forceY<GuestNode>(height / 2).strength(d => isVisible(d) ? 0.25 : 0));

  simulation.alpha(1).restart();

  // After things settle, restore the normal forces.
  if (repackResetTimer != null) clearTimeout(repackResetTimer);
  repackResetTimer = window.setTimeout(() => {
    reconfigureForcesForVisibility();
    repackResetTimer = null;
  }, 1500);
}

function setInitialZoom() {
  const k = INITIAL_ZOOM;
  const transform = d3.zoomIdentity
    .translate(width * (1 - k) / 2, height * (1 - k) / 2)
    .scale(k);
  svg.call(zoom.transform, transform);
}

function render() {
  const edgeSel = edgeGroup.selectAll<SVGLineElement, GuestEdge>('line')
    .data(edges, (d: GuestEdge) => edgeKey((d.source as GuestNode).id, (d.target as GuestNode).id));

  edgeSel.exit().remove();

  edgeSel.enter()
    .append('line')
    .attr('class', d => `edge-line ${d.initial ? '' : 'manual'}`)
    .on('click', (_event, d) => {
      const sId = (d.source as GuestNode).id;
      const tId = (d.target as GuestNode).id;
      if (!removeEdge(sId, tId)) return;
      restartSimulation([sId, tId]);
      render();
      recomputeLockedIds();
      applyFilters();
    })
    .merge(edgeSel)
    .attr('class', d => `edge-line ${d.initial ? '' : 'manual'}`);

  const nodeSel = nodeGroup.selectAll<SVGCircleElement, GuestNode>('circle')
    .data(nodes, (d: GuestNode) => d.id);

  nodeSel.exit().remove();

  const nodeEnter = nodeSel.enter()
    .append('circle')
    .attr('class', 'node-circle')
    .attr('r', d => d.radius)
    .attr('fill', d => SIDE_COLORS[d.side] || SIDE_COLORS.Both)
    .on('click', (_event, d) => {
      _event.stopPropagation();
      handleNodeClick(d);
    })
    .call(d3.drag<SVGCircleElement, GuestNode>()
      .on('start', dragStarted)
      .on('drag', dragged)
      .on('end', dragEnded));

  nodeEnter.append('title').text(d => `${d.fullName}\n${d.group || 'No group'}\n${d.side}`);

  nodeEnter.merge(nodeSel);

  const labelSel = labelGroup.selectAll<SVGGElement, GuestNode>('g.label-group')
    .data(nodes, (d: GuestNode) => d.id);

  labelSel.exit().remove();

  const labelEnter = labelSel.enter()
    .append('g')
    .attr('class', 'label-group');

  labelEnter.append('text')
    .attr('class', 'node-label node-label-name')
    .attr('dy', d => d.radius + 12)
    .text(d => d.name);

  labelEnter.append('text')
    .attr('class', 'node-label node-label-surname')
    .attr('dy', d => d.radius + 22)
    .text(d => d.surname);

  labelEnter.merge(labelSel);

  // Ensure any newly-created elements (especially edges) get positioned
  // immediately, even when the simulation is stopped.
  ticked();
}

function ticked() {
  edgeGroup.selectAll<SVGLineElement, GuestEdge>('line')
    .attr('x1', d => (d.source as GuestNode).x!)
    .attr('y1', d => (d.source as GuestNode).y!)
    .attr('x2', d => (d.target as GuestNode).x!)
    .attr('y2', d => (d.target as GuestNode).y!);

  nodeGroup.selectAll<SVGCircleElement, GuestNode>('circle')
    .attr('cx', d => d.x!)
    .attr('cy', d => d.y!);

  labelGroup.selectAll<SVGGElement, GuestNode>('g.label-group')
    .selectAll<SVGTextElement, unknown>('text')
    .attr('x', function() {
      const d = d3.select<SVGGElement, GuestNode>(this.parentNode as SVGGElement).datum();
      return d.x!;
    })
    .attr('y', function() {
      const d = d3.select<SVGGElement, GuestNode>(this.parentNode as SVGGElement).datum();
      return d.y!;
    });
}

function handleNodeClick(d: GuestNode) {
  if (selectedNode === null) {
    selectedNode = d;
    highlightNode(d, true);
    showNodeInfo(d);
  } else if (selectedNode.id === d.id) {
    clearSelection();
  } else {
    const affected: number[] = [selectedNode.id, d.id];
    const key = edgeKey(selectedNode.id, d.id);
    if (edgeSet.has(key)) {
      removeEdge(selectedNode.id, d.id);
    } else {
      addEdge(selectedNode, d, false);
    }
    clearSelection();
    restartSimulation(affected);
    render();
    recomputeLockedIds();
    applyFilters();
  }
}

function highlightNode(d: GuestNode, on: boolean) {
  nodeGroup.selectAll<SVGCircleElement, GuestNode>('circle')
    .classed('selected', n => on && n.id === d.id);
}

function clearSelection() {
  if (selectedNode) highlightNode(selectedNode, false);
  selectedNode = null;
  document.getElementById('selected-node-info')!.innerHTML = '';
}

function showNodeInfo(d: GuestNode) {
  const connected = edges
    .filter(e => {
      const sId = (e.source as GuestNode).id;
      const tId = (e.target as GuestNode).id;
      return sId === d.id || tId === d.id;
    })
    .map(e => {
      const sId = (e.source as GuestNode).id;
      return sId === d.id ? (e.target as GuestNode) : (e.source as GuestNode);
    });

  const clusterMembers = getClusterMembers(d.id);
  const currentClusterName = getClusterName(clusterMembers) || '';
  const hasCluster = clusterMembers.length > 1;
  const anchor = clusterMembers.reduce((a, b) => a.id < b.id ? a : b, clusterMembers[0]);
  const isLocked = lockedAnchors.has(nodeKey(anchor));

  const el = document.getElementById('selected-node-info')!;
  el.innerHTML = `
    <div class="node-detail">
      <div class="node-name">${d.fullName}</div>
      <div class="node-meta">${d.side} &middot; ${d.group || 'No group'}${d.young ? ' &middot; Young' : ''}${isLocked ? ' &middot; <span class="locked-tag">Locked</span>' : ''}</div>
    </div>
    ${hasCluster ? `
      <div class="cluster-section">
        <div class="cluster-header">Cluster (${clusterMembers.length} people)</div>
        <div class="cluster-name-row">
          <input type="text" id="cluster-name-input"
            placeholder="Name this cluster..."
            value="${currentClusterName.replace(/"/g, '&quot;')}"
            ${isLocked ? 'disabled' : ''} />
          <button id="btn-set-cluster-name" ${isLocked ? 'disabled' : ''}>Set</button>
        </div>
        ${currentClusterName ? `<div class="cluster-current-name">Current: <strong>${currentClusterName}</strong></div>` : ''}
        <button id="btn-toggle-lock" class="lock-button ${isLocked ? 'unlock' : 'lock'}">
          ${isLocked ? 'Unlock cluster' : 'Lock cluster &amp; hide'}
        </button>
      </div>
    ` : ''}
    ${connected.length > 0 ? `
      <div class="connected-list">
        <div class="connected-header">Connected to (${connected.length}):</div>
        ${connected.map(c => `<div class="connected-person" data-id="${c.id}">${c.fullName}</div>`).join('')}
      </div>
    ` : ''}
  `;

  if (hasCluster) {
    const nameInput = document.getElementById('cluster-name-input') as HTMLInputElement;
    const setBtn = document.getElementById('btn-set-cluster-name')!;
    const applyName = () => {
      if (isLocked) return;
      setClusterName(clusterMembers, nameInput.value);
      showNodeInfo(d);
    };
    setBtn.addEventListener('click', applyName);
    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') applyName();
    });

    document.getElementById('btn-toggle-lock')!.addEventListener('click', () => {
      const key = nodeKey(anchor);
      if (lockedAnchors.has(key)) {
        lockedAnchors.delete(key);
      } else {
        lockedAnchors.add(key);
        clearSelection();
      }
      recomputeLockedIds();
      applyFilters();
    });
  }

  el.querySelectorAll('.connected-person').forEach(item => {
    item.addEventListener('click', () => {
      const targetId = parseInt((item as HTMLElement).dataset.id!);
      const target = nodes.find(n => n.id === targetId);
      if (target) {
        clearSelection();
        selectedNode = target;
        highlightNode(target, true);
        showNodeInfo(target);
      }
    });
  });
}

function restartSimulation(affected?: Iterable<number>) {
  const linkForce = simulation.force<d3.ForceLink<GuestNode, GuestEdge>>('link');
  if (linkForce) linkForce.links(edges);

  if (affected !== undefined) {
    // Edge add/remove: keep every node exactly where it is. No physics.
    // (Positions are refreshed by render() -> ticked() in the caller.)
    simulation.stop();
  } else {
    simulation.alpha(0.3).restart();
  }
}

function dragStarted(event: d3.D3DragEvent<SVGCircleElement, GuestNode, GuestNode>) {
  // Freeze the simulation entirely. Only the dragged node moves.
  simulation.stop();
  event.subject.fx = event.subject.x;
  event.subject.fy = event.subject.y;
}

function dragged(event: d3.D3DragEvent<SVGCircleElement, GuestNode, GuestNode>) {
  event.subject.fx = event.x;
  event.subject.fy = event.y;
  event.subject.x = event.x;
  event.subject.y = event.y;
  ticked();
}

function dragEnded(_event: d3.D3DragEvent<SVGCircleElement, GuestNode, GuestNode>) {
  // Leave fx/fy set so the node stays exactly where the user dropped it.
}

function updateStats() {
  const el = document.getElementById('stats-content')!;
  const totalGuests = nodes.length;
  const totalEdges = edges.length;
  const manualEdges = edges.filter(e => !e.initial).length;
  const saraCount = nodes.filter(n => n.side === 'Sara').length;
  const gavrielCount = nodes.filter(n => n.side === 'Gavriel').length;
  const bothCount = nodes.filter(n => n.side === 'Both').length;
  const lockedCount = lockedNodeIds.size;
  const visibleCount = nodes.filter(isVisible).length;
  const hiddenCount = totalGuests - visibleCount;

  const lockedClusterCount = getLockedConnectedComponents().length;

  el.innerHTML = `
    <div>Guests: <strong>${totalGuests}</strong> (${visibleCount} visible, ${hiddenCount} hidden)</div>
    <div>Locked: <strong>${lockedCount}</strong> in ${lockedClusterCount} cluster${lockedClusterCount === 1 ? '' : 's'}</div>
    <div>Sara: <strong>${saraCount}</strong> / Gavriel: <strong>${gavrielCount}</strong> / Both: <strong>${bothCount}</strong></div>
    <div>Edges: <strong>${totalEdges}</strong> (${manualEdges} manual)</div>
    <div>Tables: <strong>${TABLES.length}</strong> (${TABLES.reduce((a, b) => a + b, 0)} seats)</div>
  `;
}

function renderHiddenBridges() {
  const el = document.getElementById('hidden-bridges-content');
  if (!el) return;

  if (lockedNodeIds.size === 0 && !filterYoungOnly && !filterAdultsOnly) {
    el.innerHTML = '<p class="hint">No filters active.</p>';
    return;
  }

  const bridges: Array<{ node: GuestNode; neighbors: GuestNode[] }> = [];
  for (const n of nodes) {
    if (isVisible(n)) continue;
    const neighborIds = new Set<number>();
    for (const e of edges) {
      const s = e.source as GuestNode;
      const t = e.target as GuestNode;
      if (s.id === n.id && isVisible(t)) neighborIds.add(t.id);
      else if (t.id === n.id && isVisible(s)) neighborIds.add(s.id);
    }
    if (neighborIds.size >= 2) {
      bridges.push({
        node: n,
        neighbors: nodes.filter(x => neighborIds.has(x.id)),
      });
    }
  }

  if (bridges.length === 0) {
    el.innerHTML = '<p class="hint">No hidden people are connecting visible clusters.</p>';
    return;
  }

  bridges.sort((a, b) => b.neighbors.length - a.neighbors.length);

  el.innerHTML = bridges.map(b => {
    const groupCounts = new Map<string, number>();
    for (const nb of b.neighbors) {
      groupCounts.set(nb.group || '(no group)', (groupCounts.get(nb.group || '(no group)') || 0) + 1);
    }
    const groupSummary = Array.from(groupCounts.entries())
      .map(([g, c]) => `${g} (${c})`).join(', ');
    const reason = lockedNodeIds.has(b.node.id) ? 'locked' : 'not young';
    return `<div class="bridge-item" data-id="${b.node.id}">
      <div class="bridge-name">${b.node.fullName} <span class="bridge-tag">${reason}</span></div>
      <div class="bridge-meta">in <em>${b.node.group || 'no group'}</em></div>
      <div class="bridge-meta">bridges ${b.neighbors.length} visible &middot; ${groupSummary}</div>
    </div>`;
  }).join('');

  el.querySelectorAll<HTMLElement>('.bridge-item').forEach(item => {
    item.addEventListener('click', () => {
      const id = parseInt(item.dataset.id!);
      const target = nodes.find(n => n.id === id);
      if (!target) return;
      const wasFiltered = filterYoungOnly || filterAdultsOnly;
      filterYoungOnly = false;
      filterAdultsOnly = false;
      filterYoungEl.checked = false;
      filterAdultsEl.checked = false;
      applyFilters();
      clearSelection();
      selectedNode = target;
      highlightNode(target, true);
      showNodeInfo(target);
      if (wasFiltered) {
        const status = document.getElementById('reimport-status')!;
        status.textContent = `Showing all (was filtered). Toggle back when done.`;
        status.className = '';
      }
    });
  });
}

function renderLockedClustersList() {
  const el = document.getElementById('locked-clusters-content');
  if (!el) return;

  if (lockedAnchors.size === 0) {
    el.innerHTML = '<p class="hint">No locked clusters. Lock a cluster from its selection panel to hide it.</p>';
    return;
  }

  const items: string[] = [];
  let tableNum = 0;
  for (const members of getLockedConnectedComponents()) {
    if (members.length === 0) continue;
    tableNum++;
    const name = getClusterNameForComponent(members) || `Table ${tableNum}`;
    const anchorNode = members.reduce((a, b) => a.id < b.id ? a : b);
    items.push(`<div class="locked-cluster-item">
      <div class="locked-cluster-info">
        <div class="locked-cluster-name">${name}</div>
        <div class="locked-cluster-meta">${members.length} ${members.length === 1 ? 'person' : 'people'}</div>
      </div>
      <button class="btn-unlock" data-key="${nodeKey(anchorNode)}">Unlock</button>
    </div>`);
  }
  for (const key of lockedAnchors) {
    if (nodesByKey.has(key)) continue;
    items.push(`<div class="locked-cluster-item missing">
      <div class="locked-cluster-name">(missing) <span class="locked-cluster-key">${key}</span></div>
      <button class="btn-unlock" data-key="${key}">Unlock</button>
    </div>`);
  }
  el.innerHTML = items.join('');

  el.querySelectorAll<HTMLButtonElement>('.btn-unlock').forEach(btn => {
    btn.addEventListener('click', () => {
      // Unlocking removes ALL anchors in this physical cluster, not just the
      // one whose button was clicked. Otherwise a redundant leftover anchor
      // would keep the cluster locked.
      const clickedKey = btn.dataset.key!;
      const clickedAnchor = nodesByKey.get(clickedKey);
      if (!clickedAnchor) {
        lockedAnchors.delete(clickedKey);
      } else {
        const clusterIds = new Set(getClusterMembers(clickedAnchor.id).map(m => m.id));
        for (const k of Array.from(lockedAnchors)) {
          const a = nodesByKey.get(k);
          if (a && clusterIds.has(a.id)) lockedAnchors.delete(k);
        }
      }
      recomputeLockedIds();
      applyFilters();
    });
  });
}

// Pan to a node without changing the current zoom level (translate-only).
function panToNode(d: GuestNode) {
  const transform = d3.zoomTransform(svg.node()!);
  const k = transform.k;
  const target = d3.zoomIdentity
    .translate(width / 2 - d.x! * k, height / 2 - d.y! * k)
    .scale(k);
  svg.transition().duration(350).call(zoom.transform, target);
}

// Search
const searchInput = document.getElementById('search-input') as HTMLInputElement;
const searchResults = document.getElementById('search-results')!;
const searchMeta = document.getElementById('search-meta')!;

let currentMatches: GuestNode[] = [];

function clearSearchHighlights() {
  currentMatches = [];
  searchResults.innerHTML = '';
  searchMeta.innerHTML = '';
  nodeGroup.selectAll<SVGCircleElement, GuestNode>('circle').classed('highlighted', false);
}

function renderSearch(query: string) {
  if (query.length < 2) {
    clearSearchHighlights();
    return;
  }

  currentMatches = nodes.filter(n =>
    n.fullName.toLowerCase().includes(query) || n.group.toLowerCase().includes(query)
  );

  const matchIds = new Set(currentMatches.map(m => m.id));
  nodeGroup.selectAll<SVGCircleElement, GuestNode>('circle')
    .classed('highlighted', d => matchIds.has(d.id));

  const totalText = currentMatches.length === 0
    ? 'No matches'
    : `${currentMatches.length} match${currentMatches.length === 1 ? '' : 'es'} highlighted in yellow${currentMatches.length > 20 ? ' (showing top 20)' : ''}`;
  searchMeta.textContent = totalText;

  searchResults.innerHTML = currentMatches.slice(0, 20).map(m =>
    `<div class="search-result-item" data-id="${m.id}">
       <div class="row-main">${m.fullName} <span style="color:var(--text-muted)">${m.group || ''}</span></div>
       <button class="row-go" data-id="${m.id}" title="Pan to this person (keeps your zoom)">Find</button>
     </div>`
  ).join('');

  // Clicking a row (or the Find button) only pans to the person. It does NOT
  // set them as the current selection — otherwise a later click on the graph
  // would treat that searched person as the first selection and create a
  // surprise edge.
  const panToById = (id: number) => {
    const target = nodes.find(n => n.id === id);
    if (target) panToNode(target);
  };

  searchResults.querySelectorAll<HTMLElement>('.search-result-item').forEach(item => {
    item.addEventListener('click', () => {
      panToById(parseInt(item.dataset.id!));
    });
  });

  searchResults.querySelectorAll<HTMLButtonElement>('.row-go').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      panToById(parseInt(btn.dataset.id!));
    });
  });
}

searchInput.addEventListener('input', () => {
  renderSearch(searchInput.value.trim().toLowerCase());
});

searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && currentMatches.length > 0) {
    e.preventDefault();
    panToNode(currentMatches[0]);
  } else if (e.key === 'Escape') {
    searchInput.value = '';
    clearSearchHighlights();
  }
});

// Connect To
const connectAInput = document.getElementById('connect-a') as HTMLInputElement;
const connectBInput = document.getElementById('connect-b') as HTMLInputElement;
const connectAResults = document.getElementById('connect-a-results')!;
const connectBResults = document.getElementById('connect-b-results')!;
const connectABadge = document.getElementById('connect-a-selected')!;
const connectBBadge = document.getElementById('connect-b-selected')!;
const connectStatus = document.getElementById('connect-status')!;

let connectA: GuestNode | null = null;
let connectB: GuestNode | null = null;

function setupConnectAutocomplete(
  input: HTMLInputElement,
  resultsEl: HTMLElement,
  badgeEl: HTMLElement,
  setNode: (n: GuestNode | null) => void,
) {
  input.addEventListener('input', () => {
    const query = input.value.trim().toLowerCase();
    if (query.length < 2) {
      resultsEl.innerHTML = '';
      return;
    }
    const matches = nodes.filter(n =>
      n.fullName.toLowerCase().includes(query)
    ).slice(0, 10);

    resultsEl.innerHTML = matches.map(m =>
      `<div class="connect-result-item" data-id="${m.id}">${m.fullName} <span style="color:var(--text-muted)">${m.group}</span></div>`
    ).join('');

    resultsEl.querySelectorAll('.connect-result-item').forEach(item => {
      item.addEventListener('click', () => {
        const id = parseInt((item as HTMLElement).dataset.id!);
        const node = nodes.find(n => n.id === id)!;
        setNode(node);
        input.value = '';
        resultsEl.innerHTML = '';
        badgeEl.innerHTML = `<span class="badge">${node.fullName}<span class="badge-remove">&times;</span></span>`;
        badgeEl.querySelector('.badge-remove')!.addEventListener('click', () => {
          setNode(null);
          badgeEl.innerHTML = '';
        });
        connectStatus.textContent = '';
        connectStatus.className = '';
      });
    });
  });
}

setupConnectAutocomplete(connectAInput, connectAResults, connectABadge, (n) => { connectA = n; });
setupConnectAutocomplete(connectBInput, connectBResults, connectBBadge, (n) => { connectB = n; });

document.getElementById('btn-connect')!.addEventListener('click', () => {
  if (!connectA || !connectB) {
    connectStatus.textContent = 'Select both people first';
    connectStatus.className = 'error';
    return;
  }
  if (connectA.id === connectB.id) {
    connectStatus.textContent = 'Cannot connect a person to themselves';
    connectStatus.className = 'error';
    return;
  }
  const key = edgeKey(connectA.id, connectB.id);
  if (edgeSet.has(key)) {
    connectStatus.textContent = `${connectA.name} and ${connectB.name} are already connected`;
    connectStatus.className = 'error';
    return;
  }
  const affected = [connectA.id, connectB.id];
  if (!addEdge(connectA, connectB, false)) {
    connectStatus.textContent = 'One of them is in a locked cluster';
    connectStatus.className = 'error';
    return;
  }
  restartSimulation(affected);
  render();
  recomputeLockedIds();
  applyFilters();
  connectStatus.textContent = `Connected ${connectA.name} ↔ ${connectB.name}`;
  connectStatus.className = 'success';

  connectA = null;
  connectB = null;
  connectABadge.innerHTML = '';
  connectBBadge.innerHTML = '';
});

function saveEdges() {
  const blob = new Blob([JSON.stringify(serializeState(), null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'seating-state.json';
  a.click();
  URL.revokeObjectURL(a.href);
}

function loadEdges(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = (e) => {
    if (deserializeState(e.target!.result as string)) {
      restartSimulation();
      render();
      applyFilters();
    } else {
      alert('Invalid file format');
    }
  };
  reader.readAsText(file);
  input.value = '';
}

function exportToExcel() {
  const visited = new Set<number>();
  const assignments: Array<{ rowIndex?: number; name: string; surname: string; cluster: string }> = [];

  for (const node of nodes) {
    if (visited.has(node.id)) continue;
    const members = getClusterMembers(node.id);
    const name = getClusterName(members) || '';
    for (const m of members) {
      visited.add(m.id);
      assignments.push({ rowIndex: m.rowIndex, name: m.name, surname: m.surname, cluster: name });
    }
  }

  const blob = new Blob([JSON.stringify(assignments, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'cluster-assignments.json';
  a.click();
  URL.revokeObjectURL(a.href);
}

function buildLockedClustersPayload() {
  canonicalizeLockedAnchors();

  const clusters: Array<{
    name: string;
    size: number;
    assignedTableSize: number;
    anchor: string;
    members: Array<{ name: string; surname: string; fullName: string; side: string; young: boolean }>;
  }> = [];

  const seenMemberSets = new Set<string>();
  let tableNum = 0;

  for (const members of getLockedConnectedComponents()) {
    if (members.length === 0) continue;

    const memberPayload = members.map(m => ({
      name: m.name,
      surname: m.surname,
      fullName: m.fullName,
      side: m.side,
      young: m.young,
    }));

    const setKey = memberSetKey(memberPayload);
    if (seenMemberSets.has(setKey)) continue;
    seenMemberSets.add(setKey);

    tableNum++;
    // Only use a user-assigned cluster name. Never put a guest's name in the
    // title row (the old "X's cluster" fallback made members look like headers).
    const explicitName = getClusterNameForComponent(members);
    const name = explicitName || `Table ${tableNum}`;

    const sorted = [...memberPayload].sort((a, b) =>
      a.fullName.localeCompare(b.fullName),
    );
    const anchorNode = members.reduce((a, b) => a.id < b.id ? a : b);

    clusters.push({
      name,
      size: members.length,
      assignedTableSize: roundUpVenueTableSize(members.length),
      anchor: nodeKey(anchorNode),
      members: sorted,
    });
  }

  clusters.sort((a, b) => a.name.localeCompare(b.name));

  const tableSummary = buildVenueTableSummary(clusters);

  return {
    exportedAt: new Date().toISOString(),
    totalClusters: clusters.length,
    totalGuests: clusters.reduce((acc, c) => acc + c.size, 0),
    tableSummary,
    clusters,
  };
}

async function exportLockedClusters() {
  const btn = document.getElementById('btn-export-locked') as HTMLButtonElement;
  const status = document.getElementById('reimport-status')!;

  if (lockedAnchors.size === 0) {
    status.textContent = 'No locked clusters to export. Lock at least one cluster first.';
    status.className = 'error';
    return;
  }

  const payload = buildLockedClustersPayload();

  btn.disabled = true;
  status.textContent = `Writing ${payload.totalClusters} cluster${payload.totalClusters === 1 ? '' : 's'} (${payload.totalGuests} guests) to the sheet...`;
  status.className = '';

  try {
    const resp = await fetch('/api/export-locked-clusters', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const text = await resp.text();
    let parsed: { ok?: boolean; stdout?: string; stderr?: string; error?: string } = {};
    try { parsed = JSON.parse(text); } catch { /* keep raw */ }

    if (!resp.ok || !parsed.ok) {
      const detail = parsed.stderr?.trim() || parsed.error || text.slice(0, 200);
      throw new Error(detail || `HTTP ${resp.status}`);
    }
    status.textContent = `Done. Wrote ${payload.totalClusters} cluster${payload.totalClusters === 1 ? '' : 's'} (${payload.totalGuests} guests) to the "Locked Clusters" tab.`;
    status.className = 'success';
  } catch (err) {
    status.textContent = `Export failed: ${(err as Error).message}`;
    status.className = 'error';
  } finally {
    btn.disabled = false;
  }
}

// Persistence uses name-keys ("name|surname") so it survives reimports.
function serializeState() {
  const clusterNameEntries: Array<{ anchor: string; name: string }> = [];
  for (const [id, name] of clusterNames.entries()) {
    const anchor = nodes.find(n => n.id === id);
    if (anchor) clusterNameEntries.push({ anchor: nodeKey(anchor), name });
  }
  return {
    version: 2,
    edges: edges.map(e => ({
      source: nodeKey(e.source as GuestNode),
      target: nodeKey(e.target as GuestNode),
      initial: e.initial,
    })),
    clusterNames: clusterNameEntries,
    lockedClusters: Array.from(lockedAnchors).map(anchor => ({ anchor })),
  };
}

function deserializeState(raw: string): boolean {
  try {
    const data = JSON.parse(raw);
    const isV2 = data && typeof data === 'object' && data.version === 2;

    edges = [];
    edgeSet.clear();
    clusterNames.clear();
    lockedAnchors.clear();

    const edgeList: Array<{ source: number | string; target: number | string; initial: boolean }> =
      Array.isArray(data) ? data : (data.edges || []);

    const resolve = (key: number | string): GuestNode | undefined => {
      if (typeof key === 'number') return nodes.find(n => n.id === key);
      return nodesByKey.get(key);
    };

    for (const d of edgeList) {
      const sourceNode = resolve(d.source);
      const targetNode = resolve(d.target);
      if (sourceNode && targetNode) {
        // Bypass the locked guard during load by inserting directly.
        const k = edgeKey(sourceNode.id, targetNode.id);
        if (!edgeSet.has(k)) {
          edgeSet.add(k);
          edges.push({ source: sourceNode, target: targetNode, initial: d.initial });
        }
      }
    }

    if (isV2 && Array.isArray(data.clusterNames)) {
      for (const entry of data.clusterNames as Array<{ anchor: string; name: string }>) {
        const anchor = nodesByKey.get(entry.anchor);
        if (!anchor) continue;
        const members = getClusterMembers(anchor.id);
        const minId = Math.min(...members.map(m => m.id));
        clusterNames.set(minId, entry.name);
      }
    } else if (data.clusterNames) {
      for (const [key, name] of data.clusterNames as Array<[number, string]>) {
        clusterNames.set(key, name);
      }
    }

    if (isV2 && Array.isArray(data.lockedClusters)) {
      for (const entry of data.lockedClusters as Array<{ anchor: string }>) {
        if (entry && typeof entry.anchor === 'string') lockedAnchors.add(entry.anchor);
      }
    }

    recomputeLockedIds();
    return true;
  } catch {
    return false;
  }
}

// If localStorage had saved state but we failed to load it, do NOT autoSave —
// otherwise we'd silently overwrite a recoverable backup with whatever
// arbitrary state happens to be in memory (e.g. freshly-generated initial
// edges).
let autoSaveEnabled = true;

// Rolling backup slots so we can recover if something corrupts the main state.
const STATE_KEY = 'wedding-seating-state';
const BACKUP_KEYS = [
  'wedding-seating-state.backup1',
  'wedding-seating-state.backup2',
  'wedding-seating-state.backup3',
];
const MIN_BACKUP_INTERVAL_MS = 60_000; // rotate at most once a minute
let lastBackupAt = 0;

function rotateBackup(prevValue: string) {
  const now = Date.now();
  if (now - lastBackupAt < MIN_BACKUP_INTERVAL_MS) return;
  lastBackupAt = now;
  // shift backup1 -> 2 -> 3, write current "prev" to backup1
  const b1 = localStorage.getItem(BACKUP_KEYS[0]);
  const b2 = localStorage.getItem(BACKUP_KEYS[1]);
  if (b2) localStorage.setItem(BACKUP_KEYS[2], b2);
  if (b1) localStorage.setItem(BACKUP_KEYS[1], b1);
  localStorage.setItem(BACKUP_KEYS[0], prevValue);
}

function autoSave() {
  if (!autoSaveEnabled) return;
  const current = localStorage.getItem(STATE_KEY);
  const next = JSON.stringify(serializeState());
  if (current && current !== next) {
    rotateBackup(current);
  }
  localStorage.setItem(STATE_KEY, next);
}

function autoLoad() {
  const saved = localStorage.getItem('wedding-seating-state')
    || localStorage.getItem('wedding-seating-edges');
  if (!saved) return { hadSaved: false, loaded: false };
  const loaded = deserializeState(saved);
  if (!loaded) {
    console.error('Wedding seating: localStorage had saved state but failed to deserialize. Auto-save disabled to preserve recovery.');
    autoSaveEnabled = false;
  }
  return { hadSaved: true, loaded };
}

setInterval(autoSave, 5000);
window.addEventListener('beforeunload', autoSave);

document.getElementById('btn-reset-all')!.addEventListener('click', () => {
  if (!confirm('This will permanently delete ALL saved state (edges, cluster names, locks) including every backup slot. The guest list will be preserved. Continue?')) return;
  if (!confirm('Really? This cannot be undone unless you have a JSON file saved via the Save button.')) return;
  // Disable autoSave first so it doesn't immediately re-save before reload.
  autoSaveEnabled = false;
  const keys = Object.keys(localStorage).filter(k => k.startsWith('wedding-seating-'));
  for (const k of keys) localStorage.removeItem(k);
  // Hard reload (skip the beforeunload save).
  window.removeEventListener('beforeunload', autoSave);
  location.reload();
});

document.getElementById('btn-restore-backup')!.addEventListener('click', () => {
  // List candidate slots: current + 3 rolling backups
  const slots: Array<{ key: string; label: string; edges: number; raw: string }> = [];
  const candidates = [STATE_KEY, ...BACKUP_KEYS];
  for (const key of candidates) {
    const raw = localStorage.getItem(key);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      const edges = Array.isArray(parsed) ? parsed.length : (parsed.edges?.length ?? 0);
      slots.push({ key, label: key.replace('wedding-seating-state', 'current'), edges, raw });
    } catch {
      slots.push({ key, label: `${key} (unparseable)`, edges: 0, raw });
    }
  }
  if (slots.length === 0) {
    alert('No localStorage state found in any slot.');
    return;
  }
  const menu = slots
    .map((s, i) => `${i + 1}. ${s.label}: ${s.edges} edges`)
    .join('\n');
  const choice = window.prompt(
    `Available state slots:\n\n${menu}\n\nEnter number to restore (or Cancel):`,
    '2',
  );
  if (!choice) return;
  const idx = parseInt(choice) - 1;
  const picked = slots[idx];
  if (!picked) {
    alert('Invalid choice.');
    return;
  }
  if (!confirm(`Restore "${picked.label}" with ${picked.edges} edges? This will replace your current state.`)) return;

  // Snapshot the CURRENT state to a fresh backup slot first so we never destroy data.
  const cur = localStorage.getItem(STATE_KEY);
  if (cur) rotateBackup(cur);

  if (deserializeState(picked.raw)) {
    localStorage.setItem(STATE_KEY, picked.raw);
    autoSaveEnabled = true;
    restartSimulation();
    render();
    applyFilters();
    alert(`Restored ${picked.edges} edges from "${picked.label}".`);
  } else {
    alert(`Couldn't deserialize "${picked.label}". Slot raw content is still in localStorage if you want to inspect manually.`);
  }
});

document.getElementById('btn-reimport')!.addEventListener('click', async () => {
  const btn = document.getElementById('btn-reimport') as HTMLButtonElement;
  const status = document.getElementById('reimport-status')!;
  btn.disabled = true;
  status.textContent = 'Pulling latest from sheet...';
  status.className = '';
  try {
    autoSave();
    const resp = await fetch('/api/refresh-from-sheet', { method: 'POST' });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`HTTP ${resp.status}: ${text.slice(0, 200)}`);
    }
    status.textContent = 'Reloading...';
    location.reload();
  } catch (err) {
    status.textContent = `Failed: ${(err as Error).message}`;
    status.className = 'error';
    btn.disabled = false;
  }
});

svg.on('click', () => clearSelection());

window.addEventListener('resize', () => {
  width = container.clientWidth;
  height = container.clientHeight;
  svg.attr('width', width).attr('height', height);
  if (simulation) {
    // Replace with a fresh visible-only center force at the new dimensions.
    simulation.force('center', visibleCenterForce(width / 2, height / 2, 0.12));
    // Don't re-energize on resize — keeps everything in place.
  }
});

(async () => {
  await init();
  const result = autoLoad();
  const status = document.getElementById('reimport-status');
  if (result.hadSaved && !result.loaded) {
    if (status) {
      status.textContent = 'Could not load saved state. Auto-save disabled — see console.';
      status.className = 'error';
    }
  }
  restartSimulation();
  render();
  applyFilters();
})();
