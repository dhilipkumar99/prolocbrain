import gzip

import numpy as np
import pytest

from prolocbrain_pipeline.binio import decode_mesh, encode_mesh, write_gz


def test_round_trip_preserves_topology_and_labels():
    rng = np.random.default_rng(0)
    verts = rng.uniform(-90, 90, (101, 3))
    faces = rng.integers(0, 101, (77, 3))
    labels = rng.integers(0, 256, 101)
    v, f, lab = decode_mesh(encode_mesh(verts, faces, labels))
    assert np.array_equal(f, faces)
    assert np.array_equal(lab, labels)
    # 16-bit quantisation over a 180 mm box: < 0.003 mm error
    assert np.abs(v - verts).max() < 180 / 65535


@pytest.mark.parametrize("nv", [1, 2, 3, 4, 5])
def test_index_block_is_aligned(nv):
    buf = encode_mesh(np.zeros((nv, 3)) + np.arange(nv)[:, None], np.zeros((1, 3), int), np.zeros(nv))
    assert len(buf) % 4 == 0
    decode_mesh(buf)


def test_rejects_bad_input():
    with pytest.raises(ValueError):
        encode_mesh(np.zeros((3, 3)), np.array([[0, 1, 3]]), np.zeros(3))
    with pytest.raises(ValueError):
        encode_mesh(np.zeros((3, 3)), np.array([[0, 1, 2]]), np.zeros(2))
    with pytest.raises(ValueError):
        decode_mesh(b"nope" + bytes(40))


def test_write_gz_is_deterministic(tmp_path):
    a, b = tmp_path / "a.gz", tmp_path / "b.gz"
    write_gz(a, b"x" * 100)
    write_gz(b, b"x" * 100)
    assert a.read_bytes() == b.read_bytes()
    assert gzip.decompress(a.read_bytes()) == b"x" * 100
