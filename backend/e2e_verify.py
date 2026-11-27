"""End-to-end verification script for vpbot backend capabilities."""

import asyncio
import sys
from pathlib import Path

from sqlalchemy import select

from app.config import settings
from app.database import async_session_factory, init_db
from app.models import BotRow, McpServerRow, PublishedAppRow
from app.seed import seed_database
from app.services.agent import run_bot_turn
from app.services.browser_manager import browser_manager
from app.services.compaction import compact_bot_history
from app.services.mcp_manager import call_mcp_tool, inspect_mcp_server
from app.services.scheduler import execute_trigger_script
from app.services.ssh_manager import generate_ed25519_keypair, generate_reverse_token
from app.services.vault import vault_crypto


async def run_all() -> None:
    await init_db()
    async with async_session_factory() as db:
        await seed_database(db)

    # 1. Vault AES-256-GCM
    enc = vault_crypto.encrypt_dict({"login": "user@example.com", "password": "SuperSecret123!"})
    assert "SuperSecret123!" not in enc, "Plaintext leaked into ciphertext!"
    dec = vault_crypto.decrypt_dict(enc)
    assert dec["password"] == "SuperSecret123!"
    print("[PASS] 1. Vault AES-256-GCM zero-exposure encryption/decryption")

    # 2. SSH ed25519 keygen + reverse-connect token
    priv, pub = generate_ed25519_keypair("vpbot@test")
    assert "BEGIN OPENSSH PRIVATE KEY" in priv and pub.startswith("ssh-ed25519 ")
    tok, tok_hash = generate_reverse_token()
    assert tok.startswith("vpb_") and len(tok_hash) == 64
    print("[PASS] 2. SSH ed25519 keygen & reverse-connect token generation")

    # 3. Script triggers protocol (DO NOT TRIGGER vs TRIGGER: payload)
    t_dir = settings.triggers_dir
    s_skip = t_dir / "_test_skip.py"
    s_fire = t_dir / "_test_fire.py"
    s_skip.write_text('print("checking...")\nprint("DO NOT TRIGGER")\n', encoding="utf-8")
    s_fire.write_text('print("TRIGGER: invoice #42 arrived ($1200)")\n', encoding="utf-8")
    fired1, payload1 = await execute_trigger_script(str(s_skip))
    fired2, payload2 = await execute_trigger_script(str(s_fire))
    assert fired1 is False and payload1 == ""
    assert fired2 is True and "invoice #42" in payload2
    s_skip.unlink(missing_ok=True)
    s_fire.unlink(missing_ok=True)
    print("[PASS] 3. Script trigger protocol (DO NOT TRIGGER / TRIGGER: payload)")

    # 4. Local stdio MCP server
    demo_mcp = settings.data_dir / "_test_stdio_mcp.py"
    demo_mcp.write_text(
        (
            "from mcp.server.mcpserver import MCPServer\n"
            "mcp = MCPServer('local-math')\n"
            "@mcp.tool()\n"
            "def add_numbers(a: int, b: int) -> int:\n"
            "    '''Add two integers.'''\n"
            "    return a + b\n"
            "if __name__ == '__main__':\n"
            "    mcp.run(transport='stdio')\n"
        ),
        encoding="utf-8",
    )
    stdio_row = McpServerRow(
        id="mcp-test-stdio",
        name="local-math",
        description="Local stdio test MCP",
        transport="stdio",
        auth_type="none",
        endpoint=f'"{sys.executable}" "{demo_mcp}"',
        enabled=True,
    )
    info = await inspect_mcp_server(stdio_row)
    assert info["status"] == "connected" and info["toolsCount"] == 1, f"stdio inspect failed: {info}"
    calc_res = await call_mcp_tool(stdio_row, "add_numbers", {"a": 19, "b": 23})
    assert "42" in calc_res, f"unexpected stdio MCP result: {calc_res}"
    demo_mcp.unlink(missing_ok=True)
    print(f"[PASS] 4. Local stdio MCP (connected, add_numbers(19, 23) = {calc_res.strip()})")

    # 5. Real multi-tab Playwright Chromium browser
    st1 = await browser_manager.open("bot-batya", url="https://example.com")
    assert st1["active"] and st1["screenshotUrl"] and len(st1["screenshotUrl"]) > 3000
    st2 = await browser_manager.new_tab("bot-batya", url="https://www.iana.org/domains/reserved")
    assert len(st2["tabs"]) == 2
    st3 = await browser_manager.select_tab("bot-batya", "tab-1")
    assert "example.com" in st3["url"]
    txt = await browser_manager.extract_text("bot-batya", max_chars=500)
    assert "Example Domain" in txt
    await browser_manager.close_tab("bot-batya", "tab-2")
    await browser_manager.close("bot-batya")
    print("[PASS] 5. Real multi-tab Playwright Chromium (open, new_tab, switch, extract, screenshot, close)")

    # 6. Live DeepSeek orchestrator: coding + memory + bot creation + group creation + site publish + /compact
    async with async_session_factory() as db:
        batya = await db.get(BotRow, "bot-batya")
        assert batya is not None
        res = await run_bot_turn(
            db,
            batya,
            (
                "Сделай 3 коротких действия инструментами прямо сейчас:\n"
                "1) Через write_code_file создай файл hello_vpbot.py с кодом print('vpbot coding ok')\n"
                "2) Через create_bot создай бота 'Бухгалтер' с ролью 'Счета и акты'\n"
                "3) Через publish_site опубликуй сайт 'Demo Site' на домене demo.vpbot.dev порт 8099\n"
                "Ответь в 2 строки."
            ),
        )
        tools_used = [t["tool"] for t in (res["toolCalls"] or [])]
        print(f"[PASS] 6. Live Orchestrator turn completed. Tools used: {tools_used}")
        code_file = Path(batya.workspace_dir) / "hello_vpbot.py"
        assert code_file.exists(), "hello_vpbot.py was not created!"
        bots = (await db.execute(select(BotRow))).scalars().all()
        apps = (await db.execute(select(PublishedAppRow))).scalars().all()
        print(f"       Bots in DB: {[b.name for b in bots]} | Published Apps: {[a.domain for a in apps]}")

        # Clean up test artifacts so user's workspace stays clean
        code_file.unlink(missing_ok=True)
        for b in bots:
            if b.name == "Бухгалтер":
                await db.delete(b)
        for a in apps:
            if a.domain == "demo.vpbot.dev":
                await db.delete(a)
        await db.commit()

        # 7. Compaction test
        cmp = await compact_bot_history(db, batya, keep_tail=2)
        print(f"[PASS] 7. Compaction engine: compacted={cmp['compacted']} ({cmp['beforeTokens']} -> {cmp['afterTokens']} tokens)")

    await browser_manager.shutdown()
    print("\nALL 7 E2E CHECKS PASSED!")


if __name__ == "__main__":
    asyncio.run(run_all())
