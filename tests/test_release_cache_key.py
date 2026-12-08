import os
from pathlib import Path
import tempfile
import unittest

from scripts.release_cache_key import compute_release_cache_inputs


CARGO_TOML_TEMPLATE = """[workspace]
members = ["crates/proto"]

[package]
name = "ui"
version = "{version}"

[dependencies]
proto = {{ path = "crates/proto", version = "{proto_version}" }}
serde = "1.0"

[profile.release]
lto = {lto}
"""

PROTO_CARGO_TOML_TEMPLATE = """[package]
name = "proto"
version = "{proto_version}"
"""

CARGO_LOCK_TEMPLATE = """version = 4

[[package]]
name = "ui"
version = "{version}"
dependencies = ["proto", "serde", "sherpa-onnx-sys"]

[[package]]
name = "proto"
version = "{proto_version}"

[[package]]
name = "serde"
version = "{serde_version}"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "aaaa"

[[package]]
name = "sherpa-onnx-sys"
version = "{sherpa_version}"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "bbbb"
"""


def write_workspace(
    root: Path,
    *,
    version: str = "0.73.0",
    proto_version: str = "0.1.0",
    serde_version: str = "1.0.200",
    sherpa_version: str = "1.13.3",
    lto: str = "false",
) -> None:
    (root / "crates" / "proto").mkdir(parents=True, exist_ok=True)
    (root / ".cargo").mkdir(parents=True, exist_ok=True)
    (root / "Cargo.toml").write_text(
        CARGO_TOML_TEMPLATE.format(version=version, proto_version=proto_version, lto=lto),
        encoding="utf-8",
    )
    (root / "crates" / "proto" / "Cargo.toml").write_text(
        PROTO_CARGO_TOML_TEMPLATE.format(proto_version=proto_version),
        encoding="utf-8",
    )
    (root / "Cargo.lock").write_text(
        CARGO_LOCK_TEMPLATE.format(
            version=version,
            proto_version=proto_version,
            serde_version=serde_version,
            sherpa_version=sherpa_version,
        ),
        encoding="utf-8",
    )
    (root / ".cargo" / "config.toml").write_text("[build]\n", encoding="utf-8")


class ReleaseCacheKeyTests(unittest.TestCase):
    def test_workspace_version_bump_keeps_cache_key_stable(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_workspace(root, version="0.73.0", proto_version="0.1.0")
            first = compute_release_cache_inputs(
                root, rust_version="1.96.0", xcode_version="Xcode 16.4\nBuild 16F6"
            )
            write_workspace(root, version="0.73.1", proto_version="0.1.1")
            second = compute_release_cache_inputs(
                root, rust_version="1.96.0", xcode_version="Xcode 16.4\nBuild 16F6"
            )
            self.assertEqual(first, second)
            self.assertEqual(first["rust"], "1.96.0")
            self.assertEqual(first["sherpa"], "1.13.3")
            self.assertEqual(len(first["cache"]), 16)
            self.assertEqual(first["target_dir"], str(Path(os.path.abspath(root)) / "target"))

    def test_cargo_home_override_and_resolved_paths_match_rust_cache_layout(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_workspace(root)
            custom_cargo = Path("/Users/runner/.cargo")
            inputs = compute_release_cache_inputs(
                root,
                rust_version="1.96.0",
                xcode_version="Xcode 16.4",
                cargo_home=custom_cargo,
            )
            self.assertEqual(inputs["cargo_home"], "/Users/runner/.cargo")
            self.assertEqual(inputs["target_dir"], str(Path(os.path.abspath(root)) / "target"))

    def test_external_dependency_profile_xcode_or_rust_change_updates_key(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_workspace(root)
            base = compute_release_cache_inputs(
                root, rust_version="1.96.0", xcode_version="Xcode 16.4"
            )

            write_workspace(root, serde_version="1.0.201")
            dep_bump = compute_release_cache_inputs(
                root, rust_version="1.96.0", xcode_version="Xcode 16.4"
            )
            self.assertNotEqual(base["cache"], dep_bump["cache"])

            write_workspace(root, lto="true")
            profile_bump = compute_release_cache_inputs(
                root, rust_version="1.96.0", xcode_version="Xcode 16.4"
            )
            self.assertNotEqual(base["cache"], profile_bump["cache"])

            write_workspace(root)
            xcode_bump = compute_release_cache_inputs(
                root, rust_version="1.96.0", xcode_version="Xcode 16.5"
            )
            self.assertNotEqual(base["cache"], xcode_bump["cache"])

            rust_bump = compute_release_cache_inputs(
                root, rust_version="1.97.0", xcode_version="Xcode 16.4"
            )
            self.assertNotEqual(base["cache"], rust_bump["cache"])
            self.assertEqual(rust_bump["rust"], "1.97.0")

    def test_missing_sherpa_entry_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_workspace(root)
            (root / "Cargo.lock").write_text('version = 4\n', encoding="utf-8")
            with self.assertRaises(ValueError):
                compute_release_cache_inputs(
                    root, rust_version="1.96.0", xcode_version="Xcode 16.4"
                )


if __name__ == "__main__":
    unittest.main()
