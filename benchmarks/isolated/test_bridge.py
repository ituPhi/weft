"""Offline checks for the live-run relay. No DNS, provider, or credentials."""

import socket
import ssl
import unittest

from .bridge import ENDPOINTS, client_hello


def hello(name: str) -> bytes:
    outgoing = ssl.MemoryBIO()
    tls = ssl.create_default_context().wrap_bio(
        ssl.MemoryBIO(), outgoing, server_hostname=name
    )
    try:
        tls.do_handshake()
    except ssl.SSLWantReadError:
        pass
    return outgoing.read()


class RelayTest(unittest.TestCase):
    def check_prefix(self, prefix: bytes, expected_name: str) -> bytearray:
        receiver, sender = socket.socketpair()
        with receiver, sender:
            sender.sendall(prefix)
            sender.shutdown(socket.SHUT_WR)
            return client_hello(receiver, expected_name)

    def test_expected_tls_greeting_is_forwarded_unchanged(self) -> None:
        for name in ENDPOINTS:
            with self.subTest(name=name):
                prefix = hello(name)
                self.assertEqual(self.check_prefix(prefix, name), prefix)

    def test_wrong_destination_or_non_tls_bytes_are_not_forwarded(self) -> None:
        for prefix in (hello("example.org"), b"not a TLS connection"):
            with self.assertRaises(OSError):
                _ = self.check_prefix(prefix, "chatgpt.com")


if __name__ == "__main__":
    _ = unittest.main()
