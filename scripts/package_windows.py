"""Create a fresh Windows x64 portable archive from a completed native build."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import struct
import zipfile

ROOT = Path(__file__).resolve().parents[1]
NATIVE = ROOT / "apps/desktop/src-tauri"
RELEASE = NATIVE / "target/release"
REPO = "https://github.com/gh0stinthemirr0r/PRISMATIK"
NODE = "1c331340fa6cac5e4294725959070a143fa0507195a78ad77eed7943f719aac9"
WORKERS = ("node.exe", "market_desk.exe", "alpaca_desk.exe", "context_desk.exe", "paper_desk.exe", "terminal.mjs")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def inspect(name, path):
    if not path.is_file() or path.is_symlink() or not path.resolve().is_relative_to(ROOT):
        raise ValueError(f"Unsafe or missing input {name}")
    data = path.read_bytes()
    if not data:
        raise ValueError(f"Empty input {name}")
    if name.endswith(".exe"):
        offset = struct.unpack_from("<I", data, 60)[0]
        if data[:2] != b"MZ" or data[offset:offset+6] != b"PE\x00\x00\x64\x86":
            raise ValueError(f"Expected a Windows x64 executable for {name}")
    if name == "terminal/node.exe" and digest(data) != NODE:
        raise ValueError("Node runtime differs from the reviewed Windows notices")
    lower = data.lower()
    for folder in (ROOT, Path.home()):
        for text in (str(folder), folder.as_posix(), str(folder).replace("\\", "\\\\")):
            if any(text.lower().encode(codec) in lower for codec in ("utf-8", "utf-16le")):
                raise ValueError(f"Local path in {name}. Rebuild with Rust path remapping.")
    return data


def package(out):
    version = json.loads((NATIVE/"tauri.conf.json").read_bytes())["version"]
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ValueError("Review version and asset filenames")
    stem = f"PRISMATIK-v{version}-windows-x64"
    out = out.resolve(strict=True)
    if out.is_relative_to(ROOT) or not out.is_dir():
        raise ValueError("Choose an existing directory outside the source checkout")
    archive = out / (stem + ".zip")
    checksum = out / "SHA256SUMS.txt"
    if archive.exists() or checksum.exists():
        raise FileExistsError("Use a new release directory")
    files = {name:ROOT / name for name in ("LICENSE", "NOTICE", "THIRD-PARTY-NOTICES.txt",
                                           "scripts/connect_alpaca.py", "scripts/collect_news.py")}
    files["PRISMATIK.exe"] = RELEASE / "prismatik-desktop.exe"
    for name in WORKERS:
        files["terminal/" + name] = RELEASE / "terminal" / name
    contents = {name:inspect(name, path) for name, path in files.items()}
    if NODE.encode() not in contents["THIRD-PARTY-NOTICES.txt"]:
        raise ValueError("Missing runtime attribution")
    contents["START-HERE.txt"] = f"""PRISMATIK v{version}   |   Windows x64   |   Unsigned preview

Extract the entire ZIP. Keep terminal/ and scripts/ next to PRISMATIK.exe.
Run PRISMATIK.exe. Windows needs Microsoft Edge WebView2.

Start in Feeds to review your sources and validate a connection.
The app includes no user permissions, accounts or market observations.
Paper trading is a local simulation. Orders never reach a broker.
Optional Alpaca and standalone news helpers require Python 3.10+.
Read the setup guide before enabling either. Never share or paste keys in issues.

Setup   {REPO}/blob/v{version}/README.md
Sources {REPO}/tree/v{version}
Report  {REPO}/security/advisories/new
""".encode()
    contents["FILES.sha256"] = "".join(f"{digest(data)}  {name}\n" for name,data in sorted(contents.items())).encode()
    with zipfile.ZipFile(archive, "x", compression=zipfile.ZIP_DEFLATED) as output:
        for name,data in sorted(contents.items()):
            info = zipfile.ZipInfo(stem + "/" + name)
            info.create_system = 3
            info.external_attr = (0o100755 if name.endswith(".exe") else 0o100644) << 16
            output.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=8)
    with zipfile.ZipFile(archive) as check:
        if len(check.namelist()) != len(contents) or any(check.read(stem + "/" + n) != d for n,d in contents.items()):
            raise ValueError("ZIP round trip failed")
    with checksum.open("x", encoding="ascii", newline="\n") as handle:
        handle.write(f"{digest(archive.read_bytes())}  {archive.name}\n")
    print(checksum.read_text().strip())


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("output", type=Path)
    package(cli.parse_args().output)
