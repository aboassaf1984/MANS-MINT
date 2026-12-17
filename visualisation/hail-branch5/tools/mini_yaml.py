"""Minimal YAML reader for config.yaml, used only when PyYAML is missing
(Blender's bundled Python does not ship it).  Supports what config.yaml uses:
block mappings, block lists, flow lists [..], flow mappings {..}, comments,
quoted strings, numbers, true/false/null."""
import re


def _scalar(t):
    t = t.strip()
    if t == "" or t in ("null", "~", "None"):
        return None
    if t in ("true", "True"):
        return True
    if t in ("false", "False"):
        return False
    if len(t) >= 2 and t[0] == t[-1] and t[0] in "\"'":
        return t[1:-1]
    if re.fullmatch(r"[-+]?\d+", t):
        return int(t)
    try:
        return float(t)
    except ValueError:
        return t


def _split(s):
    """split a flow collection body on top-level commas"""
    out, depth, cur, q = [], 0, "", None
    for ch in s:
        if q:
            cur += ch
            if ch == q:
                q = None
            continue
        if ch in "\"'":
            q = ch
        elif ch in "[{":
            depth += 1
        elif ch in "]}":
            depth -= 1
        if ch == "," and depth == 0:
            out.append(cur)
            cur = ""
        else:
            cur += ch
    if cur.strip():
        out.append(cur)
    return out


def _value(t):
    t = t.strip()
    if t.startswith("["):
        return [_value(x) for x in _split(t[1:-1])]
    if t.startswith("{"):
        d = {}
        for item in _split(t[1:-1]):
            k, v = item.split(":", 1)
            d[_scalar(k)] = _value(v)
        return d
    return _scalar(t)


def _strip_comment(line):
    q = None
    for i, ch in enumerate(line):
        if q:
            if ch == q:
                q = None
        elif ch in "\"'":
            q = ch
        elif ch == "#" and (i == 0 or line[i - 1] in " \t"):
            return line[:i].rstrip()
    return line.rstrip()


def loads(text):
    lines = []
    for raw in text.splitlines():
        s = _strip_comment(raw)
        if s.strip():
            lines.append((len(s) - len(s.lstrip(" ")), s.strip()))
    pos = 0

    def block(indent):
        nonlocal pos
        if pos >= len(lines):
            return None
        if lines[pos][1].startswith("- "):
            out = []
            while pos < len(lines) and lines[pos][0] == indent and lines[pos][1].startswith("- "):
                body = lines[pos][1][2:]
                pos += 1
                if ":" in body and not body.startswith(("{", "[")):
                    # list item that opens a mapping
                    k, v = body.split(":", 1)
                    d = {_scalar(k): _value(v) if v.strip() else block_child(indent + 2)}
                    if pos < len(lines) and lines[pos][0] == indent + 2:
                        d.update(block(indent + 2))
                    out.append(d)
                else:
                    out.append(_value(body))
            return out
        out = {}
        while pos < len(lines) and lines[pos][0] == indent and not lines[pos][1].startswith("- "):
            k, v = lines[pos][1].split(":", 1)
            pos += 1
            out[_scalar(k)] = _value(v) if v.strip() else block_child(indent)
        return out

    def block_child(parent_indent):
        if pos < len(lines) and lines[pos][0] > parent_indent:
            return block(lines[pos][0])
        if pos < len(lines) and lines[pos][0] == parent_indent and lines[pos][1].startswith("- "):
            return block(parent_indent)
        return None

    return block(lines[0][0] if lines else 0)
