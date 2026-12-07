import * as THREE from 'three';
import type { Atlas, LocateResult } from './core/atlas';
import { DIVERGING, rgbToHex, zToUnit } from './core/colormap';
import { loadCellTypeHomes, loadGene, loadGeneIndex } from './core/data';
import { GeneLayer } from './core/expression';
import type { CellTypeHomes, GeneData, GeneIndex, Vec3 } from './core/types';
import { StructureView } from './ui/molstar';
import type { ColorMode, SliceAxis, Viewer } from './render/viewer';

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmtMm = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(0)}`;
const fmtZ = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)}`;

const GROUP_LABEL: Record<string, [string, string]> = {
  cortex: ['Cerebral cortex', '#7cc4ff'],
  'basal-ganglia': ['Basal ganglia', '#ffb84d'],
  limbic: ['Limbic system', '#ff6f91'],
  diencephalon: ['Diencephalon', '#b892ff'],
  brainstem: ['Brainstem', '#4dd6a8'],
  cerebellum: ['Cerebellum', '#9be15d'],
  'white-matter': ['White matter', '#d7dee8'],
  ventricle: ['Ventricular system', '#5ec8e5'],
  outside: ['Outside the brain', '#8b97a8'],
};

const FEATURED = ['SNCA', 'MAPT', 'APOE', 'DRD2', 'TH', 'GFAP', 'PVALB', 'TREM2'];

type Mode = 'anatomy' | 'regions' | 'smooth';

export class App {
  private index: GeneIndex = { genes: [] };
  private homes: CellTypeHomes | null = null;
  private gene: GeneData | null = null;
  private layer: GeneLayer | null = null;
  private mode: Mode = 'anatomy';
  private pooled = true;
  private showSamples = false;
  private focusType: string | null = null;
  private showAllCells = false;
  private result: LocateResult | null = null;
  private structure: StructureView;
  private recolorQueued = false;
  private geneRequest = 0;
  private urlTimer = 0;

  constructor(private readonly viewer: Viewer, private readonly atlas: Atlas) {
    this.structure = new StructureView($('#molstar-host'));
  }

  async start(): Promise<void> {
    this.bindControls();
    this.bindStage();
    this.renderSources();
    this.recolor();
    const [index, homes] = await Promise.all([loadGeneIndex().catch(() => ({ genes: [] })), loadCellTypeHomes().catch(() => null)]);
    this.index = index;
    this.homes = homes;
    this.renderChips();

    const url = new URL(location.href);
    const tip = url.searchParams.get('mni')?.split(',').map(Number);
    if (tip && tip.length === 3 && tip.every(Number.isFinite)) {
      this.viewer.setProbe(tip as Vec3, new THREE.Vector3(-0.4, 0.2, 0.9).normalize());
    } else {
      // Start in the left putamen: a striatal target that most featured genes say something about.
      const put = this.atlas.labels.find((l) => l.key === 'putamen' && l.side === 'L');
      this.viewer.setProbe((put?.centroid as Vec3) ?? [-25, 2, 1], new THREE.Vector3(-0.55, 0.25, 0.8).normalize());
    }
    this.probeChanged();
    const g = url.searchParams.get('gene');
    // A shared link's explicit probe position wins over the gene's top region.
    if (g) await this.selectGene(g.toUpperCase() === g ? g : g.toUpperCase(), !url.searchParams.has('mni'));
  }

  // ---------------------------------------------------------------- controls ----

  private bindControls(): void {
    const input = $<HTMLInputElement>('#gene-input');
    const list = $<HTMLUListElement>('#gene-list');
    let active = -1;
    const matches = () => {
      const q = input.value.trim().toLowerCase();
      if (!q) return this.index.genes.slice(0, 60);
      return this.index.genes.filter((g) => g.symbol.toLowerCase().includes(q) || (g.name ?? '').toLowerCase().includes(q)).slice(0, 60);
    };
    const renderList = () => {
      const m = matches();
      list.innerHTML = m.map((g, i) => `<li role="option" data-symbol="${esc(g.symbol)}" aria-selected="${i === active}"><b>${esc(g.symbol)}</b><span>${esc(g.name ?? '')}</span></li>`).join('')
        || `<li class="pl-hint">No prebuilt layer. Add it with <code>python -m prolocbrain_pipeline genes ${esc(input.value.trim().toUpperCase())}</code></li>`;
      list.hidden = false;
    };
    input.addEventListener('focus', () => { active = -1; renderList(); });
    input.addEventListener('input', () => { active = 0; renderList(); });
    input.addEventListener('blur', () => setTimeout(() => { list.hidden = true; }, 150));
    input.addEventListener('keydown', (e) => {
      const m = matches();
      if (e.key === 'ArrowDown') { active = Math.min(m.length - 1, active + 1); renderList(); e.preventDefault(); }
      if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); renderList(); e.preventDefault(); }
      if (e.key === 'Enter') {
        const pick = m[Math.max(0, active)];
        if (pick) { this.selectGene(pick.symbol); input.blur(); }
      }
      if (e.key === 'Escape') input.blur();
    });
    list.addEventListener('mousedown', (e) => {
      const li = (e.target as HTMLElement).closest('li[data-symbol]') as HTMLElement | null;
      if (li) { this.selectGene(li.dataset.symbol!); input.blur(); }
    });

    $('#mode-seg').addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button[data-mode]') as HTMLButtonElement | null;
      if (b && !b.disabled) this.setMode(b.dataset.mode as Mode);
    });
    $<HTMLInputElement>('#opt-pooled').addEventListener('change', (e) => {
      this.pooled = (e.target as HTMLInputElement).checked;
      if (this.gene) this.layer = new GeneLayer(this.gene, this.atlas, this.pooled);
      this.recolor(); this.renderRegions(); this.probeChanged();
    });
    $<HTMLInputElement>('#opt-samples').addEventListener('change', (e) => {
      this.showSamples = (e.target as HTMLInputElement).checked;
      this.viewer.setSamples(this.layer, this.showSamples);
    });
    document.querySelectorAll<HTMLInputElement>('input[data-part]').forEach((cb) => cb.addEventListener('change', () => this.viewer.setPartVisible(cb.dataset.part!, cb.checked)));
    $<HTMLInputElement>('#opt-deep').addEventListener('change', (e) => this.viewer.setDeepVisible((e.target as HTMLInputElement).checked));
    const op = $<HTMLInputElement>('#opt-opacity');
    const opOut = op.nextElementSibling as HTMLOutputElement;
    const applyOp = () => { this.viewer.setCortexOpacity(Number(op.value)); opOut.value = `${Math.round(Number(op.value) * 100)}%`; };
    op.addEventListener('input', applyOp); applyOp();

    let axis: SliceAxis = 'none';
    const pos = $<HTMLInputElement>('#slice-pos');
    const posOut = pos.nextElementSibling as HTMLOutputElement;
    const flip = $<HTMLInputElement>('#slice-flip');
    const RANGES: Record<string, [number, number, number]> = { x: [-75, 75, 0], y: [-105, 72, -10], z: [-50, 80, 10] };
    const applySlice = () => {
      this.viewer.setSlice(axis, Number(pos.value), flip.checked);
      posOut.value = `${fmtMm(Number(pos.value))}`;
    };
    $('#slice-seg').addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button[data-axis]') as HTMLButtonElement | null;
      if (!b) return;
      axis = b.dataset.axis as SliceAxis;
      document.querySelectorAll('#slice-seg button').forEach((x) => x.classList.toggle('on', x === b));
      $('#slice-row').hidden = axis === 'none';
      $('#slice-flip-row').hidden = axis === 'none';
      if (axis !== 'none') {
        const [lo, hi, def] = RANGES[axis];
        pos.min = String(lo); pos.max = String(hi); pos.value = String(def);
      }
      applySlice();
    });
    pos.addEventListener('input', applySlice);
    flip.addEventListener('change', applySlice);

    document.querySelectorAll<HTMLButtonElement>('button[data-view]').forEach((b) => b.addEventListener('click', () => this.viewer.view(b.dataset.view as never)));
    $('#btn-shot').addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = this.viewer.screenshot();
      a.download = `prolocbrain-${this.gene?.symbol ?? 'anatomy'}.png`;
      a.click();
    });

    $('#cells-more').addEventListener('click', () => { this.showAllCells = !this.showAllCells; this.renderCells(); });
    $('#protein-function').addEventListener('click', (e) => (e.currentTarget as HTMLElement).classList.toggle('open'));

    window.addEventListener('keydown', (e) => this.onKey(e));
  }

  private onKey(e: KeyboardEvent): void {
    const t = e.target as HTMLElement;
    if (t && (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range' && (t as HTMLInputElement).type !== 'checkbox')) return;
    const step = e.shiftKey ? 0.5 : 2;
    const p = this.viewer.probeTip();
    const move = (dx: number, dy: number, dz: number) => { this.viewer.setProbe([p[0] + dx, p[1] + dy, p[2] + dz]); this.probeChanged(); };
    switch (e.key) {
      case 'ArrowUp': move(0, step, 0); break; // anterior
      case 'ArrowDown': move(0, -step, 0); break;
      case 'ArrowLeft': move(-step, 0, 0); break; // patient's left
      case 'ArrowRight': move(step, 0, 0); break;
      case 'PageUp': case 'r': case 'R': move(0, 0, step); break;
      case 'PageDown': case 'f': case 'F': move(0, 0, -step); break;
      case 'w': case 'W': this.viewer.insert(step); this.probeChanged(); break;
      case 's': case 'S': this.viewer.insert(-step); this.probeChanged(); break;
      default: return;
    }
    e.preventDefault();
  }

  private bindStage(): void {
    const canvas = this.viewer.renderer.domElement;
    const hover = $('#hover-label');
    let down: { x: number; y: number } | null = null;
    let pending: PointerEvent | null = null;
    canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
    canvas.addEventListener('pointerup', (e) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) { down = null; return; }
      down = null;
      const hit = this.viewer.pick(e.clientX, e.clientY);
      if (!hit) return;
      // Land the tip 2 mm below the surface, blade along the surface normal.
      const n = hit.normal.clone().normalize();
      this.viewer.setProbe([hit.point[0] - n.x * 2, hit.point[1] - n.y * 2, hit.point[2] - n.z * 2], n);
      this.probeChanged();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (e.buttons) { hover.hidden = true; return; }
      if (!pending) requestAnimationFrame(() => {
        const ev = pending!;
        pending = null;
        const hit = this.viewer.pick(ev.clientX, ev.clientY);
        if (!hit) { hover.hidden = true; return; }
        const n = hit.normal;
        const r = this.atlas.locate([hit.point[0] - n.x, hit.point[1] - n.y, hit.point[2] - n.z]);
        let extra = '';
        if (this.layer && r.inside) {
          const s = this.layer.region(r.label.id, this.pooled);
          if (s) extra = ` · ${this.gene!.symbol} z ${fmtZ(s[0])}`;
        }
        hover.innerHTML = `<b>${esc(this.atlas.displayName(r.label))}</b>${esc(extra)}`;
        const rect = canvas.getBoundingClientRect();
        hover.style.transform = `translate(${ev.clientX - rect.left}px, ${ev.clientY - rect.top}px)`;
        hover.hidden = false;
      });
      pending = e;
    });
    canvas.addEventListener('pointerleave', () => { hover.hidden = true; });

    const tipLabel = $('#tip-label');
    this.viewer.onFrame = () => {
      if (!this.result) return;
      const p = this.viewer.project(this.viewer.probeTip());
      tipLabel.hidden = !p;
      if (p) tipLabel.style.transform = `translate(${p.x}px, ${p.y}px)`;
    };
  }

  // ------------------------------------------------------------------- state ----

  private setMode(mode: Mode): void {
    if (mode !== 'anatomy' && !this.layer) return;
    this.mode = mode;
    document.querySelectorAll<HTMLButtonElement>('#mode-seg button').forEach((b) => {
      const on = b.dataset.mode === mode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    });
    $('#legend').hidden = mode === 'anatomy';
    this.recolor();
  }

  private colorMode(): ColorMode {
    if (this.mode === 'anatomy' || !this.layer) return { kind: 'anatomy' };
    return { kind: 'expression', layer: this.layer, smooth: this.mode === 'smooth', pooled: this.pooled };
  }

  /** Recolouring touches ~500k vertices; coalesce bursts of changes into one pass per frame. */
  private recolor(): void {
    if (this.recolorQueued) return;
    this.recolorQueued = true;
    requestAnimationFrame(() => {
      this.recolorQueued = false;
      const focus = this.focusType && this.homes ? this.atlas.idsForKeys(this.homes.homes[this.focusType] ?? []) : null;
      this.viewer.setColors(this.colorMode(), focus);
    });
  }

  /** Load a gene and, unless told otherwise, send the probe to the region that expresses it most. */
  async selectGene(symbol: string, moveProbe = true): Promise<void> {
    const req = ++this.geneRequest;
    const input = $<HTMLInputElement>('#gene-input');
    input.value = symbol;
    let gene: GeneData;
    try {
      gene = await loadGene(symbol);
    } catch {
      input.value = '';
      input.placeholder = `${symbol}: no prebuilt layer yet`;
      return;
    }
    if (req !== this.geneRequest) return;
    this.gene = gene;
    this.layer = new GeneLayer(gene, this.atlas, this.pooled);
    this.focusType = null;
    document.querySelectorAll<HTMLButtonElement>('#mode-seg button').forEach((b) => { b.disabled = false; });
    if (this.mode === 'anatomy') this.setMode('regions'); else this.recolor();
    const lim = this.layer.limit;
    $('#legend .pl-legend-bar').style.background = DIVERGING.css();
    $('#legend-lo').textContent = `≤ −${lim.toFixed(1)}`;
    $('#legend-hi').textContent = `≥ +${lim.toFixed(1)}`;
    this.viewer.setSamples(this.layer, this.showSamples);
    this.renderChips();
    this.renderProtein();
    this.renderCells();
    this.renderRegions();
    this.probeChanged();
    const top = this.layer.ranked(3)[0];
    if (moveProbe && top) this.flyToRegion(top.key);
  }

  private flyToRegion(key: string): void {
    const labels = this.atlas.byKey.get(key) ?? [];
    const target = labels.find((l) => l.side === 'L') ?? labels[0];
    if (target?.centroid.length === 3) this.viewer.flyProbeTo(target.centroid as Vec3, () => this.probeChanged());
  }

  private probeChanged(): void {
    const tip = this.viewer.probeTip();
    this.result = this.atlas.locate(tip);
    const r = this.result;
    this.viewer.setHighlight(r.inside ? r.label.id : -1);
    const [gName, gColor] = GROUP_LABEL[r.label.group] ?? [r.label.group, '#8b97a8'];
    const chip = $('#probe-group');
    chip.textContent = gName;
    chip.style.color = gColor;
    chip.style.borderColor = gColor;
    $('#probe-region').textContent = this.atlas.displayName(r.label);
    $('#probe-meta').innerHTML = [
      `MNI ${tip.map(fmtMm).join(', ')} mm`,
      r.inside ? `${r.depthMm} mm below surface` : '',
    ].filter(Boolean).map((s) => `<span>${s}</span>`).join('');
    $('#probe-info').textContent = r.label.info;
    const tipLabel = $('#tip-label');
    tipLabel.textContent = this.atlas.displayName(r.label);
    tipLabel.style.borderColor = r.label.color;
    this.renderProbeExpression();
    this.renderChain();
    // Browsers rate-limit replaceState (Safari throws), so write the URL once the probe settles.
    clearTimeout(this.urlTimer);
    this.urlTimer = window.setTimeout(() => this.syncUrl(), 250);
  }

  private syncUrl(): void {
    const tip = this.viewer.probeTip();
    const url = new URL(location.href);
    url.searchParams.set('mni', tip.map((v) => v.toFixed(1)).join(','));
    if (this.gene) url.searchParams.set('gene', this.gene.symbol); else url.searchParams.delete('gene');
    history.replaceState(null, '', url);
  }

  // ---------------------------------------------------------------- renderers ----

  private renderChips(): void {
    const have = new Set(this.index.genes.map((g) => g.symbol));
    $('#gene-chips').innerHTML = FEATURED.filter((s) => have.has(s))
      .map((s) => `<button data-symbol="${s}" class="${this.gene?.symbol === s ? 'on' : ''}">${s}</button>`).join('');
    $('#gene-chips').onclick = (e) => {
      const b = (e.target as HTMLElement).closest('button[data-symbol]') as HTMLButtonElement | null;
      if (b) this.selectGene(b.dataset.symbol!);
    };
  }

  private swatch(z: number | null): string {
    if (z === null || !this.layer) return '#5b6270';
    return rgbToHex(DIVERGING.at(zToUnit(z, this.layer.limit)));
  }

  private renderProbeExpression(): void {
    const box = $('#probe-expr');
    if (!this.layer || !this.result) { box.hidden = true; return; }
    const r = this.result;
    const stat = r.inside ? this.layer.region(r.label.id, this.pooled) : null;
    const local = this.layer.estimate(this.viewer.probeTip(), 5);
    const rows = [`<div class="title">${esc(this.gene!.symbol)} expression here</div>`];
    rows.push(`<div class="k">Region mean (${this.pooled ? 'both hemispheres' : 'this side'})</div><div class="v"><span class="sw" style="background:${this.swatch(stat ? stat[0] : null)}"></span>${stat ? fmtZ(stat[0]) : 'n/a'}</div>`);
    if (stat) rows.push(`<div class="k">Tissue samples · donors</div><div class="v">${stat[1]} · ${stat[2]}</div>`);
    rows.push(`<div class="k">Local estimate (σ 5 mm)</div><div class="v"><span class="sw" style="background:${this.swatch(local.value)}"></span>${local.value === null ? 'no samples nearby' : fmtZ(local.value)}</div>`);
    if (local.nearestMm !== null) rows.push(`<div class="k">Nearest sample</div><div class="v">${local.nearestMm.toFixed(1)} mm</div>`);
    box.innerHTML = rows.join('');
    box.hidden = false;
  }

  private renderChain(): void {
    const chain = $('#chain');
    if (!this.gene) { chain.innerHTML = ''; return; }
    const p = this.gene.protein;
    const cell = this.focusType ?? this.topCellType();
    const where = this.result?.inside ? this.atlas.displayName(this.result.label) : 'place the probe';
    chain.innerHTML = [
      `<div><small>Protein</small>${esc(p.name ?? this.gene.symbol)}</div>`,
      `<div class="${cell ? '' : 'off'}"><small>${this.focusType ? 'Cell type (selected)' : 'Top cell type'}</small>${esc(cell ?? 'n/a')}</div>`,
      `<div><small>Location</small>${esc(where)}</div>`,
    ].join('<i>→</i>');
  }

  private topCellType(): string | null {
    const n = this.gene?.cellTypes.nCPM;
    if (!n) return null;
    return Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  }

  private renderProtein(): void {
    const card = $('#protein-card');
    const p = this.gene?.protein;
    if (!this.gene || !p?.uniprot) { card.hidden = true; return; }
    card.hidden = false;
    const link = $<HTMLAnchorElement>('#protein-link');
    link.href = `https://www.uniprot.org/uniprotkb/${p.uniprot}/entry`;
    link.textContent = `UniProt ${p.uniprot} ↗`;
    $('#protein-name').textContent = p.name ?? this.gene.symbol;
    $('#protein-meta').innerHTML = [
      `<span>${esc(this.gene.symbol)}</span>`,
      p.length ? `<span>${p.length} aa</span>` : '',
      p.alphafold ? `<span>AlphaFold mean pLDDT ${p.alphafold.meanPlddt.toFixed(1)}</span>` : '',
      p.alphafold ? `<a href="https://alphafold.ebi.ac.uk/entry/${p.uniprot}" target="_blank" rel="noopener" class="pl-link">AFDB ↗</a>` : '',
    ].join('');
    $('#protein-function').textContent = p.function?.[0] ?? '';
    $('#protein-function').classList.remove('open');
    $('#protein-tags').innerHTML = [
      ...(p.locations ?? []).slice(0, 6).map((l) => `<span>${esc(l)}</span>`),
      ...(p.diseases ?? []).slice(0, 5).map((d) => `<span class="dz">${esc(d)}</span>`),
    ].join('');
    const msg = $('#molstar-msg');
    if (!p.alphafold) { msg.textContent = 'No AlphaFold model for this protein.'; msg.hidden = false; return; }
    msg.textContent = 'Loading AlphaFold model…';
    msg.hidden = false;
    this.structure.show(p.uniprot, p.alphafold.bcif)
      .then(() => { msg.hidden = true; })
      .catch(() => { msg.textContent = 'Could not load the 3D viewer (offline?).'; });
  }

  private renderCells(): void {
    const card = $('#cells-card');
    const n = this.gene?.cellTypes.nCPM;
    if (!n) { card.hidden = true; return; }
    card.hidden = false;
    const rows = Object.entries(n).sort((a, b) => b[1] - a[1]);
    const shown = this.showAllCells ? rows : rows.slice(0, 12);
    const max = Math.max(1, rows[0]?.[1] ?? 1);
    $('#cells-more').textContent = this.showAllCells ? 'Top 12' : `Show all ${rows.length}`;
    $('#cells').innerHTML = shown.map(([type, v]) => `
      <button class="pl-bar ${this.focusType === type ? 'on' : ''}" data-type="${esc(type)}" title="${esc(type)}: ${v} nCPM">
        <span class="n">${esc(type)}</span><span class="t"><i style="width:${(100 * v) / max}%"></i></span><span class="v">${v >= 100 ? v.toFixed(0) : v.toFixed(1)}</span>
      </button>`).join('');
    $('#cells').onclick = (e) => {
      const b = (e.target as HTMLElement).closest('button[data-type]') as HTMLButtonElement | null;
      if (!b) return;
      this.focusType = this.focusType === b.dataset.type ? null : b.dataset.type!;
      this.renderCells();
      this.recolor();
      this.renderChain();
    };
    const focus = $('#cells-focus');
    if (!this.focusType || !this.homes) { focus.hidden = true; return; }
    const keys = this.homes.homes[this.focusType] ?? [];
    const names = keys.includes('*') ? ['found throughout the brain'] : keys.map((k) => (k === 'cortex' ? 'cerebral cortex' : this.atlas.byKey.get(k)?.[0]?.name ?? k));
    const approx = this.homes.approximate.includes(this.focusType)
      ? ' The atlas cannot resolve this nucleus (e.g. locus coeruleus, raphe), so its parent structure is shown.' : '';
    focus.innerHTML = `<b>${esc(this.focusType)}</b>: ${esc(names.join(', '))}. Highlighted on the brain (curated anatomical home from the dissections in Siletti et al. 2023).${approx}`;
    focus.hidden = false;
  }

  private renderRegions(): void {
    const card = $('#regions-card');
    if (!this.layer) { card.hidden = true; return; }
    card.hidden = false;
    const ranked = this.layer.ranked(3);
    const row = (key: string, stat: [number, number, number]) => {
      const lab = this.atlas.byKey.get(key)?.[0];
      return `<button class="pl-rank" data-key="${esc(key)}" title="${stat[1]} samples from ${stat[2]} donors">
        <span class="sw" style="background:${this.swatch(stat[0])}"></span><span class="n">${esc(lab?.name ?? key)}</span>
        <span class="v">${fmtZ(stat[0])}</span><span class="c">n=${stat[1]}</span></button>`;
    };
    const top = ranked.slice(0, 8);
    const bottom = ranked.slice(-5).reverse();
    $('#regions').innerHTML = `<div class="pl-sep">Highest</div>${top.map((r) => row(r.key, r.stat)).join('')}<div class="pl-sep">Lowest</div>${bottom.map((r) => row(r.key, r.stat)).join('')}`;
    $('#regions').onclick = (e) => {
      const b = (e.target as HTMLElement).closest('button[data-key]') as HTMLButtonElement | null;
      if (b) this.flyToRegion(b.dataset.key!);
    };
  }

  private renderSources(): void {
    const m = this.atlas.manifest;
    $('#sources').innerHTML = `
      <div><b>${m.stats.triangles.toLocaleString()}</b> triangles · ${m.labels.length - 1} atlas labels · MNI152 space</div>
      <div style="margin-top:6px">Anatomy: ICBM 2009a template, Harvard-Oxford atlases, Pauli et al. 2017.
      Expression: <a href="https://human.brain-map.org" target="_blank" rel="noopener">Allen Human Brain Atlas</a>.
      Cell types: <a href="https://www.proteinatlas.org/humanproteome/brain" target="_blank" rel="noopener">Human Protein Atlas</a> (Siletti et al. 2023).
      Structures: <a href="https://alphafold.ebi.ac.uk" target="_blank" rel="noopener">AlphaFold DB</a>, UniProt.</div>
      <div style="margin-top:6px">For research and teaching. Not for clinical or stereotactic use.</div>`;
  }
}
