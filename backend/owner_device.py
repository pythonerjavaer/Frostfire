"""One opt-in browser for the configured owner, with revocable, fixed expiry."""
import hashlib
import hmac
import re
import secrets
import time

from fastapi import HTTPException, Request, Response

from . import database
from .config import Settings

COOKIE = "__Host-frostfire-owner"
LIFETIME = 7 * 24 * 60 * 60


def require_browser(request: Request) -> None:
    # A same-origin GET may omit Origin. In that case require fetch metadata.
    origin = request.headers.get("origin")
    site = request.headers.get("sec-fetch-site")
    if (
        request.url.scheme != "https"
        or request.headers.get("x-frostfire-device") != "1"
        or site not in (None, "same-origin")
        or (
            origin != f"https://{request.url.netloc}"
            and not (request.method == "GET" and origin is None and site == "same-origin")
        )
    ):
        raise HTTPException(403, "Same-origin HTTPS browser request required.")


def _digest(settings: Settings, value: str) -> str:
    # Rotating either server credential invalidates the binding. The browser
    # receives only random bytes and never receives either server secret.
    data = f"owner-device-v1\0{settings.owner_id}\0{settings.admin_dashboard_token}\0{value}"
    return hmac.new(settings.jwt_secret.encode(), data.encode(), "sha256").hexdigest()


def _request_digest(request: Request, settings: Settings) -> str | None:
    value = request.cookies.get(COOKIE, "")
    if (
        not settings.owner_id or not settings.admin_dashboard_token
        or request.url.scheme != "https"
        or not re.fullmatch(r"[A-Za-z0-9_-]{43}", value)
    ):
        return None
    return _digest(settings, value)


def bind(response: Response, settings: Settings, user_id: int) -> None:
    if not settings.owner_id or not settings.admin_dashboard_token:
        raise HTTPException(503, "Owner access is not configured.")
    if user_id != settings.owner_id:
        raise HTTPException(403, "Owner account required.")
    value = secrets.token_urlsafe(32)
    if not database.bind_owner_device(user_id, _digest(settings, value), int(time.time()) + LIFETIME):
        raise HTTPException(401, "Account unavailable.")
    response.set_cookie(
        COOKIE, value, max_age=LIFETIME, path="/",
        secure=True, httponly=True, samesite="strict",
    )


def resolve(request: Request, settings: Settings) -> tuple[dict, str]:
    digest = _request_digest(request, settings)
    if digest:
        user = database.get_device_user(settings.owner_id, digest, int(time.time()))
        if user:
            # The JWT tag identifies this binding but cannot be used as a cookie.
            return user, hashlib.sha256(digest.encode()).hexdigest()
    raise HTTPException(401, "Trusted device unavailable.")


def revoke(request: Request, response: Response, settings: Settings) -> None:
    digest = _request_digest(request, settings)
    if digest:
        database.revoke_owner_device(settings.owner_id, digest)
    response.delete_cookie(COOKIE, path="/", secure=True, httponly=True, samesite="strict")
