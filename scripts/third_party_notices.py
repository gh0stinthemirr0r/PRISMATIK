#!/usr/bin/env python3
"""Build the portable Windows notices after build-terminal.mjs --release.

Requires Python 3.11+, installed desktop JS dependencies, the pinned Rust
toolchain's documentation and both locked Cargo trees. Reads public upstream
license material where published packages omit it. No package installation,
source execution or writes to dependency trees. Run from the checkout root.
"""
import concurrent.futures
import hashlib
import html
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tomllib
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
DESKTOP = ROOT / "apps/desktop"
NATIVE = DESKTOP / "src-tauri"
registry = Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo")) / "registry/src"
RAW = "https://raw.githubusercontent.com/"
OUTPUT = ROOT / "THIRD-PARTY-NOTICES.txt"


def text(data):
    return data.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n").rstrip()


def crates():
    rows = {}
    for manifest, pkg in [(ROOT / "Cargo.toml", "prismatik-application"),
                          (NATIVE / "Cargo.toml", "prismatik-desktop")]:
        output = subprocess.check_output([
            "cargo", "tree", "--offline", "--locked", "--target", "x86_64-pc-windows-msvc",
            "--manifest-path", str(manifest), "-p", pkg, "-e", "normal", "--prefix", "none",
            "--format", "{p}"], cwd=ROOT, text=True)
        for line in output.splitlines():
            name, version, *_ = line.split()
            if not name.startswith("prismatik-"):
                rows.setdefault(name + "-" + version[1:], set()).add(pkg)
    for key in sorted(rows):
        found = list(registry.glob("*/" + key + "/Cargo.toml"))
        if len(found) != 1:
            raise ValueError("Missing or ambiguous crate " + key)
        folder = found[0].parent
        meta = tomllib.loads(found[0].read_text(encoding="utf-8"))["package"]
        yield folder, meta, rows[key]


def files(folder):
    return sorted(f for f in folder.iterdir() if f.is_file() and notice_file(f.name))


def js_packages():
    # Browser runtime imports of Svelte, Kit and Perspective. The native
    # terminal module imports built-in Node modules only.
    direct = json.loads((DESKTOP / "package.json").read_text("utf-8"))["dependencies"]
    todo = [(DESKTOP, n) for n in direct if not n.startswith("@prismatik/")]
    todo.extend([(DESKTOP, "svelte"), (DESKTOP, "@sveltejs/kit")])
    runtime = {"pro_self_extracting_wasm", "chroma-js", "regular-table",
               "clsx", "esm-env", "devalue", "@standard-schema/spec"}
    seen = set()
    while todo:
        base, name = todo.pop(0)
        folder = next(d / "node_modules" / name for d in [base, *base.parents]
                      if (d / "node_modules" / name / "package.json").exists()).resolve()
        if folder in seen:
            continue
        seen.add(folder)
        meta = json.loads((folder / "package.json").read_text("utf-8"))
        if name.startswith("@finos/") and meta["version"] != "3.8.0":
            raise ValueError("Recheck Perspective notices")
        yield folder, meta
        todo.extend((folder, dep) for dep in meta.get("dependencies", {}) if dep in runtime)


def fetch(url, digest):
    if not url.startswith((RAW, "https://static.crates.io/", "https://api.nuget.org/")):
        raise ValueError(url)
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=16) as response:
                data = response.read(32 * 1024 * 1024)
            break
        except OSError:
            if attempt == 2:
                raise
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("Wrong SHA-256 for " + url)
    return data


def notice_file(name):
    return (re.match(r"^(?:licen[cs]e|notice|copyright|copying|authors|unlicense)", name, re.I)
            and not name.endswith((".rs", ".coffee")))


def viewer_deps():
    """Walk the pinned upstream lockfile, omitting platform and host build tools."""
    payload = fetch(RAW + "finos/perspective/v3.8.0/Cargo.lock",
                    "93971280d010884fdf52f11af9451b123efb61fcf687e090be130bc3b0b24475")
    packages = tomllib.loads(payload.decode())["package"]
    deps = {d["name"] + " " + d["version"]: d for d in packages}
    by_name = {d["name"]: d for d in packages}
    done = set()
    todo = ["perspective-viewer"]
    excluded = ("windows", "winapi", "wasm-bindgen-test", "android", "core-foundation", "redox", "haiku")
    tools = {"prost-build", "protobuf-src", "procss", "glob", "mockall", "linux-raw-sys", "rustix"}
    while todo:
        name = todo.pop()
        item = deps.get(name, by_name.get(name))
        if not item:
            raise ValueError(name)
        key = item["name"] + " " + item["version"]
        if key in done or item["name"].startswith(excluded) or item["name"] in tools:
            continue
        done.add(key)
        todo.extend(item.get("dependencies", []))
    return [deps[k] for k in sorted(done) if "checksum" in deps[k]]


def source(d):
    return "https://static.crates.io/crates/{name}/{name}-{version}.crate".format(**d)


def archive(d):
    """Read notices only. Downloaded crates stay in memory and are never installed."""
    name = d["name"] + "-" + d["version"]
    local = next(registry.glob("*/" + name + "/Cargo.toml"), None)
    if local:
        meta = tomllib.loads(local.read_text("utf-8"))["package"]
        return meta, {p.name: p.read_bytes() for p in files(local.parent)}
    payload = fetch(source(d), d["checksum"])
    texts = {}
    with tarfile.open(fileobj=io.BytesIO(payload), mode="r:gz") as package:
        manifest = package.extractfile(name + "/Cargo.toml")
        meta = tomllib.loads(manifest.read().decode())["package"]
        for f in package:
            path = Path(f.name)
            if f.isfile() and len(path.parts) == 2 and notice_file(path.name):
                texts[path.name] = package.extractfile(f).read()
    return meta, texts


INTRO = """PRISMATIK
Third-party licenses and notices · Windows portable distribution
================================================================

This file accompanies the Windows x64 terminal, market, context, Alpaca
and paper readers, Node.js host, embedded web client, fonts and supporting
software. For PRISMATIK's own licensing, see LICENSE and NOTICE.

The inventory below points to the license and notice texts collected in
this file. Identical texts share a T-number. Upstream license choices and
copyright statements remain with their respective works. Where several
licenses are provided, the package's own terms specify how they apply.

The Windows Rust lists use both locked normal dependency trees. The
Perspective supplements use the published 3.8.0 source project, its viewer
dependency graph and supporting library notices. These lists are inclusive
and can include compile-time or optional components. They are independent
of the set of market or data sources enabled by an operator.

Source code for the MPL-2.0 Cargo components is available from each
component's versioned source archive URL below. These are the original
published crates. For the MPL terms, see the corresponding numbered text.

Perspective sources
https://github.com/finos/perspective/tree/v3.8.0
https://github.com/finos/perspective/blob/v3.8.0/Cargo.lock

"""

EXTRA = [
    ["alloc-stdlib","dropbox/rust-alloc-no-stdlib/ae42d22078b98549e987d2f03d12df7b984fde47/LICENSE","c0c56f26d9c051cac4d200c34c84e7ae9aaa853e01a982a1df08b09931e518ae"],
    ["governor","boinkor-net/governor/9f3a79dd47dd32acd589c562b8d4fefe99b93372/LICENSE","2248fdedb215c73b6431d4c0419c6476c0aa19621fa94041aa7c5a3ce952e5cc"],
    ["unic-","open-i18n/rust-unic/5878605364af97a3358368a6eaef02104af2e016/LICENSE-MIT","23f18e03dc49df91622fe2a76176497404e46ced8a715d9d2b67a7446571cca3"],
    ["unic-","open-i18n/rust-unic/5878605364af97a3358368a6eaef02104af2e016/LICENSE-APACHE","a60eea817514531668d7e00765731449fe14d059d3249e0bc93b36de45f759f2"],
    ["webview2-com","wravery/webview2-rs/b74dc5e2b394044bea5191052868ce7a106c202c/LICENSE","0dcf41516e608bbcb6cdc5229feb7b86fe4a643b85e7df251133c93408fdac73"],
    ["js-intern","That3Percent/js-intern/86e23f9c794dcfcf6737eb35b1d5f42426d9e2b2/LICENSE","ff4a858d50130799eb3ac65c63aa9784d5dfa661e627440b424698c995fac846"],
    ["prost","tokio-rs/prost/d42c85e790263f78f6c626ceb0dac5fda0edcb41/LICENSE","a60eea817514531668d7e00765731449fe14d059d3249e0bc93b36de45f759f2"],
    ["gloo-","rustwasm/gloo/f3bb1d1a1c33dbcccaf26446aca7d0cea8e9d574/LICENSE-MIT","5a6f5443ea473f130adbdcf84254761d1292bc79759b5253915d4b5e7afbef66"],
    ["gloo-","rustwasm/gloo/f3bb1d1a1c33dbcccaf26446aca7d0cea8e9d574/LICENSE-APACHE","a60eea817514531668d7e00765731449fe14d059d3249e0bc93b36de45f759f2"],
    ["ts-rs","Aleph-Alpha/ts-rs/3bd4124bd1ed621fe8174c92bb63063cc362eaa4/LICENSE","db7f7f8e7236a2d0b41b855b2501b7b913caebbcda6ce498637a304ad1706ce1"],
    ["wit-bindgen-rt","bytecodealliance/wit-bindgen/f2393e6e98fa5f9236cac580db8a3fc9de6a4b70/LICENSE-APACHE","a60eea817514531668d7e00765731449fe14d059d3249e0bc93b36de45f759f2"],
    ["wit-bindgen-rt","bytecodealliance/wit-bindgen/f2393e6e98fa5f9236cac580db8a3fc9de6a4b70/LICENSE-Apache-2.0_WITH_LLVM-exception","268872b9816f90fd8e85db5a28d33f8150ebb8dd016653fb39ef1f94f2686bc5"],
    ["wit-bindgen-rt","bytecodealliance/wit-bindgen/f2393e6e98fa5f9236cac580db8a3fc9de6a4b70/LICENSE-MIT","23f18e03dc49df91622fe2a76176497404e46ced8a715d9d2b67a7446571cca3"],
    ["wasm-bindgen-derive","fjarri/wasm-bindgen-derive/831bfccd0d8519c18f21140867e2ce171ac34c83/LICENSE.md","c3bb63df489285766ed4043324346f3dbcebdc47d0d1450b3825d2ab0560e8be"],
    ["yew","yewstack/yew/4c3bcdc692b067907fb0e9402a3c08b9f872bc0f/LICENSE-APACHE","6c53ce997736ab74d004730783fc4a799a6c02421a821279bfb6ffc1b9d0cc5b"],
    ["yew","yewstack/yew/4c3bcdc692b067907fb0e9402a3c08b9f872bc0f/LICENSE-MIT","57765d6ddc15dbdd5e96c0ce86c75e1c956d614f6e8850b959d555ea034822fe"],
    ["valuable","tokio-rs/valuable/v0.1.0/LICENSE","ed60d479b8fd1f64e9cbc3de449a16a53ac1b3d1b6aeb9bf9d190a8e93061b44"],
]


CPP = [
    ["Boost 1.82.0","boostorg/boost/boost-1.82.0/LICENSE_1_0.txt","c9bff75738922193e67fa726fa225535870d2aa1059f91452c411736284ad566"],
    ["Apache Arrow 18.1.0","apache/arrow/apache-arrow-18.1.0/LICENSE.txt","229dbe29e4e1344e95172f6f3a4277ec0da5c7850cb03897c47f3a24b7afce08"],
    ["Apache Arrow 18.1.0 - NOTICE","apache/arrow/apache-arrow-18.1.0/NOTICE.txt","b62ea242642d3a18f1e29b0c1fe082415a6943fe158ee22b48cff3762f354009"],
    ["date v3.0.0","HowardHinnant/date/v3.0.0/LICENSE.txt","c90f6c00fb961170560299cbda28ca2d45804913aa8b2a9f36dbb8e0028d6930"],
    ["ExprTk 0.0.3","ArashPartow/exprtk/0.0.3/exprtk.hpp","8b5d235f18488f910864ce0acf176c0857efc79c30526b074cc30ff74dcd8631"],
    ["hopscotch-map v2.3.1","Tessil/hopscotch-map/v2.3.1/LICENSE","edb768f42efbd503dec3cde55c7bc052bcaf82a56e298a4fb905ab53ebe33c9b"],
    ["ordered-map v1.0.0","Tessil/ordered-map/v1.0.0/LICENSE","11f2c685ba565a31aef1219f63a7a8845602c97bff70016b9e3278dfe51a2ec5"],
    ["Protocol Buffers","protocolbuffers/protobuf/v26.1/LICENSE","6e5e117324afd944dcf67f36cf329843bc1a92229a8cd9bb573d7a83130fea7d"],
    ["RapidJSON","Tencent/rapidjson/d621dc9e9c77f81e5c8a35b8dcc16dcd63351321/license.txt","a140e5d46fe734a1c78f1a3c3ef207871dd75648be71fdda8e309b23ab8b1f32"],
    ["RE2 2021-11-01","google/re2/2021-11-01/LICENSE","6040cda75d90b1738292a631d89934c411ef7ffd543c4d6a1b7edfc8edf29449"],
    ["Abseil","abseil/abseil-cpp/20240116.2/LICENSE","c79a7fea0e3cac04cd43f20e7b648e5a0ff8fa5344e644b0ee09ca1162b62747"],
    ["LZ4","lz4/lz4/v1.10.0/lib/LICENSE","8b58c446121a109ccf32edc094bba3010a3d85e4ee3702950db55e4d3e87736c"],
    ["FlatBuffers","google/flatbuffers/v24.3.25/LICENSE","cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"],
    ["Zstandard","facebook/zstd/v1.5.6/LICENSE","7055266497633c9025b777c78eb7235af13922117480ed5c674677adc381c9d8"],
    ["xxHash","Cyan4973/xxHash/v0.8.2/LICENSE","6ffedbc0f7878612d2b23589f1ff2ab15633e1df7963a5d9fc750ec5500c7e7a"],
    ["LLVM libc++","llvm/llvm-project/llvmorg-19.1.0/libcxx/LICENSE.TXT","539dd7aed86e8a4f12cbdd0e6c50c189c7d74847e4fecc64ce2c6ee3a01da38b"],
    ["Emscripten","emscripten-core/emscripten/3.1.67/LICENSE","620a78084fc7ca97c0b5dea9abf891f3ffcadfdbf305276f099c9c4e12fc1d86"],
]


def notices():
    rows = []
    texts = {}

    def item(label, source, docs):
        refs = []
        for filename, data in sorted(docs.items()):
            content = text(data)
            if not content or "\x00" in content:
                raise ValueError("Unusable notice for " + label)
            key = texts.setdefault(content, f"T{len(texts) + 1:03d}")
            refs.append(f"{key} {filename}")
        if not refs:
            raise ValueError("Missing notices for " + label)
        rows.append(label + "\n  " + source + "\n  " + " · ".join(refs))

    def group(title):
        rows.append(title + "\n" + "-" * len(title))

    group("1. Host runtime and Windows loader")
    node = NATIVE / "target/terminal/node.exe"
    digest = hashlib.sha256(node.read_bytes()).hexdigest()
    if digest != "1c331340fa6cac5e4294725959070a143fa0507195a78ad77eed7943f719aac9":
        raise ValueError("Update the win-x64/node.exe release hash and matching Node LICENSE")
    license_url = RAW + "nodejs/node/v24.22.2/LICENSE"
    item("Node.js v24.22.2 · win-x64/node.exe · includes its bundled third-party notices",
         license_url + "\n  SHA-256 of node.exe " + digest,
         {"LICENSE": fetch(license_url, "5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace")})
    web_version = "1.0.3650.58"
    nuget = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/" + web_version + "/microsoft.web.webview2." + web_version + ".nupkg"
    sdk = fetch(nuget, "911a472128c82ac8baa0c486c23342cc9dd6e7dc50d754e676726642ca065c60")
    with zipfile.ZipFile(io.BytesIO(sdk)) as bundle:
        loader = next(registry.glob("*/webview2-com-sys-0.38.2/x64/WebView2LoaderStatic.lib"))
        if bundle.read("build/native/x64/WebView2LoaderStatic.lib") != loader.read_bytes():
            raise ValueError("WebView2 SDK mismatch")
        item("Microsoft.Web.WebView2 " + web_version + " · x64 static loader",
             "https://www.nuget.org/packages/Microsoft.Web.WebView2/" + web_version,
             {f: bundle.read(f) for f in ("LICENSE.txt", "NOTICE.txt")})

    group("2. Desktop client, fonts and browser libraries")
    apache = fetch(RAW + "google/flatbuffers/v24.3.25/LICENSE",
                   next(d for name, _, d in CPP if name == "FlatBuffers"))
    for folder, meta in js_packages():
        name, version = meta["name"], meta["version"]
        docs = {f.name:f.read_bytes() for f in files(folder)}
        if name == "pro_self_extracting_wasm":
            header = (folder / "extract.mjs").read_text("utf-8").split("export async")[0].strip()
            if "Copyright" not in header or "Apache License" not in header:
                raise ValueError("Unknown WASM extractor header")
            docs.update({"extract.mjs header":header.encode(), "Apache-2.0":apache})
        if name.startswith("@finos/"):
            docs["Project notice"] = b"Copyright (c) 2017, the Perspective Authors."
        if name == "@tauri-apps/api":
            docs["Project notice"] = b"Copyright 2019-2024 Tauri Programme within The Commons Conservancy"
            helper = folder / "external/tslib/tslib.es6.js"
            docs["external/tslib/tslib.es6.js header"] = helper.read_bytes().split(b"*/",1)[0] + b"*/"
        item(name + " " + version + " · " + (meta.get("license") or "see included licenses"),
             f"https://www.npmjs.com/package/{name}/v/{version}", docs)

    group("3. Rust standard library and Windows Cargo dependency trees")
    rust = subprocess.check_output(["rustc", "--version"], cwd=ROOT, text=True).strip()
    doc = Path(subprocess.check_output(["rustc", "--print", "sysroot"], cwd=ROOT, text=True).strip()) / "share/doc/rust"
    markup = (doc / "COPYRIGHT-library.html").read_text("utf-8")
    body = markup.split("<body>",1)[1].split("</body>",1)[0]
    body = re.sub(r"</(?:p|h[1-6]|div|li|pre)>", "\n", body)
    body = html.unescape(re.sub(r"<[^>]+>", "", body)).strip()
    body = re.sub(r"\n(?:[ \t]*\n){2,}", "\n\n", body)
    docs = {"COPYRIGHT-library.html (plain text)":body.encode()}
    for f in sorted((doc / "licenses").glob("*.txt")):
        if f.stem in body or f.stem in {"MIT", "Apache-2.0"}:
            docs[f.name] = f.read_bytes()
    item("Standard library · " + rust,
         "https://github.com/rust-lang/rust/tree/" + rust.split()[1] + "/library", docs)
    native = list(crates())
    css = next(p for p,m,_ in native if m["name"] == "cssparser")
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        resources = {url:pool.submit(fetch, RAW+url, digest) for _, url, digest in EXTRA + CPP}
        def crate(meta, docs, part):
            name, version = meta["name"], meta["version"]
            if not docs:
                if name == "selectors":
                    docs["MPL-2.0"] = (css / "LICENSE").read_bytes()
                elif name.startswith("implicit-clone"):
                    docs["Apache-2.0"] = apache
                for prefix, url, _ in EXTRA:
                    if name.startswith(prefix):
                        docs[url.rsplit("/", 1)[1]] = resources[url].result()
            if name.startswith("unic-"):
                source_path = next(registry.glob("*/" + name + "-" + version + "/src/lib.rs"))
                docs["src/lib.rs notice"] = source_path.read_bytes().splitlines()[0]
            item(name + " " + version + " · " + (meta.get("license") or "see license file") + " · " + part,
                 source(meta), docs)

        for folder, meta, owners in native:
            docs = {f.name:f.read_bytes() for f in files(folder)}
            for f in folder.rglob("*"):
                if f.parent != folder and notice_file(f.name) and f.is_file():
                    docs[f.relative_to(folder).as_posix()] = f.read_bytes()
            crate(meta, docs, " + ".join(sorted(owners)))
        group("4. FINOS Perspective 3.8.0 · WebAssembly server and supporting libraries")
        for name, url, _ in CPP:
            data = resources[url].result()
            if name.startswith("ExprTk"):
                data = data.split(b"*/", 1)[0] + b"*/"
            item(name, RAW + url, {url.rsplit("/", 1)[1]:data})
        group("5. FINOS Perspective 3.8.0 · WebAssembly viewer dependency notices")
        viewers = viewer_deps()
        for meta, docs in pool.map(archive, viewers):
            crate(meta, docs, "Perspective viewer")
    index = "\n\n".join(rows)
    body = "\n\n".join("==== " + ref + " ====\n\n" + data for data,ref in texts.items())
    result = INTRO + index + "\n\n\nLICENSE AND NOTICE TEXTS\n========================\n\n" + body + "\n"
    if re.search(r"(?i)[A-Z]:[\\/](Users|Devops)[\\/]", result):
        raise ValueError("Found a machine-local path")
    OUTPUT.write_text(result, encoding="utf-8", newline="\n")
    print(f"{OUTPUT.name} · {len(native)} Windows crates · {len(viewers)} viewer dependencies · {len(texts)} unique texts")


if __name__ == "__main__":
    notices()
