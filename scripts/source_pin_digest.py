#!/usr/bin/env python3
"""Normalised-token digests of Rust source texts, for source pins.

`recording_ready_handoff_tests.rs` pins the ticker and VAD starting code by these digests:
comments, whitespace and a trailing comma do not move a digest, any other token change does.

Reads a JSON list of texts on stdin and writes the JSON list of their digests to stdout.
"""

from __future__ import annotations

import hashlib
import json
import re
import sys

_TOKEN = re.compile(
    r"""
    (?P<comment>//[^\n]*|/\*.*?\*/)
  | (?P<raw>b?r(?P<hashes>\#*)"(?:.|\n)*?"(?P=hashes))
  | (?P<string>b?"(?:\\.|[^"\\])*")
  | (?P<char>b?'(?:\\.|[^\\'])')
  | (?P<lifetime>'[A-Za-z_]\w*)
  | (?P<ident>[A-Za-z_]\w*)
  | (?P<number>\d[\w.]*)
  | (?P<punct>::|->|=>|==|!=|<=|>=|&&|\|\||\.\.=?|<<=?|>>=?|[-+*/%&|^]=|\S)
    """,
    re.X | re.S,
)

_CLOSE = ")]}"


def tokenize(text: str) -> list[str]:
    """The tokens of the Rust text, comments and whitespace dropped. A string, a raw string
    (`r#"..."#`) and a character are one token each."""
    tokens: list[str] = []
    at = 0
    while at < len(text):
        match = _TOKEN.match(text, at)
        if match is None:
            at += 1
            continue
        if match.lastgroup != "comment":
            tokens.append(match.group())
        at = match.end()
    return tokens


def normalised(tokens: list[str]) -> list[str]:
    """The tokens without a trailing comma (`,` right before a closing bracket): rustfmt adds
    or removes it when it reflows a call, and it changes nothing."""
    return [
        token
        for k, token in enumerate(tokens)
        if not (token == "," and k + 1 < len(tokens) and tokens[k + 1] in _CLOSE)
    ]


def digest(text: str) -> str:
    """The 16-hex-digit digest of the text's normalised tokens."""
    body = "\x1f".join(normalised(tokenize(text))) + "\x1e"
    return hashlib.sha256(body.encode()).hexdigest()[:16]


def main() -> int:
    texts = json.load(sys.stdin)
    if not isinstance(texts, list) or not all(isinstance(text, str) for text in texts):
        print("expected a JSON list of strings on stdin", file=sys.stderr)
        return 2
    json.dump([digest(text) for text in texts], sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main())
