import numpy as np
import pandas as pd
import pytest

from prolocbrain_pipeline import genes
from prolocbrain_pipeline.brain import LabelTable, _shade, _slug


def _sample(donor, well):
    return {"donor": {"name": donor}, "sample": {"well": well}, "structure": {"name": "s"}}


def _payload(samples, levels, pid=1):
    return {"samples": samples, "probes": [{"id": pid, "expression_level": [str(x) for x in levels]}]}


def test_normalise_z_scores_within_each_donor():
    samples = [_sample("A", 1), _sample("A", 2), _sample("B", 3), _sample("B", 4)]
    # donor B is uniformly 10 log2 units higher: a batch effect that must vanish
    df = genes.normalise(_payload(samples, [1.0, 3.0, 11.0, 13.0]))
    assert np.allclose(df.value, [-1, 1, -1, 1])
    assert np.allclose(df.log2, [1, 3, 11, 13])


def test_constant_probe_does_not_divide_by_zero():
    samples = [_sample("A", 1), _sample("A", 2)]
    assert np.allclose(genes.normalise(_payload(samples, [5.0, 5.0])).value, 0)


def test_merge_aligns_probe_responses_by_sample():
    s = [_sample("A", 1), _sample("A", 2), _sample("B", 3)]
    p1 = _payload(s, [1, 2, 3], pid=1)
    p2 = _payload([s[2], s[0], s[1]], [30, 10, 20], pid=2)  # same samples, shuffled
    merged = genes._merge_probe_payloads([p1, p2])
    assert merged["probes"][1]["expression_level"] == ["10", "20", "30"]


def test_merge_rejects_mismatched_samples():
    s = [_sample("A", 1), _sample("A", 2)]
    with pytest.raises(RuntimeError):
        genes._merge_probe_payloads([_payload(s, [1, 2]), _payload([s[0], _sample("A", 9)], [1, 2])])


def test_region_stats_pools_hemispheres(monkeypatch):
    labels = [{"id": 0, "key": "background"}, {"id": 1, "key": "putamen"}, {"id": 2, "key": "putamen"}]
    monkeypatch.setattr(genes, "atlas", lambda: (None, None, labels, None, None))
    df = pd.DataFrame({"label": [1, 1, 2, 0], "value": [1.0, 3.0, 5.0, 100.0], "donor": ["A", "B", "A", "A"]})
    per_label, pooled = genes.region_stats(df)
    assert per_label == {1: [2.0, 2, 2], 2: [5.0, 1, 1]}
    assert pooled == {"putamen": [3.0, 3, 2]}  # unassigned samples (label 0) are ignored


def test_label_table_ids_and_lookup():
    t = LabelTable()
    a = t.add("thalamus", "Thalamus", "L", "diencephalon", "#fff", "")
    b = t.add("thalamus", "Thalamus", "R", "diencephalon", "#fff", "")
    assert (a, b) == (1, 2) and t.id("thalamus", "R") == 2
    assert t[2].full_name == "Thalamus (right)"


def test_helpers():
    assert _slug("Heschl's Gyrus (includes H1 and H2)") == "heschl-s-gyrus"
    assert _shade("#808080", 0.5) == "#c0c0c0"
    assert _shade("#808080", -0.5) == "#404040"
