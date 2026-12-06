from pathlib import Path
import os
import tempfile
import unittest

from scripts.check_agent_text import (
    ROOT,
    ROOT_INSTRUCTIONS_BUDGET,
    dictation_core_problems,
    missing_paths,
    rdev_listener_problems,
    root_instruction_problems,
)


def write(root: Path, name: str, text: str) -> Path:
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


class RepositoryTests(unittest.TestCase):
    def test_root_instructions_are_short_linked_and_name_real_paths(self):
        self.assertEqual(root_instruction_problems(ROOT), [])

    def test_the_rdev_listener_is_guarded(self):
        self.assertEqual(rdev_listener_problems(ROOT), [])

    def test_dictation_core_stays_pure(self):
        self.assertEqual(dictation_core_problems(ROOT), [])


class RootInstructionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        write(self.root, "CLAUDE.md", "# Guide\n")
        os.symlink("CLAUDE.md", self.root / "AGENTS.md")

    def tearDown(self):
        self.tmp.cleanup()

    def test_a_clean_root_passes(self):
        self.assertEqual(root_instruction_problems(self.root), [])

    def test_agents_md_must_link_to_claude_md(self):
        (self.root / "AGENTS.md").unlink()
        write(self.root, "AGENTS.md", "# A copy that will drift\n")
        self.assertIn("symlink", root_instruction_problems(self.root)[0])

    def test_the_budget_stops_prose_regrowth(self):
        write(self.root, "CLAUDE.md", "x" * (ROOT_INSTRUCTIONS_BUDGET + 1))
        self.assertIn("budget", root_instruction_problems(self.root)[0])

    def test_a_skill_or_prompt_naming_a_missing_file_fails(self):
        write(self.root, "prompts/existing.md", "x")
        write(self.root, ".claude/skills/work/SKILL.md",
              "Load `prompts/PROMPT.md` and `prompts/existing.md`.\n")
        write(self.root, "prompts/PROMPT_CHAT.md", "Read [the tickets](../docs/archive/T.md).\n")
        problems = root_instruction_problems(self.root)
        self.assertEqual(len(problems), 2, problems)
        self.assertTrue(any("prompts/PROMPT.md" in p for p in problems))
        self.assertTrue(any("docs/archive/T.md" in p for p in problems))

    def test_code_blocks_urls_and_non_paths_are_ignored(self):
        claude = write(self.root, "CLAUDE.md",
                       "```bash\n(cd app/missing && npm test)\n```\n"
                       "See [docs](https://example.com/x.md) and `hunt!(issue = 1, \"x\")`.\n"
                       "Use `MURMUR_LOG=debug` and `cargo test -p murmur-dictation-core`.\n")
        self.assertEqual(missing_paths(self.root, claude), [])


class RdevListenerTests(unittest.TestCase):
    def check(self, body: str) -> list[str]:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            write(root, "app/src-tauri/src/keyboard.rs", body)
            return rdev_listener_problems(root)

    def test_a_guarded_listener_passes(self):
        self.assertEqual(self.check(
            "use rdev::set_is_main_thread;\nuse rdev::{listen, Event};\n"
            "fn spawn() {\n    std::thread::spawn(|| {\n        set_is_main_thread(false);\n"
            "        let _ = listen(callback);\n    });\n}\n"), [])

    def test_an_unguarded_listener_fails(self):
        problems = self.check(
            "use rdev::{listen, Event};\nfn spawn() {\n    std::thread::spawn(|| {\n"
            "        let _ = listen(callback);\n    });\n}\n")
        self.assertEqual(len(problems), 1)
        self.assertIn("keyboard.rs:4", problems[0])

    def test_a_guard_in_another_function_does_not_count(self):
        problems = self.check(
            "use rdev::{grab, set_is_main_thread};\nfn prepare() {\n    set_is_main_thread(false);\n}\n"
            "fn spawn() {\n    let _ = grab(callback);\n}\n")
        self.assertEqual(len(problems), 1)

    def test_qualified_calls_and_commented_guards(self):
        problems = self.check(
            "fn spawn() {\n    // set_is_main_thread(false);\n    let _ = rdev::listen(cb);\n}\n")
        self.assertEqual(len(problems), 1)

    def test_other_listen_functions_are_not_rdev(self):
        self.assertEqual(self.check(
            "use tauri::Listener;\nfn wire(app: &App) {\n    app.listen(\"x\", |_| {});\n}\n"), [])


class DictationCoreTests(unittest.TestCase):
    def check(self, manifest: str, lib: str) -> list[str]:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            write(root, "app/src-tauri/crates/dictation-core/Cargo.toml", manifest)
            write(root, "app/src-tauri/crates/dictation-core/src/lib.rs", lib)
            return dictation_core_problems(root)

    def test_pure_crate_passes(self):
        self.assertEqual(self.check("[package]\nname = \"c\"\n\n[dependencies]\n\n[dev-dependencies]\n",
                                    "#![forbid(unsafe_code)]\n"), [])

    def test_a_dependency_or_unsafe_fails(self):
        self.assertEqual(len(self.check("[dependencies]\nserde = \"1\"\n", "fn f() {}\n")), 2)


if __name__ == "__main__":
    unittest.main()
# train demo 4
