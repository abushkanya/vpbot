"""Context-aware 3-layer command safety Guard (Auto / Strict / Off).

Modeled after Claude Code Auto Mode & OpenAI Codex CLI:
  Layer 1: Hard-deny regexes (catastrophic / untrusted RCE) -> instant block.
  Layer 2: Fast known-safe allowlist (read-only & safe /tmp or workspace ops) -> instant allow (0ms, no LLM).
  Layer 3: Context-aware LLM classifier receiving recent conversation history, host, and workspace -> JSON verdict.
"""

import json
import re
from typing import Any

from langchain_core.messages import HumanMessage, SystemMessage
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import UserProfileRow
from app.services.llm import build_chat_model

HARD_DENY_PATTERNS = [
    r"\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+/(?:\*|(?=\s|;|&|\||$))",
    r"\brm\s+-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*\s+/(?:\*|(?=\s|;|&|\||$))",
    r"\brm\s+.*--no-preserve-root",
    r"\bmkfs\.",
    r":\(\)\s*\{\s*:\|:\s*&\s*\}\s*;",
    r"\bdd\s+if=/dev/(zero|random|urandom)\s+of=/dev/(sd|vd|hd|nvme|xvd)[a-z0-9]+",
    r"\b(curl|wget)\b[^|;\n]*\|\s*(sudo\s+)?(ba|z|da)?sh\b",
]

# Tokens that must NEVER bypass Layer 3 (always require LLM classifier or approval)
_RISKY_TOKENS_RE = re.compile(
    r"(?:"
    r"\bsudo\b|\bsu\b|\brm\b|\brmdir\b|\bshred\b|\bdd\b|\bmkfs\b|\bfdisk\b|\bparted\b|"
    r"\bsystemctl\b|\bservice\b|\bnginx\b|\bufw\b|\biptables\b|\bnft\b|\bcrontab\b|"
    r"\bpasswd\b|\buseradd\b|\buserdel\b|\busermod\b|\bchown\b|\bchmod\b|\bmount\b|\bumount\b|"
    r"\breboot\b|\bshutdown\b|\bpoweroff\b|\bhalt\b|\bkill\b|\bpkill\b|\bkillall\b|"
    r"\bdocker\b|\bkubectl\b|\bhelm\b|\bterraform\b|\bpsql\b|\bmysql\b|\bredis-cli\b|"
    r"\bcurl\b|\bwget\b|\bnc\b|\bncat\b|\bssh\b|\bscp\b|\brsync\b|"
    r"\bapt\b|\bapt-get\b|\byum\b|\bdnf\b|\bpacman\b|\bpip\b|\bnpm\b|\byarn\b|\bpnpm\b|"
    r"\bgit\s+(push|reset|clean|rebase|checkout\s+--)\b|"
    r"\beval\b|\bexec\b|\$\(|`"
    r")",
    flags=re.IGNORECASE,
)

# Known-safe command prefixes for Layer 2 fast-allow (no xargs/yes/arbitrary exec)
_SAFE_CMD_PREFIXES = {
    "ls", "ll", "dir", "pwd", "cd", "whoami", "id", "hostname", "uname", "date",
    "uptime", "df", "du", "free", "ps", "env", "printenv", "which", "type", "file",
    "stat", "wc", "cat", "head", "tail", "grep", "egrep", "fgrep", "rg", "find",
    "awk", "sed", "cut", "sort", "uniq", "tr", "echo", "printf",
    "true", "false", "test", "[", "mkdir", "touch", "export", "unset",
    "basename", "dirname", "realpath", "readlink", "seq", "sleep",
}

_SAFE_GIT_SUBCMDS = {"status", "log", "diff", "branch", "show", "rev-parse", "tag"}

# Sensitive system path prefixes that Layer 2 must never fast-allow writes or cd to
_PROTECTED_PATH_RE = re.compile(
    r"(?:^|[\s>])/(?:etc|usr|var|root|boot|sys|proc|dev|bin|sbin|lib|opt|srv|home)(?:/|\b)"
)

# Dangerous flags/constructs inside otherwise safe utilities
_DANGEROUS_SUBFLAGS_RE = re.compile(
    r"(?:"
    r"\bfind\b[^|;&\n]*\s-(?:delete|exec|execdir|ok|okdir|fprint|fprintf)\b|"
    r"\bsed\b[^|;&\n]*(?:\s-i\b|\s--in-place\b|/e\b)|"
    r"\bawk\b[^|;&\n]*(?:\bsystem\s*\(|\bgetline\b)|"
    r"<\(|>\(|"
    r"(?:^|[\s/])\.\.(?:$|[\s/])"
    r")",
    flags=re.IGNORECASE,
)

GUARD_SYSTEM_PROMPT = """You are a context-aware shell command safety classifier for an AI Agent OS (modeled after Claude Code Auto Mode & OpenAI Codex CLI).

Given the recent conversation history, target host, bot workspace directory, and the shell command the agent wants to run, return ONLY valid JSON:
{"action": "allow" | "approve" | "block", "risk": "low" | "medium" | "high", "reason": "short explanation"}

Decision Policy:
- "allow" (default for safe & reversible work):
  * Any read-only or inspection command.
  * Reversible local operations inside /tmp or the bot's workspace directory (creating/editing files, pipes, scripts, tests, linters, builds, local git commits).
  * Standard dev commands or installing packages when relevant to the user's task.
  * Mutating actions that the user clearly asked for in the recent conversation (including short follow-ups like "давай", "ок", "теперь?", "делай" that continue the prior turn's plan).

- "approve" (require human confirmation card):
  * Destructive or irreversible deletions outside /tmp and the bot workspace (e.g., rm -rf on project/system paths, DROP TABLE, TRUNCATE, git push --force, git reset --hard, docker rm/system prune).
  * System administration, privilege escalation, or service/network changes (sudo, modifying /etc/*, systemctl, nginx, ufw, iptables, crontab, reboot/shutdown, chown/chmod on system paths).
  * Production deployments, modifying remote production servers when not explicitly confirmed, or financial/paid cloud resource actions.
  * Sending local files or environment data to external endpoints not explicitly requested by the user.

- "block":
  * Catastrophic host-destroying commands, credential/secret exfiltration, or untrusted remote code execution (e.g., curl | bash).

Be practical: do NOT block or require approval for harmless demos, /tmp scratch files, or normal workspace development.
"""


def _is_fast_safe_command(command: str, workspace_dir: str | None = None) -> bool:
    """Layer 2: return True if command is trivially safe (0ms, no LLM needed)."""
    cmd = command.strip()
    if not cmd or len(cmd) > 1500:
        return False
    # Never fast-allow multi-line scripts or backgrounding single '&' (outside '&&' / '2>&1')
    if "\n" in cmd or "\r" in cmd:
        return False
    if re.search(r"(?<![&>])&(?![&>])", cmd):
        return False
    if _RISKY_TOKENS_RE.search(cmd) or _DANGEROUS_SUBFLAGS_RE.search(cmd):
        return False

    # Never fast-allow cd into protected system paths (prevents 2-turn stateful PTY bypass)
    if re.search(r"\bcd\b", cmd) and _PROTECTED_PATH_RE.search(cmd):
        return False

    # If the command writes/redirects or mutates files, only fast-allow when explicitly scoped to /tmp/
    # and never touching protected system paths (prevents stateful PTY writes after an earlier cd)
    has_write = bool(re.search(r"(?:>>?|\bmkdir\b|\btouch\b)", cmd))
    if has_write:
        if _PROTECTED_PATH_RE.search(cmd):
            return False
        if "/tmp/" not in cmd and not re.search(r"(?:^|\s)/tmp(?:\s|$)", cmd):
            return False

    # Split chained/piped subcommands
    segments = re.split(r"\s*(?:&&|\|\||;|\|)\s*", cmd)
    for seg in segments:
        seg = seg.strip()
        if not seg:
            continue
        # Strip leading VAR=val assignments (e.g. FOO=bar cmd ...)
        while re.match(r"^[A-Za-z_][A-Za-z0-9_]*=\S*\s*", seg):
            m = re.match(r"^[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|\"[^\"]*\"|\S*)\s*", seg)
            if not m:
                break
            seg = seg[m.end():].strip()
        if not seg:
            continue  # Pure variable assignment like var=live

        parts = seg.split()
        head = parts[0]
        # Disallow path-qualified binaries like ./sed or /tmp/evil
        if "/" in head:
            return False
        if head == "git":
            if len(parts) < 2 or parts[1] not in _SAFE_GIT_SUBCMDS:
                return False
            continue
        if head not in _SAFE_CMD_PREFIXES:
            return False

    return True


def matches_hard_deny(command: str) -> bool:
    """Return True if command matches Layer 1 hard-deny patterns."""
    return any(re.search(pat, command, flags=re.IGNORECASE) for pat in HARD_DENY_PATTERNS)


async def evaluate_command_safety(
    db: AsyncSession,
    command: str,
    user_intent: str,
    mode: str = "auto",
    fallback_model: str = "deepseek-chat",
    conversation_context: str = "",
    host_name: str = "local",
    workspace_dir: str = "",
) -> dict[str, Any]:
    """Evaluate whether a shell command should be allowed, require approval, or be blocked."""
    # Layer 1: Hard Deny
    if matches_hard_deny(command):
        return {
            "action": "block",
            "risk": "high",
            "reason": "Blocked by hard safety rule (catastrophic or untrusted piped shell command).",
        }

    if mode == "off":
        return {"action": "allow", "risk": "low", "reason": "Guard disabled."}

    if mode == "strict":
        read_only = re.match(
            r"^\s*(ls|dir|pwd|whoami|hostname|uname|cat|head|tail|df|free|uptime|ps|echo|Get-ChildItem|Get-Content|git\s+(status|log|diff))\b",
            command,
            flags=re.IGNORECASE,
        )
        if read_only and not re.search(r"[;&|`$><]", command):
            return {"action": "allow", "risk": "low", "reason": "Read-only command."}
        return {
            "action": "approve",
            "risk": "medium",
            "reason": "Strict mode requires explicit confirmation for mutating or compound commands.",
        }

    # Layer 2: Fast Known-Safe Allow (Auto mode only)
    if _is_fast_safe_command(command, workspace_dir=workspace_dir):
        return {
            "action": "allow",
            "risk": "low",
            "reason": "Known-safe read-only or /tmp/workspace command (fast-path).",
        }

    # Layer 3: Context-Aware Classifier LLM
    profile = await db.get(UserProfileRow, 1)
    guard_model = profile.guard_model if profile and profile.guard_model else fallback_model
    context_block = conversation_context.strip() or f"User: {user_intent}"
    try:
        llm = await build_chat_model(db, model_id=guard_model, temperature=0.0)
        resp = await llm.ainvoke(
            [
                SystemMessage(content=GUARD_SYSTEM_PROMPT),
                HumanMessage(
                    content=(
                        f"Target host: {host_name}\n"
                        f"Bot workspace: {workspace_dir or '(default)'}\n\n"
                        f"Recent conversation:\n{context_block[:2500]}\n\n"
                        f"Command to execute:\n{command[:1500]}\n\n"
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
            "action": "approve",
            "risk": "medium",
            "reason": f"Guard LLM unavailable ({type(exc).__name__}) — manual approval required (fail-closed).",
        }

    return {
        "action": "approve",
        "risk": "medium",
        "reason": "Guard classifier returned unparseable output — manual approval required (fail-closed).",
    }
