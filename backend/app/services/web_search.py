"""Multi-provider async web search service (DuckDuckGo, Tavily, Brave, Serper, SearXNG)."""

import html
import re
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

import httpx


def _strip_tags(raw: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", raw or "")).strip()


async def _search_duckduckgo(query: str, max_results: int) -> list[dict[str, str]]:
    """Free zero-key search via DuckDuckGo HTML endpoint."""
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
        ),
        "Accept-Language": "en-US,en;q=0.9,ru;q=0.8",
    }
    async with httpx.AsyncClient(timeout=15.0, follow_redirects=True, headers=headers) as client:
        resp = await client.post("https://html.duckduckgo.com/html/", data={"q": query})
        resp.raise_for_status()
        body = resp.text

    results: list[dict[str, str]] = []
    # Match result links and snippets from DuckDuckGo HTML markup
    blocks = re.findall(
        r'<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)</a>[\s\S]*?(?:<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)</a>|<div[^>]*class="result__snippet"[^>]*>([\s\S]*?)</div>)',
        body,
    )
    for raw_href, raw_title, snip1, snip2 in blocks:
        href = html.unescape(raw_href)
        if "duckduckgo.com/l/?" in href:
            qs = parse_qs(urlparse(href).query)
            if "uddg" in qs and qs["uddg"]:
                href = unquote(qs["uddg"][0])
        elif href.startswith("//"):
            href = "https:" + href
        title = _strip_tags(raw_title)
        snippet = _strip_tags(snip1 or snip2)
        if title and href.startswith("http"):
            results.append({"title": title, "url": href, "snippet": snippet})
        if len(results) >= max_results:
            break
    return results


async def _search_tavily(query: str, api_key: str, max_results: int) -> list[dict[str, str]]:
    if not api_key:
        raise ValueError("Tavily API key is not configured in Settings -> System -> Web Search.")
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.post(
            "https://api.tavily.com/search",
            json={
                "api_key": api_key,
                "query": query,
                "max_results": max_results,
                "include_answer": False,
            },
        )
        resp.raise_for_status()
        data = resp.json()
    return [
        {
            "title": str(r.get("title", "")),
            "url": str(r.get("url", "")),
            "snippet": str(r.get("content", ""))[:400],
        }
        for r in (data.get("results") or [])[:max_results]
    ]


async def _search_brave(query: str, api_key: str, max_results: int) -> list[dict[str, str]]:
    if not api_key:
        raise ValueError("Brave Search API key is not configured in Settings -> System -> Web Search.")
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.get(
            "https://api.search.brave.com/res/v1/web/search",
            params={"q": query, "count": max_results},
            headers={"Accept": "application/json", "X-Subscription-Token": api_key},
        )
        resp.raise_for_status()
        data = resp.json()
    web = (data.get("web") or {}).get("results") or []
    return [
        {
            "title": str(r.get("title", "")),
            "url": str(r.get("url", "")),
            "snippet": str(r.get("description", ""))[:400],
        }
        for r in web[:max_results]
    ]


async def _search_serper(query: str, api_key: str, max_results: int) -> list[dict[str, str]]:
    if not api_key:
        raise ValueError("Serper (Google) API key is not configured in Settings -> System -> Web Search.")
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.post(
            "https://google.serper.dev/search",
            json={"q": query, "num": max_results},
            headers={"X-API-KEY": api_key, "Content-Type": "application/json"},
        )
        resp.raise_for_status()
        data = resp.json()
    return [
        {
            "title": str(r.get("title", "")),
            "url": str(r.get("link", "")),
            "snippet": str(r.get("snippet", ""))[:400],
        }
        for r in (data.get("organic") or [])[:max_results]
    ]


async def _search_searxng(query: str, base_url: str, api_key: str, max_results: int) -> list[dict[str, str]]:
    url = (base_url or "").strip().rstrip("/")
    if not url:
        raise ValueError("SearXNG Base URL is not configured in Settings -> System -> Web Search.")
    endpoint = url if url.endswith("/search") else f"{url}/search"
    headers: dict[str, str] = {"Accept": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.get(
            endpoint,
            params={"q": query, "format": "json"},
            headers=headers,
        )
        resp.raise_for_status()
        data = resp.json()
    return [
        {
            "title": str(r.get("title", "")),
            "url": str(r.get("url", "")),
            "snippet": str(r.get("content", ""))[:400],
        }
        for r in (data.get("results") or [])[:max_results]
    ]


async def run_web_search(
    provider: str,
    query: str,
    api_key: str = "",
    base_url: str = "",
    max_results: int = 6,
) -> str:
    """Execute a web search using the configured provider and return formatted results."""
    prov = (provider or "duckduckgo").strip().lower()
    limit = max(1, min(12, int(max_results or 6)))
    try:
        if prov == "tavily":
            items = await _search_tavily(query, api_key, limit)
        elif prov == "brave":
            items = await _search_brave(query, api_key, limit)
        elif prov == "serper":
            items = await _search_serper(query, api_key, limit)
        elif prov == "searxng":
            items = await _search_searxng(query, base_url, api_key, limit)
        else:
            items = await _search_duckduckgo(query, limit)
    except Exception as exc:
        return f"Web search ({prov}) failed: {type(exc).__name__}: {exc}"

    if not items:
        return f"Web search ({prov}) returned no results for: {query}"

    lines = [f"Search results ({prov}) for: {query}\n"]
    for i, it in enumerate(items, 1):
        lines.append(f"{i}. **{it['title']}**\n   {it['url']}\n   {it['snippet']}")
    return "\n\n".join(lines)
