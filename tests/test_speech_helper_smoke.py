import os
import tempfile
import unittest
from pathlib import Path

from scripts.smoke_test_speech_helper import SmokeError, check

REPLY = r"printf '\001\012\000\000\000not_loaded'"


class SpeechHelperSmokeTests(unittest.TestCase):
    def run_helper(self, body: str, timeout: float = 10.0) -> None:
        with tempfile.TemporaryDirectory() as directory:
            helper = Path(directory) / "helper"
            helper.write_text(f"#!/bin/sh\nPATH=/bin:/usr/bin\n{body}\n")
            helper.chmod(0o755)
            check(helper, timeout)

    def test_accepts_the_fixed_reply(self) -> None:
        self.run_helper(f"cat >/dev/null; {REPLY}")

    def test_accepts_the_relative_path_the_release_build_passes(self) -> None:
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as directory:
            helper = Path(os.path.relpath(directory)) / "helper"
            helper.write_text(
                f"#!/bin/sh\nPATH=/bin:/usr/bin\ncat >/dev/null; {REPLY}\n"
            )
            helper.chmod(0o755)
            self.assertFalse(helper.is_absolute())
            check(helper)

    def test_rejects_every_other_outcome(self) -> None:
        for body, message, timeout in (
            ("cat >/dev/null; printf hello", "unexpected reply", 10.0),
            (f"cat >/dev/null; {REPLY}; exit 3", "exited with 3", 10.0),
            ("exec sleep 30", "did not exit", 0.3),
        ):
            with self.subTest(body=body), self.assertRaisesRegex(SmokeError, message):
                self.run_helper(body, timeout)


if __name__ == "__main__":
    unittest.main()
