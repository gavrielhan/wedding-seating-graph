import * as d3 from 'd3';
import './style.css';

interface GuestRaw {
  name: string;
  surname: string;
  side: string;
  young: string;
  table: string;
}

interface GuestNode extends d3.SimulationNodeDatum {
  id: number;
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

const TABLES = [
  ...Array(2).fill(24),
  ...Array(4).fill(14),
  ...Array(18).fill(12),
];

let nodes: GuestNode[] = [];
let edges: GuestEdge[] = [];
let selectedNode: GuestNode | null = null;
let simulation: d3.Simulation<GuestNode, GuestEdge>;
let filterYoungOnly = false;

// Cluster names: keyed by the smallest node id in the cluster
const clusterNames = new Map<number, string>();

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
  svg.transition().duration(400).call(zoom.transform, d3.zoomIdentity);
});

document.getElementById('btn-clear-selection')!.addEventListener('click', () => {
  clearSelection();
});

document.getElementById('btn-save')!.addEventListener('click', saveEdges);
document.getElementById('btn-export-excel')!.addEventListener('click', exportToExcel);
document.getElementById('btn-load')!.addEventListener('click', () => {
  document.getElementById('file-input')!.click();
});
document.getElementById('file-input')!.addEventListener('change', loadEdges);

document.getElementById('filter-young')!.addEventListener('change', (e) => {
  filterYoungOnly = (e.target as HTMLInputElement).checked;
  applyFilters();
});

function applyFilters() {
  const visibleIds = new Set(
    nodes.filter(n => !filterYoungOnly || n.young).map(n => n.id)
  );

  nodeGroup.selectAll<SVGCircleElement, GuestNode>('circle')
    .attr('opacity', d => visibleIds.has(d.id) ? 1 : 0.08)
    .style('pointer-events', d => visibleIds.has(d.id) ? 'all' : 'none');

  labelGroup.selectAll<SVGGElement, GuestNode>('g.label-group')
    .attr('opacity', d => visibleIds.has(d.id) ? 1 : 0.08);

  edgeGroup.selectAll<SVGLineElement, GuestEdge>('line')
    .attr('opacity', d => {
      const sId = (d.source as GuestNode).id;
      const tId = (d.target as GuestNode).id;
      return visibleIds.has(sId) && visibleIds.has(tId) ? 1 : 0.03;
    })
    .style('pointer-events', d => {
      const sId = (d.source as GuestNode).id;
      const tId = (d.target as GuestNode).id;
      return visibleIds.has(sId) && visibleIds.has(tId) ? 'all' : 'none';
    });
}

function edgeKey(a: number, b: number): string {
  return `${Math.min(a, b)}-${Math.max(a, b)}`;
}

const edgeSet = new Set<string>();

function addEdge(a: GuestNode, b: GuestNode, initial: boolean): boolean {
  const key = edgeKey(a.id, b.id);
  if (edgeSet.has(key)) return false;
  edgeSet.add(key);
  const edge: GuestEdge = { source: a, target: b, initial };
  edges.push(edge);
  return true;
}

function removeEdge(a: number, b: number): boolean {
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
  const resp = await fetch('/guests_data.json');
  const raw: GuestRaw[] = await resp.json();

  nodes = raw.map((g, i) => ({
    id: i,
    name: g.name,
    surname: g.surname,
    fullName: `${g.name} ${g.surname}`.trim(),
    side: g.side || 'Both',
    young: g.young === '1',
    group: g.table,
    radius: g.young === '1' ? 6 : 8,
    x: undefined as unknown as number,
    y: undefined as unknown as number,
  }));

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

  buildInitialEdges();

  simulation = d3.forceSimulation<GuestNode>(nodes)
    .force('link', d3.forceLink<GuestNode, GuestEdge>(edges)
      .id(d => d.id)
      .distance(30)
      .strength(0.7))
    .force('charge', d3.forceManyBody().strength(-50))
    .force('center', d3.forceCenter(width / 2, height / 2).strength(0.05))
    .force('collision', d3.forceCollide<GuestNode>().radius(d => d.radius + 3))
    .alphaDecay(0.02)
    .on('tick', ticked);

  render();
  updateStats();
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
      removeEdge(sId, tId);
      restartSimulation();
      render();
      updateStats();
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
    const key = edgeKey(selectedNode.id, d.id);
    if (edgeSet.has(key)) {
      removeEdge(selectedNode.id, d.id);
    } else {
      addEdge(selectedNode, d, false);
    }
    clearSelection();
    restartSimulation();
    render();
    updateStats();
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

  const el = document.getElementById('selected-node-info')!;
  el.innerHTML = `
    <div class="node-detail">
      <div class="node-name">${d.fullName}</div>
      <div class="node-meta">${d.side} &middot; ${d.group || 'No group'}${d.young ? ' &middot; Young' : ''}</div>
    </div>
    ${hasCluster ? `
      <div class="cluster-section">
        <div class="cluster-header">Cluster (${clusterMembers.length} people)</div>
        <div class="cluster-name-row">
          <input type="text" id="cluster-name-input"
            placeholder="Name this cluster..."
            value="${currentClusterName.replace(/"/g, '&quot;')}" />
          <button id="btn-set-cluster-name">Set</button>
        </div>
        ${currentClusterName ? `<div class="cluster-current-name">Current: <strong>${currentClusterName}</strong></div>` : ''}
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
      setClusterName(clusterMembers, nameInput.value);
      showNodeInfo(d);
    };
    setBtn.addEventListener('click', applyName);
    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') applyName();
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
        zoomToNode(target);
      }
    });
  });
}

function zoomToNode(d: GuestNode) {
  const transform = d3.zoomTransform(svg.node()!);
  const scale = Math.max(transform.k, 1.5);
  svg.transition().duration(500).call(
    zoom.transform,
    d3.zoomIdentity.translate(width / 2 - d.x! * scale, height / 2 - d.y! * scale).scale(scale)
  );
}

function restartSimulation() {
  const linkForce = simulation.force<d3.ForceLink<GuestNode, GuestEdge>>('link');
  if (linkForce) linkForce.links(edges);
  simulation.alpha(0.3).restart();
}

function dragStarted(event: d3.D3DragEvent<SVGCircleElement, GuestNode, GuestNode>) {
  if (!event.active) simulation.alphaTarget(0.1).restart();
  event.subject.fx = event.subject.x;
  event.subject.fy = event.subject.y;
}

function dragged(event: d3.D3DragEvent<SVGCircleElement, GuestNode, GuestNode>) {
  event.subject.fx = event.x;
  event.subject.fy = event.y;
}

function dragEnded(event: d3.D3DragEvent<SVGCircleElement, GuestNode, GuestNode>) {
  if (!event.active) simulation.alphaTarget(0);
  event.subject.fx = null;
  event.subject.fy = null;
}

function updateStats() {
  const el = document.getElementById('stats-content')!;
  const totalGuests = nodes.length;
  const totalEdges = edges.length;
  const manualEdges = edges.filter(e => !e.initial).length;
  const saraCount = nodes.filter(n => n.side === 'Sara').length;
  const gavrielCount = nodes.filter(n => n.side === 'Gavriel').length;
  const bothCount = nodes.filter(n => n.side === 'Both').length;

  el.innerHTML = `
    <div>Guests: <strong>${totalGuests}</strong></div>
    <div>Sara: <strong>${saraCount}</strong> / Gavriel: <strong>${gavrielCount}</strong> / Both: <strong>${bothCount}</strong></div>
    <div>Edges: <strong>${totalEdges}</strong> (${manualEdges} manual)</div>
    <div>Tables: <strong>${TABLES.length}</strong> (${TABLES.reduce((a, b) => a + b, 0)} seats)</div>
  `;
}

// Search
const searchInput = document.getElementById('search-input') as HTMLInputElement;
const searchResults = document.getElementById('search-results')!;

searchInput.addEventListener('input', () => {
  const query = searchInput.value.trim().toLowerCase();
  if (query.length < 2) {
    searchResults.innerHTML = '';
    nodeGroup.selectAll<SVGCircleElement, GuestNode>('circle').classed('highlighted', false);
    return;
  }

  const matches = nodes.filter(n =>
    n.fullName.toLowerCase().includes(query) || n.group.toLowerCase().includes(query)
  );

  nodeGroup.selectAll<SVGCircleElement, GuestNode>('circle')
    .classed('highlighted', d => matches.some(m => m.id === d.id));

  searchResults.innerHTML = matches.slice(0, 20).map(m =>
    `<div class="search-result-item" data-id="${m.id}">${m.fullName} <span style="color:var(--text-muted)">${m.group}</span></div>`
  ).join('');

  searchResults.querySelectorAll('.search-result-item').forEach(item => {
    item.addEventListener('click', () => {
      const targetId = parseInt((item as HTMLElement).dataset.id!);
      const target = nodes.find(n => n.id === targetId);
      if (target) {
        clearSelection();
        searchInput.value = '';
        searchResults.innerHTML = '';
        nodeGroup.selectAll<SVGCircleElement, GuestNode>('circle').classed('highlighted', false);
        selectedNode = target;
        highlightNode(target, true);
        showNodeInfo(target);
        zoomToNode(target);
      }
    });
  });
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
  addEdge(connectA, connectB, false);
  restartSimulation();
  render();
  applyFilters();
  updateStats();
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
      updateStats();
    } else {
      alert('Invalid file format');
    }
  };
  reader.readAsText(file);
  input.value = '';
}

function exportToExcel() {
  const visited = new Set<number>();
  const assignments: Array<{ name: string; surname: string; cluster: string }> = [];

  for (const node of nodes) {
    if (visited.has(node.id)) continue;
    const members = getClusterMembers(node.id);
    const name = getClusterName(members) || '';
    for (const m of members) {
      visited.add(m.id);
      assignments.push({ name: m.name, surname: m.surname, cluster: name });
    }
  }

  const blob = new Blob([JSON.stringify(assignments, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'cluster-assignments.json';
  a.click();
  URL.revokeObjectURL(a.href);
}

// Auto-save to localStorage
function serializeState() {
  return {
    edges: edges.map(e => ({
      source: (e.source as GuestNode).id,
      target: (e.target as GuestNode).id,
      initial: e.initial,
    })),
    clusterNames: Array.from(clusterNames.entries()),
  };
}

function deserializeState(raw: string): boolean {
  try {
    const data = JSON.parse(raw);
    const edgeList: Array<{ source: number; target: number; initial: boolean }> =
      Array.isArray(data) ? data : data.edges;
    edges = [];
    edgeSet.clear();
    for (const d of edgeList) {
      const sourceNode = nodes.find(n => n.id === d.source);
      const targetNode = nodes.find(n => n.id === d.target);
      if (sourceNode && targetNode) {
        addEdge(sourceNode, targetNode, d.initial);
      }
    }
    clusterNames.clear();
    if (data.clusterNames) {
      for (const [key, name] of data.clusterNames) {
        clusterNames.set(key, name);
      }
    }
    return true;
  } catch {
    return false;
  }
}

function autoSave() {
  localStorage.setItem('wedding-seating-state', JSON.stringify(serializeState()));
}

function autoLoad() {
  const saved = localStorage.getItem('wedding-seating-state')
    || localStorage.getItem('wedding-seating-edges');
  if (!saved) return false;
  return deserializeState(saved);
}

setInterval(autoSave, 5000);

svg.on('click', () => clearSelection());

window.addEventListener('resize', () => {
  width = container.clientWidth;
  height = container.clientHeight;
  svg.attr('width', width).attr('height', height);
  if (simulation) {
    simulation.force('center', d3.forceCenter(width / 2, height / 2).strength(0.05));
    simulation.alpha(0.1).restart();
  }
});

(async () => {
  await init();
  if (autoLoad()) {
    restartSimulation();
    render();
    updateStats();
  }
})();
