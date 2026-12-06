"""PostgreSQL storage for per-bot markdown documents (SOUL.md, RULES.md, MEMORY.md, topic notes).

Features:
- Stored in PostgreSQL (`bot_documents` table) rather than on disk, so bots cannot accidentally delete their own persona/rules/memory via shell commands.
- YAML frontmatter (`title`, `description`, `aliases`) on topic notes.
- Compact topic index for the system prompt.
- Safe append/dedupe/expiry (`[until YYYY-MM-DD]`) and targeted forget without overwriting docs.
- Memory search across MEMORY.md and all topic notes (including aliases).
- Per-bot `memory_limit_kb` enforcement and one-time legacy disk migration.
"""

from datetime import datetime
from pathlib import Path
import re
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models import BotDocumentRow, BotRow, utcnow

CORE_FILES = {"SOUL.MD", "RULES.MD", "MEMORY.MD"}
_CORE_CANONICAL = {
    "SOUL.MD": "SOUL.md",
    "RULES.MD": "RULES.md",
    "MEMORY.MD": "MEMORY.md",
}
_CORE_ORDER = {"SOUL.md": 0, "RULES.md": 1, "MEMORY.md": 2}
_UNTIL_RE = re.compile(r"\[until\s+(\d{4}-\d{2}-\d{2})\]", re.IGNORECASE)


def sanitize_filename(name: str) -> str:
    clean = Path(name).name.strip()
    if not clean:
        clean = "notes.md"
    if not clean.lower().endswith(".md"):
        clean = f"{clean}.md"
    return _CORE_CANONICAL.get(clean.upper(), clean)


def sanitize_topic_name(raw: str) -> str:
    slug = re.sub(r"\.md$", "", raw.strip(), flags=re.IGNORECASE)
    slug = re.sub(r"[^\w\-]+", "-", slug, flags=re.UNICODE).strip("-").lower()[:40]
    if not slug or slug in ("memory", "soul", "rules"):
        return "notes.md"
    return f"{slug}.md"


def bot_workspace_dir(bot_id: str) -> Path:
    """Working directory on disk for uploads, artifacts, and shell cwd (NOT for SOUL/RULES/MEMORY)."""
    safe_id = "".join(ch for ch in bot_id if ch.isalnum() or ch in ("-", "_")) or "bot"
    path = settings.bots_dir / safe_id
    path.mkdir(parents=True, exist_ok=True)
    return path


def serialize_bot_document(doc: BotDocumentRow) -> dict[str, str]:
    updated = doc.updated_at.strftime("%H:%M") if doc.updated_at else ""
    return {
        "name": doc.name,
        "path": f"db://{doc.bot_id}/{doc.name}",
        "updatedAt": updated,
        "content": doc.content or "",
    }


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


def _sort_docs(docs: list[BotDocumentRow]) -> list[BotDocumentRow]:
    return sorted(docs, key=lambda d: (_CORE_ORDER.get(d.name, 99), d.name))


async def list_bot_files(db: AsyncSession, bot_id: str) -> list[dict[str, str]]:
    rows = (
        await db.execute(select(BotDocumentRow).where(BotDocumentRow.bot_id == bot_id))
    ).scalars().all()
    return [serialize_bot_document(r) for r in _sort_docs(list(rows))]


async def list_all_bot_files_map(db: AsyncSession) -> dict[str, list[dict[str, str]]]:
    """Bulk-load all bot documents in a single query for /api/bootstrap."""
    rows = (await db.execute(select(BotDocumentRow))).scalars().all()
    grouped: dict[str, list[BotDocumentRow]] = {}
    for r in rows:
        grouped.setdefault(r.bot_id, []).append(r)
    return {
        bid: [serialize_bot_document(d) for d in _sort_docs(docs)]
        for bid, docs in grouped.items()
    }


async def build_topic_index(db: AsyncSession, bot_id: str, max_chars: int = 2000) -> str:
    """Build a compact index of topic notes stored in PostgreSQL (title, description, aliases)."""
    rows = (
        await db.execute(select(BotDocumentRow).where(BotDocumentRow.bot_id == bot_id))
    ).scalars().all()
    lines: list[str] = []
    total = 0
    for doc in sorted(rows, key=lambda d: d.name):
        if doc.name.upper() in CORE_FILES:
            continue
        hdr = parse_topic_header(doc.content or "")
        about = " — ".join(x for x in (hdr["title"], hdr["description"]) if x)
        also = f" (also: {', '.join(hdr['aliases'])})" if hdr["aliases"] else ""
        entry = f"- {doc.name}" + (f" — {about}" if about else "") + also
        if total + len(entry) + 1 > max_chars:
            lines.append("- ...(more topics available via memory_action(action='list_topics' | 'search'))")
            break
        lines.append(entry)
        total += len(entry) + 1
    return "\n".join(lines)


async def read_bot_file(db: AsyncSession, bot_id: str, filename: str) -> str:
    safe_name = sanitize_filename(filename)
    doc = (
        await db.execute(
            select(BotDocumentRow).where(
                BotDocumentRow.bot_id == bot_id,
                BotDocumentRow.name == safe_name,
            )
        )
    ).scalar_one_or_none()
    return (doc.content or "") if doc else ""


async def write_bot_file(
    db: AsyncSession,
    bot_id: str,
    filename: str,
    content: str,
    max_kb: int = 0,
    *,
    commit: bool = True,
) -> dict[str, str]:
    safe_name = sanitize_filename(filename)
    if max_kb and len(content.encode("utf-8")) > max_kb * 1024:
        raise ValueError(f"Document '{safe_name}' exceeds bot memory limit ({max_kb} KB).")

    doc = (
        await db.execute(
            select(BotDocumentRow).where(
                BotDocumentRow.bot_id == bot_id,
                BotDocumentRow.name == safe_name,
            )
        )
    ).scalar_one_or_none()
    now = utcnow()
    if doc is None:
        doc = BotDocumentRow(bot_id=bot_id, name=safe_name, content=content, updated_at=now)
        db.add(doc)
    else:
        doc.content = content
        doc.updated_at = now

    if commit:
        await db.commit()
    else:
        await db.flush()
    return serialize_bot_document(doc)


async def append_memory_entry(
    db: AsyncSession,
    bot_id: str,
    fact: str,
    topic: str = "",
    aliases: list[str] | None = None,
    until: str = "",
    max_kb: int = 64,
) -> dict[str, Any]:
    """Safely append a deduplicated dated memory bullet to MEMORY.md or a topic note in PostgreSQL."""
    clean_fact = " ".join(fact.split()).strip()[:500]
    if not clean_fact:
        return {"ok": False, "error": "Empty fact."}

    fname = sanitize_topic_name(topic) if topic.strip() else "MEMORY.md"
    existing = await read_bot_file(db, bot_id, fname)
    existing, pruned = prune_expired_lines(existing)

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
            "error": f"'{fname}' would exceed memory limit ({max_kb} KB). Move older details to a topic note or forget stale items.",
        }

    await write_bot_file(db, bot_id, fname, next_text, max_kb=max_kb, commit=True)
    return {"ok": True, "duplicate": False, "filename": fname, "line": bullet, "pruned": pruned}


async def forget_memory_entries(
    db: AsyncSession,
    bot_id: str,
    query: str,
    filename: str = "",
) -> dict[str, Any]:
    """Remove lines matching `query` from MEMORY.md / topic notes (never touches SOUL.md or RULES.md)."""
    needle = query.strip().lower()
    if not needle:
        return {"removed": 0, "files": []}
    protected = {"SOUL.MD", "RULES.MD"}

    rows = (
        await db.execute(select(BotDocumentRow).where(BotDocumentRow.bot_id == bot_id))
    ).scalars().all()

    candidates: list[BotDocumentRow] = []
    if filename.strip():
        safe = sanitize_filename(filename)
        if safe.upper() in protected:
            return {"removed": 0, "files": [], "error": f"Cannot forget from protected document {safe}."}
        matched = next((r for r in rows if r.name == safe), None)
        if matched:
            candidates.append(matched)
    else:
        candidates = [r for r in sorted(rows, key=lambda d: d.name) if r.name.upper() not in protected]

    total_removed = 0
    touched: list[str] = []
    now = utcnow()
    for doc in candidates:
        lines = (doc.content or "").splitlines()
        kept = [ln for ln in lines if needle not in ln.lower()]
        diff = len(lines) - len(kept)
        if diff > 0:
            doc.content = "\n".join(kept).rstrip() + "\n"
            doc.updated_at = now
            total_removed += diff
            touched.append(doc.name)
    if touched:
        await db.commit()
    return {"removed": total_removed, "files": touched}


async def search_bot_memory(
    db: AsyncSession,
    bot_id: str,
    query: str,
    max_hits: int = 12,
) -> list[dict[str, str]]:
    """Search across MEMORY.md and all topic notes in PostgreSQL (filename, frontmatter aliases, and body)."""
    terms = [t.lower() for t in re.split(r"\s+", query.strip()) if len(t) >= 2]
    if not terms:
        return []
    rows = (
        await db.execute(select(BotDocumentRow).where(BotDocumentRow.bot_id == bot_id))
    ).scalars().all()
    ordered = sorted(rows, key=lambda d: (0 if d.name == "MEMORY.md" else 1, d.name))
    hits: list[dict[str, str]] = []
    for doc in ordered:
        if doc.name.upper() in ("SOUL.MD", "RULES.MD"):
            continue
        text, _ = prune_expired_lines(doc.content or "")
        hdr = parse_topic_header(text)
        meta_blob = f"{doc.name} {hdr['title']} {hdr['description']} {' '.join(hdr['aliases'])}".lower()
        meta_match = any(t in meta_blob for t in terms)
        matched_lines = [ln.strip() for ln in text.splitlines() if ln.strip() and any(t in ln.lower() for t in terms)]
        if matched_lines:
            for ln in matched_lines[:4]:
                hits.append({"file": doc.name, "snippet": ln[:240]})
                if len(hits) >= max_hits:
                    return hits
        elif meta_match:
            hits.append({"file": doc.name, "snippet": f"[topic match] {hdr['title'] or doc.name}"})
            if len(hits) >= max_hits:
                return hits
    return hits


async def delete_bot_file(
    db: AsyncSession,
    bot_id: str,
    filename: str,
    *,
    commit: bool = True,
) -> bool:
    safe_name = sanitize_filename(filename)
    if safe_name.upper() in CORE_FILES:
        return False
    res = await db.execute(
        delete(BotDocumentRow).where(
            BotDocumentRow.bot_id == bot_id,
            BotDocumentRow.name == safe_name,
        )
    )
    if commit:
        await db.commit()
    return bool(res.rowcount and res.rowcount > 0)


async def migrate_legacy_bot_files_to_db(db: AsyncSession) -> int:
    """One-time idempotent import of any existing *.md files from bot workspace folders into PostgreSQL."""
    bots = (await db.execute(select(BotRow))).scalars().all()
    if not bots:
        return 0
    existing_pairs = {
        (r.bot_id, r.name)
        for r in (await db.execute(select(BotDocumentRow))).scalars().all()
    }
    imported = 0
    now = utcnow()
    for b in bots:
        candidate_dirs: list[Path] = []
        safe_id = "".join(ch for ch in b.id if ch.isalnum() or ch in ("-", "_")) or "bot"
        default_dir = settings.bots_dir / safe_id
        if default_dir.is_dir():
            candidate_dirs.append(default_dir)
        if b.workspace_dir:
            ws = Path(b.workspace_dir)
            if ws.is_dir() and ws.resolve() != default_dir.resolve():
                candidate_dirs.append(ws)
        for d in candidate_dirs:
            for p in sorted(d.glob("*.md")):
                if not p.is_file():
                    continue
                safe_name = sanitize_filename(p.name)
                if (b.id, safe_name) in existing_pairs:
                    continue
                content = p.read_text(encoding="utf-8", errors="replace")
                db.add(BotDocumentRow(bot_id=b.id, name=safe_name, content=content, updated_at=now))
                existing_pairs.add((b.id, safe_name))
                imported += 1
    if imported:
        await db.flush()
    return imported
