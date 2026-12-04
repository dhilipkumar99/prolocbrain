import './styles.css';
import { App } from './app';
import { loadAtlas, loadMeshes } from './core/data';
import { Viewer } from './render/viewer';

async function main(): Promise<void> {
  const loading = document.getElementById('loading')!;
  const bar = document.getElementById('progress-bar')!;
  const detail = document.getElementById('loading-detail')!;
  try {
    detail.textContent = 'Atlas volumes';
    const atlas = await loadAtlas();
    const viewer = new Viewer(document.getElementById('stage')!, atlas);
    const entries = atlas.manifest.meshes;
    const meshes = await loadMeshes(entries, (done, total) => {
      bar.style.width = `${(100 * done) / total}%`;
      detail.textContent = `${(done / 1e6).toFixed(1)} / ${(total / 1e6).toFixed(1)} MB of meshes`;
    });
    detail.textContent = 'Building surfaces';
    await new Promise((r) => requestAnimationFrame(r));
    viewer.addMeshes(entries, meshes);
    const app = new App(viewer, atlas);
    await app.start();
    loading.classList.add('done');
    // Exposed for console debugging and automated checks.
    Object.assign(window, { prolocbrain: { app, viewer, atlas } });
  } catch (err) {
    console.error(err);
    loading.classList.add('error');
    loading.querySelector('.pl-loading-title')!.textContent = 'Could not load the brain';
    detail.textContent = String(err instanceof Error ? err.message : err);
  }
}

main();
