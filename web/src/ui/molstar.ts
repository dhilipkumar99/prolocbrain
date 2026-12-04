/**
 * Lazy Mol* (molstar) viewer for AlphaFold models. The ~5 MB viewer bundle is loaded from a pinned CDN
 * version only when the first structure is shown, so the brain view stays fast.
 */
const MOLSTAR_VERSION = '5.13.1';
const CDN = `https://cdn.jsdelivr.net/npm/molstar@${MOLSTAR_VERSION}/build/viewer`;

interface MolstarViewer {
  plugin: { clear: () => Promise<void>; dispose?: () => void };
  loadAlphaFoldDb: (uniprot: string) => Promise<void>;
  loadStructureFromUrl: (url: string, format: string, isBinary: boolean, options?: unknown) => Promise<void>;
}

declare global {
  interface Window {
    molstar?: { Viewer: { create: (el: HTMLElement, opts: Record<string, unknown>) => Promise<MolstarViewer> } };
  }
}

let loading: Promise<void> | null = null;

function loadScript(): Promise<void> {
  if (typeof window.molstar?.Viewer?.create === "function") return Promise.resolve();
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = `${CDN}/molstar.css`;
    document.head.appendChild(css);
    const s = document.createElement('script');
    s.src = `${CDN}/molstar.js`;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => { loading = null; reject(new Error('could not load the Mol* viewer')); };
    document.head.appendChild(s);
  });
  return loading;
}

export class StructureView {
  private viewer: MolstarViewer | null = null;
  private current: string | null = null;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly el: HTMLElement) {}

  /** Show the AlphaFold model for a UniProt accession, coloured by pLDDT confidence. */
  show(uniprot: string, fallbackBcif?: string): Promise<void> {
    this.queue = this.queue.then(() => this.load(uniprot, fallbackBcif)).catch((e) => {
      console.warn('[prolocbrain] structure', e);
      throw e;
    });
    return this.queue;
  }

  private async load(uniprot: string, fallbackBcif?: string): Promise<void> {
    if (this.current === uniprot) return;
    await loadScript();
    if (!this.viewer) {
      this.viewer = await window.molstar!.Viewer.create(this.el, {
        layoutIsExpanded: false,
        layoutShowControls: false,
        layoutShowRemoteState: false,
        layoutShowSequence: true,
        layoutShowLog: false,
        layoutShowLeftPanel: false,
        viewportShowExpand: true,
        viewportShowSelectionMode: false,
        viewportShowAnimation: false,
        collapseLeftPanel: true,
        pdbProvider: 'pdbe',
        emdbProvider: 'pdbe',
      });
    }
    await this.viewer.plugin.clear();
    try {
      await this.viewer.loadAlphaFoldDb(uniprot);
    } catch (e) {
      if (!fallbackBcif) throw e;
      await this.viewer.loadStructureFromUrl(fallbackBcif, 'mmcif', true, {
        representationParams: { theme: { globalName: 'plddt-confidence' } },
      });
    }
    this.current = uniprot;
  }
}
