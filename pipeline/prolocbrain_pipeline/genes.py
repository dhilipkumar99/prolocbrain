"""Gene layer: Allen Human Brain Atlas expression, HPA single-nucleus cell types, UniProt + AlphaFold.

Per gene we write web/public/data/genes/<SYMBOL>.json and refresh genes/index.json.

Expression processing (kept deliberately simple and documented in the UI):
  1. all DNA microarray probes for the gene, all six donors (Allen API);
  2. per probe, z-score log2 expression within each donor (removes donor batch effects);
  3. average the probe z-scores per sample;
  4. place samples at re-registered MNI coordinates (Gorgolewski et al. via abagen) and assign
     each to the nearest grey-matter atlas label within 2 mm;
  5. region value = mean sample z-score; regions are also pooled across hemispheres because
     only 2 of the 6 donors contributed right-hemisphere samples.
"""
from __future__ import annotations

import gzip
import io
import json
import logging
import time
import zipfile
from functools import lru_cache
from pathlib import Path

import nibabel as nib
import numpy as np
import pandas as pd
import requests
from scipy import ndimage

from . import config

log = logging.getLogger(__name__)
ASSIGN_TOLERANCE_MM = 2.0
UA = {"User-Agent": "prolocbrain-pipeline/0.1 (research data pipeline)"}


class GeneNotFound(LookupError):
    pass


# ------------------------------------------------------------------------------ http ----

def _get_json(url: str, params: dict | None = None, cache: Path | None = None, retries: int = 4):
    if cache and cache.exists():
        return json.loads(cache.read_text())
    delay = 1.0
    for attempt in range(retries):
        try:
            r = requests.get(url, params=params, headers=UA, timeout=60)
            if r.status_code == 404:
                return None
            r.raise_for_status()
            data = r.json()
            if cache:
                cache.parent.mkdir(parents=True, exist_ok=True)
                cache.write_text(json.dumps(data))
            return data
        except (requests.RequestException, ValueError) as exc:
            if attempt == retries - 1:
                raise
            log.warning("retrying %s (%s)", url, exc)
            time.sleep(delay)
            delay *= 2
    return None


def _allen(criteria: str, cache: Path | None = None, retries: int = 6):
    """Allen RMA query. The service reports transient failures as success=false, so retry those too
    and only cache successful responses."""
    if cache and cache.exists():
        return json.loads(cache.read_text())["msg"]
    delay = 2.0
    for attempt in range(retries):
        data = _get_json(config.ALLEN_API, {"criteria": criteria})
        if data and data.get("success"):
            if cache:
                cache.parent.mkdir(parents=True, exist_ok=True)
                cache.write_text(json.dumps(data))
            return data["msg"]
        if attempt < retries - 1:
            log.debug("Allen retry %d: %s", attempt + 1, data and data.get("msg"))
            time.sleep(delay)
            delay = min(delay * 2, 30)
    raise RuntimeError(f"Allen API error: {data and data.get('msg')}")


# ------------------------------------------------------------------------ expression ----

def fetch_allen(symbol: str) -> tuple[str, dict]:
    """Return (symbol actually used, raw Allen expression payload)."""
    cache_dir = config.CACHE_DIR / "allen"
    for sym in [symbol, *config.GENE_ALIASES.get(symbol, [])]:
        probes = _allen(
            "model::Probe,rma::criteria,[probe_type$eq'DNA'],products[abbreviation$eq'HumanMA'],"
            f"gene[acronym$eq'{sym}'],rma::options[only$eq'probes.id']",
            cache_dir / f"{sym}.probes.json",
        )
        if not probes:
            continue
        # The service rejects multi-probe queries intermittently, so fetch probe by probe and align.
        parts = [
            _allen(f"service::human_microarray_expression[probes$eq{p['id']}]", cache_dir / f"{sym}.{p['id']}.json")
            for p in probes
        ]
        return sym, _merge_probe_payloads(parts)
    raise GeneNotFound(f"{symbol}: no Allen microarray probes")


def _merge_probe_payloads(parts: list[dict]) -> dict:
    """Combine single-probe responses into one payload with a common sample order."""
    def key(sample):
        return sample["donor"]["name"], sample["sample"]["well"]

    samples = parts[0]["samples"]
    order = {key(s): i for i, s in enumerate(samples)}
    probes = []
    for part in parts:
        idx = [order.get(key(s)) for s in part["samples"]]
        if None in idx or len(idx) != len(samples):
            raise RuntimeError("probe responses cover different samples")
        for probe in part["probes"]:
            levels = [None] * len(samples)
            for src, dst in enumerate(idx):
                levels[dst] = probe["expression_level"][src]
            probes.append({**probe, "expression_level": levels})
    return {"samples": samples, "probes": probes}


def normalise(payload: dict) -> pd.DataFrame:
    """One row per tissue sample: donor, well, value (mean within-donor probe z-score), raw log2."""
    samples = payload["samples"]
    donors = np.array([s["donor"]["name"] for s in samples])
    wells = np.array([s["sample"]["well"] for s in samples])
    expr = np.array([[float(v) for v in p["expression_level"]] for p in payload["probes"]])  # probes x samples
    z = np.empty_like(expr)
    for d in np.unique(donors):
        sel = donors == d
        block = expr[:, sel]
        sd = block.std(axis=1, keepdims=True)
        sd[sd == 0] = 1.0
        z[:, sel] = (block - block.mean(axis=1, keepdims=True)) / sd
    return pd.DataFrame({
        "donor": donors,
        "well": wells,
        "value": z.mean(axis=0),
        "log2": expr.mean(axis=0),
        "allen_structure": [s["structure"]["name"] for s in samples],
    })


@lru_cache(maxsize=1)
def corrected_mni() -> pd.DataFrame:
    with gzip.open(config.CORRECTED_MNI) as fh:
        df = pd.read_csv(fh)
    return df.rename(columns={"well_id": "well", "corrected_mni_x": "x", "corrected_mni_y": "y", "corrected_mni_z": "z"})


@lru_cache(maxsize=1)
def atlas():
    """Label volume + the nearest grey-matter label lookup used for sample assignment."""
    brain_dir = config.OUT_DIR / "brain"
    manifest = json.loads((brain_dir / "atlas.json").read_text())
    vol = manifest["volume"]
    lab = np.frombuffer(gzip.decompress((brain_dir / vol["file"]).read_bytes()), np.uint8)
    lab = lab.reshape(vol["shape"], order="F")
    labels = manifest["labels"]
    grey = np.isin(lab, [lb["id"] for lb in labels if lb["group"] not in ("white-matter", "ventricle", "outside")])
    dist, idx = ndimage.distance_transform_edt(~grey, return_indices=True)
    return lab, np.array(vol["affine"]), labels, dist, idx


def assign_regions(df: pd.DataFrame) -> pd.DataFrame:
    lab, affine, _, dist, idx = atlas()
    ijk = np.rint(nib.affines.apply_affine(np.linalg.inv(affine), df[["x", "y", "z"]].to_numpy())).astype(int)
    inside = np.all((ijk >= 0) & (ijk < np.array(lab.shape)), axis=1)
    ijk = np.clip(ijk, 0, np.array(lab.shape) - 1)
    d = dist[ijk[:, 0], ijk[:, 1], ijk[:, 2]]
    near = tuple(idx[k][ijk[:, 0], ijk[:, 1], ijk[:, 2]] for k in range(3))
    region = lab[near].astype(int)
    region[(d > ASSIGN_TOLERANCE_MM) | ~inside] = 0
    out = df.copy()
    out["label"] = region
    return out


def region_stats(df: pd.DataFrame) -> tuple[dict, dict]:
    """Per-label and hemisphere-pooled (by label key) mean z-score with sample/donor counts."""
    _, _, labels, _, _ = atlas()
    keyed = df[df.label > 0].copy()
    keyed["key"] = [labels[i]["key"] for i in keyed.label]
    per_label = {
        int(lid): [round(float(g.value.mean()), 3), int(len(g)), int(g.donor.nunique())]
        for lid, g in keyed.groupby("label")
    }
    pooled = {
        key: [round(float(g.value.mean()), 3), int(len(g)), int(g.donor.nunique())]
        for key, g in keyed.groupby("key")
    }
    return per_label, pooled


# ------------------------------------------------------------------------ cell types ----

@lru_cache(maxsize=1)
def hpa_single_nuclei() -> pd.DataFrame:
    if not config.HPA_SN_ZIP.exists():
        log.info("downloading HPA single-nucleus brain clusters")
        r = requests.get(config.HPA_SN_URL, headers=UA, timeout=300)
        r.raise_for_status()
        config.HPA_SN_ZIP.parent.mkdir(parents=True, exist_ok=True)
        config.HPA_SN_ZIP.write_bytes(r.content)
    with zipfile.ZipFile(config.HPA_SN_ZIP) as zf:
        name = next(n for n in zf.namelist() if n.endswith(".tsv"))
        return pd.read_csv(io.BytesIO(zf.read(name)), sep="\t")


def cell_types(symbol: str, aliases: list[str]) -> dict:
    df = hpa_single_nuclei()
    for sym in [symbol, *aliases]:
        sel = df[df["Gene name"] == sym]
        if len(sel):
            return {
                "ensembl": sel["Gene"].iloc[0],
                "nCPM": {row["Cluster type"]: round(float(row["nCPM"]), 1) for _, row in sel.iterrows()},
            }
    return {}


# --------------------------------------------------------------------------- protein ----

def protein(symbol: str, aliases: list[str]) -> dict:
    cache_dir = config.CACHE_DIR / "protein"
    entry = None
    for sym in [symbol, *aliases]:
        data = _get_json(config.UNIPROT_API, {
            "query": f"gene_exact:{sym} AND organism_id:9606 AND reviewed:true",
            "fields": "accession,protein_name,gene_primary,length,cc_function,cc_subcellular_location,cc_disease",
            "format": "json", "size": 1,
        }, cache_dir / f"{sym}.uniprot.json")
        if data and data.get("results"):
            entry = data["results"][0]
            break
    if entry is None:
        return {}
    acc = entry["primaryAccession"]
    desc = entry.get("proteinDescription", {})
    name = (desc.get("recommendedName") or (desc.get("submissionNames") or [{}])[0]).get("fullName", {}).get("value")
    comments = entry.get("comments", [])

    def texts(kind):
        return [t["value"] for c in comments if c.get("commentType") == kind for t in c.get("texts", [])]

    locations = sorted({
        loc["location"]["value"]
        for c in comments if c.get("commentType") == "SUBCELLULAR LOCATION"
        for loc in c.get("subcellularLocations", []) if "location" in loc
    })
    diseases = [c["disease"]["diseaseId"] for c in comments
                if c.get("commentType") == "DISEASE" and c.get("disease", {}).get("diseaseId")]
    out = {
        "uniprot": acc,
        "name": name,
        "length": entry.get("sequence", {}).get("length"),
        "function": texts("FUNCTION")[:1],
        "locations": locations,
        "diseases": diseases[:8],
    }
    af = _get_json(f"{config.ALPHAFOLD_API}/{acc}", cache=cache_dir / f"{acc}.alphafold.json")
    if af:
        m = af[0]
        out["alphafold"] = {
            "id": m.get("modelEntityId") or m.get("entryId"),
            "meanPlddt": m.get("globalMetricValue"),
            "bcif": m.get("bcifUrl"),
            "cif": m.get("cifUrl"),
            "pae": m.get("paeImageUrl"),
            "version": m.get("latestVersion"),
        }
    return out


# -------------------------------------------------------------------------- assemble ----

def build_gene(symbol: str) -> dict:
    aliases = config.GENE_ALIASES.get(symbol, [])
    used, payload = fetch_allen(symbol)
    df = normalise(payload).merge(corrected_mni(), on="well", how="inner")
    df = assign_regions(df)
    per_label, pooled = region_stats(df)
    probe0 = payload["probes"][0]
    samples = {
        "x": df.x.round(1).tolist(), "y": df.y.round(1).tolist(), "z": df.z.round(1).tolist(),
        "v": df.value.round(3).tolist(), "label": df.label.astype(int).tolist(),
        "donor": pd.Categorical(df.donor).codes.astype(int).tolist(),
    }
    return {
        "symbol": symbol,
        "allenSymbol": used,
        "name": probe0.get("gene-name"),
        "entrez": probe0.get("entrez-id"),
        "probes": len(payload["probes"]),
        "donors": sorted(df.donor.unique().tolist()),
        "nSamples": int(len(df)),
        "range": [round(float(np.percentile(df.value, 2)), 3), round(float(np.percentile(df.value, 98)), 3)],
        "samples": samples,
        "regions": {str(k): v for k, v in per_label.items()},
        "regionsPooled": pooled,
        "cellTypes": cell_types(symbol, aliases),
        "protein": protein(symbol, aliases),
    }


def write_index(out_dir: Path) -> list[dict]:
    rows = []
    for p in sorted(out_dir.glob("*.json")):
        if p.name == "index.json":
            continue
        g = json.loads(p.read_text())
        if "symbol" not in g:
            continue
        rows.append({"symbol": g["symbol"], "name": g.get("protein", {}).get("name") or g.get("name"),
                     "uniprot": g.get("protein", {}).get("uniprot")})
    (out_dir / "index.json").write_text(json.dumps({"genes": rows}, separators=(",", ":")))
    return rows


def write_celltype_homes(out_dir: Path) -> None:
    (out_dir.parent / "celltypes.json").write_text(json.dumps({
        "homes": config.CELLTYPE_HOMES,
        "approximate": sorted(config.CELLTYPE_APPROX),
        "source": "Human Protein Atlas single-nucleus brain clusters (Siletti et al. 2023), CC BY-SA 4.0",
    }, separators=(",", ":")))


def run(symbols: list[str]) -> list[str]:
    out_dir = config.OUT_DIR / "genes"
    out_dir.mkdir(parents=True, exist_ok=True)
    failed = []
    for sym in symbols:
        try:
            g = build_gene(sym)
        except Exception as exc:  # noqa: BLE001 - keep going, report at the end
            log.error("%s: %s", sym, exc)
            failed.append(sym)
            continue
        (out_dir / f"{sym}.json").write_text(json.dumps(g, separators=(",", ":")))
        log.info("%-8s %4d samples  %2d probes  cell types: %s  AlphaFold: %s", sym, g["nSamples"], g["probes"],
                 "yes" if g["cellTypes"] else "no", "yes" if g["protein"].get("alphafold") else "no")
    write_index(out_dir)
    write_celltype_homes(out_dir)
    return failed
