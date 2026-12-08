"""Fail startup if app-owned source introduces outbound networking code."""

import ast
from pathlib import Path

BLOCKED_IMPORTS = (
    "aiohttp",
    "anthropic",
    "boto3",
    "botocore",
    "ftplib",
    "grpc",
    "http.client",
    "httpx",
    "openai",
    "paramiko",
    "requests",
    "smtplib",
    "socket",
    "telnetlib",
    "urllib",
    "urllib3",
    "websocket",
    "websockets",
    "xmlrpc",
)


def _is_blocked_import(module: str) -> bool:
    """Return whether a module is a network client or one of its submodules."""
    return any(module == blocked or module.startswith(f"{blocked}.") for blocked in BLOCKED_IMPORTS)


def assert_no_outbound_network_code(source_root: Path) -> None:
    """Reject network clients and non-loopback HTTP literals in the app package."""
    for source in source_root.rglob("*.py"):
        if source.name in {"download_models.py", "network_guard.py"}:
            continue
        tree = ast.parse(source.read_text(encoding="utf-8"), filename=str(source))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                names = [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom) and node.module:
                names = [node.module]
            else:
                names = []
            if any(_is_blocked_import(name) for name in names):
                raise RuntimeError(f"Outbound network client import is prohibited: {source.name}")
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                value = node.value.lower()
                if "http://" in value or "https://" in value:
                    if not any(host in value for host in ("127.0.0.1", "localhost", "[::1]")):
                        raise RuntimeError(f"Non-loopback URL is prohibited: {source.name}")
