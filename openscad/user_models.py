"""Your own models: .scad files in a folder, offered next to the catalog.

Put a model in ``<Orca data dir>/orcad/models`` and press Refresh in the Library. A file directly in that folder
is one model; a model that needs other files can live in its own subfolder
together with them, with the main file named after the folder (``knob/knob.scad``)
or ``main.scad``. Parameters come from the file's Customizer annotations (see
customizer.py) and are validated like catalog parameters, so the page and the
renderer treat a model of yours exactly like a built-in one.
"""
from __future__ import annotations

import hashlib
import os
import re
from pathlib import Path
from typing import Any

from .customizer import parse_customizer
from .errors import BackendError, ErrorCode

CATEGORY = "My models"
PREFIX = "my:"
MAX_MODELS = 500
MAX_FILE_BYTES = 2 * 1024 * 1024
_SLUG = re.compile(r"[^a-z0-9_-]+")


def slug(text: str) -> str:
    value = _SLUG.sub("-", str(text).strip().lower()).strip("-_")
    return value[:60] or "model"


def _label(stem: str) -> str:
    words = re.sub(r"[_-]+", " ", stem).strip()
    return words[:1].upper() + words[1:] if words else stem


def _candidates(root: Path) -> list[Path]:
    files: list[Path] = []
    try:
        entries = sorted(os.scandir(root), key=lambda entry: entry.name.lower())
    except OSError:
        return files
    for entry in entries:
        if entry.name.startswith("."):
            continue
        path = Path(entry.path)
        if entry.is_file() and path.suffix.lower() == ".scad":
            files.append(path)
        elif entry.is_dir():
            for name in (f"{entry.name}.scad", "main.scad"):
                candidate = path / name
                if candidate.is_file():
                    files.append(candidate)
                    break
        if len(files) >= MAX_MODELS:
            break
    return files


def scan(root: Path) -> dict[str, dict[str, Any]]:
    """Every model in `root`, keyed ``my:<slug>``, as catalog object specs."""
    objects: dict[str, dict[str, Any]] = {}
    for path in _candidates(root):
        try:
            if path.stat().st_size > MAX_FILE_BYTES:
                continue
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        parsed = parse_customizer(text)
        stem = path.stem if path.parent == root or path.stem != "main" else path.parent.name
        key, n = PREFIX + slug(stem), 2
        while key in objects:
            key, n = f"{PREFIX}{slug(stem)}-{n}", n + 1
        relative = path.relative_to(root).as_posix()
        objects[key] = {
            "label": _label(stem),
            "short": _label(stem),
            "category": CATEGORY,
            "description": parsed["description"] or f"Your model: {relative}",
            "tags": ["my models", "custom", "user"],
            "parameters": parsed["parameters"],
            "presets": [],
            "user": True,
            "file": relative,
            "path": str(path),
        }
    return objects


def source_hash(path: Path) -> str:
    """Part of a render's cache key: an edited file must not reuse an old STL."""
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError as exc:
        raise BackendError(ErrorCode.INVALID_OBJECT, f"Your model file is missing: {path.name}",
                           {"source": str(path)}) from exc
