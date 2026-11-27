"""Filesystem management for per-bot markdown files (SOUL.md, MEMORY.md, topic files)."""

from datetime import datetime
from pathlib import Path

from app.config import settings


def sanitize_filename(name: str) -> str:
    clean = Path(name).name.strip()
    if not clean.lower().endswith(".md"):
        clean = f"{clean}.md"
    return clean


def bot_workspace_dir(bot_id: str) -> Path:
    safe_id = "".join(ch for ch in bot_id if ch.isalnum() or ch in ("-", "_")) or "bot"
    path = settings.bots_dir / safe_id
    path.mkdir(parents=True, exist_ok=True)
    return path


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
    """Build a compact index of topic .md files (excluding SOUL/RULES/MEMORY) for the system prompt."""
    core = {"SOUL.MD", "RULES.MD", "MEMORY.MD"}
    root = bot_workspace_dir(bot_id)
    lines: list[str] = []
    total = 0
    for p in sorted(root.glob("*.md"), key=lambda x: x.name):
        if p.name.upper() in core:
            continue
        text = p.read_text(encoding="utf-8", errors="replace")
        summary = ""
        for raw_line in text.splitlines():
            stripped = raw_line.strip().lstrip("#").strip()
            if stripped and stripped != "---":
                summary = stripped[:120]
                break
        entry = f"- {p.name}" + (f": {summary}" if summary else "")
        if total + len(entry) + 1 > max_chars:
            lines.append("- ...(more topic files available via list_my_files)")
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


def write_bot_file(bot_id: str, filename: str, content: str) -> dict[str, str]:
    root = bot_workspace_dir(bot_id)
    safe_name = sanitize_filename(filename)
    target = root / safe_name
    target.write_text(content, encoding="utf-8")
    return {
        "name": safe_name,
        "path": str(target),
        "updatedAt": datetime.now().strftime("%H:%M"),
        "content": content,
    }


def delete_bot_file(bot_id: str, filename: str) -> bool:
    root = bot_workspace_dir(bot_id)
    safe_name = sanitize_filename(filename)
    if safe_name.upper() in ("SOUL.MD", "RULES.MD", "MEMORY.MD"):
        return False
    target = root / safe_name
    if target.exists():
        target.unlink()
        return True
    return False
