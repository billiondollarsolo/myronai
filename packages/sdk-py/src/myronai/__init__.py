"""MyronAI Python SDK — agent-native email API client.

Minimal, dependency-light typed client (httpx + websockets). Auth is a Bearer
API key. Designed for embedding in Python agents.

Usage:
    from myronai import MyronAIClient
    client = MyronAIClient(api_key=os.environ["MYRONAI_API_KEY"])
    inbox = await client.inboxes.create()
    await client.messages.send(inbox["id"], {"to": ["x@y.com"], "subject": "hi", "text": "hello"})
"""

from __future__ import annotations

import asyncio
import json
import os
import urllib.parse
from typing import Any

import httpx


class MyronAIError(Exception):
    def __init__(self, status: int, code: str, message: str, details: Any = None):
        super().__init__(f"{status} {code}: {message}")
        self.status = status
        self.code = code
        self.message = message
        self.details = details


_CODE_KEYWORDS = __import__("re").compile(
    r"\b(code|verification|otp|passcode|pin|one[- ]?time)\b", __import__("re").I
)


def _strip_html(html: str) -> str:
    import re

    html = re.sub(r"<script[\s\S]*?</script>", " ", html, flags=re.I)
    html = re.sub(r"<style[\s\S]*?</style>", " ", html, flags=re.I)
    html = re.sub(r"<[^>]+>", " ", html)
    return re.sub(r"\s+", " ", html)


def extract_verification_code(
    subject: str,
    text_body: str | None,
    html_body: str | None,
    code_regex: Any,
    require_digit: bool = True,
) -> str | None:
    """Extract a verification code preferring keyword-adjacent matches.

    Safe with groupless patterns (e.g. r"\\d{6}") — does not IndexError on group(1).
    """
    import re

    text_first = f"{subject} {text_body or ''}".strip()
    html_fallback = _strip_html(html_body) if html_body else ""
    for haystack in [h for h in (text_first, html_fallback) if h]:
        candidates: list[tuple[str, int]] = []
        for m in code_regex.finditer(haystack):
            # Prefer capture group 1 only when the pattern defines groups.
            if m.re.groups:
                code = m.group(1) if m.group(1) is not None else m.group(0)
            else:
                code = m.group(0)
            if require_digit and not re.search(r"\d", code):
                continue
            candidates.append((code, m.start()))
        if not candidates:
            continue
        best = candidates[0]
        best_dist = float("inf")
        for code, idx in candidates:
            window_start = max(0, idx - 40)
            window = haystack[window_start : idx + len(code) + 10]
            kw = _CODE_KEYWORDS.search(window)
            if kw:
                dist = abs(idx - window_start - kw.start())
                if dist < best_dist:
                    best_dist = dist
                    best = (code, idx)
        if best_dist < float("inf"):
            return best[0]
        return candidates[0][0]
    return None


class MyronAIClient:
    def __init__(
        self,
        api_key: str | None = None,
        base_url: str | None = None,
    ):
        self.api_key = api_key or os.environ.get("MYRONAI_API_KEY")
        if not self.api_key:
            raise ValueError("api_key required (or set MYRONAI_API_KEY env var)")
        self.base_url = (
            base_url or os.environ.get("MYRONAI_API_URL", "http://localhost:8787")
        ).rstrip("/")
        self._client = httpx.AsyncClient(
            headers={"Authorization": f"Bearer {self.api_key}", "Content-Type": "application/json"},
            timeout=30.0,
        )

    async def _req(self, method: str, path: str, *, json_body: Any = None, idempotency_key: str | None = None) -> Any:
        headers: dict[str, str] = {}
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key
        res = await self._client.request(method, f"{self.base_url}{path}", json=json_body, headers=headers)
        text = res.text
        body = json.loads(text) if text else None
        if res.status_code >= 400:
            err = (body or {}).get("error", {})
            raise MyronAIError(res.status_code, err.get("code", "unknown"), err.get("message", res.reason_phrase), err.get("details"))
        return body

    async def whoami(self) -> dict:
        return await self._req("GET", "/v1/whoami")

    @property
    def inboxes(self):
        return _Inboxes(self)

    @property
    def messages(self):
        return _Messages(self)

    @property
    def drafts(self):
        return _Drafts(self)

    @property
    def labels(self):
        return _Labels(self)

    async def wait_for_approval(self, draft_id: str, timeout_ms: int = 60_000) -> dict:
        """Poll a draft until it leaves pending_approval state or timeout."""
        import time

        start = time.monotonic()
        while (time.monotonic() - start) * 1000 < timeout_ms:
            draft = await self.drafts.get(draft_id)
            if draft["state"] != "pending_approval":
                return draft
            await asyncio.sleep(2)
        raise MyronAIError(408, "timeout", f"Draft {draft_id} still pending after {timeout_ms}ms")

    async def wait_for_code(
        self,
        inbox_id: str,
        from_domain: str | None = None,
        timeout_ms: int = 120_000,
        poll_interval_ms: int = 2000,
        pattern: str | None = None,
    ) -> dict:
        """Wait for a verification code to arrive in an inbox.

        Polls the inbox for new messages, extracts a keyword-adjacent
        alphanumeric/digit code, and returns it. The flagship use case: sign
        up for a website, the site emails a code, read it here, complete signup.

        Returns: {"code": "123456", "message_id": "...", "from": "...", "subject": "..."}
        """
        import re
        import time

        custom = pattern is not None
        code_regex = re.compile(pattern or r"\b([A-Z0-9]{4,8})\b", re.IGNORECASE)
        seen_messages: set[str] = set()
        start = time.monotonic()

        while (time.monotonic() - start) * 1000 < timeout_ms:
            threads = await self.messages.list(inbox_id, limit=10)
            for thread in threads.get("items", []):
                full = await self.messages.get_thread(thread["id"])
                for msg in full.get("messages", []):
                    mid = msg.get("id")
                    if not mid or mid in seen_messages:
                        continue
                    seen_messages.add(mid)
                    if msg.get("direction") != "inbound":
                        continue
                    if from_domain and from_domain not in msg.get("from", ""):
                        continue
                    code = extract_verification_code(
                        msg.get("subject", ""),
                        msg.get("text_body"),
                        msg.get("html_body"),
                        code_regex,
                        require_digit=not custom,
                    )
                    if code:
                        return {
                            "code": code,
                            "message_id": mid,
                            "from": msg.get("from", ""),
                            "subject": msg.get("subject", ""),
                        }
            await asyncio.sleep(poll_interval_ms / 1000)
        raise MyronAIError(408, "timeout", f"No verification code found in inbox {inbox_id} after {timeout_ms}ms")

    def stream_url(self) -> str:
        """Return a websocket URL for live events (ticket = api key)."""
        u = urllib.parse.urlparse(self.base_url)
        scheme = "wss" if u.scheme == "https" else "ws"
        return f"{scheme}://{u.netloc}/v1/stream?ticket={urllib.parse.quote(self.api_key)}"

    async def close(self):
        await self._client.aclose()


class _Inboxes:
    def __init__(self, client: MyronAIClient):
        self._c = client

    async def list(self) -> dict:
        return await self._c._req("GET", "/v1/inboxes")

    async def get(self, inbox_id: str) -> dict:
        return await self._c._req("GET", f"/v1/inboxes/{inbox_id}")

    async def create(self, body: dict | None = None, idempotency_key: str | None = None) -> dict:
        return await self._c._req("POST", "/v1/inboxes", json_body=body or {}, idempotency_key=idempotency_key)

    async def update(self, inbox_id: str, body: dict) -> dict:
        return await self._c._req("PATCH", f"/v1/inboxes/{inbox_id}", json_body=body)

    async def delete(self, inbox_id: str) -> dict:
        return await self._c._req("DELETE", f"/v1/inboxes/{inbox_id}")


class _Messages:
    def __init__(self, client: MyronAIClient):
        self._c = client

    async def list(self, inbox_id: str, limit: int = 50, offset: int = 0) -> dict:
        return await self._c._req("GET", f"/v1/inboxes/{inbox_id}/messages?limit={limit}&offset={offset}")

    async def get(self, message_id: str) -> dict:
        return await self._c._req("GET", f"/v1/messages/{message_id}")

    async def get_thread(self, thread_id: str) -> dict:
        return await self._c._req("GET", f"/v1/threads/{thread_id}")

    async def raw(self, message_id: str) -> bytes:
        """Download the raw RFC822 .eml for a message."""
        res = await self._c._client.get(
            f"{self._c.base_url}/v1/messages/{message_id}/raw",
            headers={"Authorization": f"Bearer {self._c.api_key}"},
        )
        if res.status_code >= 400:
            raise MyronAIError(res.status_code, "http_error", res.reason_phrase)
        return res.content

    async def search(self, query: str, limit: int = 50) -> dict:
        return await self._c._req("GET", f"/v1/messages/search?q={urllib.parse.quote(query)}&limit={limit}")

    async def send(self, inbox_id: str, body: dict, idempotency_key: str | None = None) -> dict:
        return await self._c._req("POST", f"/v1/inboxes/{inbox_id}/messages", json_body=body, idempotency_key=idempotency_key)

    async def reply(self, message_id: str, body: dict | None = None, idempotency_key: str | None = None) -> dict:
        return await self._c._req("POST", f"/v1/messages/{message_id}/reply", json_body=body or {}, idempotency_key=idempotency_key)

    async def reply_all(self, message_id: str, body: dict | None = None, idempotency_key: str | None = None) -> dict:
        """Reply to the sender and all original recipients (To + Cc), minus this inbox's own addresses."""
        return await self._c._req("POST", f"/v1/messages/{message_id}/reply-all", json_body=body or {}, idempotency_key=idempotency_key)

    async def forward(self, message_id: str, body: dict, idempotency_key: str | None = None) -> dict:
        return await self._c._req("POST", f"/v1/messages/{message_id}/forward", json_body=body, idempotency_key=idempotency_key)

    async def delete(self, message_id: str) -> dict:
        return await self._c._req("DELETE", f"/v1/messages/{message_id}")

    @property
    def attachments(self):
        return _Attachments(self._c)


class _Attachments:
    def __init__(self, client: MyronAIClient):
        self._c = client

    async def list(self, message_id: str) -> dict:
        return await self._c._req("GET", f"/v1/messages/{message_id}/attachments")

    async def download(self, message_id: str, attachment_id: str) -> bytes:
        res = await self._c._client.get(
            f"{self._c.base_url}/v1/messages/{message_id}/attachments/{attachment_id}/download",
            headers={"Authorization": f"Bearer {self._c.api_key}"},
        )
        if res.status_code >= 400:
            raise MyronAIError(res.status_code, "http_error", res.reason_phrase)
        return res.content


class _Drafts:
    def __init__(self, client: MyronAIClient):
        self._c = client

    async def get(self, draft_id: str) -> dict:
        return await self._c._req("GET", f"/v1/drafts/{draft_id}")

    async def list(self, inbox_id: str, state: str = "draft") -> dict:
        return await self._c._req("GET", f"/v1/inboxes/{inbox_id}/drafts?state={state}")

    async def create(self, inbox_id: str, body: dict) -> dict:
        return await self._c._req("POST", f"/v1/inboxes/{inbox_id}/drafts", json_body=body)

    async def update(self, draft_id: str, body: dict) -> dict:
        return await self._c._req("PATCH", f"/v1/drafts/{draft_id}", json_body=body)

    async def delete(self, draft_id: str) -> dict:
        return await self._c._req("DELETE", f"/v1/drafts/{draft_id}")

    async def send(self, draft_id: str) -> dict:
        return await self._c._req("POST", f"/v1/drafts/{draft_id}/send")


class _Labels:
    def __init__(self, client: MyronAIClient):
        self._c = client

    async def list(self, inbox_id: str) -> dict:
        return await self._c._req("GET", f"/v1/inboxes/{inbox_id}/labels")

    async def create(self, inbox_id: str, body: dict) -> dict:
        return await self._c._req("POST", f"/v1/inboxes/{inbox_id}/labels", json_body=body)

    async def update(self, inbox_id: str, label_id: str, body: dict) -> dict:
        return await self._c._req("PATCH", f"/v1/inboxes/{inbox_id}/labels/{label_id}", json_body=body)

    async def delete(self, inbox_id: str, label_id: str) -> dict:
        return await self._c._req("DELETE", f"/v1/inboxes/{inbox_id}/labels/{label_id}")


__all__ = ["MyronAIClient", "MyronAIError"]
