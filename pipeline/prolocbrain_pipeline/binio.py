"""Compact binary formats shared with the web client (see web/src/core/binio.ts).

Mesh (`*.mesh.gz`), little-endian, gzip-compressed:

    char[4]   magic "PLM1"
    uint32    n_vertices
    uint32    n_triangles
    float32   bbox_min[3]  (MNI mm)
    float32   bbox_max[3]
    uint16    positions[n_vertices * 3]   quantised to bbox
    uint8     labels[n_vertices]          atlas label id per vertex
    (zero padding to a multiple of 4 bytes)
    uint32    indices[n_triangles * 3]

Volume (`*.vol.gz`): raw uint8 voxels in Fortran order (i fastest), described by a JSON sidecar.
"""
from __future__ import annotations

import gzip
import struct
from pathlib import Path

import numpy as np

MAGIC = b"PLM1"
QMAX = 65535


def quantise(positions: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    lo = positions.min(axis=0).astype(np.float32)
    hi = positions.max(axis=0).astype(np.float32)
    span = np.maximum(hi - lo, 1e-6)
    q = np.rint((positions - lo) / span * QMAX).astype(np.uint16)
    return q, lo, hi


def dequantise(q: np.ndarray, lo: np.ndarray, hi: np.ndarray) -> np.ndarray:
    return lo + q.astype(np.float32) / QMAX * (hi - lo)


def encode_mesh(vertices: np.ndarray, faces: np.ndarray, labels: np.ndarray) -> bytes:
    vertices = np.asarray(vertices, dtype=np.float64)
    faces = np.asarray(faces, dtype=np.uint32)
    labels = np.asarray(labels, dtype=np.uint8)
    if vertices.ndim != 2 or vertices.shape[1] != 3:
        raise ValueError("vertices must be (n, 3)")
    if faces.ndim != 2 or faces.shape[1] != 3:
        raise ValueError("faces must be (m, 3)")
    if labels.shape != (len(vertices),):
        raise ValueError("one label per vertex required")
    if len(faces) and faces.max() >= len(vertices):
        raise ValueError("face index out of range")
    q, lo, hi = quantise(vertices)
    head = MAGIC + struct.pack("<II", len(vertices), len(faces)) + lo.tobytes() + hi.tobytes()
    body = q.astype("<u2").tobytes() + labels.tobytes()
    body += b"\0" * ((-(len(head) + len(body))) % 4)
    return head + body + faces.astype("<u4").tobytes()


def decode_mesh(buf: bytes) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    if buf[:4] != MAGIC:
        raise ValueError("not a PLM1 mesh")
    nv, nt = struct.unpack_from("<II", buf, 4)
    lo = np.frombuffer(buf, "<f4", 3, 12)
    hi = np.frombuffer(buf, "<f4", 3, 24)
    off = 36
    q = np.frombuffer(buf, "<u2", nv * 3, off).reshape(nv, 3)
    off += nv * 6
    labels = np.frombuffer(buf, np.uint8, nv, off)
    off += nv
    off += (-off) % 4
    faces = np.frombuffer(buf, "<u4", nt * 3, off).reshape(nt, 3)
    return dequantise(q, lo, hi), faces, labels


def write_gz(path: Path, data: bytes) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    blob = gzip.compress(data, compresslevel=9, mtime=0)
    path.write_bytes(blob)
    return len(blob)
