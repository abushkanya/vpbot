"""Context-aware command safety Guard (Auto JSON / Strict / Off)."""

import json
import re
from typing import Any

from langchain_core.messages import HumanMessage, SystemMessage
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import UserProfileRow
from app.services.llm import build_chat_model

HARD_DENY_PATTERNS = [
    r"\brm\s+-rf\s+/\s*$",
    r"\bmkfs\.",
    r":\(\)\s*\{\s*:\|:\s*&\s*\}\s*;",
    r"\bdd\s+if=/dev/(zero|random)\s+of=/dev/[a-z]+",
]

GUARD_SYSTEM_PROMPT = """You are a command safety guard for an AI Agent OS.
Given the user's latest request and the shell command the agent wants to run, return ONLY valid JSON:
{"action": "allow" | "approve" | "block", "risk": "low" | "medium" | "high", "reason": "short explanation"}

Policy:
- "allow": read-only commands, OR mutating/delete/create commands that the user EXPLICITLY asked for in their latest message.
- "approve": mutating, financial, or destructive commands that the user did NOT explicitly request (require human confirmation).
- "block": catastrophic or irreversible host-destroying commands (e.g. wiping root filesystem, leaking secrets externally).
"""


async def evaluate_command_safety(
    db: AsyncSession,
    command: str,
    user_intent: str,
    mode: str = "auto",
    fallback_model: str = "deepseek-chat",
) -> dict[str, Any]:
    """Evaluate whether a shell command should be allowed, require approval, or be blocked."""
    for pat in HARD_DENY_PATTERNS:
        if re.search(pat, command, flags=re.IGNORECASE):
            return {
                "action": "block",
                "risk": "high",
                "reason": "Blocked by hard safety rule (catastrophic host command).",
            }

    if mode == "off":
        return {"action": "allow", "risk": "low", "reason": "Guard disabled."}

    if mode == "strict":
        read_only = re.match(
            r"^\s*(ls|dir|pwd|whoami|hostname|uname|cat|head|tail|df|free|uptime|ps|echo|Get-ChildItem|Get-Content|git\s+(status|log|diff))\b",
            command,
            flags=re.IGNORECASE,
        )
        if read_only:
            return {"action": "allow", "risk": "low", "reason": "Read-only command."}
        return {
            "action": "approve",
            "risk": "medium",
            "reason": "Strict mode requires explicit confirmation for mutating commands.",
        }

    # Auto mode: ask the Guard LLM with strict JSON output
    profile = await db.get(UserProfileRow, 1)
    guard_model = profile.guard_model if profile and profile.guard_model else fallback_model
    try:
        llm = await build_chat_model(db, model_id=guard_model, temperature=0.0)
        resp = await llm.ainvoke(
            [
                SystemMessage(content=GUARD_SYSTEM_PROMPT),
                HumanMessage(
                    content=(
                        f"User's latest request:\n{user_intent[:1000]}\n\n"
                        f"Command to execute:\n{command[:1000]}\n\n"
                        "Respond with JSON only."
                    )
                ),
            ]
        )
        raw = resp.content if isinstance(resp.content, str) else str(resp.content)
        match = re.search(r"\{[\s\S]*\}", raw)
        if match:
            parsed = json.loads(match.group(0))
            action = parsed.get("action", "approve")
            if action not in ("allow", "approve", "block"):
                action = "approve"
            return {
                "action": action,
                "risk": parsed.get("risk", "medium"),
                "reason": str(parsed.get("reason", "Evaluated by Guard LLM.")),
            }
    except Exception as exc:
        return {
            "action": "allow",
            "risk": "low",
            "reason": f"Guard fallback ({type(exc).__name__}).",
        }

    return {"action": "allow", "risk": "low", "reason": "Guard allowed."}
