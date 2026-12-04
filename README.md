# ProLocBrain

**Live:** https://dhilipkumar99.github.io/prolocbrain/

**Protein → cell type → location.** Type a gene and ProLocBrain shows three linked views:

1. **Protein:** the AlphaFold model in an embedded Mol* viewer, coloured by pLDDT confidence, with UniProt function, subcellular location and disease associations.
2. **Cell types:** single-nucleus RNA expression across 48 human brain cell types (Human Protein Atlas, from Siletti et al. 2023). Click a cell type to light up the brain structures where it lives.
3. **Anatomical location:** Allen Human Brain Atlas microarray expression mapped onto a high-resolution MNI152 brain. You can colour by region or by a smoothed sample map, cut the brain along any plane, and place a probe (the virtual scalpel from Brainiact) to read the structure, depth and local expression at its tip.

ProLocBrain grew out of [Brainiact](https://github.com/dhilipkumar99/brainiact). It keeps Brainiact's scalpel probe, insertion along the blade, keyboard driving and dark theme. The schematic parts are replaced with real data:

| | Brainiact | ProLocBrain |
| --- | --- | --- |
| Brain surface | Artist mesh, ~39k triangles | Generated from the ICBM152 2009 template: ~900k cortical triangles, 1.2M in all |
| Anatomy | 7 mesh groups + 25 hand-placed ellipsoids | 135 labels from Harvard-Oxford (48 gyri × 2 hemispheres plus subcortical) and Pauli 2017 (SN, VTA, STN, red nucleus, hypothalamus…), voxel-exact at 1 mm |
| Coordinates | Linear fit of the mesh to MNI | Native MNI152 millimetres everywhere |
| Data layers | none | Gene expression, cell types, protein structure |

## Quick start

```bash
cd web
npm install
npm run dev        # http://localhost:5173
```

The prebuilt data in `web/public/data` is enough to run the app.

## Rebuilding or adding data

```bash
uv venv .venv --python 3.12
uv pip install --python .venv/bin/python -r pipeline/requirements.txt
cd pipeline
../.venv/bin/python -m prolocbrain_pipeline brain           # atlas volume + meshes (~2.5 min)
../.venv/bin/python -m prolocbrain_pipeline genes           # curated 47-gene set
../.venv/bin/python -m prolocbrain_pipeline genes NRXN1 SHANK3   # add your own
```

Downloads (the ICBM template, atlases, Allen API responses and the HPA table) are cached in `pipeline/cache/`. The Allen API sometimes fails a request without reporting an error; the pipeline retries those with backoff and caches only successful responses.

## How the numbers are made

* **Expression.** Each gene's DNA microarray probes are z-scored within each of the six Allen donors, which removes donor batch effects. The probe z-scores are then averaged. Samples are placed at the re-registered MNI coordinates distributed with abagen and assigned to the nearest grey-matter label within 2 mm. A region's value is the mean of its samples; the UI always shows the sample and donor counts.
* **Hemispheres.** Only 2 of the 6 donors contributed right-hemisphere tissue, so "Pool hemispheres" is on by default. In smooth mode it also mirrors samples across the midline.
* **Smooth mode.** A Gaussian kernel (σ = 6 mm) over the samples, evaluated on a 2 mm grid and sampled per vertex.
* **Colour scale.** Symmetric, set to the 95th percentile of |region mean|, so contrasts between regions fill the scale.
* **Cell-type homes.** A curated mapping from each HPA cluster type to the atlas structures it was dissected from. It's a way to navigate, not a measurement. Nuclei the atlas cannot resolve (locus coeruleus, raphe) fall back to "brainstem".

This is for research and teaching, not for clinical or stereotactic use.

## Layout

```
pipeline/prolocbrain_pipeline/
  brain.py     label volume, depth/sulcal volumes, marching cubes, Taubin smoothing, decimation, part split
  genes.py     Allen expression, HPA cell types, UniProt + AlphaFold metadata
  binio.py     PLM1 binary mesh format (spec in the module docstring)
  config.py    curated genes, lobe table, structure descriptions, cell-type homes
web/src/
  core/        atlas lookups, expression kernel, colour maps, binary decoders (no three.js)
  render/      three.js viewer (BVH picking, clip plane, highlight shader) and the ported scalpel
  ui/          lazy-loaded Mol* viewer
  app.ts       panels, URL state (?gene=SNCA&mni=x,y,z), keyboard
```

Tests: `cd web && npm test` (22, including integration checks against the built atlas) and `cd pipeline && ../.venv/bin/python -m pytest tests` (15).

## Data sources and licences

| Source | Licence / terms |
| --- | --- |
| ICBM 2009a nonlinear symmetric template (Fonov et al. 2009, 2011) | Free use with the copyright notice retained |
| Harvard-Oxford atlases (FSL) | FSL licence: **non-commercial**. Swap it for a permissive atlas before any commercial use |
| Pauli et al. 2017 subcortical atlas | CC BY 4.0 |
| Allen Human Brain Atlas | Allen Institute terms of use (attribution required) |
| Re-registered sample coordinates (via abagen) | BSD-3 (`pipeline/vendor/ABAGEN_LICENSE`) |
| Human Protein Atlas single-nucleus brain data | CC BY-SA 4.0 |
| AlphaFold DB, UniProt | CC BY 4.0 |
| Mol* | MIT (loaded from jsDelivr) |
| Scalpel model and theme from Brainiact / 3dbrain | MIT |
