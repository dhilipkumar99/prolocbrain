"""CLI: python -m prolocbrain_pipeline {brain,genes,all} [SYMBOL ...]"""
from __future__ import annotations

import argparse
import logging
import sys
import warnings

from . import config


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="prolocbrain_pipeline", description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("brain", help="build atlas volume + high-resolution meshes")
    g = sub.add_parser("genes", help="build gene layers (default: curated list)")
    g.add_argument("symbols", nargs="*", help="HGNC symbols, e.g. SNCA MAPT")
    sub.add_parser("all", help="brain, then the curated gene list")
    ap.add_argument("-v", "--verbose", action="store_true")
    args = ap.parse_args(argv)

    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO, format="%(levelname)s %(message)s")
    warnings.filterwarnings("ignore")
    logging.getLogger("nibabel").setLevel(logging.ERROR)

    from . import brain, genes  # heavy imports after logging is configured

    if args.cmd in ("brain", "all"):
        brain.run()
    if args.cmd in ("genes", "all"):
        symbols = getattr(args, "symbols", None) or config.DEFAULT_GENES
        failed = genes.run(symbols)
        if failed:
            logging.error("failed: %s", " ".join(failed))
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
