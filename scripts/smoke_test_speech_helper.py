#!/usr/bin/env python3
"""Prove the signed speech helper starts, answers and exits, without a model."""

from __future__ import annotations

import argparse
from pathlib import Path
import struct
import subprocess

TRANSCRIBE = 2
FAILED = 1
EXPECTED = b"not_loaded"


class SmokeError(RuntimeError):
    pass


def request() -> bytes:
    """One transcription of 100 silent samples in "en"."""
    language = b"en"
    return (
        struct.pack("<BI", TRANSCRIBE, len(language))
        + language
        + struct.pack("<I", 100)
        + bytes(400)
    )


def check(helper: Path, timeout: float = 30.0) -> None:
    try:
        # Started as Murmur starts it: no environment, closed stderr. The
        # working directory changes, so the path must be absolute. Closing
        # stdin after the request must end the process.
        result = subprocess.run(
            [str(helper.resolve())],
            input=request(),
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env={},
            cwd="/",
            timeout=timeout,
        )
    except subprocess.TimeoutExpired as exc:
        raise SmokeError("speech helper did not exit") from exc
    if result.returncode != 0:
        raise SmokeError(f"speech helper exited with {result.returncode}")
    if result.stdout != struct.pack("<BI", FAILED, len(EXPECTED)) + EXPECTED:
        raise SmokeError("speech helper sent an unexpected reply")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--helper", type=Path, required=True)
    args = parser.parse_args()
    try:
        check(args.helper)
    except SmokeError as exc:
        raise SystemExit(f"ERROR: {exc}") from exc
    print("speech helper answered and exited")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
