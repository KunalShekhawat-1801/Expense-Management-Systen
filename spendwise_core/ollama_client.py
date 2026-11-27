"""Local Ollama HTTP client with graceful detection and zero paid API calls."""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from typing import Any


def get_ollama_config() -> dict[str, str]:
    return {
        "base_url": os.environ.get("OLLAMA_BASE_URL", "http://localhost:11434").rstrip("/"),
        "model": os.environ.get("OLLAMA_MODEL", "llama3.2"),
    }


def check_ollama_status(timeout: float = 1.2) -> dict[str, Any]:
    """Check if local Ollama daemon is running and list available local models."""
    cfg = get_ollama_config()
    url = f"{cfg['base_url']}/api/tags"
    req = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status == 200:
                payload = json.loads(resp.read().decode("utf-8"))
                models = [m.get("name", "") for m in payload.get("models", []) if m.get("name")]
                return {
                    "available": True,
                    "base_url": cfg["base_url"],
                    "configured_model": cfg["model"],
                    "models": models,
                }
    except Exception:
        pass
    return {
        "available": False,
        "base_url": cfg["base_url"],
        "configured_model": cfg["model"],
        "models": [],
    }


def ollama_chat(
    messages: list[dict[str, str]],
    temperature: float = 0.2,
    timeout: float = 15.0,
) -> str | None:
    """Send a chat completion request to local Ollama. Returns None if unavailable."""
    cfg = get_ollama_config()
    url = f"{cfg['base_url']}/api/chat"
    body = json.dumps(
        {
            "model": cfg["model"],
            "messages": messages,
            "stream": False,
            "options": {"temperature": temperature},
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode("utf-8"))
                content = data.get("message", {}).get("content")
                if isinstance(content, str) and content.strip():
                    return content.strip()
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, OSError):
        return None
    return None
