"""Filesystem management for per-bot markdown files (SOUL.md, RULES.md, MEMORY.md, topic files).

Modeled after OpenMausBot's memory-store.ts & memory-topics.ts:
- YAML frontmatter (`title`, `description`, `aliases`) on topic files.
- Rich topic index for the system prompt.
- Safe append/dedupe/expiry (`[until YYYY-MM-DD]`) and targeted forget without overwriting files.
- Memory search across MEMORY.md and all topic files (including aliases).
- Atomic writes and per-bot `memory_limit_kb` enforcement.
"""

from datetime import datetime
import os
from pathlib import Path
import re
from typing import Any

from app.config import settings

CORE_FILES = {"SOUL.MD", "RULES.MD", "MEMORY.MD"}
_UNTIL_RE = re.compile(r"\[until\s+(\d{4}-\d{2}-\d{2})\]", re.IGNORECASE)


def sanitize_filename(name: str) -> str:
    clean = Path(name).name.strip()
    if not clean.lower().endswith(".md"):
        clean = f"{clean}.md"
    return clean


def sanitize_topic_name(raw: str) -> str:
    slug = re.sub(r"\.md$", "", raw.strip(), flags=re.IGNORECASE)
    slug = re.sub(r"[^\w\-]+", "-", slug, flags=re.UNICODE).strip("-").lower()[:40]
    if not slug or slug in ("memory", "soul", "rules"):
        return "notes.md"
    return f"{slug}.md"


def bot_workspace_dir(bot_id: str) -> Path:
    safe_id = "".join(ch for ch in bot_id if ch.isalnum() or ch in ("-", "_")) or "bot"
    path = settings.bots_dir / safe_id
    path.mkdir(parents=True, exist_ok=True)
    return path


def _write_atomic(target: Path, content: str) -> None:
    tmp = target.with_suffix(target.suffix + ".tmp")
    tmp.write_text(content, encoding="utf-8")
    os.replace(tmp, target)


def parse_topic_header(text: str) -> dict[str, Any]:
    """Parse optional YAML frontmatter (`title`, `description`, `aliases`) or first heading."""
    header: dict[str, Any] = {"title": "", "description": "", "aliases": []}
    m = re.match(r"^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)", text.lstrip())
    if m:
        lines = m.group(1).splitlines()
        i = 0
        while i < len(lines):
            fm = re.match(r"^(title|description|aliases|tags)\s*:\s*(.*)$", lines[i].strip())
            if fm:
                key, val = fm.group(1), fm.group(2).strip()
                if key in ("title", "description"):
                    header[key] = val.strip("\"'")[:160]
                else:
                    items: list[str] = []
                    if val.startswith("[") and val.endswith("]"):
                        items = [x.strip().strip("\"'") for x in val[1:-1].split(",") if x.strip()]
                    elif val:
                        items = [x.strip().strip("\"'") for x in val.split(",") if x.strip()]
                    else:
                        while i + 1 < len(lines) and re.match(r"^\s*-\s+", lines[i + 1]):
                            i += 1
                            items.append(re.sub(r"^\s*-\s+", "", lines[i]).strip().strip("\"'"))
                    for it in items:
                        if it and it not in header["aliases"]:
                            header["aliases"].append(it[:40])
            i += 1
        header["aliases"] = header["aliases"][:12]

    if not header["title"]:
        for raw_line in text.splitlines():
            s = raw_line.strip()
            if not s or s == "---" or re.match(r"^(title|description|aliases|tags)\s*:", s):
                continue
            header["title"] = s.lstrip("#").strip()[:120]
            break
    return header


def prune_expired_lines(text: str, today: str | None = None) -> tuple[str, int]:
    """Remove any memory bullet whose `[until YYYY-MM-DD]` date is strictly before today."""
    today_str = today or datetime.now().strftime("%Y-%m-%d")
    kept: list[str] = []
    removed = 0
    for line in text.splitlines():
        m = _UNTIL_RE.search(line)
        if m and m.group(1) < today_str:
            removed += 1
            continue
        kept.append(line)
    return "\n".join(kept), removed


def list_bot_files(bot_id: str) -> list[dict[str, str]]:
    root = bot_workspace_dir(bot_id)
    order = {"SOUL.md": 0, "RULES.md": 1, "MEMORY.md": 2}
    files: list[dict[str, str]] = []
    for p in sorted(root.glob("*.md"), key=lambda x: (order.get(x.name, 99), x.name)):
        stat = p.stat()
        updated = datetime.fromtimestamp(stat.st_mtime).strftime("%H:%M")
        files.append(
            {
                "name": p.name,
                "path": str(p),
                "updatedAt": updated,
                "content": p.read_text(encoding="utf-8", errors="replace"),
            }
        )
    return files


def build_topic_index(bot_id: str, max_chars: int = 2000) -> str:
    """Build a compact OpenMausBot-style index of topic .md files (title, description, aliases)."""
    root = bot_workspace_dir(bot_id)
    lines: list[str] = []
    total = 0
    for p in sorted(root.glob("*.md"), key=lambda x: x.name):
        if p.name.upper() in CORE_FILES:
            continue
        text = p.read_text(encoding="utf-8", errors="replace")
        hdr = parse_topic_header(text)
        about = " — ".join(x for x in (hdr["title"], hdr["description"]) if x)
        also = f" (also: {', '.join(hdr['aliases'])})" if hdr["aliases"] else ""
        entry = f"- {p.name}" + (f" — {about}" if about else "") + also
        if total + len(entry) + 1 > max_chars:
            lines.append("- ...(more topic files available via list_my_files / memory_search)")
            break
        lines.append(entry)
        total += len(entry) + 1
    return "\n".join(lines)


def read_bot_file(bot_id: str, filename: str) -> str:
    root = bot_workspace_dir(bot_id)
    target = root / sanitize_filename(filename)
    if not target.exists():
        return ""
    return target.read_text(encoding="utf-8", errors="replace")


def write_bot_file(bot_id: str, filename: str, content: str, max_kb: int = 0) -> dict[str, str]:
    root = bot_workspace_dir(bot_id)
    safe_name = sanitize_filename(filename)
    if max_kb and len(content.encode("utf-8")) > max_kb * 1024:
        raise ValueError(f"File '{safe_name}' exceeds bot memory limit ({max_kb} KB).")
    target = root / safe_name
    _write_atomic(target, content)
    return {
        "name": safe_name,
        "path": str(target),
        "updatedAt": datetime.now().strftime("%H:%M"),
        "content": content,
    }


def append_memory_entry(
    bot_id: str,
    fact: str,
    topic: str = "",
    aliases: list[str] | None = None,
    until: str = "",
    max_kb: int = 64,
) -> dict[str, Any]:
    """Safely append a deduplicated dated memory bullet to MEMORY.md or a topic file."""
    clean_fact = " ".join(fact.split()).strip()[:500]
    if not clean_fact:
        return {"ok": False, "error": "Empty fact."}

    fname = sanitize_topic_name(topic) if topic.strip() else "MEMORY.md"
    root = bot_workspace_dir(bot_id)
    target = root / fname

    existing = target.read_text(encoding="utf-8", errors="replace") if target.exists() else ""
    existing, pruned = prune_expired_lines(existing)

    # Deduplicate against existing lines
    needle = clean_fact.lower()
    if any(needle in ln.lower() for ln in existing.splitlines()):
        return {"ok": True, "duplicate": True, "filename": fname, "pruned": pruned}

    today = datetime.now().strftime("%Y-%m-%d")
    until_tag = f" [until {until.strip()}]" if re.match(r"^\d{4}-\d{2}-\d{2}$", until.strip()) else ""
    bullet = f"- {today} · {clean_fact}{until_tag}"

    if not existing.strip():
        if fname == "MEMORY.md":
            next_text = f"# Long-Term Memory\n\n{bullet}\n"
        else:
            title = topic.strip().replace(".md", "").strip()
            clean_aliases = [a.strip() for a in (aliases or []) if a.strip()][:12]
            alias_line = f"aliases: [{', '.join(clean_aliases)}]\n" if clean_aliases else ""
            next_text = f"---\ntitle: {title}\n{alias_line}---\n\n{bullet}\n"
    else:
        next_text = existing.rstrip() + "\n" + bullet + "\n"

    if max_kb and len(next_text.encode("utf-8")) > max_kb * 1024:
        return {
            "ok": False,
            "error": f"'{fname}' would exceed memory limit ({max_kb} KB). Move older details to a topic file or forget stale items.",
        }

    _write_atomic(target, next_text)
    return {"ok": True, "duplicate": False, "filename": fname, "line": bullet, "pruned": pruned}


def forget_memory_entries(bot_id: str, query: str, filename: str = "") -> dict[str, Any]:
    """Remove lines matching `query` from MEMORY.md / topic files (never touches SOUL.md or RULES.md)."""
    needle = query.strip().lower()
    if not needle:
        return {"removed": 0, "files": []}
    root = bot_workspace_dir(bot_id)
    protected = {"SOUL.MD", "RULES.MD"}

    candidates: list[Path] = []
    if filename.strip():
        safe = sanitize_filename(filename)
        if safe.upper() in protected:
            return {"removed": 0, "files": [], "error": f"Cannot forget from protected file {safe}."}
        p = root / safe
        if p.exists():
            candidates.append(p)
    else:
        for p in sorted(root.glob("*.md")):
            if p.name.upper() not in protected:
                candidates.append(p)

    total_removed = 0
    touched: list[str] = []
    for p in candidates:
        raw = p.read_text(encoding="utf-8", errors="replace")
        lines = raw.splitlines()
        kept = [ln for ln in lines if needle not in ln.lower()]
        diff = len(lines) - len(kept)
        if diff > 0:
            _write_atomic(p, "\n".join(kept).rstrip() + "\n")
            total_removed += diff
            touched.append(p.name)
    return {"removed": total_removed, "files": touched}


def search_bot_memory(bot_id: str, query: str, max_hits: int = 12) -> list[dict[str, str]]:
    """Search across MEMORY.md and all topic files (matching filename, frontmatter aliases, and body)."""
    terms = [t.lower() for t in re.split(r"\s+", query.strip()) if len(t) >= 2]
    if not terms:
        return []
    root = bot_workspace_dir(bot_id)
    hits: list[dict[str, str]] = []
    for p in sorted(root.glob("*.md"), key=lambda x: (0 if x.name == "MEMORY.md" else 1, x.name)):
        if p.name.upper() in ("SOUL.MD", "RULES.MD"):
            continue
        text = p.read_text(encoding="utf-8", errors="replace")
        text, _ = prune_expired_lines(text)
        hdr = parse_topic_header(text)
        meta_blob = f"{p.name} {hdr['title']} {hdr['description']} {' '.join(hdr['aliases'])}".lower()
        meta_match = any(t in meta_blob for t in terms)
        matched_lines = [ln.strip() for ln in text.splitlines() if ln.strip() and any(t in ln.lower() for t in terms)]
        if matched_lines:
            for ln in matched_lines[:4]:
                hits.append({"file": p.name, "snippet": ln[:240]})
                if len(hits) >= max_hits:
                    return hits
        elif meta_match:
            hits.append({"file": p.name, "snippet": f"[topic match] {hdr['title'] or p.name}"})
            if len(hits) >= max_hits:
                return hits
    return hits


def delete_bot_file(bot_id: str, filename: str) -> bool:
    root = bot_workspace_dir(bot_id)
    safe_name = sanitize_filename(filename)
    if safe_name.upper() in CORE_FILES:
        return False
    target = root / safe_name
    if target.exists():
        target.unlink()
        return True
    return False
