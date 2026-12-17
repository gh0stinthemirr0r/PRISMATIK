"""Offline tests for the local export. Run python -I -B scripts/test_export_source.py."""

import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("export_source", Path(__file__).with_name("export_source.py"))
export = importlib.util.module_from_spec(spec)
spec.loader.exec_module(export)


class ExportTests(unittest.TestCase):
    def test_allowlist_is_literal_portable_and_unique(self):
        for name in ("../secret.txt", "apps/../../other.py", "/etc/hosts", "C:/local.py", r"apps\a.py",
                     "con.txt", "scripts/NUL.txt", "apps/.env.local", ".git/config", "references/tool.py",
                     "DOCS/private.md", ".zcode/notes.md", "apps/node_modules/tool/index.js", "apps/*",
                     "apps/keys.pem", "apps/credentials.json", "apps/name.json:stream", "a.py\nA.py"):
            with self.subTest(name=name), self.assertRaises(export.ReleaseError):
                list(export.inventory(name.encode()))

    def test_rejects_unpinned_non_source_inputs(self):
        for name in ("apps/icon.png", "crates/a/fixtures/value.json", "crates/a/cassettes/demo.json"):
            with self.assertRaises(export.ReleaseError):
                list(export.inventory(name.encode()))

    def test_private_material_never_appears_in_error(self):
        values = ("sk-" + "x" * 32, "-----BEGIN " + "PRIVATE KEY-----",
                  'password="' + "x" * 24 + '"', "user" + "@" + "private.internal",
                  "C:" + "\\Users\\" + "local", "bad\x00utf")
        for value in values:
            with self.assertRaises(export.ReleaseError) as result:
                export.public_bytes("apps/code.ts", value.encode())
            self.assertNotIn(value, str(result.exception))

    def test_no_links(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = root / "input"
            source.mkdir()
            (root / "outside.py").write_bytes(b"outside")
            try:
                (source / "linked.py").symlink_to(root / "outside.py")
            except OSError:
                self.skipTest("Creating symlinks requires privileges on this platform")
            with self.assertRaises(export.ReleaseError):
                export.read_file(source, "linked.py")

    def test_requires_new_destination_outside_checkout(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = root / "input"
            source.mkdir()
            for output in (root, source, source / "release", source / ".."):
                with self.assertRaises(export.ReleaseError):
                    export.write_snapshot(source, output, {"sample.py": b""})

    def test_offline_round_trip_and_fail_closed_preflight(self):
        # Use the actual source inventory. No network, dependency installation or Git operation.
        files = export.prepare(export.ROOT)
        for name in ("DOCS/INTELLIGENCE.md", "DOCS/OPENAI.md", "apps/desktop/openai-bridge.ts",
                     "apps/desktop/src/components/Assistant.svelte", "apps/desktop/src/routes/workspace/+page.svelte",
                     "legacy-v0.1/SERVER/src/main.rs", "legacy-v0.1/UI/src/routes/+page.svelte"):
            self.assertIn(name, files)
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder) / "candidate"
            export.write_snapshot(export.ROOT, output, files)
            self.assertEqual((output / "SHA256SUMS").read_bytes(), export.checksums(files))
            (output / "unreviewed.py").write_bytes(b"excluded")
            self.assertEqual(export.prepare(output), files)
            with self.assertRaises(export.ReleaseError):
                export.write_snapshot(export.ROOT, output, files)
            for name in ("LICENSE", "apps/desktop/src-tauri/icons/icon.ico", "NOTICE"):
                path = output / name
                path.write_bytes(b"changed")
                with self.assertRaises(export.ReleaseError):
                    export.prepare(output)
                path.write_bytes(files[name])


if __name__ == "__main__":
    unittest.main()
