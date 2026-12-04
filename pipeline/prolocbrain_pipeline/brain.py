"""Build the anatomical layer: a labelled MNI152 volume plus high-resolution surface meshes.

Sources (all in MNI space):
  * ICBM 2009a symmetric template, 1 mm: tissue probabilities -> cortical surface.
  * Harvard-Oxford cortical + subcortical (maxprob, thr25, 1 mm): gyri, nuclei, white matter.
  * Pauli et al. 2017 subcortical atlas: SN, VTA, RN, STN, hypothalamus, habenula and others.
  * Cerebellum: tissue left unlabelled by the cerebral atlases, largest component (see `_cerebellum`).

Outputs into web/public/data/brain/: labels.vol.gz, depth.vol.gz, atlas.json and *.mesh.gz.
"""
from __future__ import annotations

import json
import logging
from dataclasses import asdict, dataclass, field

import nibabel as nib
import numpy as np
from nilearn import datasets, image
from scipy import ndimage
from skimage import measure

from . import config
from .binio import encode_mesh, write_gz

log = logging.getLogger(__name__)

# Pauli 2017 deterministic labels we take over Harvard-Oxford (small nuclei HO lacks).
PAULI = {
    "SNc": ("substantia-nigra-pc", "Substantia nigra pars compacta", "brainstem", "#2fb58a",
            "Dopaminergic neurons projecting to the striatum; their loss causes Parkinson's disease."),
    "SNr": ("substantia-nigra-pr", "Substantia nigra pars reticulata", "brainstem", "#3ccf9c",
            "GABAergic basal-ganglia output nucleus controlling eye and orienting movements."),
    "VTA": ("vta", "Ventral tegmental area", "brainstem", "#66e0b8",
            "Dopaminergic source of the mesolimbic and mesocortical reward pathways."),
    "PBP": ("parabrachial-pigmented", "Parabrachial pigmented nucleus", "brainstem", "#55d4ab",
            "Dopaminergic VTA subnucleus bridging the substantia nigra and VTA."),
    "RN": ("red-nucleus", "Red nucleus", "brainstem", "#e05a5a",
           "Midbrain motor nucleus relaying cerebellar output; limb coordination."),
    "STH": ("subthalamic-nucleus", "Subthalamic nucleus", "basal-ganglia", "#ffe08a",
            "Indirect-pathway nucleus; the most common deep-brain-stimulation target for Parkinson's disease."),
    "HTH": ("hypothalamus", "Hypothalamus", "diencephalon", "#d49bff",
            "Homeostasis: temperature, feeding, thirst, circadian rhythm and pituitary hormone release."),
    "MN": ("mammillary-nucleus", "Mammillary body", "diencephalon", "#c58bff",
           "Hypothalamic relay in the Papez memory circuit; damaged in Korsakoff syndrome."),
    "HN": ("habenula", "Habenula", "diencephalon", "#e0b3ff",
           "Epithalamic hub that signals negative reward and regulates monoamine nuclei."),
}

SURFACE_PARTS = ("lh", "rh", "cerebellum", "brainstem")


@dataclass
class Label:
    id: int
    key: str
    name: str
    side: str  # "L", "R" or "M"
    group: str  # cortex, basal-ganglia, limbic, diencephalon, brainstem, cerebellum, white-matter, ventricle
    color: str
    info: str
    lobe: str | None = None
    centroid: list[float] = field(default_factory=list)
    voxels: int = 0

    @property
    def full_name(self) -> str:
        return self.name if self.side == "M" else f"{self.name} ({'left' if self.side == 'L' else 'right'})"


class LabelTable:
    def __init__(self) -> None:
        self.labels: list[Label] = [Label(0, "background", "Outside the brain", "M", "outside", "#8b97a8",
                                          "Move the probe into the brain to identify a structure.")]
        self._by_key: dict[tuple[str, str], int] = {}

    def add(self, key: str, name: str, side: str, group: str, color: str, info: str, lobe: str | None = None) -> int:
        lid = len(self.labels)
        if lid > 255:
            raise OverflowError("label ids must fit in uint8")
        self.labels.append(Label(lid, key, name, side, group, color, info, lobe))
        self._by_key[(key, side)] = lid
        return lid

    def id(self, key: str, side: str) -> int:
        return self._by_key[(key, side)]

    def __getitem__(self, lid: int) -> Label:
        return self.labels[lid]


def _shade(hex_color: str, k: float) -> str:
    """Lighten (k>0) or darken (k<0) a colour so neighbouring gyri of one lobe stay distinct."""
    rgb = np.array([int(hex_color[i:i + 2], 16) for i in (1, 3, 5)], float)
    rgb = rgb + (255 - rgb) * k if k >= 0 else rgb * (1 + k)
    return "#" + "".join(f"{int(round(c)):02x}" for c in np.clip(rgb, 0, 255))


def _slug(name: str) -> str:
    keep = "".join(c.lower() if c.isalnum() else "-" for c in name.split("(")[0])
    return "-".join(p for p in keep.split("-") if p)


def _resample(img, ref, interpolation="nearest") -> np.ndarray:
    out = image.resample_to_img(img, ref, interpolation=interpolation, copy_header=True, force_resample=True)
    return np.asarray(out.get_fdata())


def _side_of(xyz_x: np.ndarray) -> np.ndarray:
    return np.where(xyz_x < 0, "L", "R")


def build_label_volume(cache=config.CACHE_DIR):
    """Return (labels uint8 volume, affine, LabelTable, tissue probability field)."""
    icbm = datasets.fetch_icbm152_2009(data_dir=str(cache), verbose=0)
    ref = nib.load(icbm["mask"])
    affine = ref.affine
    shape = ref.shape
    gm = np.asarray(nib.load(icbm["gm"]).get_fdata())
    wm = np.asarray(nib.load(icbm["wm"]).get_fdata())
    mask = np.asarray(ref.get_fdata()) > 0.5
    tissue_p = (gm + wm) * mask

    ho_c = datasets.fetch_atlas_harvard_oxford("cort-maxprob-thr25-1mm", data_dir=str(cache), verbose=0)
    ho_s = datasets.fetch_atlas_harvard_oxford("sub-maxprob-thr25-1mm", data_dir=str(cache), verbose=0)
    pauli = datasets.fetch_atlas_pauli_2017("deterministic", data_dir=str(cache), verbose=0)
    cort = _resample(ho_c.maps, ref).astype(int)
    sub = _resample(ho_s.maps, ref).astype(int)
    pau = _resample(pauli.maps, ref).astype(int)

    ii, jj, kk = np.indices(shape)
    x_mm = affine[0, 0] * ii + affine[0, 3]
    side = _side_of(x_mm)

    table = LabelTable()
    lab = np.zeros(shape, np.uint8)

    # --- cortex (Harvard-Oxford, split by hemisphere) --------------------------------------
    cort_names = list(ho_c.labels)
    lobe_count: dict[str, int] = {}
    cort_ids = {}
    for idx, name in enumerate(cort_names):
        if idx == 0:
            continue
        lobe = config.HO_CORTICAL_LOBES[name]
        n = lobe_count[lobe] = lobe_count.get(lobe, 0) + 1
        color = _shade(config.LOBE_COLORS[lobe], ((n * 0.37) % 1.0 - 0.5) * 0.55)
        for s in ("L", "R"):
            cort_ids[(idx, s)] = table.add(_slug(name), name, s, "cortex", color, config.LOBE_INFO[lobe], lobe)

    # --- subcortical (Harvard-Oxford) --------------------------------------------------------
    sub_names = list(ho_s.labels)
    sub_map: dict[int, int] = {}
    cortex_sub_idx = []
    for idx, name in enumerate(sub_names):
        if idx == 0:
            continue
        if name.endswith("Cerebral Cortex"):
            cortex_sub_idx.append(idx)
            continue
        if name == "Brain-Stem":
            key, group, color, info = config.BRAINSTEM
            sub_map[idx] = table.add(key, "Brainstem", "M", group, color, info)
            continue
        s, base = name.split(" ", 1)
        key, group, color, info = config.SUBCORTICAL[base]
        sub_map[idx] = table.add(key, base, s[0], group, color, info)

    for idx, lid in sub_map.items():
        lab[sub == idx] = lid

    # Cortical ribbon: wherever HO-sub says cortex (or nothing) and HO-cort names a gyrus.
    ribbon_ok = np.isin(sub, cortex_sub_idx) | (sub == 0)
    for (idx, s), lid in cort_ids.items():
        lab[(cort == idx) & ribbon_ok & (side == s)] = lid
    # HO-sub cortex voxels the thr25 cortical map misses: give them the nearest gyrus.
    is_cort = np.isin(lab, list(cort_ids.values()))
    gaps = np.isin(sub, cortex_sub_idx) & ~is_cort
    _fill_nearest(lab, gaps, is_cort)

    # --- small nuclei (Pauli 2017) override ------------------------------------------------
    pauli_names = list(pauli.labels)
    for idx, abbr in enumerate(pauli_names):
        if abbr not in PAULI:
            continue
        key, name, group, color, info = PAULI[abbr]
        for s in ("L", "R"):
            lid = table.add(key, name, s, group, color, info)
            lab[(pau == idx) & (side == s)] = lid

    # --- cerebellum + tidy-up --------------------------------------------------------------
    tissue = (tissue_p > 0.5)
    _cerebellum(lab, tissue, affine, table, side)
    unl = tissue & (lab == 0)
    _fill_nearest(lab, unl, lab > 0)
    lab[~mask] = 0

    _annotate(table, lab, affine)
    return lab, affine, table, tissue_p


def _fill_nearest(lab: np.ndarray, where: np.ndarray, source: np.ndarray) -> None:
    if not where.any() or not source.any():
        return
    _, idx = ndimage.distance_transform_edt(~source, return_indices=True)
    lab[where] = lab[tuple(i[where] for i in idx)]


def _cerebellum(lab, tissue, affine, table: LabelTable, side) -> None:
    """Cerebellar tissue is the large infero-posterior component that no cerebral atlas labels."""
    unl = tissue & (lab == 0)
    cc, n = ndimage.label(unl)
    if n == 0:
        raise RuntimeError("no unlabelled tissue left for the cerebellum")
    sizes = ndimage.sum(unl, cc, index=np.arange(1, n + 1))
    biggest = 1 + int(np.argmax(sizes))
    cb = cc == biggest
    ijk = np.argwhere(cb)
    xyz = nib.affines.apply_affine(affine, ijk)
    if not (xyz[:, 1].mean() < -40 and xyz[:, 2].mean() < -15):
        raise RuntimeError(f"cerebellum heuristic picked the wrong component (centroid {xyz.mean(0)})")
    # close small holes (cerebellar white matter is labelled 'tissue' too)
    cb = ndimage.binary_closing(cb, iterations=2) & tissue & ((lab == 0) | cb)
    key, group, color, info = config.CEREBELLUM
    for s in ("L", "R"):
        lid = table.add(key, "Cerebellum", s, group, color, info)
        lab[cb & (side == s)] = lid


def _annotate(table: LabelTable, lab: np.ndarray, affine) -> None:
    counts = np.bincount(lab.ravel(), minlength=len(table.labels))
    idx = np.nonzero(lab)
    sums = np.zeros((len(table.labels), 3))
    for d in range(3):
        sums[:, d] = np.bincount(lab[idx], weights=idx[d], minlength=len(table.labels))
    for lbl in table.labels[1:]:
        lbl.voxels = int(counts[lbl.id])
        if lbl.voxels:
            c_ijk = sums[lbl.id] / lbl.voxels
            # Snap the centroid to a voxel that actually carries the label (C-shapes like the caudate).
            pts = np.argwhere(lab == lbl.id)
            best = pts[np.argmin(((pts - c_ijk) ** 2).sum(1))]
            lbl.centroid = [round(float(v), 1) for v in nib.affines.apply_affine(affine, best)]


# ------------------------------------------------------------------------------- meshes ----

def _marching(field: np.ndarray, level: float, affine: np.ndarray, step_mm: float = 1.0):
    verts, faces, _, _ = measure.marching_cubes(field, level=level, step_size=1, allow_degenerate=False)
    verts = nib.affines.apply_affine(affine, verts * step_mm if step_mm != 1.0 else verts)
    return verts, faces.astype(np.int64)


def _taubin(verts, faces, iterations=12, lamb=0.5, mu=-0.53):
    """Taubin smoothing: removes the marching-cubes staircase without shrinking the surface."""
    import trimesh
    m = trimesh.Trimesh(verts, faces, process=False)
    trimesh.smoothing.filter_taubin(m, lamb=lamb, nu=mu, iterations=iterations)
    return np.asarray(m.vertices), np.asarray(m.faces)


def _largest_component(verts, faces):
    import trimesh
    m = trimesh.Trimesh(verts, faces, process=True)
    parts = m.split(only_watertight=False)
    big = max(parts, key=lambda p: len(p.faces))
    return np.asarray(big.vertices), np.asarray(big.faces)


def _decimate(verts, faces, target_faces: int):
    if len(faces) <= target_faces:
        return verts, faces
    import fast_simplification
    reduction = 1.0 - target_faces / len(faces)
    v, f = fast_simplification.simplify(verts.astype(np.float32), faces.astype(np.int32), target_reduction=reduction)
    return np.asarray(v, np.float64), np.asarray(f, np.int64)


def _vertex_labels(verts, lab, affine, eligible: np.ndarray) -> np.ndarray:
    """Nearest eligible atlas label for each vertex (surface vertices sit on tissue boundaries)."""
    _, idx = ndimage.distance_transform_edt(~eligible, return_indices=True)
    inv = np.linalg.inv(affine)
    ijk = np.rint(nib.affines.apply_affine(inv, verts)).astype(int)
    for d in range(3):
        np.clip(ijk[:, d], 0, lab.shape[d] - 1, out=ijk[:, d])
    near = tuple(idx[d][ijk[:, 0], ijk[:, 1], ijk[:, 2]] for d in range(3))
    return lab[near]


def _upsample(field: np.ndarray, affine: np.ndarray, factor: int):
    up = ndimage.zoom(field, factor, order=1)
    aff = affine.copy()
    aff[:3, :3] = affine[:3, :3] / factor
    # keep voxel centres aligned: centre of voxel 0 stays put
    return up, aff


def build_cortex(lab, affine, table: LabelTable, tissue_p, upsample=2, target_faces=900_000):
    field = ndimage.gaussian_filter(tissue_p.astype(np.float32), 0.45)
    field, aff = _upsample(field, affine, upsample)
    verts, faces = _marching(field, 0.5, aff)
    log.info("cortex marching cubes: %d verts / %d faces", len(verts), len(faces))
    verts, faces = _largest_component(verts, faces)
    verts, faces = _taubin(verts, faces, iterations=10)
    verts, faces = _decimate(verts, faces, target_faces)
    eligible = np.isin(lab, [lbl.id for lbl in table.labels if lbl.group not in ("white-matter", "ventricle", "outside")])
    vlab = _vertex_labels(verts, lab, affine, eligible)
    return verts, faces, vlab


def split_parts(verts, faces, vlab, table: LabelTable):
    """Split the whole-brain surface into hemispheres, cerebellum and brainstem by vertex label."""
    groups = np.array([lbl.group for lbl in table.labels])
    vg = groups[vlab]
    vs = np.where(verts[:, 0] < 0, "L", "R")
    vpart = np.where(vg == "cerebellum", "cerebellum",
                     np.where(vg == "brainstem", "brainstem", np.where(vs == "L", "lh", "rh")))
    # A triangle belongs to the part most of its vertices belong to.
    fp = vpart[faces]
    tri_part = np.where(fp[:, 1] == fp[:, 2], fp[:, 1], fp[:, 0])
    out = {}
    for part in SURFACE_PARTS:
        sel = faces[tri_part == part]
        if not len(sel):
            continue
        used, inv = np.unique(sel.ravel(), return_inverse=True)
        out[part] = (verts[used], inv.reshape(-1, 3), vlab[used])
    return out


def build_structure_mesh(lab, affine, lid: int, upsample=3, smooth=1.1):
    m = lab == lid
    if m.sum() < 8:
        return None
    sl = tuple(slice(max(a.min() - 3, 0), a.max() + 4) for a in np.nonzero(m))
    crop = m[sl].astype(np.float32)
    off = np.array([s.start for s in sl], float)
    aff = affine.copy()
    aff[:3, 3] = nib.affines.apply_affine(affine, off)
    field, aff = _upsample(crop, aff, upsample)
    field = ndimage.gaussian_filter(field, smooth * upsample / 2)
    if field.max() < 0.5:
        return None
    verts, faces = _marching(field, 0.5, aff)
    verts, faces = _taubin(verts, faces, iterations=6)
    verts, faces = _decimate(verts, faces, 12_000)
    return verts, faces


def run() -> dict:
    out = config.OUT_DIR / "brain"
    out.mkdir(parents=True, exist_ok=True)
    lab, affine, table, tissue_p = build_label_volume()
    log.info("label volume %s, %d labels", lab.shape, len(table.labels))

    # Volumes, Fortran order (i fastest): labels; depth below the outer brain surface (mm);
    # sulcal depth for shading (1/8 mm). Both depths are measured from the "shrink-wrapped" brain:
    # tissue closed with a ~7 mm ball, so sulci and ventricles do not count as surface.
    vol_bytes = write_gz(out / "labels.vol.gz", np.asfortranarray(lab).tobytes(order="F"))
    brain = ndimage.binary_fill_holes(tissue_p > 0.5)
    ball = ndimage.iterate_structure(ndimage.generate_binary_structure(3, 1), 7)
    hull = ndimage.binary_closing(np.pad(brain, 10), structure=ball)[10:-10, 10:-10, 10:-10]
    hull = ndimage.binary_fill_holes(hull)
    hull_depth = ndimage.distance_transform_edt(hull)
    write_gz(out / "depth.vol.gz", np.clip(np.rint(hull_depth), 0, 255).astype(np.uint8).tobytes(order="F"))
    write_gz(out / "sulc.vol.gz", np.clip(np.rint(hull_depth * 8), 0, 255).astype(np.uint8).tobytes(order="F"))

    verts, faces, vlab = build_cortex(lab, affine, table, tissue_p)
    meshes = []
    total_faces = 0
    for part, (v, f, vl) in split_parts(verts, faces, vlab, table).items():
        size = write_gz(out / f"surface-{part}.mesh.gz", encode_mesh(v, f, vl))
        meshes.append({"id": f"surface-{part}", "file": f"surface-{part}.mesh.gz", "kind": "surface",
                       "part": part, "vertices": len(v), "triangles": len(f), "bytes": size})
        total_faces += len(f)
    for lbl in table.labels[1:]:
        if lbl.group in ("cortex", "white-matter", "cerebellum", "brainstem") and not lbl.key.startswith(
                ("substantia", "vta", "red-", "parabrachial")):
            continue
        res = build_structure_mesh(lab, affine, lbl.id)
        if res is None:
            log.warning("no mesh for %s", lbl.full_name)
            continue
        v, f = res
        name = f"deep-{lbl.key}-{lbl.side}"
        size = write_gz(out / f"{name}.mesh.gz", encode_mesh(v, f, np.full(len(v), lbl.id)))
        meshes.append({"id": name, "file": f"{name}.mesh.gz", "kind": "deep", "label": lbl.id,
                       "vertices": len(v), "triangles": len(f), "bytes": size})
        total_faces += len(f)

    manifest = {
        "space": "MNI152 (ICBM 2009a symmetric), mm, RAS",
        "volume": {"file": "labels.vol.gz", "depth": "depth.vol.gz", "sulc": "sulc.vol.gz", "sulcScale": 8, "shape": list(lab.shape),
                   "affine": np.asarray(affine).round(4).tolist(), "order": "F", "dtype": "uint8",
                   "bytes": vol_bytes},
        "labels": [{k: v for k, v in asdict(lbl).items()} for lbl in table.labels],
        "meshes": meshes,
        "stats": {"triangles": total_faces},
        "sources": [
            "ICBM 2009a nonlinear symmetric template (Fonov et al. 2009, 2011)",
            "Harvard-Oxford cortical and subcortical atlases (FSL; Desikan et al. 2006, Makris et al. 2006)",
            "Pauli et al. 2017 subcortical atlas (CC-BY 4.0)",
        ],
    }
    (out / "atlas.json").write_text(json.dumps(manifest, separators=(",", ":")))
    log.info("brain layer written: %d triangles in %d meshes", total_faces, len(meshes))
    return manifest
