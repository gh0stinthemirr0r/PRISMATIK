"""Start the local read-only IEX relay with python -I scripts/connect_alpaca.py."""

import contextlib
import datetime as dt
import getpass
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import signal
import socket
import stat
import subprocess
import sys
import threading
import time
import warnings

SESSION_SECONDS = 4 * 60 * 60
ASSETS = ("AAPL", "MSFT", "NVDA", "TSLA", "SPY", "QQQ")
TICKER = re.compile(r"[A-Z]{1,5}(?:\.[A-Z])?")
# Portable releases include the same workers beside the main application.
ROOT_DIR = Path(__file__).resolve().parents[1]
BIN_DIR = ROOT_DIR / "target" / "debug" if (ROOT_DIR / "Cargo.toml").is_file() else ROOT_DIR / "terminal"
DESK = BIN_DIR / (
    "alpaca_desk.exe" if os.name == "nt" else "alpaca_desk"
)
DENIED = b'{"error":"Invalid local session or market request."}\n'


class SessionError(Exception):
    """A message safe to display, containing no input or process details."""


def windows_private_create(path, directory=False):
    """Create with a protected OWNER RIGHTS ACL, including on older Python for Windows."""
    import ctypes as ct
    from ctypes import wintypes as win
    import msvcrt

    class Attributes(ct.Structure):
        _fields_ = [("length", win.DWORD), ("descriptor", win.LPVOID), ("inherit", win.BOOL)]

    kernel = ct.WinDLL("kernel32", use_last_error=True)
    advapi = ct.WinDLL("advapi32", use_last_error=True)
    descriptor = win.LPVOID()
    acl = "D:P(A;OICI;FA;;;OW)" if directory else "D:P(A;;FA;;;OW)"
    if not advapi.ConvertStringSecurityDescriptorToSecurityDescriptorW(
        acl, 1, ct.byref(descriptor), None
    ):
        raise ct.WinError(ct.get_last_error())
    try:
        attrs = Attributes(ct.sizeof(Attributes), descriptor, False)
        if directory:
            if not kernel.CreateDirectoryW(str(path), ct.byref(attrs)):
                raise ct.WinError(ct.get_last_error())
            return None
        kernel.CreateFileW.restype = win.HANDLE
        # GENERIC_WRITE, CREATE_NEW. Never overwrite another session or follow a symlink.
        handle = kernel.CreateFileW(str(path), 0x40000000, 0, ct.byref(attrs), 1, 0x80, None)
        if handle == win.HANDLE(-1).value:
            raise ct.WinError(ct.get_last_error())
        try:
            return msvcrt.open_osfhandle(handle, os.O_BINARY | os.O_WRONLY)
        except OSError:
            kernel.CloseHandle(win.HANDLE(handle))
            raise
    finally:
        kernel.LocalFree(descriptor)


def private_directory(path):
    if not path.exists():
        if os.name == "nt":
            windows_private_create(path, directory=True)
        else:
            path.mkdir(mode=0o700)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or (
        os.name == "nt" and info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
    ):
        raise SessionError("Use a private local PRISMATIK directory without links.")
    if os.name != "nt" and (info.st_uid != os.getuid() or info.st_mode & 0o077):
        raise SessionError("Restrict the PRISMATIK directory to your own account before connecting.")


@contextlib.contextmanager
def private_json(path, data):
    fd = (windows_private_create(path) if os.name == "nt" else
          os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
    identity = os.fstat(fd)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(json.dumps(data).encode("ascii"))
        yield
    finally:
        with contextlib.suppress(FileNotFoundError):
            if os.path.samestat(identity, path.lstat()):
                path.unlink()


def terminal_attached():
    try:
        return all(stream is not None and stream.isatty()
                   for stream in (sys.stdin, sys.stdout, sys.stderr))
    except (OSError, ValueError):
        return False


def approve_lifetime():
    print("Type ALLOW PAPER for up to four hours (default).")
    print("Type ALLOW PAPER UNTIL CLOSE for as long as this relay terminal stays open.")
    print("Closing the desktop leaves the relay available. Press Ctrl+C here to end either session.")
    choice = input("Authorization > ")
    if choice == "ALLOW PAPER":
        return False
    if choice == "ALLOW PAPER UNTIL CLOSE":
        return True
    raise SessionError("Session cancelled.")


def policy(start, *, until_close=False):
    # Rust requires an exclusive RFC 3339 upper bound. The relay lifetime is
    # enforced by the terminal, child pipe and temporary policy file together.
    if until_close is True:
        end = dt.datetime(9999, 12, 31, 23, 59, 59, tzinfo=dt.timezone.utc)
        duration = "until this relay closes"
    else:
        end = start + dt.timedelta(seconds=SESSION_SECONDS)
        duration = "up to four hours"
    return {
        "sourceId": "alpaca-us-stocks", "version": 1,
        "termsOwner": "Alpaca Markets",
        "reviewReference": f"local operator confirmation {start.isoformat()} ({duration})",
        "reviewedAt": start.isoformat(), "validFrom": start.isoformat(),
        "validUntil": end.isoformat(), "acquisition": "api",
        "retention": "metadata_only", "redistribution": "prohibited",
    }


def read_key(prompt, paper_id=False):
    with warnings.catch_warnings():
        # Abort instead of falling back to echoing input on an unsuitable terminal.
        warnings.simplefilter("error", getpass.GetPassWarning)
        value = getpass.getpass(prompt)
    if not 1 <= len(value) <= 256 or not all("!" <= c <= "~" for c in value):
        raise SessionError("Invalid key format.")
    if paper_id and (not value.startswith("PK") or len(value) <= 2):
        raise SessionError("Only Alpaca paper key IDs beginning with PK are accepted.")
    return value


def launch(root, review):
    # Never export keys to the parent environment or pass them on a command line.
    env = {k: os.environ[k] for k in ("SystemRoot", "WINDIR", "TEMP", "TMP", "PRISMATIK_OFFLINE")
           if k in os.environ}
    env["PRISMATIK_MARKET_STORE"] = str(root / "observations")
    env["PRISMATIK_ALPACA_POLICY"] = str(review)
    try:
        env["APCA_API_KEY_ID"] = read_key("Alpaca PAPER key ID (hidden) > ", paper_id=True)
        env["APCA_API_SECRET_KEY"] = read_key("Alpaca PAPER secret key (hidden) > ")
        return subprocess.Popen(
            [str(DESK)], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, cwd=root, close_fds=True,
        )
    finally:
        env.clear()


def selection(line, token):
    def distinct(pairs):
        fields = dict(pairs)
        if len(fields) != len(pairs):
            raise ValueError()
        return fields

    try:
        data = json.loads(line, object_pairs_hook=distinct)
    except (ValueError, RecursionError):
        return None
    if not isinstance(data, dict):
        return None
    supplied = data.pop("token", None)
    if not isinstance(supplied, str) or not supplied.isascii() or not hmac.compare_digest(supplied, token):
        return None
    if data.keys() == {"asset", "interval"}:
        interval = data["interval"]
        if data["asset"] not in ASSETS or type(interval) is not int or interval not in (1, 5, 15, 60):
            return None
    elif data.keys() == {"action", "symbol"} and data["action"] == "discover":
        if not isinstance(data["symbol"], str) or not TICKER.fullmatch(data["symbol"]):
            return None
    elif data.keys() == {"action", "symbols"} and data["action"] == "watch":
        symbols = data["symbols"]
        if (not isinstance(symbols, list) or not 1 <= len(symbols) <= 20
                or any(not isinstance(s, str) or not TICKER.fullmatch(s) for s in symbols)
                or len(set(symbols)) != len(symbols)):
            return None
    else:
        return None
    return (json.dumps(data) + "\n").encode("ascii")


def exchange(child, request, remaining):
    # A pipe cannot be selected on Windows. End the whole session on timeout
    # so a late answer can never be paired with a different client's request.
    result = []

    def round_trip():
        try:
            child.stdin.write(request)
            child.stdin.flush()
            result.append(child.stdout.readline(131073))
        except (OSError, ValueError):
            pass

    worker = threading.Thread(target=round_trip, daemon=True)
    worker.start()
    worker.join(min(20, remaining))
    if not result or len(result[0]) > 131072 or not result[0].endswith(b"\n"):
        raise SessionError("The market data process stopped responding.")
    return result[0]


def relay(listener, child, token, expires):
    # One fixed deadline per approval, independent of client disconnects,
    # app relaunches, activity and the lifetime of any desktop window.
    deadline_at = float("inf") if expires is None else expires
    while time.monotonic() < deadline_at:
        if expires is None and not terminal_attached():
            break
        if child.poll() is not None:
            raise SessionError("The market data process stopped.")
        listener.settimeout(max(0.001, min(0.5, deadline_at - time.monotonic())))
        try:
            conn, _ = listener.accept()
        except socket.timeout:
            continue
        with conn, contextlib.suppress(OSError):
            deadline = min(deadline_at, time.monotonic() + 2)
            line = bytearray()
            while b"\n" not in line and len(line) <= 512:
                conn.settimeout(max(0, deadline - time.monotonic()))
                chunk = conn.recv(513 - len(line))
                if not chunk:
                    break
                line.extend(chunk)
            request = selection(line, token) if len(line) <= 512 and line.endswith(b"\n") else None
            remaining = deadline_at - time.monotonic()
            if remaining <= 0 or (expires is None and not terminal_attached()):
                break
            response = exchange(child, request, remaining) if request else DENIED
            if time.monotonic() < deadline_at:
                conn.settimeout(max(0, min(2, deadline_at - time.monotonic())))
                conn.sendall(response)


def main():
    if not sys.flags.isolated or len(sys.argv) != 1 or not terminal_attached():
        raise SessionError("Run python -I scripts/connect_alpaca.py in an interactive terminal.")
    if os.environ.get("PRISMATIK_OFFLINE", "0") != "0":
        raise SessionError("Market data is disabled in offline mode.")
    if not DESK.is_file() or DESK.is_symlink():
        raise SessionError("Build the trusted alpaca_desk executable before connecting.")
    root = Path.home() / ".prismatik"
    private_directory(root)
    session = root / "alpaca-session.json"
    if session.exists():
        raise SessionError("An Alpaca session file already exists. Close the previous session first.")
    print("Alpaca IEX · read-only US stocks · no trading")
    print("Includes exact US ticker lookups and watchlist quotes for up to 20 symbols per request.")
    print("This local session stores observation metadata and hashes. Redistribution is disabled.")
    print("Confirm you reviewed the source terms and have permission for local IEX market data.")
    until_close = approve_lifetime()
    start = dt.datetime.now(dt.timezone.utc)
    expires = None if until_close else time.monotonic() + SESSION_SECONDS
    review = root / f".alpaca-review-{secrets.token_hex(16)}.json"
    grant = policy(start, until_close=until_close)
    with private_json(review, grant), socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen(4)
        token = secrets.token_hex(32)
        child = launch(root, review)
        try:
            with private_json(session, {"port": listener.getsockname()[1], "token": token}):
                print("Local IEX relay ready. Keep this terminal open. Press Ctrl+C to disconnect.")
                print("Active until this relay closes." if until_close else "Expires " + grant["validUntil"])
                relay(listener, child, token, expires)
        finally:
            child.terminate()
            try:
                child.wait(timeout=2)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
            child.stdin.close()
            child.stdout.close()


if __name__ == "__main__":
    try:
        if hasattr(signal, "SIGHUP"):
            signal.signal(signal.SIGHUP, signal.default_int_handler)
        main()
    except SessionError as error:
        sys.exit(str(error))
    except (KeyboardInterrupt, EOFError):
        print("\nSession closed.")
    except (OSError, subprocess.SubprocessError, getpass.GetPassWarning):
        sys.exit("Could not start or maintain the private local session.")
