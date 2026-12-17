"""Offline relay tests. Run python -I scripts/test_connect_alpaca.py."""

import datetime as dt
import importlib.util
import io
import json
import os
from pathlib import Path
import socket
import stat
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location("relay", Path(__file__).with_name("connect_alpaca.py"))
relay = importlib.util.module_from_spec(spec)
spec.loader.exec_module(relay)


class RelayTests(unittest.TestCase):
    def test_private_session_file_is_exclusive_and_cleaned_on_interrupt(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder) / "private"
            relay.private_directory(root)
            session = root / "session.json"
            with self.assertRaises(KeyboardInterrupt):
                with relay.private_json(session, {"token": "fixture"}):
                    if os.name != "nt":
                        self.assertEqual(stat.S_IMODE(session.stat().st_mode), 0o600)
                        self.assertEqual(stat.S_IMODE(root.stat().st_mode), 0o700)
                    with self.assertRaises(FileExistsError):
                        with relay.private_json(session, {"token": "replacement"}):
                            self.fail("overwrote session")
                    self.assertEqual(json.loads(session.read_text()), {"token": "fixture"})
                    raise KeyboardInterrupt
            self.assertFalse(session.exists())

    def test_policy_is_limited_to_four_hours_and_metadata(self):
        start = dt.datetime(2001, 1, 1, tzinfo=dt.timezone.utc)
        policy = relay.policy(start)
        self.assertEqual(dt.datetime.fromisoformat(policy["validUntil"]) - start, dt.timedelta(hours=4))
        self.assertEqual(policy["retention"], "metadata_only")
        self.assertEqual(policy["redistribution"], "prohibited")
        self.assertEqual(policy["sourceId"], "alpaca-us-stocks")

    def test_relay_lifetime_requires_an_explicit_operator_choice(self):
        with patch("builtins.print"), patch("builtins.input", return_value="ALLOW PAPER"):
            self.assertFalse(relay.approve_lifetime())
        with patch("builtins.print"), patch("builtins.input", return_value="ALLOW PAPER UNTIL CLOSE"):
            self.assertTrue(relay.approve_lifetime())
        for answer in ("", "ALLOW", "ALLOW PAPER ", "ALLOW PAPER FOREVER", "allow paper until close"):
            with patch("builtins.print"), patch("builtins.input", return_value=answer):
                with self.assertRaises(relay.SessionError):
                    relay.approve_lifetime()

    def test_each_approval_mints_one_temporary_grant_and_never_saves_keys(self):
        for until_close in (False, True):
            with self.subTest(until_close=until_close), tempfile.TemporaryDirectory() as folder:
                root = Path(folder) / ".prismatik"
                child = Mock()

                def serve(listener, worker, token, expires):
                    self.assertIs(worker, child)
                    self.assertEqual(listener.getsockname()[0], "127.0.0.1")
                    self.assertEqual(expires, None if until_close else 1234 + 4 * 3600)
                    session = json.loads((root / "alpaca-session.json").read_text())
                    self.assertEqual(session, {"port": listener.getsockname()[1], "token": token})
                    files = list(root.glob(".alpaca-review-*.json"))
                    self.assertEqual(len(files), 1)
                    review = json.loads(files[0].read_text())
                    self.assertEqual(review["sourceId"], "alpaca-us-stocks")
                    self.assertEqual(review["retention"], "metadata_only")
                    self.assertEqual(review["redistribution"], "prohibited")
                    self.assertEqual("until this relay closes" in review["reviewReference"], until_close)
                    if until_close:
                        self.assertEqual(review["validUntil"], "9999-12-31T23:59:59+00:00")
                    else:
                        self.assertEqual(review, relay.policy(dt.datetime.fromisoformat(review["validFrom"])))
                    for file in root.iterdir():
                        self.assertNotIn("fixture-secret", file.read_text())
                        self.assertNotIn("PKfixture", file.read_text())
                    raise KeyboardInterrupt

                with (
                    patch.object(relay, "DESK", Path(__file__).resolve()),
                    patch.object(relay, "sys", Mock(argv=["test"], flags=Mock(isolated=1))),
                    patch.object(Path, "home", return_value=Path(folder)),
                    patch.dict(os.environ, {"PRISMATIK_OFFLINE": "0"}),
                    patch.object(relay, "terminal_attached", return_value=True),
                    patch.object(relay, "time", Mock(monotonic=Mock(return_value=1234))),
                    patch.object(relay.getpass, "getpass", side_effect=["PKfixture", "fixture-secret"]),
                    patch.object(relay.subprocess, "Popen", return_value=child) as launch,
                    patch.object(relay, "relay", side_effect=serve) as loop,
                    patch("builtins.input", return_value="ALLOW PAPER UNTIL CLOSE" if until_close else "ALLOW PAPER"),
                    patch("builtins.print") as output,
                    self.assertRaises(KeyboardInterrupt),
                ):
                    relay.main()
                launch.assert_called_once()
                loop.assert_called_once()
                child.terminate.assert_called_once()
                child.wait.assert_called_once()
                self.assertEqual(list(root.iterdir()), [])
                self.assertNotIn("fixture-secret", str(output.call_args_list))
                self.assertNotIn("PKfixture", str(output.call_args_list))

    def test_terminal_lifetime_survives_client_reconnect_but_stops_on_tty_loss(self):
        token = "a" * 64
        command = {"asset": "AAPL", "interval": 5}
        line = (json.dumps(dict(command, token=token)) + "\n").encode()
        reply = b'{"provider":"fixture"}\n'
        child = Mock(stdin=io.BytesIO(), stdout=io.BytesIO(reply * 2))
        child.poll.return_value = None
        listener = Mock()
        clients = [Mock() for _ in range(3)]
        for client in clients:
            client.__enter__ = Mock(return_value=client)
            client.__exit__ = Mock(return_value=False)
            client.recv.return_value = line
        listener.accept.side_effect = [(client, None) for client in clients]
        # Two separate desktop connections, then terminal loss during the third request.
        with patch.object(relay, "terminal_attached", side_effect=[True] * 5 + [False]):
            relay.relay(listener, child, token, None)
        self.assertEqual([json.loads(row) for row in child.stdin.getvalue().splitlines()], [command] * 2)
        clients[0].sendall.assert_called_once_with(reply)
        clients[1].sendall.assert_called_once_with(reply)
        clients[2].sendall.assert_not_called()
        child.terminate.assert_not_called()

    def test_expired_session_does_not_resume_on_a_new_connection(self):
        listener, child = Mock(), Mock()
        relay.relay(listener, child, "a" * 64, time.monotonic() - 1)
        listener.accept.assert_not_called()
        child.stdin.write.assert_not_called()

    def test_only_child_gets_hidden_paper_keys(self):
        with patch.object(relay.getpass, "getpass", return_value="AKfixture"):
            with self.assertRaises(relay.SessionError):
                relay.read_key("hidden", paper_id=True)
        with patch.dict(os.environ, {"OTHER_VALUE": "unused"}, clear=True):
            def spawn(args, env, **kwargs):
                self.assertEqual(args, [str(relay.DESK)])
                self.assertNotIn("OTHER_VALUE", env)
                self.assertEqual(env["APCA_API_KEY_ID"], "PKfixture")
                self.assertEqual(env["APCA_API_SECRET_KEY"], "fixture-secret")
                self.assertEqual(kwargs["stderr"], relay.subprocess.DEVNULL)

            with patch.object(relay.getpass, "getpass", side_effect=["PKfixture", "fixture-secret"]), \
                 patch.object(relay.subprocess, "Popen", side_effect=spawn):
                relay.launch(Path("test"), Path("review"))
            self.assertNotIn("APCA_API_KEY_ID", os.environ)
            self.assertNotIn("APCA_API_SECRET_KEY", os.environ)

    def test_loopback_only_forwards_authenticated_allowlisted_requests(self):
        token = "a" * 64
        request = {"asset": "AAPL", "interval": 5, "token": token}
        child = Mock(stdin=io.BytesIO(), stdout=io.BytesIO(b'{"provider":"fixture"}\n'))
        child.poll.return_value = None
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen(4)
            end = time.monotonic() + 1
            thread = threading.Thread(target=relay.relay, args=(listener, child, token, end))
            thread.start()
            for payload in (
                b"X" * 600, b"invalid", json.dumps(dict(request, token="wrong")).encode(),
                json.dumps(dict(request, interval=True)).encode(),
                json.dumps(dict(request, asset="unknown")).encode(),
                json.dumps(dict(request, credentials={})).encode(), json.dumps(request).encode(),
            ):
                with socket.create_connection(listener.getsockname(), timeout=2) as client:
                    client.sendall(payload + b"\n")
                    reply = json.loads(client.recv(1024))
                    if payload == json.dumps(request).encode():
                        self.assertEqual(reply, {"provider": "fixture"})
                    else:
                        self.assertIn("error", reply)
            thread.join(2)
            self.assertFalse(thread.is_alive())
        self.assertEqual(json.loads(child.stdin.getvalue()), {"asset": "AAPL", "interval": 5})

    def test_exact_lookups_and_bounded_watch_queries_never_forward_tokens(self):
        token = "c" * 64
        for command in (
            {"action": "discover", "symbol": "BRK.B"},
            {"action": "watch", "symbols": ["AMD", "A", "BRK.B"]},
            {"action": "watch", "symbols": list("ABCDEFGHIJKLMNOPQRST")},
        ):
            line = json.dumps(dict(command, token=token)).encode("ascii")
            self.assertLess(len(line), 512)
            request = relay.selection(line, token)
            self.assertEqual(json.loads(request), command)
            self.assertNotIn(token.encode(), request)
            self.assertIsNone(relay.selection(line, "a" * 64))
        duplicate = '{"token":"' + token + '","action":"discover","symbol":"Q","symbol":"A"}'
        self.assertIsNone(relay.selection(duplicate, token))

    def test_watch_cannot_widen_legacy_ohlc_or_accept_custom_feed_parameters(self):
        token = "c" * 64
        invalid = [
            {"asset": "AMD", "interval": 5},
            {"action": "watch", "symbols": ["AMD"], "interval": 5},
            {"action": "watch", "symbols": ["AMD"], "feed": "sip"},
            {"action": "discover", "symbol": "AMD", "url": "other"},
        ]
        for symbols in ([], ["AMD", "AMD"], [["AMD"]], list("ABCDEFGHIJKLMNOPQRSTU"), "AMD", None):
            invalid.append({"action": "watch", "symbols": symbols})
        for symbol in ("", "aapl", "BRK.", ".B", "AB.CD", "ABCDEF", "A&B", "Ａ", "A\n", "A,B", 1, None):
            invalid.append({"action": "watch", "symbols": [symbol]})
            invalid.append({"action": "discover", "symbol": symbol})
        for command in invalid:
            self.assertIsNone(relay.selection(json.dumps(dict(command, token=token)), token))


if __name__ == "__main__":
    unittest.main()
