"""Read OpenSCAD Customizer annotations into catalog-style parameter specs.

A model written for OpenSCAD's Customizer (or Thingiverse's) declares its
parameters as top-level assignments with literal values, annotated in comments:

    /* [Size] */
    // Outer width of the box
    width = 40;          // [10:1:200]
    style = "round";     // [round, square]
    count = 2;           // [1:Single, 2:Double, 4:Quad]
    label = "Box";       // 12
    /* [Hidden] */
    $fn = 64;

The parameter section ends at the first `module` or `function` declaration, as
Thingiverse's Customizer required and most published models follow. A vector of
up to four numbers (``size = [40, 30, 12]; // [5:200]``) becomes a row of
number fields, the range applying to each. Other values (longer or nested
vectors, expressions) stay in the file with their own defaults and are simply
not offered as fields.
"""
from __future__ import annotations

import math
import re
from typing import Any

MAX_PARAMETERS = 200
MAX_VECTOR = 4
_IDENT = r"[A-Za-z_][A-Za-z0-9_]*"
_NUMBER = r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?"
_GROUP = re.compile(r"/\*\s*\[([^\]]*)\]\s*\*/")
_ASSIGN = re.compile(rf"^\s*({_IDENT})\s*=\s*(.+?)\s*;\s*(?://(.*))?$")
_DECLARATION = re.compile(r"^\s*(module|function)\b")
_STRING = re.compile(r'^"((?:[^"\\]|\\.)*)"$')


def _number(text: str) -> float | int | None:
    text = text.strip()
    if not re.fullmatch(_NUMBER, text):
        return None
    value = float(text)
    if not math.isfinite(value):
        return None
    return int(value) if re.fullmatch(r"[+-]?\d+", text) else value


def _literal(text: str) -> tuple[str, Any] | None:
    text = text.strip()
    if text in ("true", "false"):
        return "boolean", text == "true"
    number = _number(text)
    if number is not None:
        return "number", number
    match = _STRING.match(text)
    if match:
        return "text", re.sub(r'\\(["\\])', r"\1", match.group(1))
    if text.startswith("[") and text.endswith("]"):
        parts = [part.strip() for part in text[1:-1].split(",")]
        numbers = [_number(part) for part in parts]
        if 1 <= len(parts) <= MAX_VECTOR and all(n is not None for n in numbers):
            return "vector", numbers
    return None


def _label(variable: str) -> str:
    words = variable.strip("_$").replace("_", " ").strip()
    words = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", words)
    return (words[:1].upper() + words[1:].lower()) if words else variable


def _strip_code_comment(line: str) -> tuple[str, str | None]:
    """Split `code // comment`, ignoring // inside strings."""
    in_string = escaped = False
    for index, character in enumerate(line):
        if in_string:
            if escaped:
                escaped = False
            elif character == "\\":
                escaped = True
            elif character == '"':
                in_string = False
        elif character == '"':
            in_string = True
        elif line.startswith("//", index):
            return line[:index], line[index + 2:]
    return line, None


def _decimals(value: float) -> int:
    text = f"{value:.10f}".rstrip("0")
    return len(text.split(".")[1]) if "." in text else 0


def _apply_hint(spec: dict[str, Any], hint: str) -> None:
    """Fold a trailing `// [...]` (or `// 12` for text length) into `spec`."""
    hint = hint.strip()
    if spec["type"] == "text" and re.fullmatch(r"\d+", hint):
        spec["max_length"] = max(1, int(hint))
        return
    match = re.fullmatch(r"\[(.*)\]", hint)
    if not match:
        return
    body = match.group(1).strip()
    if spec["type"] in ("number", "vector"):
        parts = [part.strip() for part in body.split(":")] if "," not in body else []
        parsed = [_number(part) for part in parts]
        numbers: list[float | int] = [n for n in parsed if n is not None]
        if parts and len(numbers) == len(parsed) and 1 <= len(numbers) <= 3:
            if len(numbers) == 1:
                low, given, high = 0, None, numbers[0]
            elif len(numbers) == 2:
                low, given, high = numbers[0], None, numbers[1]
            else:
                low, given, high = numbers
            if high < low:
                low, high = high, low
            values = spec["default"] if spec["type"] == "vector" else [spec["default"]]
            step: float | int = given if given is not None else (
                1 if all(isinstance(n, int) for n in (low, high, *values))
                else 10 ** -max(_decimals(low), _decimals(high), *map(_decimals, values), 1))
            if step <= 0:
                return
            spec.update(min=low, max=high, step=step)
            return
    if spec["type"] == "vector":
        return  # a vector takes a range, never a list of options
    options = _options(body, spec["type"])
    if options:
        spec["options"] = options


def _options(body: str, kind: str) -> list[dict[str, Any]]:
    options: list[dict[str, Any]] = []
    for raw in (part.strip() for part in body.split(",")):
        if not raw:
            continue
        value_text, _, label = raw.partition(":")
        value_text, label = value_text.strip(), label.strip()
        if kind == "number":
            value = _number(value_text)
            if value is None:
                return []
        elif kind == "text":
            match = _STRING.match(value_text)
            value = match.group(1) if match else value_text
        else:
            return []
        options.append({"value": value, "label": label or str(value)})
    return options


def _finish(spec: dict[str, Any]) -> dict[str, Any]:
    default = spec["default"]
    if spec["type"] == "number":
        options = spec.get("options")
        if options:
            values = [option["value"] for option in options]
            if default not in values:
                options.insert(0, {"value": default, "label": str(default)})
        elif "min" in spec:
            spec["min"] = min(spec["min"], default)
            spec["max"] = max(spec["max"], default)
            span = (default - spec["min"]) / spec["step"]
            if not math.isclose(span, round(span), abs_tol=1e-6):
                # a default off the slider's grid would fail its own validation
                spec["step"] = 10 ** -max(_decimals(default), _decimals(spec["step"]))
        whole = all(isinstance(v, int) for v in (default, spec.get("min", 0), spec.get("max", 0), spec.get("step", 1)))
        if options:
            whole = whole and all(isinstance(option["value"], int) for option in options)
        if whole and ("min" in spec or options):
            spec["type"] = "integer"
    elif spec["type"] == "vector":
        if "min" in spec:
            spec["min"] = min(spec["min"], *default)
            spec["max"] = max(spec["max"], *default)
            for value in default:
                span = (value - spec["min"]) / spec["step"]
                if not math.isclose(span, round(span), abs_tol=1e-6):
                    spec["step"] = 10 ** -max(_decimals(value), _decimals(spec["step"]))
        whole = all(isinstance(v, int) for v in (*default, spec.get("min", 0), spec.get("max", 0), spec.get("step", 1)))
        spec["element"] = "integer" if whole and "min" in spec else "number"
    elif spec["type"] == "text":
        spec["allow_empty"] = True
        spec.setdefault("max_length", max(200, len(default)))
        spec["max_lines"] = 1
        spec["rows"] = 1
        options = spec.get("options")
        if options and default not in [option["value"] for option in options]:
            options.insert(0, {"value": default, "label": default or "(empty)"})
        spec["max_length"] = max(spec["max_length"], len(default))
    return spec


def parse_customizer(text: str) -> dict[str, Any]:
    """Parameters and a description for one .scad file.

    Returns ``{"parameters": [...], "description": str}`` where each parameter
    has the same shape as a catalog parameter (variable, label, type, default,
    group, and min/max/step, options, help when the file says so).
    """
    parameters: list[dict[str, Any]] = []
    seen: set[str] = set()
    group = "Parameters"
    hidden = False
    depth = 0
    in_block_comment = False
    pending_help: list[str] = []
    description_lines: list[str] = []
    started = False

    for raw_line in text.splitlines():
        line = raw_line.rstrip()
        stripped = line.strip()

        if in_block_comment:
            if "*/" in stripped:
                in_block_comment = False
            continue

        group_match = _GROUP.fullmatch(stripped)
        if group_match and depth == 0:
            name = group_match.group(1).strip()
            hidden = name.lower() == "hidden"
            group = name or "Parameters"
            pending_help = []
            started = True
            continue
        if stripped.startswith("/*"):
            if "*/" not in stripped[2:]:
                in_block_comment = True
            continue

        if stripped.startswith("//"):
            comment = stripped.lstrip("/").strip()
            if depth == 0:
                if not started and not parameters and comment:
                    description_lines.append(comment)
                pending_help.append(comment)
            continue
        if not stripped:
            if not started and description_lines:
                started = True  # the header comment block ended
            pending_help = []
            continue

        started = True
        code, comment = _strip_code_comment(line)
        if depth == 0 and _DECLARATION.match(code):
            break
        match = _ASSIGN.match(line) if depth == 0 else None
        depth = max(0, depth + code.count("{") - code.count("}"))
        if not match or hidden:
            pending_help = []
            continue
        variable, value_text = match.group(1), _strip_code_comment(match.group(2))[0].strip()
        literal = _literal(value_text)
        if literal is None or variable in seen or variable.startswith("$"):
            pending_help = []
            continue
        kind, default = literal
        spec: dict[str, Any] = {"variable": variable, "label": _label(variable), "type": kind,
                                "default": default, "group": group}
        help_text = " ".join(part for part in pending_help if part).strip()
        if not parameters and pending_help == description_lines:
            help_text = ""  # the file's header comment describes the model, not this parameter
        if help_text:
            spec["help"] = help_text[:300]
        if comment is not None:
            _apply_hint(spec, comment)
        parameters.append(_finish(spec))
        seen.add(variable)
        pending_help = []
        if len(parameters) >= MAX_PARAMETERS:
            break

    description = " ".join(description_lines).strip()
    return {"parameters": parameters, "description": description[:240]}
