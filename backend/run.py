"""Backend launcher ensuring ProactorEventLoop on Windows for subprocesses & Playwright."""

import asyncio
import sys
import uvicorn

from app.config import settings

if sys.platform.startswith("win"):
    asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())


if __name__ == "__main__":
    uvicorn.run(
        "app.main:app",
        host=settings.host,
        port=settings.port,
        loop="asyncio",
    )
