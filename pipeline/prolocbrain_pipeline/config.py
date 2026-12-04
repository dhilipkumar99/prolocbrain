"""Paths, curated gene list and anatomical vocabularies used by the pipeline."""
from __future__ import annotations

from pathlib import Path

PIPELINE_DIR = Path(__file__).resolve().parents[1]
REPO_DIR = PIPELINE_DIR.parent
CACHE_DIR = PIPELINE_DIR / "cache"
VENDOR_DIR = PIPELINE_DIR / "vendor"
OUT_DIR = REPO_DIR / "web" / "public" / "data"

# Allen microarray samples re-registered to MNI152 (Gorgolewski et al.; shipped by abagen, BSD-3).
CORRECTED_MNI = VENDOR_DIR / "corrected_mni_coordinates.csv.gz"
# Human Protein Atlas single-nucleus brain clusters (Siletti et al. 2023 data, CC BY-SA 4.0).
HPA_SN_ZIP = CACHE_DIR / "rna_single_nuclei_cluster_type.tsv.zip"
HPA_SN_URL = "https://www.proteinatlas.org/download/tsv/rna_single_nuclei_cluster_type.tsv.zip"

ALLEN_API = "https://api.brain-map.org/api/v2/data/query.json"
UNIPROT_API = "https://rest.uniprot.org/uniprotkb/search"
ALPHAFOLD_API = "https://alphafold.ebi.ac.uk/api/prediction"

# Curated starter set: neurodegeneration, neurotransmission, cell-type markers.
DEFAULT_GENES = [
    # neurodegeneration
    "SNCA", "MAPT", "APP", "APOE", "PSEN1", "LRRK2", "PRKN", "GBA1", "HTT", "SOD1",
    "TARDBP", "C9orf72", "FUS", "TREM2", "GRN",
    # neurotransmission / pharmacology
    "DRD1", "DRD2", "TH", "SLC6A3", "SLC6A4", "HTR1A", "HTR2A", "GRIN2B", "OPRM1",
    "CNR1", "CHAT", "HCRT", "OXTR", "PENK", "TAC1",
    # cell-type markers
    "SLC17A7", "GAD1", "PVALB", "SST", "VIP", "CALB1", "PCP2", "GFAP", "AQP4",
    "OLIG2", "MBP", "MOG", "P2RY12",
    # plasticity / disease genes
    "BDNF", "NRGN", "MECP2", "SCN1A",
]

# Symbols that changed after the Allen 2013 annotation; tried in order.
GENE_ALIASES: dict[str, list[str]] = {
    "GBA1": ["GBA"],
    "PRKN": ["PARK2"],
    "C9orf72": ["C9ORF72"],
}

# Harvard-Oxford cortical (maxprob) index -> lobe.
HO_CORTICAL_LOBES = {
    "Frontal Pole": "frontal",
    "Insular Cortex": "insula",
    "Superior Frontal Gyrus": "frontal",
    "Middle Frontal Gyrus": "frontal",
    "Inferior Frontal Gyrus, pars triangularis": "frontal",
    "Inferior Frontal Gyrus, pars opercularis": "frontal",
    "Precentral Gyrus": "frontal",
    "Temporal Pole": "temporal",
    "Superior Temporal Gyrus, anterior division": "temporal",
    "Superior Temporal Gyrus, posterior division": "temporal",
    "Middle Temporal Gyrus, anterior division": "temporal",
    "Middle Temporal Gyrus, posterior division": "temporal",
    "Middle Temporal Gyrus, temporooccipital part": "temporal",
    "Inferior Temporal Gyrus, anterior division": "temporal",
    "Inferior Temporal Gyrus, posterior division": "temporal",
    "Inferior Temporal Gyrus, temporooccipital part": "temporal",
    "Postcentral Gyrus": "parietal",
    "Superior Parietal Lobule": "parietal",
    "Supramarginal Gyrus, anterior division": "parietal",
    "Supramarginal Gyrus, posterior division": "parietal",
    "Angular Gyrus": "parietal",
    "Lateral Occipital Cortex, superior division": "occipital",
    "Lateral Occipital Cortex, inferior division": "occipital",
    "Intracalcarine Cortex": "occipital",
    "Frontal Medial Cortex": "frontal",
    "Juxtapositional Lobule Cortex (formerly Supplementary Motor Cortex)": "frontal",
    "Subcallosal Cortex": "limbic",
    "Paracingulate Gyrus": "limbic",
    "Cingulate Gyrus, anterior division": "limbic",
    "Cingulate Gyrus, posterior division": "limbic",
    "Precuneous Cortex": "parietal",
    "Cuneal Cortex": "occipital",
    "Frontal Orbital Cortex": "frontal",
    "Parahippocampal Gyrus, anterior division": "limbic",
    "Parahippocampal Gyrus, posterior division": "limbic",
    "Lingual Gyrus": "occipital",
    "Temporal Fusiform Cortex, anterior division": "temporal",
    "Temporal Fusiform Cortex, posterior division": "temporal",
    "Temporal Occipital Fusiform Cortex": "temporal",
    "Occipital Fusiform Gyrus": "occipital",
    "Frontal Opercular Cortex": "frontal",
    "Central Opercular Cortex": "frontal",
    "Parietal Opercular Cortex": "parietal",
    "Planum Polare": "temporal",
    "Heschl's Gyrus (includes H1 and H2)": "temporal",
    "Planum Temporale": "temporal",
    "Supracalcarine Cortex": "occipital",
    "Occipital Pole": "occipital",
}

# Lobe -> base colour (HSL-ish families so neighbouring gyri stay distinguishable).
LOBE_COLORS = {
    "frontal": "#5b9bff",
    "parietal": "#47c7d9",
    "temporal": "#8f7cff",
    "occipital": "#4fd18b",
    "limbic": "#ff7aa2",
    "insula": "#ffb35c",
}

LOBE_INFO = {
    "frontal": "Frontal lobe: executive function, planning, motor control (precentral gyrus) and speech production (Broca's area, usually left).",
    "parietal": "Parietal lobe: somatosensation (postcentral gyrus), spatial attention and multisensory integration.",
    "temporal": "Temporal lobe: hearing, language comprehension, object recognition and memory.",
    "occipital": "Occipital lobe: visual processing, including primary visual cortex around the calcarine sulcus.",
    "limbic": "Limbic cortex: emotion, motivation and memory (cingulate and parahippocampal cortex).",
    "insula": "Insula: interoception, taste, pain and emotional awareness; folded inside the lateral sulcus.",
}

# Harvard-Oxford subcortical label name (without side) -> (key, group, colour, description).
SUBCORTICAL = {
    "Thalamus": ("thalamus", "diencephalon", "#b892ff",
                 "Relay hub between the cortex and the rest of the nervous system; regulates arousal, sleep and sensory gating."),
    "Caudate": ("caudate", "basal-ganglia", "#ffb84d",
                "Striatum: goal-directed behaviour and learning. Degenerates early in Huntington's disease."),
    "Putamen": ("putamen", "basal-ganglia", "#ffa53d",
                "Striatum: movement and motor learning. Dopamine loss here underlies parkinsonian symptoms."),
    "Pallidum": ("pallidum", "basal-ganglia", "#ffd27d",
                 "Globus pallidus: main basal-ganglia output; the internal segment is a deep-brain-stimulation target."),
    "Hippocampus": ("hippocampus", "limbic", "#ff6f91",
                    "Forms declarative memories and supports navigation; affected early in Alzheimer's disease."),
    "Amygdala": ("amygdala", "limbic", "#ff4f7b",
                 "Emotional processing, fear learning and threat detection."),
    "Accumbens": ("accumbens", "basal-ganglia", "#ffcf33",
                  "Ventral striatum: reward, motivation and reinforcement learning."),
    "Lateral Ventricle": ("lateral-ventricle", "ventricle", "#5ec8e5",
                          "CSF-filled cavity; the choroid plexus inside produces cerebrospinal fluid."),
    "Cerebral White Matter": ("white-matter", "white-matter", "#d7dee8",
                              "Myelinated axon bundles connecting cortical areas and deep structures."),
}

BRAINSTEM = ("brainstem", "brainstem", "#4dd6a8",
             "Midbrain, pons and medulla: cranial-nerve nuclei, arousal, and vital autonomic control. "
             "Contains the substantia nigra and locus coeruleus.")
CEREBELLUM = ("cerebellum", "cerebellum", "#9be15d",
              "Coordinates movement, balance and motor learning; also contributes to cognition and language.")

# HPA single-nucleus cluster type -> anatomical home (label keys). Curated from Siletti et al. 2023
# dissection origins; it is a navigation aid, not a quantitative map.
CELLTYPE_HOMES = {
    "astrocytes": ["*"],
    "bergmann glia": ["cerebellum"],
    "brainstem vglut2+ excitatory": ["brainstem"],
    "ca1-3 excitatory": ["hippocampus"],
    "ca4 excitatory": ["hippocampus"],
    "cerebellar granular cells": ["cerebellum"],
    "cerebellar purkinje cells": ["cerebellum"],
    "cge derived interneurons": ["cortex"],
    "cholinergic": ["accumbens", "caudate", "putamen", "brainstem"],
    "choroid plexus epithelial cells": ["lateral-ventricle"],
    "dentate gyrus excitatory": ["hippocampus"],
    "dopaminergic": ["substantia-nigra-pc", "vta", "parabrachial-pigmented"],
    "ependymal cells": ["lateral-ventricle"],
    "fibroblasts": ["*"],
    "forebrain excitatory": ["cortex"],
    "forebrain projection neurons": ["cortex", "amygdala"],
    "hypothalamic vglut2+ neurons": ["hypothalamus", "mammillary-nucleus"],
    "lamp5+ glycinergic inhibitory": ["brainstem"],
    "lower rhombic lip-derived neurons": ["brainstem"],
    "lymphocytes": ["*"],
    "macrophages & monocytes": ["*"],
    "medium spiny neurons (msn)": ["caudate", "putamen", "accumbens"],
    "mge derived interneuron": ["cortex", "caudate", "putamen"],
    "microglia": ["*"],
    "midbrain derived inhibitory neurons": ["brainstem", "substantia-nigra-pr"],
    "midbrain–hindbrain inhibitory neurons": ["brainstem"],
    "monoaminergic": ["brainstem"],
    "msn-like neurons": ["amygdala", "pallidum"],
    "neurosecretory": ["hypothalamus"],
    "noradrenergic": ["brainstem"],
    "oligodendrocyte progenitor cells": ["*"],
    "oligodendrocytes": ["white-matter"],
    "orexinergic": ["hypothalamus"],
    "other excitatory neurons": ["*"],
    "other inhibitory": ["*"],
    "other neuron": ["*"],
    "pericytes": ["*"],
    "pvalb+ excitatory neurons": ["brainstem"],
    "schwann cells": ["brainstem"],
    "serotonergic": ["brainstem"],
    "spinal peptidergic excitatory neurons": ["brainstem"],
    "subcortical vglut2+ excitatory": ["thalamus", "brainstem"],
    "tfap2b+ inhibitory": ["brainstem"],
    "thalamic projection neurons": ["thalamus"],
    "upper rhombic lip-derived neurons": ["cerebellum", "brainstem"],
    "vascular endothelial cells": ["*"],
    "vascular smooth muscle cells": ["*"],
    "vglut3 neuron": ["brainstem"],
}
# Structures the atlas cannot resolve (e.g. locus coeruleus, raphe nuclei) fall back to their parent ("brainstem");
# the UI says so for these types.
CELLTYPE_APPROX = {"noradrenergic", "serotonergic", "monoaminergic", "cholinergic"}
