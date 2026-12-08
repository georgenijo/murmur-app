import os
from pathlib import Path
import tempfile
import unittest

from scripts.prune_release_build_cache import main, prune


def write(path: Path, size: int = 10) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x" * size)


def make_fluidaudio(target: Path, *, archive: bool = True) -> Path:
    run = target / "release" / "build" / "fluidaudio-rs-aaaa"
    sb = run / "out" / "swift-build"
    write(sb / "checkouts" / "pkg" / "src.swift", 5000)
    write(sb / "repositories" / "pkg" / "objects", 5000)
    write(sb / "manifest.pif", 5000)
    write(sb / "out" / "Intermediates.noindex" / "a.o", 5000)
    write(sb / "out" / "ModuleCache.noindex" / "m.pcm", 5000)
    write(sb / "out" / "Products" / "Release" / "FluidAudio.o", 5000)
    if archive:
        write(sb / "out" / "Products" / "Release" / "libFluidAudioBridge.a", 100)
    (sb / "release").symlink_to("out/Products/Release")
    (run / "output").parent.mkdir(parents=True, exist_ok=True)
    (run / "output").write_text(
        f"cargo:rustc-link-search=native={sb / 'release'}\ncargo:rustc-link-lib=static=FluidAudioBridge\n"
    )
    return run


def make_webrtc(target: Path, *, archive: bool = True, bindings: bool = True) -> Path:
    run = target / "release" / "build" / "webrtc-audio-processing-sys-bbbb"
    out = run / "out"
    if bindings:
        write(out / "bindings.rs", 100)
    if archive:
        write(out / "lib" / "libwebrtc-audio-processing-2.a", 100)
    else:
        write(out / "lib" / "pkgconfig" / "x.pc", 10)
    write(out / "include" / "h.h", 10)
    write(out / "libwebrtc_audio_processing_wrapper.a", 10)
    write(out / "wrapper.o", 10)
    write(out / "webrtc-audio-processing" / "src.cc", 5000)
    write(out / "webrtc-audio-processing-build" / "build.ninja", 5000)
    write(out / "webrtc-audio-processing-build" / "webrtc" / "x.o", 5000)
    sub = out / "webrtc-audio-processing-build" / "subprojects" / "abseil-cpp-1"
    write(sub / "libabsl_strings.a", 100)
    write(sub / "libabsl_strings.a.p" / "s.o", 5000)
    (run / "output").write_text(
        f"cargo:rustc-link-search=native={out / 'lib'}\n"
        f"cargo:rustc-link-search=native={sub}\n"
        f"cargo:rustc-link-search=native={out}\n"
        "cargo:rustc-link-lib=absl_strings\n"
    )
    return run


class PruneReleaseBuildCacheTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.target = Path(self._tmp.name)

    def test_fluidaudio_keeps_linked_archive_and_removes_intermediates(self) -> None:
        run = make_fluidaudio(self.target)
        sb = run / "out" / "swift-build"
        results = prune(self.target, "release", dry_run=False)
        self.assertTrue((sb / "release" / "libFluidAudioBridge.a").is_file())
        self.assertTrue((sb / "release").is_symlink())
        self.assertTrue((run / "output").is_file())
        for gone in ("checkouts", "repositories", "manifest.pif", "out/Intermediates.noindex", "out/ModuleCache.noindex"):
            self.assertFalse((sb / gone).exists(), gone)
        self.assertGreater(sum(r[1] for r in results), 0)

    def test_fluidaudio_without_archive_is_untouched(self) -> None:
        run = make_fluidaudio(self.target, archive=False)
        results = prune(self.target, "release", dry_run=False)
        self.assertTrue((run / "out" / "swift-build" / "checkouts" / "pkg" / "src.swift").exists())
        self.assertIn("skipped", results[0][2])
        self.assertEqual(results[0][1], 0)

    def test_webrtc_keeps_linked_files_and_removes_build_trees(self) -> None:
        run = make_webrtc(self.target)
        out = run / "out"
        prune(self.target, "release", dry_run=False)
        for kept in (
            "bindings.rs",
            "lib/libwebrtc-audio-processing-2.a",
            "include/h.h",
            "libwebrtc_audio_processing_wrapper.a",
            "webrtc-audio-processing-build/subprojects/abseil-cpp-1/libabsl_strings.a",
        ):
            self.assertTrue((out / kept).is_file(), kept)
        for gone in (
            "webrtc-audio-processing",
            "webrtc-audio-processing-build/build.ninja",
            "webrtc-audio-processing-build/webrtc",
            "webrtc-audio-processing-build/subprojects/abseil-cpp-1/libabsl_strings.a.p",
            "wrapper.o",
        ):
            self.assertFalse((out / gone).exists(), gone)

    def test_relative_target_dir_preserves_linked_archives(self) -> None:
        run = make_webrtc(self.target)
        sub = run / "out" / "webrtc-audio-processing-build" / "subprojects" / "abseil-cpp-1"
        relative = Path(os.path.relpath(self.target, Path.cwd()))
        self.assertFalse(relative.is_absolute())
        self.assertEqual(main(["--target-dir", str(relative)]), 0)
        self.assertTrue((sub / "libabsl_strings.a").is_file())
        self.assertFalse((sub / "libabsl_strings.a.p").exists())

    def test_unresolvable_link_search_inside_out_fails_closed(self) -> None:
        run = make_webrtc(self.target)
        out = run / "out"
        with (run / "output").open("a") as fh:
            fh.write(f"cargo:rustc-link-search=native={out / 'missing-subproject'}\n")
        results = prune(self.target, "release", dry_run=False)
        self.assertIn("skipped", results[0][2])
        self.assertTrue((out / "webrtc-audio-processing" / "src.cc").exists())

    def test_webrtc_fails_closed_without_archive_or_bindings(self) -> None:
        for kwargs in ({"archive": False}, {"bindings": False}):
            with self.subTest(**kwargs), tempfile.TemporaryDirectory() as tmp:
                target = Path(tmp)
                run = make_webrtc(target, **kwargs)
                results = prune(target, "release", dry_run=False)
                self.assertIn("skipped", results[0][2])
                self.assertTrue((run / "out" / "webrtc-audio-processing" / "src.cc").exists())

    def test_dry_run_removes_nothing_and_reports_the_same_bytes(self) -> None:
        make_fluidaudio(self.target)
        make_webrtc(self.target)
        dry = prune(self.target, "release", dry_run=True)
        self.assertTrue(all(r[2] == "would remove" for r in dry))
        self.assertGreater(sum(r[1] for r in dry), 0)
        real = prune(self.target, "release", dry_run=False)
        self.assertEqual(sum(r[1] for r in dry), sum(r[1] for r in real))

    def test_second_run_is_a_no_op(self) -> None:
        make_fluidaudio(self.target)
        make_webrtc(self.target)
        prune(self.target, "release", dry_run=False)
        again = prune(self.target, "release", dry_run=False)
        self.assertEqual(sum(r[1] for r in again), 0)

    def test_missing_target_dir_fails(self) -> None:
        self.assertEqual(main(["--target-dir", str(self.target / "nope")]), 1)

    def test_target_without_build_dir_is_clean(self) -> None:
        self.assertEqual(main(["--target-dir", str(self.target)]), 0)


if __name__ == "__main__":
    unittest.main()
