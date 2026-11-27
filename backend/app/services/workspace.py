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
    files: list[dict[str, str]] = []
    for p in sorted(root.glob("*.md"), key=lambda x: (x.name != "SOUL.md", x.name != "MEMORY.md", x.name)):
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
    if safe_name.upper() in ("SOUL.MD", "MEMORY.MD"):
        return False
    target = root / safe_name
    if target.exists():
        target.unlink()
        return True
    return False
