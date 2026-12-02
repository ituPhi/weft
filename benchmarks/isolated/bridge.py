"""Pass TLS through to fixed provider endpoints; never accept a client target."""

import ipaddress
import select
import socket
import ssl
import subprocess
import sys
import threading
from collections.abc import Callable, Iterator
from contextlib import ExitStack, contextmanager
from pathlib import Path
from typing import Optional

ENDPOINTS = {"chatgpt.com": "127.0.0.2", "auth.openai.com": "127.0.0.3"}
API_ENDPOINTS = {"api.openai.com": "127.0.0.2"}
SEMANTIC_PI_ENDPOINTS = {**ENDPOINTS, "api.openai.com": "127.0.0.4"}
RELAY = Path("/relay")


def client_hello(conn: socket.socket, hostname: str) -> bytearray:
    # Let OpenSSL parse ClientHello (including fragmented TLS records), but do
    # not terminate TLS. Pi still verifies the real server certificate.
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    names: list[Optional[str]] = []
    context.set_servername_callback(lambda _tls, name, _context: names.append(name))
    incoming = ssl.MemoryBIO()
    tls = context.wrap_bio(incoming, ssl.MemoryBIO(), server_side=True)
    prefix = bytearray()
    while len(prefix) < 65536:
        chunk = conn.recv(4096)
        if not chunk:
            break
        prefix.extend(chunk)
        _ = incoming.write(chunk)
        try:
            tls.do_handshake()
        except ssl.SSLWantReadError:
            continue
        except ssl.SSLError:
            # Expected: this parser has no server certificate.
            pass
        if names == [hostname]:
            return prefix
        break
    raise OSError("relay rejected TLS server name")


def upstream(hostname: str) -> socket.socket:
    for family, kind, proto, _, address in socket.getaddrinfo(
        hostname, 443, type=socket.SOCK_STREAM
    ):
        if not ipaddress.ip_address(address[0]).is_global:
            continue
        conn = socket.socket(family, kind, proto)
        try:
            conn.settimeout(15)
            conn.connect(address)
            return conn
        except OSError:
            conn.close()
    raise OSError("no reachable public provider address")


def relay(
    incoming: socket.socket,
    target: Callable[[], socket.socket],
    hostname: Optional[str],
) -> None:
    try:
        with incoming:
            incoming.settimeout(15)
            prefix = client_hello(incoming, hostname) if hostname else b""
            with target() as outgoing:
                outgoing.settimeout(15)
                if prefix:
                    outgoing.sendall(prefix)
                peers = {incoming: outgoing, outgoing: incoming}
                while ready := select.select(list(peers), [], [], 300)[0]:
                    for source in ready:
                        data = source.recv(65536)
                        if not data:
                            return
                        peers[source].sendall(data)
    except OSError:
        pass


def serve(
    listener: socket.socket,
    target: Callable[[], socket.socket],
    hostname: Optional[str],
) -> None:
    slots = threading.BoundedSemaphore(16)

    def handle(incoming: socket.socket) -> None:
        try:
            relay(incoming, target, hostname)
        finally:
            slots.release()

    while True:
        try:
            incoming, _ = listener.accept()
        except OSError:
            return
        if slots.acquire(blocking=False):
            threading.Thread(target=handle, args=(incoming,), daemon=True).start()
        else:
            incoming.close()


def unix_connect(path: Path) -> socket.socket:
    conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        conn.settimeout(15)
        conn.connect(str(path))
        return conn
    except OSError:
        conn.close()
        raise


@contextmanager
def listeners(
    directory: Path,
    *,
    inside: bool = False,
    endpoints: dict[str, str] = ENDPOINTS,
    verified: Optional[Callable[[], bool]] = None,
) -> Iterator[None]:
    with ExitStack() as stack:
        for hostname, address in endpoints.items():
            path = directory / hostname
            family = socket.AF_INET if inside else socket.AF_UNIX
            listener = stack.enter_context(socket.socket(family, socket.SOCK_STREAM))
            listener.bind((address, 443) if inside else str(path))
            listener.listen(16)
            if inside:

                def local_target(path: Path = path) -> socket.socket:
                    return unix_connect(path)

                target = local_target
            else:

                def remote_target(hostname: str = hostname) -> socket.socket:
                    if verified is None or not verified():
                        raise OSError("Pi registry not verified")
                    return upstream(hostname)

                target = remote_target
            threading.Thread(
                target=serve,
                args=(listener, target, None if inside else hostname),
                daemon=True,
            ).start()
        yield


if __name__ == "__main__":
    argv = sys.argv[1:]
    profiles = {
        "--openai-api": API_ENDPOINTS,
        "--codex-with-embeddings": SEMANTIC_PI_ENDPOINTS,
    }
    endpoints = profiles.get(argv[0]) if argv else None
    with listeners(RELAY, inside=True, endpoints=endpoints or ENDPOINTS):
        sys.exit(subprocess.call(argv[1:] if endpoints else argv))
