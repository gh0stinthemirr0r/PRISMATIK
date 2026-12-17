"""Build a local, allowlisted PRISMATIK source snapshot without Git or network access."""

import argparse
from hashlib import sha256
from pathlib import Path
import re
import stat
import sys

ROOT = Path(__file__).resolve().parents[1]
LIST = "scripts/source-files.txt"
LICENSE_SHA256 = "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"
REQUIRED = frozenset({
    "LICENSE", "NOTICE", "README.md", "RELEASE.md", "Cargo.toml", "Cargo.lock",
    "apps/desktop/package.json", "apps/desktop/src-tauri/Cargo.toml",
    "legacy-v0.1/SERVER/Cargo.toml", "legacy-v0.1/UI/package.json",
    "scripts/export_source.py", "scripts/test_export_source.py", LIST,
})
ROOTS = {"apps", "crates", "deploy", "legacy-v0.1", "packages", "providers", "scripts",
         "services", "supply-chain"}
METADATA = {".editorconfig", ".gitattributes", ".gitignore", ".github/workflows/ci.yml",
            "DOCS/INTELLIGENCE.md", "DOCS/OPENAI.md", "DOCS/TERMINAL_REVIEW.md", "DOCS/TERMINAL_UI.md",
            "DOCS/prismatik.svg",
            "DOCS/TRADE_ASSISTANCE.md", "packages/api-client/src/generated/.gitkeep"}
BLOCKED = {"target", "node_modules", "dist", "build", "vendor", "references", "third_party",
           "secrets", "credentials", "logs", "cache", "gen", "recordings", "observations"}
EXTENSIONS = {".toml", ".lock", ".yaml", ".json", ".md", ".rs", ".py", ".mjs", ".js",
              ".svelte", ".ts", ".html", ".css", ".sh", ".ps1", ".tf", ".sql", ".txt",
              ".svg", ".xml", ".png", ".ico"}
BINARY = {".png", ".ico"}
MAX_SIZE = 4 * 1024 * 1024
EMAIL = re.compile(r"[\w.%+-]+@[\w.-]+\.[A-Za-z]{2,}")
DEVICE = re.compile(r"(?i)(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)")
# The offline SEC test User-Agent and one npm deprecation message contain contacts.
# Only these non-executable contact fields get neutral placeholders.
REDACT = {"crates/prismatik-market-data/tests/adapter_conformance.rs", "legacy-v0.1/UI/package-lock.json"}
SENSITIVE = re.compile(
    r"-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----"
    r"|\b(?:sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{16,}|AKIA[A-Z0-9]{16}|"
    r"gh[oprsu]_[a-zA-Z0-9]{24,}|github_pat_[a-zA-Z0-9_]{40,}|[AP]K[A-Z0-9]{18,25})\b"
    r"|(?i:bearer\s+[\w.=-]{20,}|(?:https?|postgres|mysql|mongodb)://[^:/\s]*:[^/@\s]+@)"
    r"|(?i:\b(?:api[_-]?(?:key|secret)|(?:access[_-]?|refresh[_-]?)?token|password|secret)"
    r"""["']?\s*[:=]\s*["'](?!__[A-Z_]+__["'])[\w./+=-]{20,}["'])"""
    r"|(?i:\b[A-Z]:[\\/]+(?:users|devops|repos|workspaces)[\\/]+|/(?:home|users)/[\w.-]+/)"
)


class ReleaseError(Exception):
    """Safe diagnostic without file contents, credentials, or absolute paths."""


def read_file(root, name):
    path = root
    for component in name.split("/"):
        path /= component
        info = path.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ReleaseError(f"Linked source path: {name}")
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > MAX_SIZE:
        raise ReleaseError(f"Unsafe source file: {name}")
    with path.open("rb") as handle:
        data = handle.read(MAX_SIZE + 1)
    if len(data) != info.st_size:
        raise ReleaseError(f"Unexpected or changing file size: {name}")
    return data


def permitted(name):
    if name in METADATA or name in {"LICENSE", "NOTICE"}:
        return True
    parts = name.split("/")
    if len(parts) > 1 and parts[0] not in ROOTS:
        return False
    if not re.fullmatch(r"[A-Za-z0-9_./+\[\]-]+", name):
        return False
    if any(not part or part.startswith(".") or part.endswith(".") or
           part.casefold() in BLOCKED or DEVICE.match(part) for part in parts):
        return False
    if Path(name).suffix == ".md" and len(parts) > 1 and parts[-1] != "README.md":
        return False
    return Path(name).suffix in EXTENSIONS and parts[-1].casefold() not in {"credentials.json", "secrets.json"}


def inventory(raw):
    """Read only literal, portable relative paths. No wildcards or recursive discovery."""
    seen = set()
    for number, line in enumerate(raw.decode("utf-8").splitlines(), 1):
        if not line or line.startswith("#"):
            continue
        name, _, digest = line.partition(" ")
        if not permitted(name) or name.casefold() in seen:
            raise ReleaseError(f"Invalid or duplicate allowlist entry on line {number}")
        seen.add(name.casefold())
        if digest and not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ReleaseError(f"Invalid SHA-256 on line {number}")
        if not digest and (Path(name).suffix in BINARY or
                           set(name.split("/")) & {"artifacts", "fixtures", "cassettes", "golden"}):
            raise ReleaseError(f"Unpinned build input: {name}")
        yield name, digest


def public_bytes(name, data):
    if Path(name).suffix in BINARY:
        return data
    text = data.decode("utf-8")
    # Restrict redaction to the two known fields. Other unexpected addresses must block release.
    if name in REDACT:
        marker = '"deprecated":' if name.endswith(".json") else "Mythos-PRISMATIK/0.1 "
        text = "".join(EMAIL.sub("contact@example.invalid", line) if marker in line else line
                       for line in text.splitlines(keepends=True))
    if any(not re.search(r"@(?:example\.(?:org|com|net|test)|[\w.-]+\.invalid)$", match.group(), re.I)
           for match in EMAIL.finditer(text)):
        raise ReleaseError(f"Unexpected contact address in {name}")
    # npm integrity hashes are random base64 and may contain token-shaped substrings.
    scan = text
    if name == "legacy-v0.1/UI/package-lock.json":
        scan = re.sub(r'"integrity": "sha512-[A-Za-z0-9+/]{86}=="', "", scan)
    if "\x00" in text or SENSITIVE.search(scan):
        raise ReleaseError(f"Review possible private material in {name}")
    return text.encode("utf-8")


def prepare(root):
    """Validate the entire snapshot before creating any output path."""
    raw = read_file(root, LIST)
    files = {}
    for name, digest in inventory(raw):
        try:
            content = raw if name == LIST else read_file(root, name)
            if digest and sha256(content).hexdigest() != digest:
                raise ReleaseError(f"Unreviewed change to pinned input: {name}")
            files[name] = public_bytes(name, content)
        except (OSError, UnicodeError) as error:
            raise ReleaseError(f"Missing or unreadable source: {name}") from error
    if not REQUIRED.issubset(files):
        raise ReleaseError("Required release files are missing from the allowlist")
    if sha256(files["LICENSE"].replace(b"\r\n", b"\n")).hexdigest() != LICENSE_SHA256:
        raise ReleaseError("Expected the approved Apache License 2.0 text")
    for name in ("Cargo.toml", "apps/desktop/src-tauri/Cargo.toml", "legacy-v0.1/SERVER/Cargo.toml"):
        if not re.search(rb'(?m)^license\s*=\s*"Apache-2\.0"\s*$', files[name]):
            raise ReleaseError(f"Expected Apache-2.0 in {name}")
    if b"Apache" not in files["NOTICE"] or b"Proprietary" in files["NOTICE"]:
        raise ReleaseError("Review NOTICE and license scope")
    return files


def checksums(files):
    return "".join(f"{sha256(files[name]).hexdigest()}  {name}\n" for name in sorted(files)).encode("utf-8")


def write_snapshot(root, output, files):
    # Require a new directory on a local filesystem. Never merge with an existing tree.
    if str(output).startswith(("//", "\\\\")) or not output.name or output.name in {".", ".."}:
        raise ReleaseError("Choose a new local directory")
    output = output.parent.resolve(strict=True) / output.name
    if output.is_relative_to(root.resolve()) or output.exists() or output.is_symlink():
        raise ReleaseError("Choose a new directory outside the source tree")
    output.mkdir(mode=0o700)
    for name, data in sorted(files.items()):
        path = output / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as stream:
            stream.write(data)
    # A partial write has no completion manifest. Never remove or reuse a partial directory.
    with (output / "SHA256SUMS").open("xb") as stream:
        stream.write(checksums(files))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check", action="store_true", help="validate without writing files")
    mode.add_argument("--output", type=Path, help="new directory outside this checkout")
    args = parser.parse_args()
    try:
        files = prepare(ROOT)
        if args.output is not None:
            write_snapshot(ROOT, args.output, files)
    except ReleaseError as error:
        print(f"Release stopped. {error}", file=sys.stderr)
        return 1
    except (OSError, UnicodeError):
        print("Release stopped. Check the allowlist, directory permissions and filesystem.", file=sys.stderr)
        return 1
    mode_label = "Checked" if args.check else "Exported"
    print(f"{mode_label} {len(files)} files. SHA256SUMS digest {sha256(checksums(files)).hexdigest()}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
