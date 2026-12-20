import asyncio
import hashlib
import hmac
import importlib.util
import json
import logging
import math
import os
import re
import secrets
import sqlite3
import threading
import time
import urllib.parse
from collections import defaultdict, deque
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated, Literal

import httpx
from fastapi import (
    BackgroundTasks,
    Depends,
    FastAPI,
    File,
    Form,
    Header,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
    status,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from . import database, owner_device
from .chatgpt_sources import (
    ACTIVE_CHATGPT_SOURCE_IDS,
    CHATGPT_SOURCE_TITLES,
    KNOWN_CHATGPT_SOURCE_IDS,
)
from .chatgpt_screening import SOURCE_SCREENED, chatgpt_screening_eligible
from .recruitment_rating import SourceRating, merge_source_ratings
from .recruitment_limits import MAX_MONITOR_BATCH_ITEMS
from .ai_service import (
    ModelUnavailableError,
    require_model_client,
    build_messages,
    create_embeddings,
    extract_document,
    retrieve_context,
    run_agent,
    run_cross_exam,
    run_space,
    stream_agent,
)
from .platform import SPACE_TEMPLATES, plan_limits
from .space_engine import (
    SpaceRunMode,
    build_local_capsule,
    build_model_capsule,
    build_preflight,
    render_local_capsule,
)
from .recruitment import (
    SCORING_VERSION, SCORING_WEIGHTS, TIER_DEFINITIONS,
    job_matches_profile, score_job, semantic_employer_categories,
)
from .future_radar.opportunity_cache import scoring_scope
from .memory_observability import log_memory_checkpoint
from .recruitment_search import (
    WEB_SEARCH_SOURCE,
    WEB_SEARCH_STATE_KEY,
    _evaluate_official_candidate_page,
    _semantic_date_appears_in_page,
    build_employer_search_batches,
    build_employer_search_targets,
    search_current_recruitment_jobs,
)
from .recruitment_watch import (
    WatchFetchError,
    fetch_watch_page,
    normalize_public_https_urls,
)
from .live_sources import (
    CORE_LOCATION_MARKERS,
    CURATED_CAMPUS_JOBS,
    PERSONAL_MONITOR_POOLS,
    PERSONAL_RADAR_PINNED_EMPLOYERS,
    fetch_adzuna_jobs,
    fetch_public_recruitment_sources,
    is_actionable_recruitment_listing,
    is_priority_campus_listing,
    is_recruitment_program_listing,
)
from .recruitment_directory import canonical_employer_identity, employer_directory_category
from .config import settings
from .portfolio_datastores import GraphDBAcquisitionStore, MongoDocumentArchive, Neo4jOpportunityGraph
from .finance_analysis import (
    acquisition_scenario, lifecycle_scenario, init_finance_schema,
    list_model_runs, save_model_run,
)
from .future_radar.wechat.repository import WechatTitleRepository
from .future_radar.wechat.service import WechatTitleService
from .future_radar.wechat.routes import create_wechat_router
from .future_radar.wechat.discovery.sogou import SogouWechatDiscoveryProvider
from .future_radar.normalization import (
    PRIMARY_CATEGORY_CODES,
    canonicalize_url as canonicalize_radar_url,
    normalized_key as radar_normalized_key,
)
from .future_radar.schemas import (
    FrostFireSyncV1,
    RadarRunRequest,
    SourceCreateRequest,
    SourcePatchRequest,
)
from .future_radar.service import FutureRadarService, RadarRunBusy, RadarSourceBusy, SyncConflict
from .future_radar.temporal import history as radar_history, correct as correct_radar_history
from .future_radar.webhook import signing_key as radar_webhook_signing_key
from .chatgpt_monitor_ingestion import ChatGPTMonitorIngestionService, RetryableIngestionBusy
from .source_backfill import BACKFILL_INTERVAL_SECONDS, SourceBackfillCoordinator
from .future_radar_mcp import build_future_radar_mcp
from .product_domains import (
    create_leap_router,
    create_pulse_router,
    init_leap_schema,
    init_pulse_schema,
)
from .storage import connect_postgres
from .product_domains.interpretation import classify_provider_failure
from .product_domains.interpretation_providers import (
    CallbackInterpretationProvider,
    FreeInterpretationProvider,
    GeminiInterpretationProvider,
    InterpretationProviderError,
    OllamaInterpretationProvider,
    OpenRouterInterpretationProvider,
)
from .future_radar.adapters import _public_reference_url, _redact_public_text
from .security import (
    create_access_token,
    decode_access_token,
    hash_password,
    verify_password,
)
from .workspaces import (
    DEFAULT_WORKSPACE,
    Workspace,
    public_workspace_config,
    validate_workspace,
)


logger = logging.getLogger(__name__)
bearer_scheme = HTTPBearer(auto_error=False)
_space_lock_registry_guard = threading.Lock()
_space_lock_registry: dict[int, threading.Lock] = {}
_watch_fetch_slots = threading.BoundedSemaphore(4)
_watch_lock_registry_guard = threading.Lock()
_watch_lock_registry: dict[str, threading.Lock] = {}
_watch_refresh_cooldown_guard = threading.Lock()
_watch_refresh_last_request: dict[int, float] = {}
_watch_create_rate_guard = threading.Lock()
_watch_create_requests: dict[int, deque[float]] = {}
_model_rate_guard = threading.Lock()
_model_user_units: dict[int, deque[tuple[float, int]]] = {}
_model_global_units: deque[tuple[float, int]] = deque()
_registration_rate_guard = threading.Lock()
_registration_requests: deque[float] = deque()
_recruitment_source_refresh_lock = threading.Lock()
_recruitment_verification_retry_lock = threading.Lock()
_recruitment_source_refresh_state_guard = threading.Lock()
_recruitment_source_last_refresh = 0.0
_recruitment_source_last_count = 0
WATCH_REFRESH_COOLDOWN_SECONDS = 15
WATCH_CREATE_WINDOW_SECONDS = 300
WATCH_CREATE_LIMIT = 12
WATCH_FETCH_SLOT_TIMEOUT_SECONDS = 10.0
WATCH_BASELINE_SLOT_TIMEOUT_SECONDS = 0.5
SCHEDULED_WATCH_BATCH_LIMIT = 40
MODEL_RATE_WINDOW_SECONDS = 600
MODEL_USER_UNIT_LIMIT = 60
MODEL_GLOBAL_UNIT_LIMIT = 240
REGISTRATION_WINDOW_SECONDS = 3_600
REGISTRATION_LIMIT = 60
RECRUITMENT_SOURCE_COOLDOWN_SECONDS = 60
# Personal deployments run discovery on demand. Duplicate concurrent work is
# prevented by server-side refresh/run locks; there is no post-run cooldown.
RECRUITMENT_DEEP_SEARCH_COOLDOWN_SECONDS = 0

EXPECTED_CHATGPT_RADAR_SOURCES = [
    {
        "source_id": source_id,
        "source_thread_id": None,
        "title": CHATGPT_SOURCE_TITLES.get(
            source_id, f"ChatGPT 监控 {int(source_id.rsplit('-', 1)[1])}"
        ),
    }
    for source_id in ACTIVE_CHATGPT_SOURCE_IDS
]
EXPECTED_CHATGPT_SOURCE_IDS = {
    source["source_id"] for source in EXPECTED_CHATGPT_RADAR_SOURCES
}

future_radar_service = FutureRadarService(
    connect=database.connect,
    openai_api_key=settings.openai_api_key,
    ai_model=settings.future_radar_ai_model,
    web_search_enabled=settings.recruitment_web_search_enabled,
    close_confirmations=settings.future_radar_close_confirmations,
    max_workers=settings.future_radar_max_workers,
)
mongo_document_archive = MongoDocumentArchive(settings.mongodb_uri, settings.mongodb_database)
neo4j_opportunity_graph = Neo4jOpportunityGraph(
    settings.neo4j_uri, settings.neo4j_username, settings.neo4j_password, settings.neo4j_database,
)
graphdb_acquisition_store = GraphDBAcquisitionStore(
    settings.graphdb_url, settings.graphdb_repository, settings.graphdb_username, settings.graphdb_password,
)
chatgpt_monitor_ingestion_service = ChatGPTMonitorIngestionService(
    radar=future_radar_service,
    connect=database.connect,
)
source_backfill_coordinator = SourceBackfillCoordinator(
    radar=future_radar_service,
    connect=database.connect,
)
chatgpt_monitor_ingestion_service.scope_recorder = source_backfill_coordinator.record_scope
future_radar_mcp_server, future_radar_mcp_app = build_future_radar_mcp(
    chatgpt_monitor_ingestion_service,
    token=settings.future_radar_sync_token or settings.recruitment_ingest_token,
    public_base_url=settings.public_base_url,
)


class RecruitmentRefreshBusy(RuntimeError):
    pass


def space_execution_lock(user_id: int, space_id: str) -> threading.Lock:
    """Serialize one user's runs so account/Space budget checks stay atomic."""
    del space_id
    with _space_lock_registry_guard:
        return _space_lock_registry.setdefault(user_id, threading.Lock())


def watch_refresh_lock(watch_id: str) -> threading.Lock:
    with _watch_lock_registry_guard:
        return _watch_lock_registry.setdefault(watch_id, threading.Lock())


def enforce_watch_create_rate(user_id: int) -> None:
    now = time.monotonic()
    with _watch_create_rate_guard:
        requests = _watch_create_requests.setdefault(user_id, deque())
        while requests and now - requests[0] >= WATCH_CREATE_WINDOW_SECONDS:
            requests.popleft()
        if len(requests) >= WATCH_CREATE_LIMIT:
            retry_after = max(1, int(WATCH_CREATE_WINDOW_SECONDS - (now - requests[0])))
            raise HTTPException(
                status_code=429,
                detail="添加官网监控过于频繁，请稍后重试。",
                headers={"Retry-After": str(retry_after)},
            )
        requests.append(now)


def enforce_model_request_rate(user_id: int, units: int) -> None:
    """Require the optional model and bound costly calls in this process."""
    try:
        require_model_client()
    except ModelUnavailableError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    now = time.monotonic()
    safe_units = max(1, int(units))
    with _model_rate_guard:
        user_usage = _model_user_units.setdefault(user_id, deque())
        while user_usage and now - user_usage[0][0] >= MODEL_RATE_WINDOW_SECONDS:
            user_usage.popleft()
        while _model_global_units and now - _model_global_units[0][0] >= MODEL_RATE_WINDOW_SECONDS:
            _model_global_units.popleft()
        user_total = sum(item[1] for item in user_usage)
        global_total = sum(item[1] for item in _model_global_units)
        if (
            user_total + safe_units > MODEL_USER_UNIT_LIMIT
            or global_total + safe_units > MODEL_GLOBAL_UNIT_LIMIT
        ):
            raise HTTPException(
                status_code=429,
                detail="模型请求过于频繁，请稍后重试。",
                headers={"Retry-After": str(MODEL_RATE_WINDOW_SECONDS)},
            )
        record = (now, safe_units)
        user_usage.append(record)
        _model_global_units.append(record)


def enforce_registration_rate() -> None:
    now = time.monotonic()
    with _registration_rate_guard:
        while (
            _registration_requests
            and now - _registration_requests[0] >= REGISTRATION_WINDOW_SECONDS
        ):
            _registration_requests.popleft()
        if len(_registration_requests) >= REGISTRATION_LIMIT:
            raise HTTPException(
                status_code=429,
                detail="新账号创建过于频繁，请稍后重试。",
                headers={"Retry-After": str(REGISTRATION_WINDOW_SECONDS)},
            )
        _registration_requests.append(now)


def _web_recruitment_search_due(state: dict | None) -> bool:
    if not settings.recruitment_web_search_enabled:
        return False
    if not state:
        return True
    attempted_at = state.get("attempted_at") or state.get("updated_at")
    if not attempted_at:
        return True
    try:
        attempted = datetime.fromisoformat(str(attempted_at))
        if attempted.tzinfo is None:
            attempted = attempted.replace(tzinfo=timezone.utc)
    except ValueError:
        return True
    interval_minutes = settings.recruitment_web_search_interval_minutes
    if state.get("status") == "error":
        interval_minutes = min(interval_minutes, 60)
    return datetime.now(timezone.utc) - attempted >= timedelta(minutes=interval_minutes)


def _web_search_attempted_at(state: dict | None) -> datetime | None:
    if not state:
        return None
    raw_value = state.get("attempted_at") or state.get("updated_at")
    if not raw_value:
        return None
    try:
        value = datetime.fromisoformat(str(raw_value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value


def _deep_search_next_due_at(state: dict | None) -> str | None:
    if RECRUITMENT_DEEP_SEARCH_COOLDOWN_SECONDS <= 0:
        return None
    attempted = _web_search_attempted_at(state)
    if attempted is None:
        return None
    return (
        attempted + timedelta(seconds=RECRUITMENT_DEEP_SEARCH_COOLDOWN_SECONDS)
    ).isoformat()


def _deep_search_is_available(state: dict | None) -> bool:
    if RECRUITMENT_DEEP_SEARCH_COOLDOWN_SECONDS <= 0:
        return True
    attempted = _web_search_attempted_at(state)
    return (
        attempted is None
        or datetime.now(timezone.utc) - attempted
        >= timedelta(seconds=RECRUITMENT_DEEP_SEARCH_COOLDOWN_SECONDS)
    )


def refresh_recruitment_sources(
    *,
    include_web_search: bool = True,
    force_web_search: bool = False,
) -> int:
    """Refresh public recruitment sources; safe to call from a scheduled worker."""
    global _recruitment_source_last_count, _recruitment_source_last_refresh
    if not _recruitment_source_refresh_lock.acquire(blocking=False):
        raise RecruitmentRefreshBusy("Recruitment source refresh is already running.")
    memory_before = log_memory_checkpoint(
        logger, "recruitment_source_refresh", "before",
        include_web_search=include_web_search,
    )
    try:
        # The five-source snapshot is restored separately and only after each
        # official page passes a fresh verification.  Re-upserting it here
        # would reopen a vacancy that a later heartbeat already closed.
        jobs: list[dict] = []
        jobs.extend(fetch_public_recruitment_sources())
        if settings.adzuna_app_id and settings.adzuna_app_key:
            jobs.extend(fetch_adzuna_jobs())
        database.upsert_recruitment_jobs(jobs)
        web_state = database.get_system_state(WEB_SEARCH_STATE_KEY)
        if include_web_search and settings.recruitment_web_search_enabled and (
            force_web_search or _web_recruitment_search_due(web_state)
        ):
            attempted_at = database.utc_now()
            try:
                web_result = search_current_recruitment_jobs()
                if web_result.jobs:
                    database.replace_recruitment_source_jobs(
                        WEB_SEARCH_SOURCE,
                        web_result.jobs,
                    )
                category_counts: dict[str, int] = {}
                for job in web_result.jobs:
                    category = str(job.get("employer_type", "其他"))
                    category_counts[category] = category_counts.get(category, 0) + 1
                database.set_system_state(
                    WEB_SEARCH_STATE_KEY,
                    {
                        "status": "success",
                        "attempted_at": attempted_at,
                        "completed_at": database.utc_now(),
                        "jobs": len(web_result.jobs),
                        "tool_calls": web_result.tool_calls,
                        "input_tokens": web_result.input_tokens,
                        "output_tokens": web_result.output_tokens,
                        "total_tokens": web_result.total_tokens,
                        "model": web_result.model,
                        "category_counts": category_counts,
                        "failed_pools": list(web_result.failed_pools),
                    },
                )
                logger.info(
                    "Recruitment web search completed: %s jobs, %s tool calls, "
                    "%s tokens, categories=%s, failed_pools=%s",
                    len(web_result.jobs),
                    web_result.tool_calls,
                    web_result.total_tokens,
                    category_counts,
                    list(web_result.failed_pools),
                )
                jobs.extend(web_result.jobs)
            except Exception as exc:
                logger.exception("Recruitment web search failed")
                database.set_system_state(
                    WEB_SEARCH_STATE_KEY,
                    {
                        "status": "error",
                        "attempted_at": attempted_at,
                        "error": str(exc)[:300],
                    },
                )
        with _recruitment_source_refresh_state_guard:
            _recruitment_source_last_refresh = time.monotonic()
            _recruitment_source_last_count = len(jobs)
        return len(jobs)
    finally:
        log_memory_checkpoint(
            logger, "recruitment_source_refresh", "after", before_mb=memory_before,
            include_web_search=include_web_search,
        )
        _recruitment_source_refresh_lock.release()


async def recruitment_refresh_loop(
    first_refresh_complete: asyncio.Event | None = None,
) -> None:
    while True:
        try:
            restore_counts = await restore_verified_radar_snapshot()
            logger.info(
                "Verified radar snapshot refresh completed: %s",
                restore_counts,
            )
        except Exception:
            logger.exception("Verified radar snapshot refresh failed")
        try:
            # The Future Radar source owns paid discovery and its source lock.
            # Running it here as well would repeat the entire employer search
            # before the scheduler starts and bypass that shared source lock.
            count = await asyncio.to_thread(
                refresh_recruitment_sources, include_web_search=False
            )
            logger.info("Scheduled recruitment source refresh completed: %s jobs", count)
        except Exception:
            logger.exception("Scheduled recruitment source refresh failed")
        finally:
            # A fresh/ephemeral database must not let Future Radar snapshot an
            # empty legacy table before the upstream refresh has had its first
            # chance to populate verified jobs.
            if first_refresh_complete is not None:
                first_refresh_complete.set()
        try:
            watch_counts = await refresh_all_recruitment_watches()
            logger.info(
                "Scheduled recruitment watch refresh completed: %s watches checked",
                watch_counts["checked"],
            )
        except Exception:
            logger.exception("Scheduled recruitment watch refresh failed")
        await asyncio.sleep(settings.recruitment_refresh_minutes * 60)


async def future_radar_refresh_loop(
    first_refresh_complete: asyncio.Event | None = None,
) -> None:
    """Run due Radar sources server-side; the browser only polls stored events."""
    if first_refresh_complete is not None:
        await first_refresh_complete.wait()
    while True:
        try:
            run = await asyncio.to_thread(
                future_radar_service.run,
                trigger_type="scheduled",
            )
            logger.info(
                "Future Radar scheduled run completed: id=%s status=%s sources=%s/%s",
                run.get("id"), run.get("status"), run.get("sources_succeeded"),
                run.get("sources_checked"),
            )
        except RadarRunBusy:
            logger.info("Future Radar scheduled run skipped because another run is active")
        except Exception:
            logger.exception("Future Radar scheduled run failed")
        # Candidate verification is an independent, best-effort queue. A
        # broken official page or database lease must never cancel the Radar
        # source run above or prevent the scheduler from reaching its sleep.
        verification = await asyncio.to_thread(
            _reverify_pending_recruitment_candidates_safely,
            limit=100,
        )
        if verification["status"] == "success":
            logger.info(
                "Pending recruitment verification completed: claimed=%s checked=%s "
                "verified=%s pending=%s rejected=%s closed=%s",
                verification["claimed"], verification["checked"],
                verification["verified"], verification["pending"],
                verification["rejected"], verification["closed"],
            )
        await asyncio.sleep(settings.future_radar_default_interval_minutes * 60)


async def refresh_all_recruitment_watches() -> dict[str, int]:
    """Refresh every enabled watch while the web service is awake."""
    due_before = (
        datetime.now(timezone.utc)
        - timedelta(minutes=max(1, settings.recruitment_refresh_minutes))
    ).isoformat()
    watches = database.list_enabled_recruitment_watches(
        due_before=due_before,
        limit=SCHEDULED_WATCH_BATCH_LIMIT,
    )
    results = await _refresh_watch_batch(watches)
    return {
        "checked": len(results),
        "changed": sum(item.get("last_status") == "changed" for item in results),
        "errors": sum(item.get("last_status") == "error" for item in results),
    }


def restore_chatgpt_screened_opportunities() -> dict:
    """Restore durable approved leads through only the local database adapter."""
    adopted = database.adopt_chatgpt_screened_candidates()
    projected = 0
    while candidate_ids := database.unprojected_chatgpt_screened_candidates():
        try:
            result = future_radar_service.run(
                trigger_type="source_screened_restore", scan_type="quick",
                source_ids=["legacy-search-discovery"],
                bridge_candidate_ids=candidate_ids,
            )
        except RadarRunBusy:
            return {"adopted": adopted, "projected": projected, "status": "deferred"}
        if result.get("status") != "success" or not result.get("sources_succeeded"):
            return {"adopted": adopted, "projected": projected, "status": "deferred"}
        projected += len(candidate_ids)
        # A malformed/expired historical row must not create an infinite boot
        # loop if its local adapter deliberately declines to materialize it.
        if database.unprojected_chatgpt_screened_candidates() == candidate_ids:
            return {"adopted": adopted, "projected": projected, "status": "deferred"}
    return {"adopted": adopted, "projected": projected, "status": "success"}


async def restore_chatgpt_screened_opportunities_in_background() -> None:
    """Restore durable leads without delaying the web service health check.

    A large historical candidate set can take longer than Render's port scan
    window.  The source rows are already durable, so serving the application
    first is safe; the idempotent projection continues after startup.
    """
    try:
        result = await asyncio.to_thread(restore_chatgpt_screened_opportunities)
        logger.info(
            "ChatGPT-screened opportunity restore completed: adopted=%s projected=%s status=%s",
            result.get("adopted", 0), result.get("projected", 0), result.get("status", "unknown"),
        )
    except Exception:
        logger.exception("ChatGPT-screened opportunity restore failed; deferred to the next startup")


async def wechat_public_discovery_loop() -> None:
    """One low-frequency public-search pass per day; failures never affect manual import."""
    while True:
        await asyncio.sleep(24 * 60 * 60)
        try:
            await wechat_title_service.start_discovery(
                wechat_discovery_provider, trigger_type='scheduled', respect_cooldown=False,
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Scheduled WeChat public discovery failed safely")


async def source_backfill_recovery_loop() -> None:
    """Recover bounded public-source gaps without browser polling or paid APIs."""
    # Give the existing five-minute Apps Script trigger time to deliver its
    # PENDING/RETRYABLE rows before any independent public-source recovery.
    await asyncio.sleep(60)
    while True:
        try:
            result = await asyncio.to_thread(source_backfill_coordinator.run_once)
            if result.get("status") not in {"waiting_for_bridge_backlog", "already_running"}:
                logger.info("Source backfill recovery pass: %s", result)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Source backfill recovery pass failed safely")
        await asyncio.sleep(BACKFILL_INTERVAL_SECONDS)


@asynccontextmanager
async def lifespan(_: FastAPI):
    startup_rss = log_memory_checkpoint(logger, "app_startup", "before")
    release_id = os.environ.get("RENDER_GIT_COMMIT", "").strip()
    schema_current = bool(release_id) and database.startup_schema_version_is_current(
        release_id
    )
    schema_started = time.monotonic()
    if schema_current:
        logger.info(
            "Startup schema already initialized for Render release %.12s; "
            "skipping repeat migrations",
            release_id,
        )
    else:
        database.init_db()
        init_finance_schema(database.connect)
        init_leap_schema(database.connect)
        init_pulse_schema(database.connect)
        future_radar_service.seed_registry()
        wechat_title_service.repository.seed_watchlist()
        wechat_title_service.repository.backfill_lead_types()
        database.ensure_recruitment_ingest_sources(EXPECTED_CHATGPT_RADAR_SOURCES)
        database.purge_legacy_recruitment_samples()
        database.mark_startup_schema_version_current(release_id)
        logger.info("Startup schema initialization completed in %.2fs", time.monotonic() - schema_started)
    wechat_title_service.repository.interrupt_stale_scan_runs()
    tasks: list[asyncio.Task] = [asyncio.create_task(
        restore_chatgpt_screened_opportunities_in_background()
    )]
    tasks.append(asyncio.create_task(wechat_public_discovery_loop()))
    tasks.append(asyncio.create_task(source_backfill_recovery_loop()))
    first_refresh_complete = asyncio.Event()
    if settings.recruitment_refresh_minutes > 0:
        tasks.append(asyncio.create_task(
            recruitment_refresh_loop(first_refresh_complete)
        ))
    else:
        first_refresh_complete.set()
    if settings.future_radar_enabled:
        tasks.append(asyncio.create_task(
            future_radar_refresh_loop(first_refresh_complete)
        ))
    log_memory_checkpoint(
        logger, "app_startup", "after", before_mb=startup_rss,
        background_tasks=len(tasks),
    )
    try:
        if settings.enable_future_radar_mcp:
            async with future_radar_mcp_server.session_manager.run():
                yield
        else:
            yield
    finally:
        for task in tasks:
            task.cancel()
        for task in tasks:
            try:
                await task
            except asyncio.CancelledError:
                pass
        database.close_database_pools()


PRIVACY_VERSION = "2026-08-22.2"


app = FastAPI(title="Bingyan API", version="5.0.0", lifespan=lifespan)
wechat_title_service = WechatTitleService(WechatTitleRepository(database.connect))
wechat_discovery_provider = SogouWechatDiscoveryProvider()
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    started_at = time.perf_counter()
    try:
        response = await call_next(request)
    except Exception:
        event = _api_usage_event_metadata(request, 500, started_at)
        if event is not None:
            # There is no response to attach a background task to. Preserve
            # the original exception while a best-effort worker records 500.
            try:
                asyncio.get_running_loop().run_in_executor(
                    None, _record_api_usage, *event
                )
            except RuntimeError:
                logger.info("API usage telemetry skipped: executor unavailable")
        raise
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    event = _api_usage_event_metadata(request, response.status_code, started_at)
    if event is not None:
        background = BackgroundTasks()
        if response.background is not None:
            background.add_task(response.background)
        # Starlette sends the body before running background tasks. The sync
        # recorder runs in its thread pool, never in the async event loop.
        background.add_task(_record_api_usage, *event)
        response.background = background
    return response


def _api_usage_event_metadata(
    request: Request, status_code: int, started_at: float
) -> tuple[int | None, str, str, int, int] | None:
    """Freeze business timing and only safe scalars before deferred work."""
    if not request.url.path.startswith("/api/") or request.url.path in {
        "/api/health",
        "/api/health/live",
        "/api/admin/usage",
    }:
        return None
    route = request.scope.get("route")
    route_path = getattr(route, "path", None) or "/api/unknown"
    duration_ms = max(0, round((time.perf_counter() - started_at) * 1_000))
    return (
        getattr(request.state, "user_id", None),
        request.method,
        route_path,
        status_code,
        duration_ms,
    )


def _record_api_usage(
    user_id: int | None, method: str, route: str, status_code: int, duration_ms: int
) -> None:
    """Best-effort telemetry: no Request, bodies, queries or credentials."""
    try:
        database.record_api_usage_event(
            user_id, method, route, status_code, duration_ms,
        )
    except Exception as exc:
        logger.info(
            "API usage telemetry skipped error_type=%s", type(exc).__name__
        )


class AuthRequest(BaseModel):
    username: str = Field(min_length=3, max_length=50, pattern=r"^[\w.-]+$")
    password: str = Field(min_length=8, max_length=128)
    privacy_accepted: bool = False


class PrivacyConsentRequest(BaseModel):
    accepted: bool


class DeleteAccountRequest(BaseModel):
    password: str = Field(min_length=8, max_length=128)
    confirmation: str


class SessionRequest(BaseModel):
    title: str = Field(default="New conversation", min_length=1, max_length=80)
    workspace: Workspace = DEFAULT_WORKSPACE


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=12_000)
    session_id: str | None = None
    workspace: Workspace | None = None
    creative_single_pass: bool = False


class CrossExamRequest(BaseModel):
    focus: str = Field(
        default=(
            "识别合同条款如何影响收入确认、现金流、成本、续约和下行风险，"
            "并指出相互矛盾、证据缺口与最需要验证的事项。"
        ),
        min_length=4,
        max_length=800,
    )


class SpaceCreateRequest(BaseModel):
    name: str = Field(min_length=3, max_length=60)
    description: str = Field(default="", max_length=240)
    template_id: str = Field(default="blank", max_length=40)
    system_prompt: str = Field(default="", max_length=8_000)
    icon: str = Field(default="", max_length=4)
    theme: str = Field(default="", max_length=20)
    monthly_token_budget: int | None = Field(default=None, ge=1_000, le=100_000)


class SpaceRunRequest(BaseModel):
    message: str = Field(min_length=1, max_length=4_000)


class SpaceExecutionRequest(SpaceRunRequest):
    mode: SpaceRunMode = "lean"


class AppleTransactionRequest(BaseModel):
    signed_transaction: str = Field(min_length=20, max_length=50_000)


class RecruitmentProfileRequest(BaseModel):
    desired_roles: list[str] = Field(default_factory=list, max_length=12)
    industries: list[str] = Field(default_factory=list, max_length=8)
    locations: list[str] = Field(default_factory=list, max_length=12)
    employer_types: list[str] = Field(default_factory=list, max_length=16)


class RecruitmentIngestJob(BaseModel):
    model_config = ConfigDict(extra="forbid")

    company: str = Field(min_length=1, max_length=120)
    title: str = Field(min_length=2, max_length=240)
    city: str = Field(min_length=1, max_length=120)
    employer_type: str = Field(default="重点雇主", max_length=60)
    industry: str = Field(default="", max_length=80)
    official_url: str = Field(pattern=r"^https://", max_length=1_000)
    source: str = Field(default="动态监控 API", max_length=120)
    opening_date: date | None = None
    closing_date: date | None = None
    requirements: str = Field(default="", max_length=2_000)
    tags: list[str] = Field(default_factory=list, max_length=20)
    status: Literal["open", "closed"] = "open"
    source_id: str = Field(
        default="external-monitor",
        min_length=1,
        max_length=64,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$",
    )
    source_thread_id: str | None = Field(default=None, max_length=100)
    source_item_id: str | None = Field(default=None, max_length=160)
    source_updated_at: datetime | None = None
    external_id: str | None = Field(default=None, max_length=160)
    source_rating: SourceRating | None = None
    evidence: list[Annotated[str, Field(min_length=1, max_length=280)]] = Field(
        default_factory=list,
        max_length=12,
    )

    @field_validator("evidence")
    @classmethod
    def validate_evidence_privacy(cls, values: list[str]) -> list[str]:
        email_pattern = re.compile(r"(?i)\b[\w.+-]+@[a-z0-9.-]+\.[a-z]{2,}\b")
        phone_patterns = (
            re.compile(r"(?<!\d)(?:\+?86[- ]?)?1[3-9]\d{9}(?!\d)"),
            re.compile(r"(?<!\d)0\d{2,3}[- ]?\d{7,8}(?!\d)"),
            re.compile(r"(?<!\d)\+\d{8,15}(?!\d)"),
        )
        cleaned = []
        for value in values:
            text = value.strip()
            if "\n" in text or "\r" in text:
                raise ValueError("Evidence must be a short single-line statement.")
            if email_pattern.search(text) or any(pattern.search(text) for pattern in phone_patterns):
                raise ValueError("Evidence must not contain email addresses or phone numbers.")
            cleaned.append(text)
        return cleaned


class RecruitmentIngestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    jobs: list[RecruitmentIngestJob] = Field(default_factory=list, max_length=MAX_MONITOR_BATCH_ITEMS)
    source_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$",
    )
    source_updated_at: datetime | None = None

    @model_validator(mode="after")
    def heartbeat_requires_source(self):
        if not self.jobs and not self.source_id:
            raise ValueError("source_id is required when jobs is empty.")
        return self


class RecruitmentWatchCreateRequest(BaseModel):
    company_name: str | None = Field(default=None, max_length=120)
    name: str | None = Field(default=None, max_length=80)
    url: str | None = Field(default=None, max_length=1_000)
    keywords: list[str] = Field(default_factory=list, max_length=20)


class RecruitmentWatchAcknowledgeRequest(BaseModel):
    change_version: int = Field(ge=0)


def current_user(
    request: Request,
    credentials: Annotated[
        HTTPAuthorizationCredentials | None,
        Depends(bearer_scheme),
    ],
) -> dict:
    if not credentials or credentials.scheme.lower() != "bearer":
        raise HTTPException(status_code=401, detail="Authentication required.")
    try:
        payload = decode_access_token(credentials.credentials)
        user_id = int(payload["sub"])
        if "owner_device" in payload:
            user, tag = owner_device.resolve(request, settings)
            if user["id"] != user_id or not secrets.compare_digest(tag, payload["owner_device"]):
                user = None
        else:
            user = database.get_user_by_id(user_id)
    except (ValueError, KeyError, TypeError):
        user = None
    if not user:
        raise HTTPException(status_code=401, detail="Invalid or expired access token.")
    request.state.user_id = user["id"]
    return user


User = Annotated[dict, Depends(current_user)]


@app.get("/api/integrations/status")
def portfolio_integration_status(_: User) -> dict:
    return {"mongodb": mongo_document_archive.status(), "neo4j": neo4j_opportunity_graph.status(),
            "graphdb": graphdb_acquisition_store.status(),
            "postgresql": {"configured": settings.database_backend == "postgres",
                           "status": "primary" if settings.database_backend == "postgres" else "not_primary",
                           "vector_index_configured": bool(settings.leap_vector_database_url or settings.database_backend == "postgres"),
                           "vector_index_role": "跃迁域材料分块语义近邻检索"},
            "duckdb": {"configured": importlib.util.find_spec("duckdb") is not None,
                       "status": "ready" if importlib.util.find_spec("duckdb") else "package_missing",
                       "role": "脉冲域用户/日期范围 OLAP"},
            "pytorch": {"configured": importlib.util.find_spec("torch") is not None,
                        "status": "ready" if importlib.util.find_spec("torch") else "optional_not_installed",
                        "role": "长历史月收入预测候选；本机 CPU"}}


@app.post("/api/finance/models/lifecycle")
def run_lifecycle_model(payload: dict, user: User) -> dict:
    try:
        result = lifecycle_scenario(payload)
        result["saved_run"] = save_model_run(database.connect, user["id"], "lifecycle", payload, result)
        return result
    except (KeyError, TypeError, ValueError, OverflowError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/api/finance/models/acquisition")
def run_acquisition_model(payload: dict, user: User) -> dict:
    try:
        result = acquisition_scenario(payload)
        saved_run = save_model_run(database.connect, user["id"], "acquisition", payload, result)
        result["saved_run"] = saved_run
        result["graphdb"] = graphdb_acquisition_store.store_acquisition_run(saved_run["id"], user["id"], result)
        return result
    except (KeyError, TypeError, ValueError, OverflowError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.get("/api/finance/models/history")
def finance_model_history(user: User, limit: int = Query(default=20, ge=1, le=100)) -> dict:
    return {"items": list_model_runs(database.connect, user["id"], limit)}


def public_user(user: dict) -> dict:
    privacy_accepted = bool(user.get("privacy_accepted_at")) and (
        user.get("privacy_version") == PRIVACY_VERSION
    )
    return {
        "id": user["id"],
        "username": user["username"],
        "privacy_accepted": privacy_accepted,
        "privacy_version": user.get("privacy_version"),
        "required_privacy_version": PRIVACY_VERSION,
        "plan": user.get("plan", "free"),
    }


def token_response(user: dict, *, device_tag: str | None = None) -> dict:
    return {
        "access_token": create_access_token(user["id"], user["username"], device_tag=device_tag),
        "token_type": "bearer",
        "user": public_user(user),
    }


def require_privacy_consent(user: User) -> dict:
    if (
        not user.get("privacy_accepted_at")
        or user.get("privacy_version") != PRIVACY_VERSION
    ):
        raise HTTPException(
            status_code=428,
            detail="Consent to the current privacy policy is required.",
        )
    return user


ConsentedUser = Annotated[dict, Depends(require_privacy_consent)]


def billing_status(user: dict) -> dict:
    plan = user.get("plan", "free")
    limits = plan_limits(plan)
    usage = database.token_usage(user["id"])
    return {
        "plan": plan,
        "period": database.usage_period(),
        "usage": usage,
        "limits": limits,
        "remaining_tokens": max(0, limits["monthly_tokens"] - usage["total_tokens"]),
        "space_count": database.count_spaces(user["id"]),
        "apple_store": {
            "status": "configuration_required",
            "product_id": None,
            "message": (
                "Create subscription products in App Store Connect and enable "
                "server-side transaction verification before turning on purchases."
            ),
        },
    }


def resolve_session(
    user_id: int,
    session_id: str | None,
    workspace: str | None = None,
) -> dict:
    if not session_id:
        return database.create_session(
            user_id,
            workspace=validate_workspace(workspace),
        )
    session = database.get_session(session_id, user_id)
    if not session:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    if workspace and session["workspace"] != validate_workspace(workspace):
        raise HTTPException(
            status_code=409,
            detail="The conversation belongs to a different workspace.",
        )
    return session


def prepare_chat(
    user_id: int,
    request: ChatRequest,
    *,
    include_context: bool = True,
) -> tuple[dict, list, list]:
    session = resolve_session(user_id, request.session_id, request.workspace)
    workspace = session["workspace"]
    context = retrieve_context(user_id, request.message, workspace) if include_context else []
    database.append_message(session["id"], "user", request.message)
    messages = build_messages(user_id, session["id"], context, workspace)
    sources = [
        {
            "document_id": item["document_id"],
            "name": item["name"],
            "page": item.get("page"),
            "score": item["score"],
        }
        for item in context
    ]
    return session, messages, sources


_HEALTH_CHECK_EXECUTOR = ThreadPoolExecutor(max_workers=1, thread_name_prefix="health-probe")
_HEALTH_CACHE_LOCK = threading.Lock()
_HEALTH_CACHE_EXPIRES_AT = 0.0
_HEALTH_CACHE_PAYLOAD: dict | None = None
_HEALTH_OK_CACHE_SECONDS = 30.0
_HEALTH_DEGRADED_CACHE_SECONDS = 15.0
_FUTURE_RADAR_WEBHOOK_MAX_BYTES = 2 * 1024 * 1024
_FUTURE_RADAR_WEBHOOK_CLOCK_SKEW_SECONDS = 300


def _reset_health_cache() -> None:
    """Clear the short liveness cache (primarily for isolated tests)."""
    global _HEALTH_CACHE_EXPIRES_AT, _HEALTH_CACHE_PAYLOAD
    with _HEALTH_CACHE_LOCK:
        _HEALTH_CACHE_EXPIRES_AT = 0.0
        _HEALTH_CACHE_PAYLOAD = None


def _cached_health_payload() -> dict | None:
    with _HEALTH_CACHE_LOCK:
        if _HEALTH_CACHE_PAYLOAD is None or time.monotonic() >= _HEALTH_CACHE_EXPIRES_AT:
            return None
        return dict(_HEALTH_CACHE_PAYLOAD)


def _store_health_payload(payload: dict, ttl: float) -> dict:
    global _HEALTH_CACHE_EXPIRES_AT, _HEALTH_CACHE_PAYLOAD
    with _HEALTH_CACHE_LOCK:
        _HEALTH_CACHE_PAYLOAD = dict(payload)
        _HEALTH_CACHE_EXPIRES_AT = time.monotonic() + ttl
    return payload


@app.get("/api/health")
async def health_endpoint() -> dict:
    # Sync FastAPI endpoints share the business worker limiter. A reserved
    # database connection alone does not help when a probe waits behind slow
    # opportunity queries before it even reaches connect_health().
    cached = _cached_health_payload()
    if cached is not None:
        return cached
    try:
        payload = await asyncio.wait_for(
            asyncio.get_running_loop().run_in_executor(_HEALTH_CHECK_EXECUTOR, health),
            timeout=3.0,
        )
    except asyncio.TimeoutError:
        logger.warning("Database health probe exceeded the dedicated 3-second budget")
        # Render uses this route as a process liveness check. A transiently slow
        # database must not make Render kill a healthy HTTP process, which then
        # makes the database backlog worse. The payload still exposes degraded
        # dependency health to the application and operators.
        return _store_health_payload({
            "status": "degraded", "version": app.version,
            "database": getattr(settings, "database_backend", "sqlite"),
            "database_status": "unavailable",
        }, _HEALTH_DEGRADED_CACHE_SECONDS)
    except HTTPException:
        return _store_health_payload({
            "status": "degraded", "version": app.version,
            "database": getattr(settings, "database_backend", "sqlite"),
            "database_status": "unavailable",
        }, _HEALTH_DEGRADED_CACHE_SECONDS)
    payload["database_status"] = "available"
    return _store_health_payload(payload, _HEALTH_OK_CACHE_SECONDS)


@app.get("/api/health/live")
async def health_liveness_endpoint() -> dict:
    """Minimal process-only probe for platform health checks and keep-alives."""
    return {"status": "ok", "version": app.version}


def health() -> dict:
    started = time.perf_counter()
    try:
        with database.connect_health(timeout=2.0) as connection:
            connection.execute("SELECT 1").fetchone()
    except Exception as exc:
        # Never return a healthy deployment just because the HTTP process is
        # alive, and never include credentials/driver diagnostics in health.
        logger.warning(
            "Database health probe failed purpose=health error_type=%s duration_ms=%d",
            type(exc).__name__, int((time.perf_counter() - started) * 1000),
        )
        raise HTTPException(status_code=503, detail="Database is unavailable.") from None
    return {
        "status": "ok", "version": app.version,
        "database": getattr(settings, "database_backend", "sqlite"),
    }


def require_admin_dashboard_token(
    token: Annotated[
        str | None,
        Header(alias="X-Admin-Token"),
    ] = None,
) -> None:
    configured_token = settings.admin_dashboard_token
    if not configured_token:
        raise HTTPException(
            status_code=503,
            detail="Admin usage dashboard is not configured.",
        )
    if not token or not secrets.compare_digest(token.encode(), configured_token.encode()):
        raise HTTPException(status_code=401, detail="Invalid admin dashboard token.")


def require_recruitment_ingest_token(
    token: Annotated[
        str | None,
        Header(alias="X-Recruitment-Token"),
    ] = None,
) -> None:
    configured_token = settings.recruitment_ingest_token
    if not configured_token:
        raise HTTPException(status_code=503, detail="Recruitment ingest is not configured.")
    if not token or not secrets.compare_digest(token, configured_token):
        raise HTTPException(status_code=401, detail="Invalid recruitment ingest token.")


def require_future_radar_sync_token(
    credentials: Annotated[
        HTTPAuthorizationCredentials | None,
        Depends(bearer_scheme),
    ],
) -> None:
    configured_token = settings.future_radar_sync_token or settings.recruitment_ingest_token
    if not configured_token:
        raise HTTPException(status_code=503, detail="Future Radar sync is not configured.")
    if (
        not credentials
        or credentials.scheme.lower() != "bearer"
        or not secrets.compare_digest(credentials.credentials, configured_token)
    ):
        raise HTTPException(status_code=401, detail="Invalid Future Radar sync token.")


@app.post("/api/owner/device/bind", status_code=204)
def bind_owner_device(
    request: Request, response: Response, user: User,
    _: Annotated[None, Depends(require_admin_dashboard_token)],
) -> None:
    owner_device.require_browser(request)
    owner_device.bind(response, settings, user["id"])


@app.post("/api/owner/device/resume")
def resume_owner_device(request: Request) -> dict:
    owner_device.require_browser(request)
    user, tag = owner_device.resolve(request, settings)
    request.state.user_id = user["id"]
    return {**token_response(user, device_tag=tag), "owner_usage": True}


@app.post("/api/owner/device/revoke", status_code=204)
def revoke_owner_device(request: Request, response: Response) -> None:
    owner_device.require_browser(request)
    owner_device.revoke(request, response, settings)


def require_usage_access(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
    token: Annotated[str | None, Header(alias="X-Admin-Token")] = None,
) -> None:
    # Explicit token authentication keeps its existing semantics. Only this
    # read-only endpoint accepts the alternative cookie + bearer combination.
    if token is not None or request.headers.get("x-frostfire-device") != "1":
        require_admin_dashboard_token(token)
        return
    owner_device.require_browser(request)
    user = current_user(request, credentials)
    owner, _ = owner_device.resolve(request, settings)
    if user["id"] != owner["id"]:
        raise HTTPException(403, "Owner account required.")


@app.get("/api/admin/usage")
def admin_usage(
    _: Annotated[None, Depends(require_usage_access)],
    hours: int = Query(default=24, ge=1, le=720),
    bucket_minutes: int = Query(default=60, ge=5, le=1_440),
) -> dict:
    if math.ceil(hours * 60 / bucket_minutes) > 1_000:
        raise HTTPException(
            status_code=422,
            detail="Requested window creates too many buckets; increase bucket_minutes.",
        )
    return database.aggregate_admin_usage(hours, bucket_minutes)


app.include_router(create_wechat_router(
    wechat_title_service, current_user=current_user,
    consented_user=require_privacy_consent, admin_auth=require_admin_dashboard_token,
    discovery_provider=wechat_discovery_provider,
))
def _run_leap_interpretation(user_id: int, system_prompt: str, prompt: str,
                             max_output_tokens: int) -> dict:
    """Use Frostfire's already-configured model path only after a user click."""
    try:
        enforce_model_request_rate(user_id, 1)
        reply, usage = run_space(
            system_prompt, prompt, max_output_tokens=max_output_tokens, mode="lean",
        )
    except HTTPException as exc:
        code = "AI_RATE_LIMITED" if exc.status_code == 429 else "AI_PROVIDER_ERROR"
        message = "冰焰AI服务当前请求过于频繁，请稍后重试。" if exc.status_code == 429 else "冰焰AI服务暂时无法完成内容解读，请稍后重试。"
        logger.warning("Leap interpretation rejected code=%s status=%s", code, exc.status_code)
        raise HTTPException(status_code=exc.status_code, detail={"code": code, "message": message}) from exc
    except Exception as exc:
        code, status_code, message = classify_provider_failure(exc)
        # Do not log the exception string: provider diagnostics can contain
        # request identifiers, and the prompt can contain private text.
        logger.warning(
            "Leap interpretation provider failure code=%s status=%s exception_type=%s",
            code, status_code, type(exc).__name__,
        )
        raise HTTPException(
            status_code=status_code,
            detail={"code": code, "message": message},
        ) from exc
    database.record_token_usage(
        user_id, None, usage["input_tokens"], usage["output_tokens"], usage["total_tokens"],
    )
    return {"text": reply, "usage": usage, "model": settings.ai_model}


def _run_leap_ollama_embeddings(user_id: int, texts: list[str]) -> list[list[float]]:
    """Embed private Leap text through the local Ollama service, never a cloud API."""
    del user_id
    if not texts:
        return []
    try:
        with httpx.Client(
            timeout=httpx.Timeout(180.0, connect=5.0), trust_env=False,
        ) as client:
            response = client.post(
                f"{settings.leap_ollama_base_url}/api/embed",
                json={"model": settings.leap_ollama_embedding_model, "input": texts, "truncate": True},
            )
        response.raise_for_status()
        body = response.json()
        embeddings = body.get("embeddings")
        if not isinstance(embeddings, list) or len(embeddings) != len(texts):
            raise ValueError("Incomplete local embedding response")
        vectors = [[float(value) for value in vector] for vector in embeddings]
        if (not vectors or not vectors[0]
                or any(len(vector) != len(vectors[0]) for vector in vectors)
                or any(not math.isfinite(value) for vector in vectors for value in vector)):
            raise ValueError("Invalid local embedding dimensions")
        return vectors
    except Exception as exc:
        logger.warning("Leap local embedding failure type=%s", type(exc).__name__)
        raise HTTPException(status_code=503, detail={
            "code": "LOCAL_EMBEDDING_UNAVAILABLE",
            "message": "本地语义嵌入服务暂不可用；请确认 Ollama 已运行并已下载指定模型。",
        }) from exc


def _run_leap_ollama_generation(user_id: int, system_prompt: str, prompt: str,
                                max_output_tokens: int) -> dict:
    """Generate a bounded, evidence-grounded answer entirely on this machine."""
    del user_id
    try:
        with httpx.Client(
            timeout=httpx.Timeout(240.0, connect=5.0), trust_env=False,
        ) as client:
            response = client.post(
                f"{settings.leap_ollama_base_url}/api/chat",
                json={
                    "model": settings.leap_ollama_chat_model,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": prompt},
                    ],
                    "stream": False,
                    "think": False,
                    "options": {"num_predict": max(128, min(int(max_output_tokens), 900))},
                    "keep_alive": "5m",
                },
            )
        response.raise_for_status()
        body = response.json()
        message = body.get("message") or {}
        answer = str(message.get("content") or "").strip()
        if not answer:
            raise ValueError("Empty local generation response")
        return {
            "text": answer,
            "model": settings.leap_ollama_chat_model,
            "usage": {
                "input_tokens": int(body.get("prompt_eval_count") or 0),
                "output_tokens": int(body.get("eval_count") or 0),
                "total_tokens": int(body.get("prompt_eval_count") or 0) + int(body.get("eval_count") or 0),
                "billing": "local_no_api_charge",
            },
        }
    except Exception as exc:
        logger.warning("Leap local generation failure type=%s", type(exc).__name__)
        raise HTTPException(status_code=503, detail={
            "code": "LOCAL_GENERATION_UNAVAILABLE",
            "message": "本地回答模型暂不可用；请确认 Ollama 已运行并已下载指定模型。",
        }) from exc


def _run_leap_embeddings(user_id: int, texts: list[str]) -> list[list[float]]:
    """Create bounded semantic batches after the consented user requests RAG."""
    vectors: list[list[float]] = []
    try:
        for offset in range(0, len(texts), 64):
            batch = texts[offset:offset + 64]
            enforce_model_request_rate(user_id, 1)
            vectors.extend(create_embeddings(batch))
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Leap embedding provider failure type=%s", type(exc).__name__)
        raise HTTPException(status_code=502, detail={
            "code": "EMBEDDING_PROVIDER_ERROR",
            "message": "语义检索暂时不可用，请稍后重试；原文和本地检索仍然保留。",
        }) from exc
    return vectors


interpretation_providers = {
    "ollama": OllamaInterpretationProvider(
        _run_leap_ollama_generation if settings.leap_model_provider == "ollama" else None,
        settings.leap_ollama_chat_model,
    ),
    "openrouter": OpenRouterInterpretationProvider(
        settings.openrouter_api_key,
        settings.openrouter_model,
        fallback_model=settings.openrouter_interpret_fallback_model,
        endpoint=settings.openrouter_endpoint,
        site_url=settings.public_base_url,
    ),
    "gemini": GeminiInterpretationProvider(
        settings.gemini_api_key,
        settings.gemini_interpret_model,
        endpoint=settings.gemini_endpoint,
        allow_paid=settings.gemini_allow_paid,
    ),
    "openai": CallbackInterpretationProvider(
        _run_leap_interpretation if settings.openai_api_key else None,
        settings.ai_model,
    ),
}
interpretation_providers["auto"] = FreeInterpretationProvider([
    interpretation_providers["openrouter"],
    interpretation_providers["gemini"],
])


def _run_leap_knowledge_generation(user_id: int, system_prompt: str, prompt: str,
                                   max_output_tokens: int) -> dict:
    """Prefer configured free LLMs for cited answers before a paid model."""
    if settings.leap_model_provider == "ollama":
        return _run_leap_ollama_generation(user_id, system_prompt, prompt, max_output_tokens)
    free_provider = interpretation_providers["auto"]
    if free_provider.configured:
        try:
            reply = free_provider.generate(user_id, system_prompt, prompt, max_output_tokens)
            return {"text": reply.text, "usage": reply.usage, "model": reply.actual_model}
        except InterpretationProviderError as exc:
            logger.warning("Leap free answer provider unavailable code=%s", exc.code)
            if not settings.openai_api_key:
                raise HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": exc.public_message}) from exc
    if settings.openai_api_key:
        return _run_leap_interpretation(user_id, system_prompt, prompt, max_output_tokens)
    raise HTTPException(status_code=503, detail={"code": "AI_NOT_CONFIGURED", "message": "回答模型尚未配置。"})


app.include_router(create_leap_router(
    database.connect,
    current_user,
    consented_user=require_privacy_consent,
    knowledge_runner=_run_leap_knowledge_generation,
    knowledge_embedder=(
        _run_leap_ollama_embeddings if settings.leap_model_provider == "ollama"
        else _run_leap_embeddings if settings.openai_api_key else None
    ),
    knowledge_embedding_model=(
        f"ollama:{settings.leap_ollama_embedding_model}"
        if settings.leap_model_provider == "ollama" else settings.embedding_model
    ),
    interpretation_providers=interpretation_providers,
    default_interpretation_provider=settings.ai_interpret_provider,
    document_archive=mongo_document_archive.archive_leap_edition if settings.mongodb_uri else None,
    primary_database="PostgreSQL" if settings.database_backend == "postgres" else "SQLite",
    vector_connect=(
        lambda: connect_postgres(
            settings.leap_vector_database_url or settings.database_url,
            schema="frostfire_leap_vectors", max_size=3,
        )
    ) if settings.leap_vector_database_url or settings.database_backend == "postgres" else None,
))
app.include_router(create_pulse_router(database.connect, current_user))


_PUBLIC_RADAR_ERROR_MESSAGES = {
    "COMPANY_SEARCH_INCOMPLETE": "部分企业搜索未完成；已取得的发现保留在机会池，详情见覆盖统计。",
    "DISCOVERY_LIMITED": "该信源尚未配置可合法访问的公开入口。",
    "AI_CREDITS_EXHAUSTED": "AI 补漏额度暂不可用；确定性官网信源仍会继续扫描。",
    "AI_RATE_LIMITED": "AI 补漏当前受到频率限制；确定性官网信源仍会继续扫描。",
    "AI_PROVIDER_UNAVAILABLE": "AI 补漏暂时不可用；确定性官网信源仍会继续扫描。",
    "SOURCE_UNAVAILABLE": "公开信源暂时无法访问，稍后会自动重试。",
    "SOURCE_FAILED": "该信源本轮扫描未完成，稍后会自动重试。",
    "STORAGE_UNAVAILABLE": "冰焰数据库暂时无法完成本轮核验；这不表示招聘官网失效，请稍后重试。",
    "SOURCE_BUSY": "该信源正在由另一轮扫描处理，本轮已安全跳过。",
    "PROGRAM_REJECTED": "候选项目未通过结构或安全校验。",
    "JOB_REJECTED": "候选岗位未通过结构或安全校验。",
    "ARTICLE_REJECTED": "候选文章未通过结构或安全校验。",
}


def _public_radar_error(error: object) -> dict:
    item = error if isinstance(error, dict) else {}
    raw_code = str(item.get("code") or "SOURCE_FAILED").upper()
    code = raw_code if raw_code in _PUBLIC_RADAR_ERROR_MESSAGES else "SOURCE_FAILED"
    return {
        "source_id": str(item.get("source_id") or "")[:80],
        "code": code,
        "message": _PUBLIC_RADAR_ERROR_MESSAGES[code],
    }


def _public_radar_run(run: dict | None) -> dict | None:
    if not run:
        return None
    item = dict(run)
    item["errors"] = [
        _public_radar_error(error) for error in list(item.get("errors") or [])[:100]
    ]
    return item


def _public_radar_dashboard(dashboard: dict) -> dict:
    item = dict(dashboard)
    item["last_scan"] = _public_radar_run(item.get("last_scan"))
    return item


def _public_radar_source(source: dict) -> dict:
    """Expose operational source health without leaking adapter internals."""
    allowed = (
        "id", "name", "platform", "company", "source_type", "url", "domain",
        "account_name", "enabled", "priority", "trust_level", "interval_minutes",
        "status", "verification_status", "last_checked_at", "last_success_at",
        "last_error_at", "consecutive_failures", "created_at", "updated_at",
    )
    item = {key: source.get(key) for key in allowed}
    item["can_retry_without_ai"] = bool(
        source.get("enabled")
        and future_radar_service.repository._manual_scan_family(source) == "quick"
        and not source.get("adapter_config", {}).get("ai_extract")
    )
    if source.get("status") == "discovery_limited":
        item["last_error"] = _PUBLIC_RADAR_ERROR_MESSAGES["DISCOVERY_LIMITED"]
    elif source.get("status") == "error" and source.get("last_error_at"):
        if source.get("last_error") == _PUBLIC_RADAR_ERROR_MESSAGES["STORAGE_UNAVAILABLE"]:
            item["last_error"] = _PUBLIC_RADAR_ERROR_MESSAGES["STORAGE_UNAVAILABLE"]
        elif (str(source.get("platform") or "").casefold() == "openai"
              or source.get("adapter_config", {}).get("adapter") == "wechat_web_search"):
            safe_provider_messages = {
                _PUBLIC_RADAR_ERROR_MESSAGES[code]
                for code in (
                    "AI_CREDITS_EXHAUSTED", "AI_RATE_LIMITED",
                    "AI_PROVIDER_UNAVAILABLE",
                )
            }
            item["last_error"] = (
                source.get("last_error")
                if source.get("last_error") in safe_provider_messages
                else _PUBLIC_RADAR_ERROR_MESSAGES["AI_PROVIDER_UNAVAILABLE"]
            )
        else:
            item["last_error"] = _PUBLIC_RADAR_ERROR_MESSAGES["SOURCE_FAILED"]
    return item


_SEARCH_UPDATE_LABELS = {
    "source_screened": "ChatGPT 已筛选",
    "pending": "待官网核验",
    "verified": "已官网核验",
    "conflicted": "核验信息冲突",
    "rejected": "未通过核验",
}

_REVIEW_REASON_LABELS = {
    "not_campus": "未识别到明确的校园招聘信息",
    "location_outside_scope": "地点不在当前求职范围内",
    "official_page_non_campus": "公开页面未显示校园招聘",
    "official_page_unreadable": "公开页面暂时无法读取",
    "page_missing_official_domain_evidence": "未能确认官方招聘页面",
    "page_missing_company_evidence": "页面未能确认招聘主体",
    "page_missing_current_cohort_evidence": "页面未能确认当前届次",
    "page_missing_title_evidence": "页面未能确认岗位名称",
    "page_missing_open_application_evidence": "页面未能确认当前可投递",
    "location_unconfirmed": "地点信息暂未确认",
    "official_page_fetch_failed": "官方页面暂时无法访问",
    "invalid_official_url": "链接不满足公开招聘链接要求",
    "expired": "来源标注的截止日期已过",
    "closed": "来源已标记为关闭",
    "user_added_to_pool": "你已手动加入机会池",
}


def _public_search_update(job: dict, *, include_detail: bool = False) -> dict:
    """Expose a normalized discovery candidate without presenting it as fact."""
    allowed = [
        "id", "external_id", "program_id", "company", "title", "city", "region",
        "employer_type", "industry", "primary_category", "organization_category",
        "industry_tags", "role_tags", "official_url", "application_url",
        "opening_date", "closing_date", "status", "verification_status", "confidence_score", "tags",
        "program_name", "recruitment_year", "first_seen_at", "last_seen_at",
        "last_changed_at", "latest_event_type", "latest_event_at",
    ]
    if include_detail:
        allowed.extend(["description", "responsibilities", "requirements"])
    else:
        allowed.append("requirements")
    item = {key: job.get(key) for key in allowed}
    item["source_ratings"] = [
        {
            key: _redact_public_text(value, limit=280) if key == "reason" else value
            for key, value in rating.items()
            if key not in {"rating_key", "observed_at"}
        }
        for rating in merge_source_ratings(job.get("source_ratings"), job.get("source_rating"))
    ]
    for field in ("official_url", "application_url"):
        item[field] = _public_reference_url(item.get(field))
    for field in (
        "company", "title", "city", "region", "employer_type", "industry",
        "description", "responsibilities", "requirements", "program_name", "external_id",
        "primary_category", "organization_category",
    ):
        if item.get(field):
            item[field] = _redact_public_text(
                str(item[field]), limit=2_000 if include_detail else 320
            )
    for field in ("tags", "industry_tags", "role_tags"):
        item[field] = [
            _redact_public_text(str(value), limit=100)
            for value in list(item.get(field) or [])
        ]

    public_sources = []
    for source in list(job.get("sources") or []):
        public_sources.append({
            "source_id": _redact_public_text(str(source.get("source_id") or ""), limit=64),
            "name": _redact_public_text(str(source.get("name") or ""), limit=160),
            "source_type": str(source.get("source_type") or "")[:40],
            "trust_level": str(source.get("trust_level") or "")[:20],
            "source_url": _public_reference_url(source.get("source_url")),
            "verification_role": str(source.get("verification_role") or "")[:20],
            "discovered_at": source.get("discovered_at"),
            "last_seen_at": source.get("last_seen_at"),
            "active": bool(source.get("active")),
        })
    item["sources"] = public_sources
    item["discovered_by"] = [
        source for source in public_sources
        if source["trust_level"] == "discovery"
    ]
    item["verified_by"] = [
        source for source in public_sources
        if source["verification_role"] == "verification"
    ]

    verification_status = str(item.get("verification_status") or "pending")
    item["review_state"] = verification_status
    item["review_label"] = _SEARCH_UPDATE_LABELS.get(
        verification_status, "核验状态未知"
    )
    item["officially_verified"] = verification_status == "verified"
    item["source_screened"] = verification_status == SOURCE_SCREENED
    closing_date = str(item.get("closing_date") or "")
    still_open = item.get("status") == "open" and (
        not closing_date or closing_date > date.today().isoformat()
    )
    item["published_as_active_job"] = bool(
        (item["officially_verified"] or item["source_screened"]) and still_open
    )
    item["is_candidate"] = not (item["officially_verified"] or item["source_screened"])
    return item


def _public_search_update_detail(job: dict) -> dict:
    return _public_search_update(job, include_detail=True)


def _public_review_candidate(candidate: dict) -> dict:
    """Safe, actionable candidate projection for the personal review desk."""
    allowed = (
        "id", "company", "employer_type", "title", "city", "industry",
        "official_url", "canonical_url", "opening_date", "closing_date",
        "requirements", "tags", "evidence", "verification_status",
        "verification_reason", "first_seen_at", "last_seen_at",
    )
    item = {key: candidate.get(key) for key in allowed}
    item["official_url"] = _public_reference_url(item.get("official_url") or item.get("canonical_url"))
    item.pop("canonical_url", None)
    for field in ("company", "employer_type", "title", "city", "industry", "requirements"):
        item[field] = _redact_public_text(str(item.get(field) or ""), limit=1_200)
    item["tags"] = [_redact_public_text(str(value), limit=100) for value in list(item.get("tags") or [])][:30]
    item["evidence"] = [
        _redact_public_text(str(value), limit=280)
        for value in list(item.get("evidence") or [])
        if isinstance(value, str)
    ][:3]
    reason = str(item.get("verification_reason") or "")
    item["review_reason"] = _REVIEW_REASON_LABELS.get(reason, "需要你查看公开链接后决定")
    item["review_status_label"] = _SEARCH_UPDATE_LABELS.get(
        str(item.get("verification_status") or "pending"), "等待处理"
    )
    item["review_status"] = item.get("verification_status") or "pending"
    item["source_name"] = CHATGPT_SOURCE_TITLES.get(candidate.get("source_id"), "公开招聘来源")
    deadline = candidate.get("verified_closing_date") or candidate.get("closing_date")
    item["can_add_to_pool"] = (
        item["review_status"] in {"pending", "rejected"} and bool(item["official_url"])
        and candidate.get("incoming_status") != "closed"
        and (not deadline or str(deadline) > date.today().isoformat())
    )
    return item


def _validated_future_radar_categories(values: list[str]) -> list[str]:
    allowed_categories = set(PRIMARY_CATEGORY_CODES)
    selected_categories = {
        str(value).strip() for value in values if str(value).strip()
    }
    unknown_categories = selected_categories - allowed_categories
    if unknown_categories:
        raise HTTPException(
            status_code=422,
            detail=f"Unknown Future Radar category: {sorted(unknown_categories)[0]}",
        )
    return sorted(selected_categories)


def _radar_company_aliases() -> dict[str, str]:
    return {
        radar_normalized_key(alias): radar_normalized_key(target.canonical_name)
        for target in build_employer_search_targets()
        for alias in target.aliases
    }


def _public_radar_opportunity(
    job: dict, profile: dict, *, include_detail: bool = False,
    public_input: dict | None = None,
) -> dict:
    # Sanitize before scoring so derived labels cannot copy private transport
    # fields. Explicit original ratings and official verification stay separate.
    if public_input is None:
        public_input = _public_search_update(job, include_detail=include_detail)
    item = score_job(public_input, profile)
    program_listing = is_recruitment_program_listing(job)
    item["listing_kind"] = "recruitment_program" if program_listing else "job"
    item["is_specific_job"] = not program_listing
    if program_listing:
        # A company's broad campaign is useful to open/apply to, but scoring
        # it as a concrete vacancy would manufacture a job-level T rating.
        for field in (
            "job_score", "match_score", "employer_score", "role_score",
            "career_value_score", "job_condition_score", "tier_code",
            "raw_job_score", "calibration_adjustment", "calibration_reason",
        ):
            item[field] = None
        item["score_breakdown"] = {key: None for key in item.get("score_breakdown", {})}
        item["dimension_scores"] = {key: None for key in item.get("dimension_scores", {})}
        item["scoring_factors"] = {
            key: {**value, "score": None, "contribution": None}
            for key, value in item.get("scoring_factors", {}).items()
        }
        item["scoring_status"] = "unscored_program_listing"
        item["system_tier_code"] = None
        item["system_job_score"] = None
        if item.get("rating_status") == "applied":
            item["rating_status"] = "program_reference"
        item["positive_reasons"] = []
        item["negative_reasons"] = ["这是企业招聘项目，尚未细分到具体岗位，暂不生成岗位 T 级"]
        item["match_reasons"] = []
        item["fit_tags"] = []
        item["technical_hard"] = False
        item["quant_barrier"] = False
        item["manual_override"] = False
    item["employer_categories"] = sorted(semantic_employer_categories(item))
    item["opportunity_kind"] = (
        "verified" if item["officially_verified"] else
        "source_screened" if item["source_screened"] else "discovered"
    )
    item["available_in_main_pool"] = True
    tier = item.get("tier_code")
    item["tier_bucket"] = (
        tier if tier in {definition["code"] for definition in TIER_DEFINITIONS}
        else "BELOW_PRIORITY" if tier else "UNRANKED"
    )
    if item["review_state"] == "pending":
        item["review_label"] = "搜索发现"
    elif item["review_state"] == "conflicted":
        item["review_label"] = "来源信息有差异"
    return item


def _radar_scoring_scope(user_id: int, profile: dict) -> str:
    # Every profile field (including updated_at) participates; cache keys keep
    # only the digest. Rule/code changes cannot reuse an old scoring result.
    return scoring_scope(user_id, profile, {
        "version": SCORING_VERSION, "weights": SCORING_WEIGHTS,
        "tiers": TIER_DEFINITIONS,
        "scorer": id(score_job), "presenter": id(_public_radar_opportunity),
    })


def _radar_search_metadata() -> dict:
    result: dict = {
        "scope": {
            "category_count": len(PERSONAL_MONITOR_POOLS),
            "list_entry_count": sum(len(pool["employers"]) for pool in PERSONAL_MONITOR_POOLS),
            "target_count": len(build_employer_search_targets()),
            "batch_count": len(build_employer_search_batches()),
        },
        "coverage": None,
    }
    snapshot = future_radar_service.repository.discovery_summary(
        "openai-public-web-search"
    )
    if snapshot and snapshot["metadata"].get("coverage"):
        coverage = snapshot["metadata"]["coverage"]
        result["coverage"] = {
            key: coverage.get(key, 0)
            for key in (
                "target_count", "searched_count", "failed_count",
                "employers_with_candidates_count", "batch_count",
                "failed_batch_count", "coverage_percent",
            )
        }
        failed_employers = coverage.get("failed_employers")
        # Coverage is auxiliary discovery metadata. A provider's null/malformed
        # list must not turn an otherwise readable opportunity pool into 500.
        if not isinstance(failed_employers, list):
            failed_employers = []
        result["coverage"]["failed_employers"] = [
            _redact_public_text(str(name), limit=160)
            for name in failed_employers
            if isinstance(name, str)
        ]
        result["coverage"]["completed_at"] = snapshot["fetched_at"]
    result["search_status"] = snapshot.get("status", "pending")
    return result


def _reject_secret_like_config(value: object, *, path: str = "config") -> None:
    """Source config is versioned operational data, never a secret store."""
    if isinstance(value, dict):
        for key, item in value.items():
            if any(marker in str(key).casefold() for marker in ("secret", "token", "password", "api_key", "apikey")):
                raise HTTPException(
                    status_code=422,
                    detail=f"{path}.{key} must be configured through server environment variables.",
                )
            _reject_secret_like_config(item, path=f"{path}.{key}")
    elif isinstance(value, list):
        for index, item in enumerate(value):
            _reject_secret_like_config(item, path=f"{path}[{index}]")


@app.get("/api/future-radar/dashboard")
def future_radar_dashboard(user: User) -> dict:
    del user
    return _public_radar_dashboard(future_radar_service.repository.dashboard())


@app.get("/api/future-radar/pipeline-summary")
def future_radar_pipeline_summary(user: User) -> dict:
    """Expose the end-to-end monitoring chain without changing stored jobs."""
    from .future_radar import personal

    dashboard = _public_radar_dashboard(future_radar_service.repository.dashboard())
    pending_events, through_event_id = personal.pending_events(database.connect, user["id"])
    counts = dashboard["counts"]
    return {
        "stages": [
            {"id": "ingest", "label": "数据接入", "count": dashboard["sources"]["enabled"], "status": "ready" if dashboard["sources"]["enabled"] else "needs_source"},
            {"id": "extract", "label": "结构化抽取", "count": counts["total_jobs"], "status": "ready"},
            {"id": "validate", "label": "规则校验", "count": counts["verified"], "pending": counts["pending"] + counts["conflicted"], "status": "ready"},
            # Priority is personalized and computed by the opportunity pool.
            # Do not run that expensive projection merely to paint this summary.
            {"id": "prioritize", "label": "优先级评估", "count": None, "status": "ready"},
            {"id": "deliver", "label": "结果推送", "count": len(pending_events), "status": "ready"},
        ],
        "closing_soon": counts["closing_soon"],
        "pending_notification_count": len(pending_events),
        "through_event_id": through_event_id,
        "last_successful_scan": dashboard.get("last_successful_scan"),
        "run_in_progress": dashboard.get("run_in_progress", False),
    }


@app.get("/api/future-radar/timeseries")
def future_radar_timeseries(user: User, days: int = Query(default=90, ge=7, le=365)) -> dict:
    """Trend public scan throughput and verified opportunity changes."""
    cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).date().isoformat()
    with database.connect() as connection:
        run_rows = connection.execute("""SELECT substr(started_at,1,10) AS day,
            COUNT(*) AS runs, SUM(sources_succeeded) AS sources_succeeded,
            SUM(new_jobs) AS new_jobs, SUM(updated_jobs) AS updated_jobs,
            SUM(closed_jobs) AS closed_jobs FROM radar_runs
            WHERE started_at>=? AND status IN ('success','partial_success')
            GROUP BY substr(started_at,1,10) ORDER BY day""", (cutoff,)).fetchall()
        event_rows = connection.execute("""SELECT substr(detected_at,1,10) AS day,event_type,COUNT(*) AS count
            FROM radar_events WHERE detected_at>=? GROUP BY substr(detected_at,1,10),event_type ORDER BY day""",
                                        (cutoff,)).fetchall()
    by_day: dict[str, dict[str, int]] = {}
    for row in run_rows:
        by_day[str(row["day"])] = {"runs": int(row["runs"] or 0),
                                   "sources_succeeded": int(row["sources_succeeded"] or 0),
                                   "new_jobs": int(row["new_jobs"] or 0),
                                   "updated_jobs": int(row["updated_jobs"] or 0),
                                   "closed_jobs": int(row["closed_jobs"] or 0),
                                   "new_events": 0, "updated_events": 0, "closed_events": 0}
    for row in event_rows:
        item = by_day.setdefault(str(row["day"]), {"runs": 0, "sources_succeeded": 0,
            "new_jobs": 0, "updated_jobs": 0, "closed_jobs": 0,
            "new_events": 0, "updated_events": 0, "closed_events": 0})
        event = str(row["event_type"] or "").casefold()
        key = "closed_events" if "closed" in event else "updated_events" if "update" in event else "new_events" if "new" in event else None
        if key:
            item[key] += int(row["count"] or 0)
    history_database = "PostgreSQL" if settings.database_backend == "postgres" else "SQLite"
    return {"days": days, "from": cutoff, "method": f"{history_database} OLTP run/event history aggregated into daily analytical series",
            "points": [{"day": day, **by_day[day]} for day in sorted(by_day)],
            "privacy": "Only aggregate counts from public-source monitoring runs and events are returned; no personal application state."}


@app.get("/api/future-radar/graph")
def future_radar_relationship_graph(user: User) -> dict:
    """Sync all eligible visible job entities and return graph evidence."""
    if not settings.neo4j_uri:
        return {"status": "not_configured", "nodes": [], "relationships": [],
                "message": "请配置 Neo4j；PostgreSQL 岗位池不受影响。"}
    from .future_radar import personal
    from .future_radar.geography import china_place_catalog, geography_projection

    started = time.perf_counter()
    jobs = future_radar_service.repository.list_graph_opportunities(
        application_states=personal.application_states(database.connect, user["id"]),
        public_url=_public_reference_url,
        input_sanitizer=_public_search_update_detail,
        company_aliases=_radar_company_aliases(),
        cache_scope=scoring_scope(user["id"], {}, "complete-public-graph-v2"),
    )
    read_finished = time.perf_counter()
    graph = neo4j_opportunity_graph.sync_opportunities(jobs)
    logging.getLogger("uvicorn.error").info(
        "radar_graph_timing rows=%d read_ms=%d neo4j_ms=%d total_ms=%d",
        len(jobs), round((read_finished - started) * 1000),
        round((time.perf_counter() - read_finished) * 1000),
        round((time.perf_counter() - started) * 1000),
    )
    if graph.get("status") != "synced":
        return graph
    nodes: dict[str, dict] = {}
    edges = []
    catalog = china_place_catalog()
    within_edges = set()
    for item in graph.get("items", []):
        employer = str(item.get("employer") or "").strip()
        job_id = str(item.get("id") or "").strip()
        title = str(item.get("title") or "").strip()
        company_id, opportunity_id = f"employer:{employer.casefold()}", f"opportunity:{job_id}"
        if employer:
            nodes[company_id] = {"id": company_id, "label": employer, "kind": "employer"}
        if job_id:
            nodes[opportunity_id] = {"id": opportunity_id, "label": title, "kind": "opportunity"}
            if employer: edges.append({"source": company_id, "target": opportunity_id, "kind": "POSTS"})
        for skill in item.get("skills") or []:
            skill_id = f"skill:{str(skill).casefold()}"
            nodes[skill_id] = {"id": skill_id, "label": str(skill), "kind": "skill"}
            edges.append({"source": opportunity_id, "target": skill_id, "kind": "REQUIRES"})
        places = item.get("places") or []
        locations, within = catalog.hierarchy(places)
        for place in locations:
            location_id = f"location:{place['id']}"
            nodes[location_id] = {"id": location_id, "label": place["name"], "kind": "location",
                                  "level": place["level"], "place": place}
        for place in places:
            if f"location:{place.get('id')}" in nodes:
                edges.append({"source": opportunity_id, "target": f"location:{place['id']}", "kind": "LOCATED_IN"})
        for link in within:
            pair = (link["child"], link["parent"])
            if pair not in within_edges:
                edges.append({"source": f"location:{link['child']}", "target": f"location:{link['parent']}", "kind": "WITHIN"})
                within_edges.add(pair)
    graph.update({"nodes": list(nodes.values()), "relationships": edges,
                  "geography": geography_projection(graph.get("items", []), catalog=catalog),
                  "postgres_opportunities_considered": len(jobs),
                  "privacy": "Only public employer, role, location and skill attributes are copied; personal application states are not stored."})
    return graph


@app.get("/api/future-radar/search-updates")
def future_radar_search_updates(
    user: User,
    page: int = Query(default=1, ge=1, le=100_000),
    page_size: int = Query(default=50, ge=1, le=100),
    status_filter: Literal["open", "closed", "unknown", "all"] = Query(
        default="open", alias="status"
    ),
    verification_status: Literal[
        "pending", "verified", "conflicted", "rejected", "source_screened"
    ] | None = None,
    source_id: str | None = Query(default=None, max_length=64),
    company: str | None = Query(default=None, max_length=160),
    q: str | None = Query(default=None, max_length=160),
    sort: Literal["changed", "closing", "opening", "first_seen", "company"] = "changed",
    category: list[str] = Query(default=[]),
) -> dict:
    """List discovery candidates separately from officially verified jobs."""
    del user
    selected_categories = _validated_future_radar_categories(category)
    filters = {
        "status": status_filter,
        "verification_status": verification_status,
        "source_id": source_id,
        "company": company,
        "q": q,
        "sort": sort,
        "active_only": status_filter == "open",
        "primary_categories": selected_categories,
        "discovery_source_only": True,
    }
    result = future_radar_service.repository.list_jobs(
        page=page, page_size=page_size, filters=filters
    )
    candidates = [_public_search_update(job) for job in result["items"]]
    result["items"] = candidates
    result["candidates"] = candidates
    result["stats"] = future_radar_service.repository.job_stats(filters=filters)
    result.update(_radar_search_metadata())
    result["pool"] = "search_updates"
    result["notice"] = (
        "搜索档案保留来源与核验状态；有有效公开链接的校招发现可直接在机会主池查看，"
        "不必等待官网核验。已关闭、过期或被拒绝的记录不在主池展示。"
    )
    return result


@app.get("/api/future-radar/search-updates/{job_id}")
def future_radar_search_update(job_id: str, user: User) -> dict:
    del user
    job = future_radar_service.repository.get_job(job_id)
    if not job or not any(
        source.get("trust_level") == "discovery"
        for source in list(job.get("sources") or [])
    ):
        raise HTTPException(status_code=404, detail="Search update not found.")
    return _public_search_update(job)


@app.get("/api/future-radar/review-candidates")
def future_radar_review_candidates(
    user: User,
    review_status: Literal["pending", "rejected", "source_screened", "accepted", "verified", "needs_review", "all"] = Query(default="needs_review"),
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    source_scope: Literal["chatgpt", "all"] = Query(default="all"),
) -> dict:
    """List candidates that did not enter the public pool automatically.

    The list contains only public job fields and a concise, user-facing reason;
    it never reveals private ChatGPT/source identifiers or diagnostic payloads.
    """
    del user
    statuses = {
        "all": ("source_screened", "accepted", "pending", "rejected"),
        "needs_review": ("pending", "rejected"),
    }.get(review_status, (review_status,))
    result = database.paginate_recruitment_ingest_review_candidates(
        statuses=statuses, limit=limit, offset=offset,
        source_ids=tuple(EXPECTED_CHATGPT_SOURCE_IDS) if source_scope == "chatgpt" else None,
    )
    return {
        **result,
        "items": [_public_review_candidate(item) for item in result["items"]],
        "notice": "已筛选来自聊天筛选；已核验来自官网证据；尚未入池与未通过记录保留具体原因。未通过不等于信源故障，也不一定表示岗位不存在。",
    }


@app.post("/api/future-radar/review-candidates/{candidate_id}/add-to-pool")
def future_radar_add_review_candidate_to_pool(candidate_id: str, user: User) -> dict:
    del user
    if not re.fullmatch(r"candidate-[0-9a-f]{32}", candidate_id):
        raise HTTPException(status_code=404, detail="Candidate not found.")
    candidate = database.add_recruitment_ingest_candidate_to_pool(candidate_id)
    if candidate is None:
        raise HTTPException(
            status_code=409,
            detail="该候选不存在、已关闭，或其截止日期已经过去。",
        )
    bridge_status = "queued"
    try:
        bridge = future_radar_service.run(
            trigger_type="user_candidate_pool_add",
            scan_type="quick",
            source_ids=["legacy-search-discovery"],
            bridge_candidate_ids=[candidate_id],
        )
        bridge_status = "projected" if bridge.get("status") == "success" else "queued"
    except RadarRunBusy:
        # The durable candidate is already source-screened; the next ordinary
        # local bridge will project it without asking the user to repeat this.
        bridge_status = "queued"
    except Exception:
        logger.warning("Manual candidate bridge deferred", exc_info=True)
    return {
        "item": _public_review_candidate(candidate),
        "pool_status": bridge_status,
        "notice": "已加入你的机会池；来源状态保留为你手动确认，不会标记为官网核验。",
    }


@app.get("/api/future-radar/opportunities")
def future_radar_opportunities(
    user: User,
    application_status: Literal["applied", "not_applied", "planned", "skipped", "all"] | None = None,
    page: int = Query(default=1, ge=1, le=100_000),
    page_size: int = Query(default=50, ge=1, le=100),
    status_filter: Literal["active", "open", "closed", "unknown", "all"] = Query(default="active", alias="status"),
    verification_status: Literal["pending", "verified", "conflicted", "rejected", "source_screened"] | None = None,
    company: str | None = Query(default=None, max_length=160),
    city: str | None = Query(default=None, max_length=160),
    region: str | None = Query(default=None, max_length=160),
    employer_type: str | None = Query(default=None, max_length=80),
    industry: str | None = Query(default=None, max_length=120),
    program_id: str | None = Query(default=None, max_length=180),
    source_id: str | None = Query(default=None, max_length=64),
    q: str | None = Query(default=None, max_length=160),
    event_type: Literal["NEW", "UPDATED", "CLOSED", "REOPENED", "VERIFIED"] | None = None,
    opening_before: date | None = None,
    opening_after: date | None = None,
    closing_before: date | None = None,
    closing_after: date | None = None,
    sort: Literal["changed", "closing", "opening", "first_seen", "company"] = "changed",
    category: list[str] = Query(default=[]),
    tier_code: Literal[
        "T0", "T0.5", "T1", "T1.5", "T2", "T2.5", "T3", "UNRANKED", "BELOW_PRIORITY"
    ] | None = None,
    priority_only: bool = False,
    balanced_only: bool = False,
    compact: bool = False,
    view: Literal["jobs", "companies"] = "jobs",
    company_key: str | None = Query(default=None, max_length=100),
) -> JSONResponse:
    """Include usable discoveries; optionally focus or balance the visible rows.

    The API default remains the complete matching pool. Priority, balance and
    tier selections affect grouping/pagination, not stored records or scoring.
    """
    memory_before = log_memory_checkpoint(
        logger, "job_pool_read", "before", page=page, page_size=page_size, view=view,
    )
    started = time.perf_counter()
    filters = {
        "application_status": application_status,
        "status": status_filter, "verification_status": verification_status,
        "company": company, "city": city, "region": region,
        "employer_type": employer_type, "industry": industry,
        "program_id": program_id, "source_id": source_id, "q": q,
        "event_type": event_type,
        "opening_before": opening_before.isoformat() if opening_before else None,
        "opening_after": opening_after.isoformat() if opening_after else None,
        "closing_before": closing_before.isoformat() if closing_before else None,
        "closing_after": closing_after.isoformat() if closing_after else None,
        "sort": sort, "active_only": status_filter in {"active", "open"},
        "primary_categories": _validated_future_radar_categories(category),
        "tier_code": tier_code, "priority_only": priority_only,
        "balanced_only": balanced_only,
        "view": view, "company_key": company_key,
    }
    profile = database.get_recruitment_profile(user["id"])
    from .future_radar import personal
    application_states = personal.application_states(database.connect, user["id"])
    inputs_finished = time.perf_counter()
    result = future_radar_service.repository.list_opportunities(
        application_states=application_states,
        page=page, page_size=page_size, filters=filters,
        public_url=_public_reference_url,
        prepare=lambda job: _public_radar_opportunity(job, profile),
        input_sanitizer=_public_search_update,
        prepare_sanitized=lambda job, public: _public_radar_opportunity(job, profile, public_input=public),
        company_aliases=_radar_company_aliases(),
        cache_scope=_radar_scoring_scope(user["id"], profile),
    )
    pool_finished = time.perf_counter()
    if not compact:
        # Older clients keep their aliases. The current UI explicitly asks for
        # compact mode so large scored records are serialized/sent only once.
        if view == "companies":
            result["companies"] = result["items"]
        else:
            result["jobs"] = result["items"]
            result["opportunities"] = result["items"]
    result["tier_definitions"] = list(TIER_DEFINITIONS)
    result["pool"] = "opportunities"
    # The browser polls this marker through the tiny events response.  It
    # avoids re-reading the full, scored pool when no source/job changed.
    result["opportunity_revision"] = future_radar_service.repository.opportunity_revision_marker()
    result.update(_radar_search_metadata())
    # These public records contain only JSON-compatible primitives. Avoid
    # FastAPI recursively encoding the same large compatibility lists again.
    response = JSONResponse(content=result)
    logging.getLogger("uvicorn.error").info(
        "radar_request_timing inputs_ms=%d pool_ms=%d metadata_response_ms=%d total_ms=%d",
        round((inputs_finished - started) * 1000),
        round((pool_finished - inputs_finished) * 1000),
        round((time.perf_counter() - pool_finished) * 1000),
        round((time.perf_counter() - started) * 1000),
    )
    log_memory_checkpoint(
        logger, "job_pool_read", "after", before_mb=memory_before,
        page=page, page_size=page_size, view=view, total=result.get("total"),
    )
    return response


@app.get("/api/future-radar/opportunities/{job_id}")
def future_radar_opportunity(job_id: str, user: User) -> dict:
    from .future_radar import personal
    profile = database.get_recruitment_profile(user["id"])
    job = future_radar_service.repository.get_prepared_opportunity(
        job_id, public_url=_public_reference_url, company_aliases=_radar_company_aliases(),
        application_states=personal.application_states(database.connect, user["id"]),
        prepare=lambda item: _public_radar_opportunity(item, profile, include_detail=True),
        input_sanitizer=_public_search_update_detail,
        prepare_sanitized=lambda item, public: _public_radar_opportunity(
            item, profile, include_detail=True, public_input=public,
        ),
        cache_scope=_radar_scoring_scope(user["id"], profile) + ":detail",
        include_member_ids=True,
    )
    if not job:
        raise HTTPException(status_code=404, detail="Radar opportunity not found.")
    members = list(job.pop("_member_ids", []))
    if members:
        with database.connect() as connection:
            row = connection.execute(
                "SELECT id FROM radar_jobs WHERE verification_status='verified' AND id IN ("
                + ",".join("?" for _ in members) + ") ORDER BY last_changed_at DESC,id LIMIT 1", members,
            ).fetchone()
        job["history_job_id"] = row["id"] if row else None
    return job


class RadarApplicationRequest(BaseModel):
    status: Literal["applied", "not_applied", "planned", "skipped"]


class RadarApplicationRecordRequest(BaseModel):
    """Explicit personal history; an unknown role must remain unknown."""

    model_config = ConfigDict(extra="forbid")
    company: str = Field(min_length=1, max_length=160)
    title: str | None = Field(default=None, max_length=240)
    batch: str | None = Field(default=None, max_length=160)
    location: str | None = Field(default=None, max_length=160)
    notes: str | None = Field(default=None, max_length=1000)
    confirmed_date: date | None = None
    status: Literal["applied"] = "applied"

    @field_validator("company", "title", "batch", "location", "notes", mode="before")
    @classmethod
    def trim_record_text(cls, value):
        if not isinstance(value, str):
            return value
        value = value.strip()
        if re.search(r"(?:chatgpt\.com|chat\.openai\.com)/(?:c|g)/", value, re.I):
            raise ValueError("Do not include private conversation links in application records.")
        return value or None


def _validate_application_record_key(record_key: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9_.:-]{1,120}", record_key):
        raise HTTPException(status_code=422, detail="Invalid application record key.")
    return record_key


@app.get("/api/future-radar/application-records")
def radar_application_records(
    user: User,
    page: int = Query(default=1, ge=1, le=100_000),
    page_size: int = Query(default=100, ge=1, le=200),
) -> dict:
    from .future_radar import personal
    return personal.application_records(database.connect, user["id"], page=page, page_size=page_size)


@app.put("/api/future-radar/application-records/{record_key}")
def radar_set_application_record(record_key: str, request: RadarApplicationRecordRequest, user: User) -> dict:
    from .future_radar import personal
    return personal.set_application_record(
        database.connect, user["id"], _validate_application_record_key(record_key),
        request.model_dump(mode="json"), database.utc_now(),
    )


@app.delete("/api/future-radar/application-records/{record_key}")
def radar_delete_application_record(record_key: str, user: User) -> dict:
    from .future_radar import personal
    personal.delete_application_record(database.connect, user["id"], _validate_application_record_key(record_key))
    return {"deleted": True}


@app.put("/api/future-radar/opportunities/{job_id}/application")
def radar_set_application(job_id: str, request: RadarApplicationRequest, user: User) -> dict:
    from .future_radar import personal
    profile = database.get_recruitment_profile(user["id"])
    job = future_radar_service.repository.get_prepared_opportunity(
        job_id, public_url=_public_reference_url, company_aliases=_radar_company_aliases(),
        prepare=lambda item: _public_radar_opportunity(item, profile),
        input_sanitizer=_public_search_update,
        prepare_sanitized=lambda item, public: _public_radar_opportunity(item, profile, public_input=public),
        cache_scope=_radar_scoring_scope(user["id"], profile), include_member_ids=True,
    )
    if not job:
        raise HTTPException(status_code=404, detail="Radar opportunity not found.")
    personal.set_application(database.connect, user["id"], job["id"], job["_member_ids"],
                         request.status, database.utc_now())
    return {"job_id": job["id"], "application_status": request.status}


class RadarSavedJobRequest(BaseModel):
    priority: int = Field(default=100, ge=1, le=10000)


class RadarNotificationAck(BaseModel):
    through_event_id: int = Field(ge=0)


@app.get("/api/future-radar/saved-jobs")
def radar_saved_jobs(user: User) -> dict:
    from .future_radar import personal
    memory_before = log_memory_checkpoint(logger, "saved_jobs_read", "before")
    items = personal.saved_jobs(database.connect, user["id"])
    application_states = personal.application_states(database.connect, user["id"])
    profile = database.get_recruitment_profile(user["id"])
    for item in items:
        # A saved row already contains its public snapshot. Refresh only the
        # exact database record; the former detail route scanned and scored
        # the complete opportunity pool once per saved item.
        current = future_radar_service.repository.get_job(item["job"]["id"])
        if current is None:
            item["unavailable"] = True
        else:
            snapshot = item["job"]
            refreshed = _public_radar_opportunity(current, profile)
            for key in (
                "display_company_key", "display_company_name",
                "display_company_grouping",
            ):
                if key in snapshot and key not in refreshed:
                    refreshed[key] = snapshot[key]
            item["job"] = refreshed
        item["job"]["application_status"] = application_states.get(
            item["job"]["id"], item["job"].get("application_status", "not_applied")
        )
    result = {"items": [
        item for item in items if item["job"].get("application_status") != "skipped"
    ]}
    log_memory_checkpoint(
        logger, "saved_jobs_read", "after", before_mb=memory_before,
        saved_count=len(result["items"]),
    )
    return result


@app.put("/api/future-radar/saved-jobs/{job_id}")
def radar_save_job(job_id: str, request: RadarSavedJobRequest, user: User) -> dict:
    from .future_radar import personal
    job = future_radar_opportunity(job_id, user)
    personal.save_job(database.connect, user["id"], job, request.priority, database.utc_now())
    return {"saved": True, "priority": request.priority}


@app.patch("/api/future-radar/saved-jobs/{job_id}")
def radar_prioritize_job(job_id: str, request: RadarSavedJobRequest, user: User) -> dict:
    with database.connect() as connection:
        changed = connection.execute(
            "UPDATE radar_saved_jobs SET priority=? WHERE user_id=? AND job_id=?",
            (request.priority, user["id"], job_id),
        ).rowcount
    if not changed:
        raise HTTPException(status_code=404, detail="Saved job not found")
    return {"priority": request.priority}


@app.delete("/api/future-radar/saved-jobs/{job_id}")
def radar_unsave_job(job_id: str, user: User) -> dict:
    with database.connect() as connection:
        connection.execute("DELETE FROM radar_saved_jobs WHERE user_id=? AND job_id=?", (user["id"], job_id))
    return {"saved": False}


@app.get("/api/future-radar/notifications")
def radar_notifications(user: User) -> dict:
    from .future_radar import personal
    memory_before = log_memory_checkpoint(logger, "notification_read", "before")
    events, through = personal.pending_events(database.connect, user["id"])
    application_states = personal.application_states(database.connect, user["id"])
    profile = database.get_recruitment_profile(user["id"])
    current_jobs = future_radar_service.repository.get_notification_jobs(
        [event["entity_id"] for event in events],
    )
    items = []
    seen = set()
    for event in events:
        if event["entity_id"] in seen:
            continue
        current = current_jobs.get(event["entity_id"])
        if current is None:
            continue
        job = _public_radar_opportunity(current, profile)
        job["application_status"] = application_states.get(
            job["id"], "not_applied",
        )
        seen.add(event["entity_id"])
        if job.get("application_status") != "skipped":
            items.append({"event_id": event["id"], "job": job})
    if not items:
        personal.acknowledge(database.connect, user["id"], through)
    result = {"items": items, "through_event_id": through}
    log_memory_checkpoint(
        logger, "notification_read", "after", before_mb=memory_before,
        event_count=len(events), item_count=len(items),
    )
    return result


@app.post("/api/future-radar/notifications/ack")
def radar_ack_notifications(request: RadarNotificationAck, user: User) -> dict:
    from .future_radar import personal
    try:
        personal.acknowledge(database.connect, user["id"], request.through_event_id)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return {"acknowledged": True}


@app.get("/api/future-radar/jobs")
def future_radar_jobs(
    user: User,
    page: int = Query(default=1, ge=1, le=100_000),
    page_size: int = Query(default=50, ge=1, le=100),
    status_filter: Literal["open", "closed", "unknown", "all"] = Query(default="open", alias="status"),
    verification_status: Literal["pending", "verified", "conflicted", "rejected", "source_screened"] | None = None,
    company: str | None = Query(default=None, max_length=160),
    city: str | None = Query(default=None, max_length=160),
    region: str | None = Query(default=None, max_length=160),
    employer_type: str | None = Query(default=None, max_length=80),
    industry: str | None = Query(default=None, max_length=120),
    program_id: str | None = Query(default=None, max_length=180),
    source_id: str | None = Query(default=None, max_length=64),
    q: str | None = Query(default=None, max_length=160),
    event_type: Literal["NEW", "UPDATED", "CLOSED", "REOPENED", "VERIFIED"] | None = None,
    opening_before: date | None = None,
    opening_after: date | None = None,
    closing_before: date | None = None,
    closing_after: date | None = None,
    sort: Literal["changed", "closing", "opening", "first_seen", "company"] = "changed",
    category: list[str] = Query(default=[]),
) -> dict:
    if verification_status not in (None, "verified"):
        raise HTTPException(
            status_code=422,
            detail="Only officially verified Future Radar jobs are public.",
        )
    selected_categories = _validated_future_radar_categories(category)
    filters = {
        "status": status_filter,
        "verification_status": "verified",
        "company": company,
        "city": city,
        "region": region,
        "employer_type": employer_type,
        "industry": industry,
        "program_id": program_id,
        "source_id": source_id,
        "q": q,
        "event_type": event_type,
        "opening_before": opening_before.isoformat() if opening_before else None,
        "opening_after": opening_after.isoformat() if opening_after else None,
        "closing_before": closing_before.isoformat() if closing_before else None,
        "closing_after": closing_after.isoformat() if closing_after else None,
        "sort": sort,
        "active_only": status_filter == "open",
        "primary_categories": selected_categories,
    }
    profile = database.get_recruitment_profile(user["id"])

    def enrich(job: dict) -> dict:
        scored = score_job(job, profile)
        scored["employer_categories"] = sorted(semantic_employer_categories(scored))
        return scored

    # Structured primary-category filtering happens in the same indexed SQL
    # query as COUNT/LIMIT, before pagination. Secondary industry tags remain
    # available for explanation without duplicating one job across starfields.
    result = future_radar_service.repository.list_jobs(
        page=page, page_size=page_size, filters=filters
    )
    enriched = [enrich(job) for job in result["items"]]
    result["items"] = enriched
    result["jobs"] = enriched
    result["tier_definitions"] = list(TIER_DEFINITIONS)
    return result


@app.get("/api/future-radar/jobs/{job_id}")
def future_radar_job(job_id: str, user: User) -> dict:
    job = future_radar_service.repository.get_job(job_id)
    if not job or job.get("verification_status") != "verified":
        raise HTTPException(status_code=404, detail="Radar job not found.")
    scored = score_job(job, database.get_recruitment_profile(user["id"]))
    scored["employer_categories"] = sorted(semantic_employer_categories(scored))
    return scored


class RadarHistoryChanges(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(default=None, min_length=1, max_length=300)
    city: str | None = Field(default=None, max_length=160)
    region: str | None = Field(default=None, max_length=160)
    opening_date: date | None = None
    closing_date: date | None = None
    status: Literal["open", "closed", "unknown"] | None = None


class RadarHistoryCorrection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    valid_from: datetime
    valid_to: datetime
    expected_revision: str = Field(min_length=20, max_length=40)
    reason: str = Field(min_length=5, max_length=500)
    changes: RadarHistoryChanges


@app.get("/api/future-radar/jobs/{job_id}/history")
def future_radar_job_history(
    job_id: str, user: User, valid_at: datetime | None = None,
    known_at: datetime | None = None,
    page: int = Query(default=1, ge=1, le=100_000),
    page_size: int = Query(default=30, ge=1, le=100),
) -> dict:
    del user
    job = future_radar_service.repository.get_job(job_id)
    if not job or job.get("verification_status") != "verified":
        raise HTTPException(status_code=404, detail="Radar job history not found.")
    try:
        with database.connect() as connection:
            result = radar_history(connection, job["id"], valid_at=valid_at.isoformat() if valid_at else None,
                                   known_at=known_at.isoformat() if known_at else None,
                                   page=page, page_size=page_size)
        for version in result["items"]:
            public = _public_search_update_detail(version["job"])
            version["job"] = {key: public.get(key) for key in version["job"]}
            version["reason"] = _redact_public_text(version["reason"], limit=500)
        return result
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/api/future-radar/jobs/{job_id}/history/corrections")
def correct_future_radar_job_history(
    job_id: str, request: RadarHistoryCorrection,
    _: Annotated[None, Depends(require_admin_dashboard_token)],
) -> dict:
    changes = request.changes.model_dump(mode="json", exclude_unset=True)
    if not changes or any(value is None for key, value in changes.items() if key not in {"opening_date", "closing_date"}):
        raise HTTPException(status_code=422, detail="Provide at least one non-null corrected fact.")
    if (changes.get("opening_date") and changes.get("closing_date")
            and changes["opening_date"] > changes["closing_date"]):
        raise HTTPException(status_code=422, detail="Opening date cannot follow closing date.")
    try:
        with future_radar_service.repository.transaction() as connection:
            return correct_radar_history(connection, job_id, valid_from=request.valid_from.isoformat(),
                                         valid_to=request.valid_to.isoformat(), changes=changes,
                                         expected_revision=request.expected_revision, reason=request.reason)
    except ValueError as exc:
        raise HTTPException(status_code=409 if "reload" in str(exc) else 422, detail=str(exc)) from exc


@app.get("/api/future-radar/programs")
def future_radar_programs(
    user: User,
    page: int = Query(default=1, ge=1, le=100_000),
    page_size: int = Query(default=50, ge=1, le=100),
    status_filter: Literal["open", "closed", "unknown", "all"] = Query(default="open", alias="status"),
    q: str | None = Query(default=None, max_length=160),
) -> dict:
    del user
    result = future_radar_service.repository.list_programs(
        page=page, page_size=page_size, status=status_filter, q=q,
        verification_status="verified",
    )
    result["programs"] = result["items"]
    return result


@app.get("/api/future-radar/programs/{program_id}")
def future_radar_program(program_id: str, user: User) -> dict:
    del user
    program = future_radar_service.repository.get_program(program_id)
    if not program or program.get("verification_status") != "verified":
        raise HTTPException(status_code=404, detail="Recruitment program not found.")
    program["jobs"] = [
        job for job in program.get("jobs", [])
        if job.get("verification_status") == "verified"
    ]
    return program


@app.get("/api/future-radar/events")
def future_radar_events(
    user: User,
    after_event_id: int | None = Query(default=None, ge=0),
    limit: int = Query(default=50, ge=1, le=200),
    event_type: str | None = Query(default=None, max_length=40),
) -> dict:
    del user
    result = future_radar_service.repository.list_events(
        after_event_id=after_event_id, limit=limit,
        event_type=event_type.upper() if event_type else None,
        public_verified_only=True,
    )
    result["events"] = result["items"]
    # Includes discovery/source-screened writes even when the public verified
    # event list is unchanged.  The UI can therefore refresh those leads
    # without a full opportunity request every polling interval.
    result["opportunity_revision"] = future_radar_service.repository.opportunity_revision_marker()
    if after_event_id is not None and result["items"]:
        result["dashboard"] = _public_radar_dashboard(
            future_radar_service.repository.dashboard()
        )
    return result


@app.get("/api/future-radar/changes")
def future_radar_changes(
    user: User,
    cursor: int | None = Query(default=None, ge=0),
    after_event_id: int | None = Query(default=None, ge=0),
    limit: int = Query(default=50, ge=1, le=200),
) -> dict:
    from .future_radar import personal
    profile = database.get_recruitment_profile(user["id"])
    result = future_radar_service.repository.list_opportunity_changes(
        after_event_id=cursor if cursor is not None else after_event_id or 0,
        limit=limit,
        public_url=_public_reference_url,
        prepare=lambda job: _public_radar_opportunity(job, profile),
        input_sanitizer=_public_search_update,
        prepare_sanitized=lambda job, public: _public_radar_opportunity(job, profile, public_input=public),
        company_aliases=_radar_company_aliases(),
        cache_scope=_radar_scoring_scope(user["id"], profile),
        application_states=personal.application_states(database.connect, user["id"]),
    )
    result["changes"] = result["items"]
    result["opportunity_revision"] = future_radar_service.repository.opportunity_revision_marker()
    if result.get("items"):
        result["dashboard"] = _public_radar_dashboard(
            future_radar_service.repository.dashboard()
        )
    return result


@app.get("/api/future-radar/runs")
def future_radar_runs(
    user: User,
    page: int = Query(default=1, ge=1, le=100_000),
    page_size: int = Query(default=20, ge=1, le=100),
) -> dict:
    del user
    result = future_radar_service.repository.list_runs(page=page, page_size=page_size)
    result["items"] = [
        _public_radar_run(run) for run in result["items"]
    ]
    result["runs"] = result["items"]
    return result


@app.get("/api/future-radar/runs/{run_id}")
def future_radar_run_detail(run_id: str, user: User) -> dict:
    del user
    run = future_radar_service.repository.get_run(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Radar run not found.")
    return _public_radar_run(run) or {}


@app.get("/api/future-radar/sources")
def future_radar_sources(user: User, enabled: bool | None = True) -> dict:
    del user
    sources = [
        _public_radar_source(source)
        for source in future_radar_service.repository.list_sources(enabled=enabled)
    ]
    return {"items": sources, "sources": sources, "total": len(sources)}


def _future_radar_run_sources(payload: RadarRunRequest) -> list[str]:
    """Blocking registry validation runs in a worker, never the event loop."""
    scan_type = payload.scan_type
    for source_id in payload.source_ids:
        if not future_radar_service.repository.get_source(source_id):
            raise HTTPException(status_code=404, detail=f"Radar source not found: {source_id}")
    scannable_sources = future_radar_service.repository.manual_scan_sources(
        scan_type,
        source_ids=list(payload.source_ids) or None,
        force=payload.force,
    )
    source_ids = [source["id"] for source in scannable_sources]
    if payload.source_ids:
        unavailable = sorted(set(payload.source_ids) - set(source_ids))
        if unavailable:
            raise HTTPException(
                status_code=422,
                detail=(
                    f"This source is not available for a {scan_type} scan: "
                    f"{unavailable[0]}"
                ),
            )
    if not source_ids:
        raise HTTPException(
            status_code=503,
            detail=(
                "No deterministic Future Radar sources are currently available."
                if scan_type == "quick"
                else "No configured discovery sources are currently available."
            ),
        )
    return source_ids


@app.post("/api/future-radar/run")
async def run_future_radar(
    user: ConsentedUser,
    request: RadarRunRequest | None = None,
    admin_token: Annotated[str | None, Header(alias="X-Admin-Token")] = None,
) -> dict:
    payload = request or RadarRunRequest()
    scan_type = payload.scan_type
    if payload.force:
        configured_token = settings.admin_dashboard_token
        if not configured_token:
            raise HTTPException(
                status_code=503,
                detail="Administrator Force Scan is not configured.",
            )
        if not admin_token or not secrets.compare_digest(admin_token, configured_token):
            raise HTTPException(
                status_code=401,
                detail="Force Scan requires administrator authorization.",
            )
    source_ids = await asyncio.to_thread(_future_radar_run_sources, payload)
    del user
    try:
        result = await asyncio.to_thread(
            future_radar_service.run,
            trigger_type=f"manual_{scan_type}",
            scan_type=scan_type,
            source_ids=source_ids,
            force=payload.force,
        )
        # Run the independent verification queue only after the Radar service
        # acquired and released its authoritative run/source locks. A busy
        # Radar request therefore performs no external candidate fetches.
        # A targeted source repair should finish with that source, without
        # waiting for unrelated candidate pages or expanding the scan scope.
        verification_retry = {"status": "skipped", "reason": "targeted_source_scan"}
        if not payload.source_ids:
            verification_retry = await asyncio.to_thread(
                _reverify_pending_recruitment_candidates_safely,
                limit=100 if scan_type == "deep" else 40,
            )
        result["verification_retry"] = verification_retry
        return _public_radar_run(result) or {}
    except RadarRunBusy as exc:
        raise HTTPException(
            status_code=409,
            detail=f"A {exc.scan_type} Future Radar run is already active.",
            headers={"Retry-After": "3"},
        ) from exc


@app.post("/api/future-radar/sync")
def sync_future_radar(
    request: FrostFireSyncV1,
    _: Annotated[None, Depends(require_recruitment_ingest_token)],
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    try:
        return future_radar_service.sync(
            request.model_dump(mode="json"), idempotency_key=idempotency_key
        )
    except RadarSourceBusy as exc:
        raise HTTPException(status_code=503, detail="Source is busy; retry the same event.", headers={"Retry-After": "3"}) from exc
    except SyncConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/api/future-radar/webhook")
async def receive_future_radar_webhook(request: Request) -> dict:
    """Accept signed push deliveries using the same versioned contract as REST sync."""
    secret = radar_webhook_signing_key(
        explicit=getattr(settings, "future_radar_webhook_secret", ""),
        ingest_token=getattr(settings, "recruitment_ingest_token", ""),
    )
    if not secret:
        raise HTTPException(status_code=503, detail="Future Radar webhook is not configured.")
    if len(secret.encode("utf-8")) < 32:
        raise HTTPException(status_code=503, detail="Future Radar webhook secret is misconfigured.")

    media_type = request.headers.get("content-type", "").partition(";")[0].strip().lower()
    if media_type != "application/json" and not media_type.endswith("+json"):
        raise HTTPException(status_code=415, detail="Webhook payload must be JSON.")

    content_length = request.headers.get("content-length")
    if content_length:
        try:
            if int(content_length) > _FUTURE_RADAR_WEBHOOK_MAX_BYTES:
                raise HTTPException(status_code=413, detail="Webhook payload is too large.")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid Content-Length.") from exc

    timestamp_text = request.headers.get("x-future-radar-timestamp", "").strip()
    signature = request.headers.get("x-future-radar-signature", "").strip()
    if not re.fullmatch(r"[0-9]{1,16}", timestamp_text, flags=re.ASCII):
        raise HTTPException(status_code=401, detail="Missing or invalid webhook signature.")
    try:
        timestamp = int(timestamp_text)
    except ValueError as exc:
        raise HTTPException(status_code=401, detail="Missing or invalid webhook signature.") from exc
    if abs(time.time() - timestamp) > _FUTURE_RADAR_WEBHOOK_CLOCK_SKEW_SECONDS:
        raise HTTPException(status_code=401, detail="Webhook timestamp is outside the allowed window.")

    chunks: list[bytes] = []
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > _FUTURE_RADAR_WEBHOOK_MAX_BYTES:
            raise HTTPException(status_code=413, detail="Webhook payload is too large.")
        chunks.append(chunk)
    body = b"".join(chunks)

    signed = f"{timestamp_text}.".encode("ascii") + body
    expected = hmac.new(secret.encode("utf-8"), signed, hashlib.sha256).hexdigest()
    if not re.fullmatch(r"sha256=[0-9a-fA-F]{64}", signature, flags=re.ASCII) or not hmac.compare_digest(
        signature[7:].lower(), expected
    ):
        raise HTTPException(status_code=401, detail="Invalid webhook signature.")

    try:
        payload = FrostFireSyncV1.model_validate_json(body)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Invalid Future Radar webhook payload.") from exc

    idempotency_key = (
        request.headers.get("idempotency-key", "").strip()
        or request.headers.get("x-future-radar-event-id", "").strip()
        or (payload.batch_id or "").strip()
    )
    if not idempotency_key or len(idempotency_key) > 180:
        raise HTTPException(
            status_code=422,
            detail="Provide a stable Idempotency-Key, X-Future-Radar-Event-Id, or batch_id.",
        )

    try:
        result = await asyncio.to_thread(
            future_radar_service.sync,
            payload.model_dump(mode="json"),
            idempotency_key=idempotency_key,
        )
    except RadarSourceBusy as exc:
        raise HTTPException(status_code=503, detail="Source is busy; retry the same event.", headers={"Retry-After": "3"}) from exc
    except SyncConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    received_at = database.utc_now()
    with future_radar_service.repository.transaction() as connection:
        connection.execute(
            """INSERT INTO radar_webhook_deliveries
               (event_id,source_id,first_received_at,last_received_at,deliveries) VALUES (?,?,?,?,1)
               ON CONFLICT(event_id) DO UPDATE SET last_received_at=excluded.last_received_at,
               deliveries=radar_webhook_deliveries.deliveries+1""",
            (idempotency_key, payload.source_id, received_at, received_at),
        )
    return {"delivery": "processed", **result}


@app.get("/api/future-radar/integrations/status")
def future_radar_integration_status(user: User) -> dict:
    del user
    enabled = bool(radar_webhook_signing_key(
        explicit=getattr(settings, "future_radar_webhook_secret", ""),
        ingest_token=getattr(settings, "recruitment_ingest_token", "")))
    with database.connect() as connection:
        row = connection.execute(
            "SELECT COUNT(*) AS events, COALESCE(SUM(deliveries),0) AS deliveries, MAX(last_received_at) AS last_received_at FROM radar_webhook_deliveries"
        ).fetchone()
    return {"webhook": {"enabled": enabled, **dict(row)}, "rest_sync": True,
            "job_history": "bitemporal", "lstm_runtime": "numpy_cpu"}


@app.post("/api/integrations/chatgpt-monitor/sync")
def sync_chatgpt_monitor(
    request: FrostFireSyncV1,
    _: Annotated[None, Depends(require_future_radar_sync_token)],
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    try:
        return chatgpt_monitor_ingestion_service.ingest(
            request.model_dump(mode="json"), idempotency_key=idempotency_key,
        )
    except RetryableIngestionBusy as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except SyncConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.get("/api/integrations/chatgpt-monitor/recovery/status")
def chatgpt_monitor_recovery_status(
    _: Annotated[None, Depends(require_admin_dashboard_token)],
) -> dict:
    return {
        **chatgpt_monitor_ingestion_service.recovery_status(),
        "source_backfill": source_backfill_coordinator.status(),
    }


@app.post("/api/future-radar/sources", status_code=status.HTTP_201_CREATED)
def create_future_radar_source(
    request: SourceCreateRequest,
    _: Annotated[None, Depends(require_admin_dashboard_token)],
) -> dict:
    payload = request.model_dump(mode="json")
    for key in ("adapter_config", "query_config", "region_config"):
        _reject_secret_like_config(payload.get(key, {}), path=key)
    if payload.get("url"):
        try:
            payload["url"] = canonicalize_radar_url(payload["url"], allow_empty=False)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        payload["domain"] = urllib.parse.urlsplit(payload["url"]).hostname
    try:
        return _public_radar_source(future_radar_service.repository.create_source(payload))
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail="Radar source ID already exists.") from exc


@app.patch("/api/future-radar/sources/{source_id}")
def patch_future_radar_source(
    source_id: str,
    request: SourcePatchRequest,
    _: Annotated[None, Depends(require_admin_dashboard_token)],
) -> dict:
    changes = request.model_dump(mode="json", exclude_unset=True)
    for key in ("adapter_config", "query_config", "region_config"):
        if key in changes:
            _reject_secret_like_config(changes[key], path=key)
    if changes.get("url"):
        try:
            changes["url"] = canonicalize_radar_url(changes["url"], allow_empty=False)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        changes["domain"] = urllib.parse.urlsplit(changes["url"]).hostname
    source = future_radar_service.repository.patch_source(source_id, changes)
    if not source:
        raise HTTPException(status_code=404, detail="Radar source not found.")
    return _public_radar_source(source)


@app.get("/api/workspaces")
def workspaces() -> list[dict]:
    return public_workspace_config()


@app.post("/api/auth/register", status_code=status.HTTP_201_CREATED)
def register(request: AuthRequest, raw_request: Request) -> dict:
    enforce_registration_rate()
    if not request.privacy_accepted:
        raise HTTPException(
            status_code=400,
            detail="You must accept the privacy policy before creating an account.",
        )
    try:
        user = database.create_user(
            request.username.strip(),
            hash_password(request.password),
            PRIVACY_VERSION,
        )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    raw_request.state.user_id = user["id"]
    return token_response(user)


@app.post("/api/auth/login")
def login(request: AuthRequest, raw_request: Request) -> dict:
    user = database.get_user_by_username(request.username.strip())
    if not user or not verify_password(request.password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="Invalid username or password.")
    raw_request.state.user_id = user["id"]
    return token_response(user)


@app.get("/api/auth/me")
def me(user: User) -> dict:
    return public_user(user)


@app.get("/api/legal/disclosures")
def legal_disclosures() -> dict:
    return {
        "privacy_version": PRIVACY_VERSION,
        "third_party_ai": "OpenAI API",
        "legal_boundary": "Document review assistance, not legal advice.",
        "finance_boundary": "Research assistance, not personalized investment advice.",
    }


@app.get("/api/platform/templates")
def platform_templates() -> list[dict]:
    return [
        {"id": template_id, **template}
        for template_id, template in SPACE_TEMPLATES.items()
    ]


def public_recruitment_profile(profile: dict) -> dict:
    return {
        "desired_roles": profile.get("desired_roles", []),
        "industries": profile.get("industries", []),
        "locations": profile.get("locations", []),
        "employer_types": profile.get("employer_types", []),
    }


def public_chatgpt_sync_status() -> dict:
    detailed = database.recruitment_sync_status(
        expected_source_count=len(EXPECTED_CHATGPT_RADAR_SOURCES)
    )
    sources = [
        source
        for source in detailed["sources"]
        if source.get("source_id") in EXPECTED_CHATGPT_SOURCE_IDS
    ]
    connected = sum(source.get("last_seen_at") is not None for source in sources)
    latest_accepted = sum(int(source.get("latest_accepted", 0)) for source in sources)
    latest_received = sum(int(source.get("latest_received", 0)) for source in sources)
    latest_new = sum(int(source.get("latest_new", 0)) for source in sources)
    latest_updated = sum(int(source.get("latest_updated", 0)) for source in sources)
    latest_duplicates = sum(int(source.get("latest_duplicates", 0)) for source in sources)
    latest_closed = sum(int(source.get("latest_closed", 0)) for source in sources)
    latest_source_screened = sum(int(source.get("latest_source_screened", 0)) for source in sources)
    latest_pending = sum(int(source.get("latest_pending", 0)) for source in sources)
    latest_rejected = sum(int(source.get("latest_rejected", 0)) for source in sources)
    inventory_accepted = sum(int(source.get("inventory_accepted", 0)) for source in sources)
    inventory_source_screened = sum(int(source.get("inventory_source_screened", 0)) for source in sources)
    inventory_pending = sum(int(source.get("inventory_pending", 0)) for source in sources)
    inventory_rejected = sum(int(source.get("inventory_rejected", 0)) for source in sources)
    reason_counts = database.recruitment_ingest_verification_reason_counts(
        source_ids=tuple(EXPECTED_CHATGPT_SOURCE_IDS)
    )
    last_synced_at = max(
        (source["last_seen_at"] for source in sources if source.get("last_seen_at")),
        default=None,
    )
    transport_error = any(
        source.get("status") == "error"
        # A batch whose candidates were all deterministically rejected was
        # historically stored as source ``error``. That is review inventory,
        # not a transport failure. Preserve genuine source errors, which have
        # no rejection decision attached to their latest event.
        and int(source.get("latest_rejected", 0) or 0) == 0
        for source in sources
    )
    if connected == 0:
        transport_state = "pending"
    elif transport_error:
        transport_state = "error"
    elif connected < len(EXPECTED_CHATGPT_RADAR_SOURCES):
        transport_state = "partial"
    else:
        transport_state = "synced"
    if inventory_pending:
        verification_state = "pending"
    elif inventory_rejected:
        verification_state = "complete_with_rejections"
    else:
        verification_state = "complete"
    return {
        "status": transport_state,
        "transport_state": transport_state,
        "verification_state": verification_state,
        "expected_source_count": len(EXPECTED_CHATGPT_RADAR_SOURCES),
        "connected_source_count": connected,
        "last_synced_at": last_synced_at,
        "sources": [
            {
                "title": CHATGPT_SOURCE_TITLES.get(source.get("source_id"), "ChatGPT 监控源"),
                "last_seen_at": source.get("last_seen_at"),
                "status": (
                    "synced" if source.get("last_seen_at") and (
                        source.get("status") != "error" or source.get("latest_rejected", 0)
                    ) else "error" if source.get("status") == "error" else "pending"
                ),
                **{key: int(source.get(f"inventory_{key}", 0))
                   for key in ("source_screened", "accepted", "pending", "rejected")},
            }
            for source in sources
        ],
        # Keep event-scoped review counts separate so clients do not mistake a
        # normal rejected candidate for a broken source connection.
        "latest_verification_counts": {
            "accepted": latest_accepted,
            "pending": latest_pending,
            "rejected": latest_rejected,
        },
        # Changes from every configured ChatGPT source's most recent handoff.
        # Reading these stored counters never invokes a model.
        "latest_ingest_counts": {
            "received": latest_received,
            "new": latest_new,
            "updated": latest_updated,
            "duplicates": latest_duplicates,
            "closed": latest_closed,
            "source_screened": latest_source_screened,
        },
        "inventory_accepted": inventory_accepted,
        "inventory_source_screened": inventory_source_screened,
        "inventory_pending": inventory_pending,
        "inventory_rejected": inventory_rejected,
        "inventory_total": inventory_accepted + inventory_source_screened + inventory_pending + inventory_rejected,
        "reason_counts": reason_counts,
    }


def _priority_radar_pools(user_id: int) -> list[dict[str, object]]:
    """Return the complete sector atlas, with private priorities merged in place.

    A sector remains a durable navigation directory rather than a scan result.
    Confirmed applications, saved roles and explicit priority targets supplement
    their matching sector but never create a separate personal or GPT sector.
    """
    category_by_employer = {
        employer: pool["primary_category"]
        for pool in PERSONAL_MONITOR_POOLS
        for employer in pool["employers"]
    }
    additions: dict[str, set[str]] = defaultdict(set)

    def add(company: object) -> None:
        name = str(company or "").strip()
        category = category_by_employer.get(name) or employer_directory_category(name)
        if name and category:
            additions[category].add(name)

    for employer in PERSONAL_RADAR_PINNED_EMPLOYERS:
        add(employer)
    from .future_radar import personal
    for record in personal.application_records(database.connect, user_id, page=1, page_size=200)["items"]:
        add(record.get("company"))
    for item in personal.saved_jobs(database.connect, user_id):
        add(item.get("job", {}).get("company"))

    result = []
    for pool in PERSONAL_MONITOR_POOLS:
        category = pool["primary_category"]
        employers = {
            canonical_employer_identity(employer) or str(employer)
            for employer in (set(pool["employers"]) | additions[category])
            if str(employer or "").strip()
        }
        result.append({
            "id": category,
            "name": pool["name"],
            "focus": pool["focus"],
            "employers": sorted(employers, key=str.casefold),
        })
    return result


@app.get("/api/recruitment/monitor-pools")
def recruitment_monitor_pools(user: User) -> dict:
    """Read the signed-in user's category-based priority atlas without scanning."""
    return {"monitor_pools": _priority_radar_pools(user["id"])}


@app.get("/api/recruitment/profile")
def recruitment_profile(user: User) -> dict:
    return public_recruitment_profile(database.get_recruitment_profile(user["id"]))


@app.put("/api/recruitment/profile")
def save_recruitment_profile(request: RecruitmentProfileRequest, user: ConsentedUser) -> dict:
    payload = request.model_dump()
    for key in ("desired_roles", "industries", "locations", "employer_types"):
        payload[key] = [str(value).strip()[:80] for value in payload[key] if str(value).strip()]
    return public_recruitment_profile(database.save_recruitment_profile(user["id"], payload))


@app.get("/api/recruitment/jobs")
def recruitment_jobs(user: User, summary_only: bool = False) -> dict:
    if summary_only:
        # The unified Radar owns the displayed opportunity pool. Read its
        # external-monitor handoff/watch status without loading and scoring
        # every legacy job merely to paint the synchronization indicator.
        return {
            "jobs": [],
            "summary_only": True,
            "data_status": {
                "mode": "radar_status_summary",
                "chatgpt_sync": public_chatgpt_sync_status(),
                "watches": database.recruitment_watch_summary(user["id"]),
            },
        }
    profile = database.get_recruitment_profile(user["id"])
    available_jobs = database.list_recruitment_jobs()
    watch_summary = database.recruitment_watch_summary(user["id"])
    job_summary = database.recruitment_job_summary()
    def is_verified_display_job(job: dict) -> bool:
        tags = set(job.get("tags") or [])
        if tags.intersection({"待官方核验", "待打开核对"}):
            return False
        if "动态监控" in tags:
            # Authorized monitor candidates already passed campus, city,
            # company, title and official-page verification at ingestion.
            return {"链接已验证", "标题已验证"}.issubset(tags)
        return is_priority_campus_listing(job)

    scored_jobs = [
        score_job(job, profile)
        for job in available_jobs
        if is_verified_display_job(job)
    ]
    scored_jobs = [
        job
        for job in scored_jobs
        if job["days_left"] is None or job["days_left"] > 0
    ]
    for job in scored_jobs:
        job["employer_categories"] = sorted(semantic_employer_categories(job))
    below_priority_count = sum(
        job.get("tier_code") == "不建议投" for job in scored_jobs
    )
    jobs = [
        job
        for job in scored_jobs
        if job.get("tier_code") != "不建议投"
        and job_matches_profile(job, profile)
    ]
    jobs.sort(
        key=lambda item: (
            item.get("match_score") is None,
            -(item.get("match_score") or 0),
            item["days_left"] is None,
            item["days_left"] if item["days_left"] is not None else 9999,
        )
    )
    public_source_leads = 0
    verified_jobs = len(scored_jobs)
    quarantined_leads = max(0, len(available_jobs) - len(scored_jobs))
    tier_counts = {
        tier: sum(job.get("tier_code") == tier for job in jobs)
        for tier in (definition["code"] for definition in TIER_DEFINITIONS)
    }
    web_search_state = database.get_system_state(WEB_SEARCH_STATE_KEY) or {
        "status": "disabled" if not settings.recruitment_web_search_enabled else "pending"
    }
    web_search_copy = ""
    if web_search_state.get("status") == "success":
        web_search_copy = (
            f"AI 网页搜索最近发现 {web_search_state.get('jobs', 0)} 条候选，"
            "系统已逐条执行链接与标题正文证据核验。"
        )
    elif web_search_state.get("status") == "error":
        web_search_copy = "AI 网页搜索本轮未完成，已保留上一轮岗位。"
    elif web_search_state.get("status") == "pending":
        web_search_copy = "AI 网页搜索等待首次运行。"
    inventory_copy = (
        f"当前筛选显示 {len(jobs)} 个仍在时间窗内的重点机会；"
        f"正文证据已核验 {verified_jobs} 个，另有 {quarantined_leads} 个候选信号"
        "留在核验区、不会进入主池。"
        f"低于 T3 标准的 {below_priority_count} 个岗位未纳入重点池。"
        f"{web_search_copy}"
    )
    if watch_summary["total"] == 0:
        source_message = (
            inventory_copy + "尚未创建零 Token 企业动态监控。"
        )
    elif watch_summary["last_checked_at"] is None:
        source_message = (
            f"已创建 {watch_summary['total']} 个零 Token 企业动态监控，等待首次检查；"
            + inventory_copy
        )
    else:
        source_message = (
            f"{watch_summary['enabled']} 个零 Token 企业动态监控最近检查于 "
            f"{watch_summary['last_checked_at']}；发现 {watch_summary['changed']} 个页面变化，"
            f"{watch_summary['errors']} 个检查失败。{inventory_copy}"
        )
    return {
        "jobs": jobs,
        "profile": public_recruitment_profile(profile),
        "monitor_pools": PERSONAL_MONITOR_POOLS,
        "data_status": {
            "mode": "hybrid_live",
            "method": "public_crawl_plus_bounded_web_search",
            "message": source_message,
            "last_sync": watch_summary["last_checked_at"],
            "last_job_verified_at": job_summary["last_verified_at"],
            "open_jobs": job_summary["open_jobs"],
            "verified_jobs": verified_jobs,
            "matched_jobs": len(jobs),
            "below_priority_jobs": below_priority_count,
            "public_source_leads": public_source_leads,
            "quarantined_leads": quarantined_leads,
            "tier_counts": tier_counts,
            "tier_definitions": list(TIER_DEFINITIONS),
            "web_search": web_search_state,
            "chatgpt_sync": public_chatgpt_sync_status(),
            "watches": watch_summary,
            "model_tokens_used": int(web_search_state.get("total_tokens", 0) or 0),
        },
    }


@app.get("/api/recruitment/watches")
def recruitment_watches(user: User) -> dict:
    watches = database.list_recruitment_watches(user["id"])
    return {
        "watches": watches,
        "summary": database.recruitment_watch_summary(user["id"]),
        "method": "deterministic_pool_or_html_fingerprint",
        "model_tokens_used": 0,
    }


@app.post("/api/recruitment/watches", status_code=status.HTTP_201_CREATED)
def create_recruitment_watch(
    request: RecruitmentWatchCreateRequest,
    user: ConsentedUser,
) -> dict:
    company_name = str(request.company_name or "").strip()[:120]
    watch_type = "page"
    if company_name and not request.url:
        watch_type = "company"
        display_url = f"company://{hashlib.sha256(company_name.casefold().encode()).hexdigest()[:32]}"
        fetch_url = display_url
        keywords = [company_name]
        watch_name = f"{company_name} · 机会信号"
    else:
        if not request.name or not request.url:
            raise HTTPException(status_code=422, detail="请只填写企业名称，或提供完整的公开招聘页监控信息。")
        try:
            display_url, fetch_url = normalize_public_https_urls(
                request.url,
                resolve_dns=False,
            )
        except WatchFetchError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        keywords = list(dict.fromkeys(
            str(value).strip()[:80]
            for value in request.keywords
            if str(value).strip()
        ))
        if not keywords:
            raise HTTPException(status_code=422, detail="请至少填写一个监控关键词。")
        watch_name = request.name.strip()
    enforce_watch_create_rate(user["id"])
    try:
        watch = database.create_recruitment_watch(
            user["id"],
            watch_name,
            display_url,
            fetch_url,
            keywords,
            watch_type=watch_type,
            company_name=company_name,
        )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    # Baselines use the same single-flight lock and outbound slot guard as all
    # later checks, so creation cannot race a scheduled refresh.
    if watch_type == "company":
        return _refresh_company_watch_sync(user["id"], {**watch, "company_name": company_name})
    return _refresh_user_watch_sync(
        user["id"],
        {**watch, "fetch_url": fetch_url},
        WATCH_BASELINE_SLOT_TIMEOUT_SECONDS,
    )


def _fetch_watch_with_global_limit(
    watch: dict,
    slot_timeout: float = WATCH_FETCH_SLOT_TIMEOUT_SECONDS,
):
    acquired = _watch_fetch_slots.acquire(timeout=slot_timeout)
    if not acquired:
        raise WatchFetchError("官网监控当前繁忙，请稍后重试。")
    try:
        return fetch_watch_page(
            watch.get("fetch_url") or watch["url"],
            watch["keywords"],
        )
    finally:
        _watch_fetch_slots.release()


def _refresh_company_watch_sync(user_id: int, watch: dict) -> dict:
    """Fingerprint matching open jobs for a company-only watch."""
    company_name = str(watch.get("company_name") or watch.get("name") or "").strip()
    folded = company_name.casefold()
    matching = [
        job for job in database.list_recruitment_jobs()
        if folded in str(job.get("company", "")).casefold()
        or str(job.get("company", "")).casefold() in folded
    ]
    snapshot = [
        {
            "id": job.get("id"),
            "title": job.get("title"),
            "requirements": job.get("requirements"),
            "closing_date": job.get("closing_date"),
            "status": job.get("status"),
            "url": job.get("url"),
        }
        for job in sorted(matching, key=lambda item: str(item.get("id", "")))
    ]
    fingerprint = hashlib.sha256(
        json.dumps(snapshot, ensure_ascii=False, sort_keys=True).encode("utf-8")
    ).hexdigest()
    hits = [str(job.get("title", "机会信号")) for job in matching[:6]]
    return database.record_recruitment_watch_success(
        user_id,
        watch["id"],
        fingerprint,
        hits,
        200,
    ) or {"id": watch["id"], "last_status": "deleted"}


def _refresh_user_watch_sync(
    user_id: int,
    watch: dict,
    slot_timeout: float = WATCH_FETCH_SLOT_TIMEOUT_SECONDS,
) -> dict:
    if watch.get("watch_type") == "company":
        return _refresh_company_watch_sync(user_id, watch)
    with watch_refresh_lock(watch["id"]):
        try:
            result = _fetch_watch_with_global_limit(watch, slot_timeout)
            updated = database.record_recruitment_watch_success(
                user_id,
                watch["id"],
                result.fingerprint,
                result.keyword_hits,
                result.http_status,
            )
        except WatchFetchError as exc:
            updated = database.record_recruitment_watch_error(
                user_id,
                watch["id"],
                str(exc),
            )
        except Exception:
            logger.exception("Unexpected recruitment watch refresh failure")
            updated = database.record_recruitment_watch_error(
                user_id,
                watch["id"],
                "监控页面暂时无法检查。",
            )
        if not updated:
            return {"id": watch["id"], "last_status": "deleted"}
        return updated


async def _refresh_user_watch(user_id: int, watch: dict) -> dict:
    return await asyncio.to_thread(_refresh_user_watch_sync, user_id, watch)


async def _refresh_watch_batch(watches: list[dict]) -> list[dict]:
    """Run bounded groups so large watch sets do not occupy waiting threads."""
    results: list[dict] = []
    for offset in range(0, len(watches), 4):
        group = watches[offset:offset + 4]
        results.extend(await asyncio.gather(*(
            _refresh_user_watch(watch["user_id"], watch)
            for watch in group
        )))
    return results


@app.post("/api/recruitment/watches/refresh")
async def refresh_recruitment_watches(user: ConsentedUser) -> dict:
    now = time.monotonic()
    with _watch_refresh_cooldown_guard:
        last_request = _watch_refresh_last_request.get(user["id"], 0.0)
        retry_after = WATCH_REFRESH_COOLDOWN_SECONDS - (now - last_request)
        if retry_after > 0:
            raise HTTPException(
                status_code=429,
                detail="官网变化雷达刷新过于频繁，请稍后重试。",
                headers={"Retry-After": str(max(1, int(retry_after)))},
            )
        _watch_refresh_last_request[user["id"]] = now
    watches = [
        watch
        for watch in database.list_recruitment_watches(user["id"])
        if watch["enabled"]
    ]
    internal_watches = [
        {
            **watch,
            "user_id": user["id"],
        }
        for watch in watches
    ]
    results = await _refresh_watch_batch(internal_watches)
    counts = {"baseline": 0, "changed": 0, "unchanged": 0, "error": 0}
    for item in results:
        result_status = item.get("last_status")
        if result_status in counts:
            counts[result_status] += 1
    return {
        "checked": len(results),
        "counts": counts,
        "watches": results,
        "summary": database.recruitment_watch_summary(user["id"]),
        "refreshed_at": database.utc_now(),
        "model_tokens_used": 0,
    }


@app.delete("/api/recruitment/watches/{watch_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_recruitment_watch(watch_id: str, user: ConsentedUser) -> Response:
    if not database.get_recruitment_watch(user["id"], watch_id):
        raise HTTPException(status_code=404, detail="动态监控不存在。")
    lock = watch_refresh_lock(watch_id)
    with lock:
        if not database.delete_recruitment_watch(user["id"], watch_id):
            raise HTTPException(status_code=404, detail="动态监控不存在。")
        with _watch_lock_registry_guard:
            if _watch_lock_registry.get(watch_id) is lock:
                _watch_lock_registry.pop(watch_id, None)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@app.post("/api/recruitment/watches/{watch_id}/acknowledge")
def acknowledge_recruitment_watch(
    watch_id: str,
    request: RecruitmentWatchAcknowledgeRequest,
    user: ConsentedUser,
) -> dict:
    if not database.get_recruitment_watch(user["id"], watch_id):
        raise HTTPException(status_code=404, detail="动态监控不存在。")
    try:
        with watch_refresh_lock(watch_id):
            watch = database.acknowledge_recruitment_watch_change(
                user["id"],
                watch_id,
                request.change_version,
            )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if not watch:
        raise HTTPException(status_code=404, detail="动态监控不存在。")
    return watch


def _project_recruitment_sources_to_opportunity_pool() -> dict:
    """Best-effort projection of durable local recruitment data into Radar.

    This deliberately runs only the two local database adapters. It never
    invokes OpenAI, broad web discovery, or private ChatGPT/WeChat sources.
    The Radar run lock and per-source locks remain authoritative, so a refresh
    request cannot create duplicate concurrent work.
    """
    try:
        run = future_radar_service.run(
            trigger_type="manual_candidate_source_sync",
            scan_type="quick",
            source_ids=[
                "legacy-recruitment-pipeline",
                "legacy-search-discovery",
            ],
        )
    except RadarRunBusy:
        return {"status": "deferred", "reason": "radar_run_active"}
    except Exception:
        logger.exception("Recruitment source opportunity projection failed")
        return {"status": "deferred", "reason": "projection_unavailable"}

    succeeded = int(run.get("sources_succeeded") or 0)
    expected = 2
    run_status = str(run.get("status") or "")
    if run_status == "success" and succeeded == expected:
        projection_status = "updated"
    elif succeeded:
        projection_status = "partial"
    else:
        projection_status = "deferred"
    return {
        "status": projection_status,
        "sources_succeeded": succeeded,
        "sources_expected": expected,
        "new_jobs": int(run.get("new_jobs") or 0),
        "updated_jobs": int(run.get("updated_jobs") or 0),
        "closed_jobs": int(run.get("closed_jobs") or 0),
    }


@app.post("/api/recruitment/refresh")
def refresh_recruitment(
    user: ConsentedUser,
    deep_search: bool = Query(default=False),
) -> dict:
    """Refresh deterministic sources and optionally run a rate-limited web search."""
    del user
    web_state_before = database.get_system_state(WEB_SEARCH_STATE_KEY)
    run_deep_search = False
    if not deep_search:
        skip_reason = "deep_search_not_requested"
    elif not settings.recruitment_web_search_enabled:
        skip_reason = "web_search_disabled"
    elif not _deep_search_is_available(web_state_before):
        skip_reason = "deep_search_cooldown"
    else:
        run_deep_search = True
        skip_reason = None

    with _recruitment_source_refresh_state_guard:
        age = time.monotonic() - _recruitment_source_last_refresh
        cached_count = _recruitment_source_last_count
    if (
        _recruitment_source_last_refresh
        and age < RECRUITMENT_SOURCE_COOLDOWN_SECONDS
        and not run_deep_search
    ):
        pool_projection = _project_recruitment_sources_to_opportunity_pool()
        return {
            "source": "公开机会页面 + 低频 AI 补漏 + 已配置 API",
            "count": cached_count,
            "refreshed_at": database.utc_now(),
            "cached": True,
            "web_search_ran": False,
            "skip_reason": skip_reason,
            "next_due_at": (
                _deep_search_next_due_at(web_state_before)
                if settings.recruitment_web_search_enabled else None
            ),
            "web_search": web_state_before,
            "opportunity_pool_projection": pool_projection,
        }
    try:
        count = refresh_recruitment_sources(
            include_web_search=run_deep_search,
            force_web_search=run_deep_search,
        )
    except RecruitmentRefreshBusy as exc:
        raise HTTPException(
            status_code=429,
            detail="公开信号源正在刷新，请稍后重试。",
            headers={"Retry-After": "15"},
        ) from exc
    except Exception as exc:
        logger.exception("Recruitment source refresh failed")
        raise HTTPException(status_code=502, detail="公开信号源刷新失败，请稍后重试。") from exc
    web_state_after = database.get_system_state(WEB_SEARCH_STATE_KEY)
    before_attempt = _web_search_attempted_at(web_state_before)
    after_attempt = _web_search_attempted_at(web_state_after)
    web_search_ran = bool(
        run_deep_search
        and after_attempt is not None
        and after_attempt != before_attempt
    )
    if run_deep_search and not web_search_ran:
        skip_reason = "web_search_not_started"
    pool_projection = _project_recruitment_sources_to_opportunity_pool()
    return {
        "source": "公开机会页面 + 低频 AI 补漏 + 已配置 API",
        "count": count,
        "refreshed_at": database.utc_now(),
        "cached": False,
        "web_search_ran": web_search_ran,
        "skip_reason": skip_reason,
        "next_due_at": (
            _deep_search_next_due_at(web_state_after)
            if settings.recruitment_web_search_enabled else None
        ),
        "web_search": web_state_after,
        "opportunity_pool_projection": pool_projection,
    }


_TRACKING_QUERY_KEYS = {"fbclid", "gclid", "msclkid"}
# These are job-level assertions, not the ordinary Campus / Experienced Hires
# navigation links found together in many ATS page shells.
_EXPLICIT_NON_CAMPUS_PAGE_PATTERN = re.compile(
    r"(?:仅限社会招聘|社招岗位|(?:本|该)(?:岗位|职位)(?:仅面向|仅招|仅限|属于|为)(?:社会招聘|社招)|"
    r"onlyforexperienced(?:hires?|professionals?)|experienced(?:hires?|professionals?)only)",
    re.IGNORECASE,
)
_EXPLICIT_OVERSEAS_LOCATION_PATTERN = re.compile(
    r"新加坡|伦敦|纽约|悉尼|墨尔本|东京|大阪|首尔|巴黎|法兰克福|迪拜|多伦多|温哥华|"
    r"美国|英国|澳大利亚|加拿大|日本|韩国|德国|法国|仅限海外|境外岗位|海外岗位|"
    r"\b(?:singapore|london|new\s+york|sydney|melbourne|tokyo|osaka|seoul|paris|"
    r"frankfurt|dubai|toronto|vancouver|united\s+states|united\s+kingdom|australia|"
    r"canada|japan|germany|france|overseas\s+only)\b",
    re.IGNORECASE,
)


def canonicalize_recruitment_url(url: str) -> str:
    """Return a public HTTPS URL with fragments and known tracking keys removed."""
    display_url, _ = normalize_public_https_urls(url, resolve_dns=False)
    parsed = urllib.parse.urlsplit(display_url)
    hostname = (parsed.hostname or "").casefold()
    if ":" in hostname and not hostname.startswith("["):
        hostname = f"[{hostname}]"
    netloc = hostname
    filtered_query = []
    for key, value in urllib.parse.parse_qsl(parsed.query, keep_blank_values=True):
        normalized_key = key.casefold()
        if normalized_key.startswith("utm_") or normalized_key in _TRACKING_QUERY_KEYS:
            continue
        filtered_query.append((key, value))
    filtered_query.sort(key=lambda item: (item[0].casefold(), item[1]))
    return urllib.parse.urlunsplit((
        "https",
        netloc,
        parsed.path or "/",
        urllib.parse.urlencode(filtered_query, doseq=True),
        "",
    ))


def _normalized_identity(value: str) -> str:
    return re.sub(r"[^0-9a-z\u4e00-\u9fff]+", "", value.casefold())


def _precheck_ingest_candidate(
    candidate: dict,
) -> tuple[str, str, dict[str, str | None]] | None:
    verified_dates = {"opening_date": None, "closing_date": None}
    actionable = {
        "company": candidate["company"],
        "title": candidate["title"],
        "city": candidate.get("city", ""),
        "official_url": candidate.get("canonical_url") or candidate.get("official_url"),
        "requirements": candidate.get("requirements", ""),
        "tags": candidate.get("tags", []),
    }
    if not is_actionable_recruitment_listing(actionable):
        return "rejected", "not_campus", verified_dates
    city = str(candidate.get("city") or "")
    location_text = f"{city} {candidate['title']}"
    location_confirmed = any(marker in location_text for marker in CORE_LOCATION_MARKERS)
    if (
        _EXPLICIT_OVERSEAS_LOCATION_PATTERN.search(city)
        and not any(marker in city for marker in CORE_LOCATION_MARKERS)
    ):
        return "rejected", "location_outside_scope", verified_dates
    return None


def _verify_ingest_candidate_page(
    candidate: dict,
    page: object,
) -> tuple[str, str | None, dict[str, str | None]]:
    """Evaluate one already-fetched page against one candidate assertion."""
    verified_dates = {"opening_date": None, "closing_date": None}
    city = str(candidate.get("city") or "")
    location_text = f"{city} {candidate['title']}"
    location_confirmed = any(marker in location_text for marker in CORE_LOCATION_MARKERS)
    page_text = str(getattr(page, "text", "") or "")
    final_url = str(
        getattr(page, "final_url", "") or candidate["canonical_url"]
    )
    evidence = _evaluate_official_candidate_page(
        {
            "company": candidate["company"],
            "title": candidate["title"],
            "url": candidate["canonical_url"],
            "closing_date": candidate.get("closing_date"),
        },
        page_text,
        final_url,
    )
    if evidence.closed:
        return "closed", "official_page_closed", verified_dates
    page_identity = _normalized_identity(page_text)
    title_identity = _normalized_identity(candidate["title"])
    title_offset = page_identity.find(title_identity) if title_identity else -1
    job_excerpt = (
        page_identity[max(0, title_offset - 30):title_offset + len(title_identity) + 140]
        if title_offset >= 0 else ""
    )
    # A number of ATS/detail URLs carry the city beside the exact role while
    # the discovery feed leaves its city column blank.  Once the official
    # page, employer, cohort and exact title have all been identified below,
    # that nearby location is stronger evidence than an empty transport
    # field.  Restrict the lookup to the role excerpt so an office-list footer
    # cannot turn an otherwise location-less campaign into a verified job.
    location_confirmed = location_confirmed or any(
        _normalized_identity(marker) in job_excerpt
        for marker in CORE_LOCATION_MARKERS
    )
    if _EXPLICIT_NON_CAMPUS_PAGE_PATTERN.search(job_excerpt):
        return "rejected", "official_page_non_campus", verified_dates
    if not evidence.readable:
        return "pending", "official_page_unreadable", verified_dates
    if not evidence.domain_confirmed:
        return "pending", "page_missing_official_domain_evidence", verified_dates
    if not evidence.employer_confirmed:
        return "pending", "page_missing_company_evidence", verified_dates
    if not evidence.cohort_confirmed:
        return "pending", "page_missing_current_cohort_evidence", verified_dates
    if not evidence.identity_confirmed:
        return "pending", "page_missing_title_evidence", verified_dates
    if not evidence.open_confirmed:
        return "pending", "page_missing_open_application_evidence", verified_dates
    if not location_confirmed:
        # Missing/JS-rendered location is not evidence of an overseas job.
        # Keep the discovery visible without asserting its location is verified.
        return "pending", "location_unconfirmed", verified_dates
    for field, semantic in (
        ("opening_date", "opening"),
        ("closing_date", "closing"),
    ):
        submitted_date = candidate.get(field)
        if submitted_date and _semantic_date_appears_in_page(
            page_text,
            submitted_date,
            semantic=semantic,
        ):
            verified_dates[field] = submitted_date
    return "verified", None, verified_dates


def _verify_ingest_candidate(
    candidate: dict,
) -> tuple[str, str | None, dict[str, str | None]]:
    precheck = _precheck_ingest_candidate(candidate)
    if precheck is not None:
        return precheck
    try:
        page = fetch_watch_page(candidate["canonical_url"], ())
    except WatchFetchError:
        return "pending", "official_page_fetch_failed", {
            "opening_date": None, "closing_date": None,
        }
    except Exception:
        logger.exception("Unexpected recruitment candidate verification failure")
        return "pending", "official_page_fetch_failed", {
            "opening_date": None, "closing_date": None,
        }
    return _verify_ingest_candidate_page(candidate, page)


def _restore_verified_snapshot_job(job: dict) -> str:
    """Rebuild one last-known-good public job only after a live page check."""
    today = date.today().isoformat()
    opening_date = job.get("opening_date")
    closing_date = job.get("closing_date")
    if job.get("status") != "open" or (closing_date and closing_date <= today):
        database.close_recruitment_job(str(job["id"]))
        return "closed"
    if opening_date and opening_date > today:
        database.close_recruitment_job(str(job["id"]))
        return "future"

    candidate = {
        "company": str(job.get("company", "")),
        "title": str(job.get("title", "")),
        "city": str(job.get("city", "")),
        "requirements": str(job.get("requirements", "")),
        "tags": list(job.get("tags", [])),
        "canonical_url": str(job.get("url", "")),
        "opening_date": opening_date,
        "closing_date": closing_date,
    }
    verification_status, _, verified_dates = _verify_ingest_candidate(candidate)
    if verification_status == "verified":
        restored = {
            **job,
            "opening_date": verified_dates["opening_date"],
            "closing_date": verified_dates["closing_date"],
            "last_verified_at": database.utc_now(),
            "status": "open",
        }
        database.upsert_recruitment_jobs([restored])
    elif verification_status in {"closed", "rejected"}:
        # A readable page that no longer contains campus evidence is no longer
        # eligible as last-known-good. Temporary fetch/title ambiguity remains
        # pending and is retried without deleting the prior verified row.
        database.close_recruitment_job(str(job["id"]))
    # A temporary fetch failure never creates a new row and never overwrites a
    # last-known-good row.  The next scheduled pass retries the official page.
    return verification_status


async def restore_verified_radar_snapshot() -> dict[str, int]:
    """Re-verify the public five-monitor snapshot after an ephemeral restart."""
    counts = {"verified": 0, "closed": 0, "pending": 0, "rejected": 0, "future": 0}
    semaphore = asyncio.Semaphore(4)

    async def restore_one(job: dict) -> str:
        async with semaphore:
            return await asyncio.to_thread(_restore_verified_snapshot_job, dict(job))

    statuses = await asyncio.gather(
        *(restore_one(job) for job in CURATED_CAMPUS_JOBS),
        return_exceptions=True,
    )
    for result in statuses:
        status_name = "pending" if isinstance(result, Exception) else str(result)
        counts[status_name if status_name in counts else "pending"] += 1
    return counts


def _ingest_dedupe_key(
    *,
    source_id: str,
    source_thread_id: str | None,
    source_item_id: str | None,
    external_id: str | None,
    company: str,
    title: str,
    city: str,
    canonical_url: str,
) -> str:
    if external_id:
        material = f"source:{source_id.casefold()}|external:{external_id.casefold()}"
    elif source_item_id:
        material = (
            f"source:{source_id.casefold()}|thread:{(source_thread_id or '').casefold()}|"
            f"item:{source_item_id.casefold()}"
        )
    else:
        material = "|".join((
            "fallback",
            _normalized_identity(company),
            _normalized_identity(title),
            _normalized_identity(city),
            canonical_url,
        ))
    return hashlib.sha256(material.encode("utf-8")).hexdigest()


def _normalized_source_timestamp(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.isoformat()


def _max_source_timestamp(current: str | None, candidate: str | None) -> str | None:
    if not current:
        return candidate
    if not candidate:
        return current
    try:
        current_value = datetime.fromisoformat(current.replace("Z", "+00:00"))
        candidate_value = datetime.fromisoformat(candidate.replace("Z", "+00:00"))
        if current_value.tzinfo is None:
            current_value = current_value.replace(tzinfo=timezone.utc)
        if candidate_value.tzinfo is None:
            candidate_value = candidate_value.replace(tzinfo=timezone.utc)
    except ValueError:
        return max(current, candidate)
    return candidate if candidate_value >= current_value else current


def _candidate_from_ingest_item(
    item: RecruitmentIngestJob,
    *,
    batch_source_id: str | None = None,
    batch_source_updated_at: datetime | None = None,
) -> tuple[dict, str | None]:
    source_id = (batch_source_id or item.source_id).strip()
    raw_source_thread_id = (item.source_thread_id or "").strip() or None
    source_thread_id = None
    if raw_source_thread_id and source_id not in KNOWN_CHATGPT_SOURCE_IDS:
        source_thread_id = (
            "sha256:" + hashlib.sha256(raw_source_thread_id.encode("utf-8")).hexdigest()[:24]
        )
    source_item_id = (item.source_item_id or "").strip() or None
    external_id = (item.external_id or "").strip() or None
    try:
        display_url, _ = normalize_public_https_urls(
            item.official_url,
            resolve_dns=False,
        )
        canonical_url = canonicalize_recruitment_url(item.official_url)
        url_error = None
    except WatchFetchError:
        display_url = item.official_url.strip()
        canonical_url = display_url.split("#", 1)[0]
        url_error = "invalid_official_url"
    source_updated_at = _normalized_source_timestamp(
        item.source_updated_at or batch_source_updated_at
    )
    dedupe_key = _ingest_dedupe_key(
        source_id=source_id,
        source_thread_id=source_thread_id,
        source_item_id=source_item_id,
        external_id=external_id,
        company=item.company.strip(),
        title=item.title.strip(),
        city=item.city.strip(),
        canonical_url=canonical_url,
    )
    candidate = {
        "id": f"candidate-{dedupe_key[:32]}",
        "dedupe_key": dedupe_key,
        "source_key": database.recruitment_ingest_source_key(source_id, source_thread_id),
        "source_id": source_id,
        "source_thread_id": source_thread_id,
        "source_item_id": source_item_id,
        "external_id": external_id,
        "source_updated_at": source_updated_at,
        "company": item.company.strip(),
        "employer_type": item.employer_type.strip() or "重点雇主",
        "title": item.title.strip(),
        "city": item.city.strip(),
        "industry": item.industry.strip(),
        "official_url": display_url,
        "canonical_url": canonical_url,
        "source": item.source.strip() or source_id,
        "opening_date": item.opening_date.isoformat() if item.opening_date else None,
        "closing_date": item.closing_date.isoformat() if item.closing_date else None,
        "requirements": item.requirements.strip(),
        "tags": [str(tag).strip()[:120] for tag in item.tags if str(tag).strip()],
        "evidence": [evidence.strip() for evidence in item.evidence if evidence.strip()],
        "incoming_status": item.status,
        "source_rating": (
            {**item.source_rating.model_dump(exclude_none=True), "source_id": source_id,
             "source_updated_at": source_updated_at, "rating_key": f"candidate-{dedupe_key[:32]}"}
            if item.source_rating else None
        ),
    }
    payload_fields = {
        key: value
        for key, value in candidate.items()
        if key not in {"id", "dedupe_key", "source_key", "source_updated_at"}
    }
    candidate["payload_hash"] = hashlib.sha256(
        json.dumps(
            payload_fields,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")
    ).hexdigest()
    return candidate, url_error


def _promoted_job(candidate: dict) -> dict:
    if (
        candidate.get("external_id")
        and candidate.get("source_id") in KNOWN_CHATGPT_SOURCE_IDS
    ):
        identity = (
            f"external:{_normalized_identity(candidate['company'])}:"
            f"{str(candidate['external_id']).casefold()}"
        )
        job_key = hashlib.sha256(identity.encode("utf-8")).hexdigest()
    else:
        job_key = candidate["dedupe_key"]
    return {
        "id": f"monitor-{job_key[:24]}",
        "company": candidate["company"],
        "employer_type": candidate["employer_type"],
        "title": candidate["title"],
        "city": candidate["city"],
        "industry": candidate["industry"],
        "url": candidate["official_url"],
        "source": candidate["source"],
        "opening_date": candidate.get("verified_opening_date"),
        "closing_date": candidate.get("verified_closing_date"),
        "requirements": candidate.get("requirements", ""),
        "source_rating": (
            {**candidate["source_rating"], "observed_at": candidate.get("last_seen_at")}
            if candidate.get("source_rating") else None
        ),
        "tags": list(dict.fromkeys([
            *candidate.get("tags", []),
            "校园招聘", "动态监控", "链接已验证", "标题已验证",
        ])),
        "historical_applicants": None,
        "historical_offers": None,
        "last_verified_at": database.utc_now(),
        "status": "open",
    }


_VERIFICATION_RETRY_DELAYS = {
    "official_page_fetch_failed": timedelta(minutes=30),
    "official_page_unreadable": timedelta(hours=1),
    "page_missing_official_domain_evidence": timedelta(hours=6),
    "page_missing_company_evidence": timedelta(hours=6),
    "page_missing_current_cohort_evidence": timedelta(hours=6),
    "page_missing_title_evidence": timedelta(hours=6),
    "page_missing_open_application_evidence": timedelta(hours=3),
    "location_unconfirmed": timedelta(hours=6),
}


def _pending_verification_retry_at(reason: str | None) -> str:
    """Return a source-level retry time; this is not a global Radar cooldown."""
    delay = _VERIFICATION_RETRY_DELAYS.get(
        str(reason or ""), timedelta(hours=1)
    )
    return (datetime.now(timezone.utc) + delay).isoformat()


def _fetch_candidate_page_group(
    canonical_url: str,
    candidates: list[dict],
) -> list[tuple[dict, str, str | None, dict[str, str | None]]]:
    """Fetch one URL once, then evaluate every source assertion for that page."""
    try:
        page = fetch_watch_page(canonical_url, ())
    except (WatchFetchError, OSError, ValueError):
        dates = {"opening_date": None, "closing_date": None}
        return [
            (candidate, "pending", "official_page_fetch_failed", dict(dates))
            for candidate in candidates
        ]
    except Exception:
        logger.exception("Unexpected recruitment candidate retry fetch failure")
        dates = {"opening_date": None, "closing_date": None}
        return [
            (candidate, "pending", "official_page_fetch_failed", dict(dates))
            for candidate in candidates
        ]
    decisions = []
    for candidate in candidates:
        try:
            status_name, reason, dates = _verify_ingest_candidate_page(candidate, page)
        except Exception:
            logger.exception("Unexpected recruitment candidate retry evaluation failure")
            status_name, reason = "pending", "official_page_unreadable"
            dates = {"opening_date": None, "closing_date": None}
        decisions.append((candidate, status_name, reason, dates))
    return decisions


def _reverify_pending_recruitment_candidates_unlocked(
    *, limit: int = 40, ignore_retry_time: bool = False,
) -> dict:
    """Advance a durable pending queue without duplicating concurrent checks.

    Claims are database-backed, so another web process, a scheduled pass, or a
    repeated button click cannot verify the same row concurrently. Candidates
    sharing a canonical page are evaluated from one deterministic fetch.
    """
    claim_token, claimed = database.claim_pending_recruitment_ingest_candidates(
        limit=limit,
        ignore_retry_time=ignore_retry_time,
    )
    summary = {
        "claimed": len(claimed),
        "checked": 0,
        "verified": 0,
        "pending": 0,
        "rejected": 0,
        "closed": 0,
        "fetches": 0,
        "reason_counts": {},
    }
    if not claimed:
        return summary

    decisions: list[tuple[dict, str, str | None, dict[str, str | None]]] = []
    page_groups: dict[str, list[dict]] = defaultdict(list)
    empty_dates = {"opening_date": None, "closing_date": None}
    for candidate in claimed:
        precheck = _precheck_ingest_candidate(candidate)
        if precheck is not None:
            status_name, reason, dates = precheck
            decisions.append((candidate, status_name, reason, dates))
        else:
            page_groups[str(candidate["canonical_url"])].append(candidate)

    summary["fetches"] = len(page_groups)
    if page_groups:
        with ThreadPoolExecutor(max_workers=min(6, len(page_groups))) as executor:
            futures = {
                executor.submit(_fetch_candidate_page_group, url, group): url
                for url, group in page_groups.items()
            }
            for future in as_completed(futures):
                try:
                    decisions.extend(future.result())
                except Exception:
                    logger.exception("Recruitment candidate retry group failed")
                    decisions.extend(
                        (
                            candidate,
                            "pending",
                            "official_page_fetch_failed",
                            dict(empty_dates),
                        )
                        for candidate in page_groups[futures[future]]
                    )

    for candidate, status_name, reason, verified_dates in decisions:
        try:
            promoted_job_id = candidate.get("promoted_job_id")
            if status_name == "verified":
                candidate["verified_opening_date"] = verified_dates["opening_date"]
                candidate["verified_closing_date"] = verified_dates["closing_date"]
                job = _promoted_job(candidate)
                promoted_job_id = job["id"]
                stored = database.finalize_recruitment_ingest_candidate_verification(
                    candidate["id"],
                    "verified",
                    None,
                    claim_token=claim_token,
                    promoted_job=job,
                    verified_opening_date=verified_dates["opening_date"],
                    verified_closing_date=verified_dates["closing_date"],
                )
            elif status_name == "closed":
                stored = database.finalize_recruitment_ingest_candidate_verification(
                    candidate["id"], "closed", reason,
                    claim_token=claim_token,
                    promoted_job_id=promoted_job_id,
                )
            elif status_name == "rejected":
                stored = database.finalize_recruitment_ingest_candidate_verification(
                    candidate["id"], "rejected", reason,
                    claim_token=claim_token,
                    promoted_job_id=promoted_job_id,
                )
            else:
                status_name = "pending"
                stored = database.finalize_recruitment_ingest_candidate_verification(
                    candidate["id"],
                    "pending",
                    reason,
                    claim_token=claim_token,
                    promoted_job_id=promoted_job_id,
                    next_verification_at=_pending_verification_retry_at(reason),
                )
            # A newer worker may have reclaimed an expired lease. It owns the
            # row now, so this worker must not count or overwrite its result.
            if stored is None:
                continue
            summary["checked"] += 1
            summary[status_name] += 1
            if reason:
                safe_reason = (
                    reason
                    if reason in database.SAFE_RECRUITMENT_VERIFICATION_REASONS
                    else "other"
                )
                counts = summary["reason_counts"]
                counts[safe_reason] = counts.get(safe_reason, 0) + 1
        except Exception:
            logger.exception("Recruitment candidate retry persistence failed")
            database.release_recruitment_ingest_candidate_verification_claim(
                candidate["id"],
                claim_token,
                next_verification_at=_pending_verification_retry_at(
                    "official_page_fetch_failed"
                ),
            )
    return summary


def reverify_pending_recruitment_candidates(
    *, limit: int = 40, ignore_retry_time: bool = False,
) -> dict:
    """Run one bounded retry worker per web process; DB leases remain authoritative."""
    if not _recruitment_verification_retry_lock.acquire(blocking=False):
        return {
            "busy": True,
            "claimed": 0,
            "checked": 0,
            "verified": 0,
            "pending": 0,
            "rejected": 0,
            "closed": 0,
            "fetches": 0,
            "reason_counts": {},
        }
    try:
        return {
            "busy": False,
            **_reverify_pending_recruitment_candidates_unlocked(
                limit=limit, ignore_retry_time=ignore_retry_time,
            ),
        }
    finally:
        _recruitment_verification_retry_lock.release()


def _reverify_pending_recruitment_candidates_safely(*, limit: int) -> dict:
    """Keep verification failures separate from the authoritative Radar run."""
    try:
        return {
            "status": "success",
            **reverify_pending_recruitment_candidates(limit=limit),
        }
    except Exception:
        logger.exception("Pending recruitment verification retry failed")
        return {
            "status": "error",
            "claimed": 0,
            "checked": 0,
            "verified": 0,
            "pending": 0,
            "rejected": 0,
            "closed": 0,
            "fetches": 0,
            "reason_counts": {},
            "busy": False,
        }


@app.get("/api/recruitment/sync/status")
def recruitment_sync_status(
    _: Annotated[None, Depends(require_recruitment_ingest_token)],
) -> dict:
    status = database.recruitment_sync_status(
        expected_source_count=len(EXPECTED_CHATGPT_RADAR_SOURCES)
    )
    status["reason_counts"] = database.recruitment_ingest_verification_reason_counts()
    status["verification_host_counts"] = (
        database.recruitment_ingest_verification_host_counts()
    )
    return status


@app.post("/api/recruitment/verification/retry")
def retry_recruitment_verification(
    _: Annotated[None, Depends(require_recruitment_ingest_token)],
    limit: int = Query(default=100, ge=1, le=100),
    force: bool = Query(default=False),
) -> dict:
    """Operationally drain one safe retry batch without exposing candidate data."""
    result = reverify_pending_recruitment_candidates(
        limit=limit, ignore_retry_time=force,
    )
    projection = "unchanged"
    if result["checked"]:
        try:
            bridge = future_radar_service.run(
                trigger_type="verification_retry_bridge",
                scan_type="quick",
                source_ids=["legacy-search-discovery"],
            )
            projection = (
                "updated"
                if bridge.get("status") in {"success", "partial_success"}
                else "deferred"
            )
        except RadarRunBusy:
            projection = "deferred"
        except Exception:
            logger.exception("Recruitment verification projection failed")
            projection = "deferred"
    return {
        **result,
        "projection": projection,
        "inventory": database.recruitment_ingest_verification_reason_counts(),
    }


@app.post("/api/recruitment/ingest")
def ingest_recruitment_jobs(
    request: RecruitmentIngestRequest,
    _: Annotated[None, Depends(require_recruitment_ingest_token)],
) -> dict:
    """Adopt user-screened ChatGPT jobs; verify other authorized monitors."""
    totals = {
        "received": len(request.jobs),
        "accepted": 0,
        "source_screened": 0,
        "new": 0,
        "updated": 0,
        "duplicates": 0,
        "stale": 0,
        "pending": 0,
        "rejected": 0,
        "closed": 0,
    }
    skipped: list[dict] = []
    source_groups: dict[str, dict] = {}
    bridge_candidate_ids: list[str] = []
    expected_titles = {
        source["source_id"]: source["title"]
        for source in EXPECTED_CHATGPT_RADAR_SOURCES
    }
    today = date.today()

    if not request.jobs and request.source_id:
        source_id = request.source_id.strip()
        source_key = database.recruitment_ingest_source_key(source_id, None)
        source_groups[source_key] = {
            "source_id": source_id,
            "source_thread_id": None,
            "title": expected_titles.get(source_id, source_id),
            "last_item_id": None,
            "last_source_updated_at": _normalized_source_timestamp(
                request.source_updated_at
            ),
            "counts": {key: 0 for key in totals},
        }

    for item in request.jobs:
        candidate, url_error = _candidate_from_ingest_item(
            item,
            batch_source_id=request.source_id,
            batch_source_updated_at=request.source_updated_at,
        )
        source_key = candidate["source_key"]
        group = source_groups.setdefault(source_key, {
            "source_id": candidate["source_id"],
            "source_thread_id": candidate.get("source_thread_id"),
            "title": expected_titles.get(candidate["source_id"], candidate["source"]),
            "last_item_id": None,
            "last_source_updated_at": _normalized_source_timestamp(
                request.source_updated_at
            ),
            "counts": {key: 0 for key in totals},
        })
        group["counts"]["received"] += 1
        group["last_item_id"] = candidate.get("source_item_id") or candidate.get("external_id")
        group["last_source_updated_at"] = _max_source_timestamp(
            group["last_source_updated_at"],
            candidate.get("source_updated_at"),
        )

        stored = database.upsert_recruitment_ingest_candidate(
            candidate,
            claim_for_verification=True,
        )
        # Include replays/stale/closed/rejected observations as well as new
        # rows. The bridge reads their committed state without rescanning the
        # entire historical pool for every bounded transport chunk.
        bridge_candidate_ids.append(stored["id"])
        claim_token = stored.pop("claimed_verification_token", None)
        disposition = stored.pop("disposition")
        if disposition == "stale":
            totals["duplicates"] += 1
            totals["stale"] += 1
            group["counts"]["duplicates"] += 1
            group["counts"]["stale"] += 1
            existing_status = stored.get("verification_status")
            if existing_status == "verified":
                totals["accepted"] += 1
                group["counts"]["accepted"] += 1
            elif existing_status == SOURCE_SCREENED:
                totals[SOURCE_SCREENED] += 1
                group["counts"][SOURCE_SCREENED] += 1
            elif existing_status == "rejected":
                totals["rejected"] += 1
                group["counts"]["rejected"] += 1
            elif existing_status == "closed":
                totals["closed"] += 1
                group["counts"]["closed"] += 1
            else:
                totals["pending"] += 1
                group["counts"]["pending"] += 1
            skipped.append({"title": item.title, "reason": "stale_source_update"})
            continue
        if disposition == "duplicate":
            totals["duplicates"] += 1
            group["counts"]["duplicates"] += 1
        else:
            totals[disposition] += 1
            group["counts"][disposition] += 1

        if stored.pop("rating_only_update", False):
            # The database preserved a still-open official verification and
            # atomically updated its promoted row's rating metadata.
            totals["accepted"] += 1
            group["counts"]["accepted"] += 1
            continue

        # A closed replay stays closed. Verified/rejected rows are intentionally
        # rechecked when their source reports them again: the official page may
        # have closed or gained the missing evidence since the prior pass.
        existing_status = str(stored.get("verification_status") or "pending")
        if existing_status == "closed":
            totals["closed"] += 1
            group["counts"]["closed"] += 1
            skipped.append({
                "title": item.title,
                "reason": stored.get("verification_reason") or "closed",
            })
            continue

        if claim_token is None:
            # Another ingest/retry worker owns this exact candidate, or the
            # candidate has a configured retry time in the future. Never fetch
            # it concurrently and never overwrite its eventual decision.
            result_key = (
                "accepted" if existing_status == "verified"
                else existing_status if existing_status in {"rejected", "closed", SOURCE_SCREENED}
                else "pending"
            )
            totals[result_key] += 1
            group["counts"][result_key] += 1
            skipped.append({
                "title": item.title,
                "reason": stored.get("verification_reason") or "verification_in_progress",
            })
            continue

        incoming_closed = item.status == "closed"
        incoming_expired = bool(item.closing_date and item.closing_date <= today)
        if incoming_closed or incoming_expired:
            finalized = database.finalize_recruitment_ingest_candidate_verification(
                stored["id"],
                "closed",
                "closed" if incoming_closed else "expired",
                claim_token=claim_token,
                promoted_job_id=stored.get("promoted_job_id"),
            )
            if finalized is None:
                totals["pending"] += 1
                group["counts"]["pending"] += 1
                skipped.append({"title": item.title, "reason": "verification_superseded"})
                continue
            totals["closed"] += 1
            group["counts"]["closed"] += 1
            skipped.append({
                "title": item.title,
                "reason": "closed" if incoming_closed else "expired",
            })
            continue

        verified_deadline = stored.get("verified_closing_date")
        if verified_deadline and str(verified_deadline) <= today.isoformat():
            finalized = database.finalize_recruitment_ingest_candidate_verification(
                stored["id"], "closed", "expired",
                claim_token=claim_token,
                promoted_job_id=stored.get("promoted_job_id"),
            )
            if finalized is None:
                totals["pending"] += 1
                group["counts"]["pending"] += 1
                skipped.append({"title": item.title, "reason": "verification_superseded"})
                continue
            totals["closed"] += 1
            group["counts"]["closed"] += 1
            skipped.append({"title": item.title, "reason": "expired"})
            continue

        if url_error:
            verification_status, reason = "rejected", url_error
            verified_dates = {"opening_date": None, "closing_date": None}
        elif stored.get("source_id") in KNOWN_CHATGPT_SOURCE_IDS:
            # The authenticated bridge carries recommendations already screened
            # for this user. Employer-page attestation is optional enrichment,
            # not a prerequisite or a synchronous external fetch on this path.
            # Replays cannot undo an established rejection or official proof.
            if existing_status in {"verified", "rejected"}:
                database.release_recruitment_ingest_candidate_verification_claim(stored["id"], claim_token)
                key = "accepted" if existing_status == "verified" else "rejected"
                totals[key] += 1
                group["counts"][key] += 1
                continue
            verification_status = SOURCE_SCREENED if chatgpt_screening_eligible(stored) else "rejected"
            reason = "chatgpt_source_screened" if verification_status == SOURCE_SCREENED else "invalid_official_url"
            verified_dates = {"opening_date": None, "closing_date": None}
        else:
            verification_status, reason, verified_dates = _verify_ingest_candidate(stored)
        if verification_status == "verified":
            stored["verified_opening_date"] = verified_dates["opening_date"]
            stored["verified_closing_date"] = verified_dates["closing_date"]
            job = _promoted_job(stored)
            finalized = database.finalize_recruitment_ingest_candidate_verification(
                stored["id"],
                "verified",
                None,
                claim_token=claim_token,
                promoted_job=job,
                verified_opening_date=verified_dates["opening_date"],
                verified_closing_date=verified_dates["closing_date"],
            )
            if finalized is None:
                totals["pending"] += 1
                group["counts"]["pending"] += 1
                skipped.append({"title": item.title, "reason": "verification_superseded"})
                continue
            totals["accepted"] += 1
            group["counts"]["accepted"] += 1
        elif verification_status == "closed":
            finalized = database.finalize_recruitment_ingest_candidate_verification(
                stored["id"], "closed", reason,
                claim_token=claim_token,
                promoted_job_id=stored.get("promoted_job_id"),
            )
            if finalized is None:
                totals["pending"] += 1
                group["counts"]["pending"] += 1
                skipped.append({"title": item.title, "reason": "verification_superseded"})
                continue
            totals["closed"] += 1
            group["counts"]["closed"] += 1
            skipped.append({"title": item.title, "reason": reason})
        else:
            finalized = database.finalize_recruitment_ingest_candidate_verification(
                stored["id"], verification_status, reason,
                claim_token=claim_token,
                promoted_job_id=stored.get("promoted_job_id"),
                next_verification_at=(
                    _pending_verification_retry_at(reason)
                    if verification_status == "pending" else None
                ),
            )
            if finalized is None:
                totals["pending"] += 1
                group["counts"]["pending"] += 1
                skipped.append({"title": item.title, "reason": "verification_superseded"})
                continue
            totals[verification_status] += 1
            group["counts"][verification_status] += 1
            skipped.append({"title": item.title, "reason": reason})

    event_ids = []
    for group in source_groups.values():
        event_ids.append(database.record_recruitment_ingest_event(
            source_id=group["source_id"],
            source_thread_id=group["source_thread_id"],
            title=group["title"],
            counts=group["counts"],
            last_item_id=group["last_item_id"],
            last_source_updated_at=group["last_source_updated_at"],
        ))
    search_updates_refresh: dict | None = None
    if request.jobs:
        # Ingest has already committed its candidates and verification result.
        # Refresh only the deterministic local bridge, never all Quick/Deep
        # sources. Keep the normal run/source locks, and leave durable rows for
        # the next Quick Scan if this best-effort projection is unavailable.
        try:
            bridge = future_radar_service.run(
                trigger_type="ingest_bridge",
                scan_type="quick",
                source_ids=["legacy-search-discovery"],
                bridge_candidate_ids=list(dict.fromkeys(bridge_candidate_ids)),
            )
            search_updates_refresh = (
                {"status": "success"}
                if bridge.get("status") == "success" and bridge.get("sources_succeeded", 0) > 0
                else {"status": "deferred", "code": "BRIDGE_NOT_COMPLETED"}
            )
        except RadarRunBusy:
            search_updates_refresh = {"status": "deferred", "code": "RADAR_RUN_BUSY"}
        except Exception as exc:
            logger.warning(
                "Future Radar ingest bridge deferred error_type=%s",
                type(exc).__name__,
            )
            search_updates_refresh = {"status": "deferred", "code": "BRIDGE_UNAVAILABLE"}
    return {
        **totals,
        "event_id": event_ids[0] if len(event_ids) == 1 else None,
        "event_ids": event_ids,
        "skipped": skipped,
        "received_at": database.utc_now(),
        **({"search_updates_refresh": search_updates_refresh} if search_updates_refresh else {}),
    }


@app.get("/api/billing/status")
def billing(user: User) -> dict:
    return billing_status(user)


@app.post("/api/billing/apple/verify")
def verify_apple_transaction(_: AppleTransactionRequest, user: User) -> dict:
    del user
    raise HTTPException(
        status_code=503,
        detail=(
            "Apple subscription verification is not configured. Configure App Store "
            "Connect product IDs and server credentials before enabling purchases."
        ),
    )


@app.post("/api/auth/privacy-consent")
def accept_privacy(request: PrivacyConsentRequest, user: User) -> dict:
    if not request.accepted:
        raise HTTPException(status_code=400, detail="Consent was not accepted.")
    updated = database.record_privacy_consent(user["id"], PRIVACY_VERSION)
    if not updated:
        raise HTTPException(status_code=404, detail="Account not found.")
    return public_user(updated)


@app.delete("/api/auth/account", status_code=status.HTTP_204_NO_CONTENT)
def delete_account(request: DeleteAccountRequest, user: User) -> Response:
    stored_user = database.get_user_by_username(user["username"])
    if not stored_user or not verify_password(request.password, stored_user["password_hash"]):
        raise HTTPException(status_code=401, detail="Password is incorrect.")
    if request.confirmation != "DELETE":
        raise HTTPException(status_code=400, detail='Enter "DELETE" to confirm.')
    watch_ids = [
        watch["id"]
        for watch in database.list_recruitment_watches(user["id"])
    ]
    if not database.delete_user(user["id"]):
        raise HTTPException(status_code=404, detail="Account not found.")
    with _space_lock_registry_guard:
        _space_lock_registry.pop(user["id"], None)
    with _watch_refresh_cooldown_guard:
        _watch_refresh_last_request.pop(user["id"], None)
    with _watch_create_rate_guard:
        _watch_create_requests.pop(user["id"], None)
    with _model_rate_guard:
        _model_user_units.pop(user["id"], None)
    with _watch_lock_registry_guard:
        for watch_id in watch_ids:
            _watch_lock_registry.pop(watch_id, None)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@app.get("/api/sessions")
def sessions(user: User) -> list[dict]:
    return database.list_sessions(user["id"])


@app.post("/api/sessions", status_code=status.HTTP_201_CREATED)
def new_session(request: SessionRequest, user: User) -> dict:
    return database.create_session(
        user["id"],
        request.title.strip(),
        request.workspace,
    )


@app.get("/api/sessions/{session_id}/messages")
def session_messages(session_id: str, user: User) -> list[dict]:
    if not database.get_session(session_id, user["id"]):
        raise HTTPException(status_code=404, detail="Conversation not found.")
    return database.list_messages(session_id, user["id"])


@app.delete("/api/sessions/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_session(session_id: str, user: User) -> Response:
    if not database.delete_session(session_id, user["id"]):
        raise HTTPException(status_code=404, detail="Conversation not found.")
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@app.get("/api/documents")
def documents(user: User, workspace: Workspace | None = None) -> list[dict]:
    return database.list_documents(user["id"], workspace)


@app.post("/api/documents", status_code=status.HTTP_201_CREATED)
def upload_document(
    user: ConsentedUser,
    file: UploadFile = File(...),
    workspace: str = Form(DEFAULT_WORKSPACE),
) -> dict:
    try:
        workspace = validate_workspace(workspace)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    filename = (file.filename or "document.txt").strip()[:160]
    supported_extensions = (".txt", ".md", ".csv", ".json", ".pdf", ".docx")
    if not filename.lower().endswith(supported_extensions):
        raise HTTPException(
            status_code=415,
            detail="Only TXT, Markdown, CSV, JSON, PDF and DOCX files are supported.",
        )
    raw = file.file.read(10_000_001)
    if len(raw) > 10_000_000:
        raise HTTPException(status_code=413, detail="Document exceeds 10 MB.")
    try:
        content, chunks = extract_document(filename, raw)
    except (ValueError, OSError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.warning("Document parsing failed for %s", filename, exc_info=True)
        raise HTTPException(status_code=400, detail="Document could not be parsed.") from exc
    try:
        enforce_model_request_rate(user["id"], 1)
        embeddings = create_embeddings([chunk["content"] for chunk in chunks])
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Embedding request failed")
        raise HTTPException(status_code=502, detail="Embedding request failed.") from exc
    return database.create_document(
        user["id"],
        filename,
        content,
        chunks,
        embeddings,
        workspace,
        filename.rsplit(".", 1)[-1].lower(),
    )


@app.delete("/api/documents/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_document(document_id: str, user: User) -> Response:
    if not database.delete_document(document_id, user["id"]):
        raise HTTPException(status_code=404, detail="Document not found.")
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@app.get("/api/spaces")
def spaces(user: User) -> list[dict]:
    items = database.list_spaces(user["id"])
    return [
        {
            **item,
            "usage": database.token_usage(user["id"], item["id"]),
        }
        for item in items
    ]


@app.post("/api/spaces", status_code=status.HTTP_201_CREATED)
def create_space(request: SpaceCreateRequest, user: ConsentedUser) -> dict:
    template = SPACE_TEMPLATES.get(request.template_id)
    if not template:
        raise HTTPException(status_code=422, detail="Unsupported space template.")
    plan = user.get("plan", "free")
    limits = plan_limits(plan)
    if database.count_spaces(user["id"]) >= limits["max_spaces"]:
        raise HTTPException(
            status_code=403,
            detail="Your current plan has reached its AI Space limit.",
        )
    requested_budget = request.monthly_token_budget or limits["max_space_tokens"]
    if requested_budget > limits["max_space_tokens"]:
        raise HTTPException(
            status_code=403,
            detail="The requested Space token budget exceeds your plan limit.",
        )
    system_prompt = request.system_prompt.strip() or template["system_prompt"]
    description = request.description.strip() or template["description"]
    name = request.name.strip()
    if len(system_prompt) < 12:
        raise HTTPException(
            status_code=422,
            detail="A Space needs at least 12 characters of operating rules.",
        )
    return database.create_space(
        user["id"],
        name,
        description,
        request.icon.strip() or template["icon"],
        request.theme.strip() or template["theme"],
        request.template_id,
        system_prompt,
        requested_budget,
    )


def prepare_space_execution(
    space: dict,
    message: str,
    mode: SpaceRunMode,
    user: dict,
) -> tuple[dict, dict | None]:
    billing = billing_status(user)
    space_usage = database.token_usage(user["id"], space["id"])
    remaining = min(
        billing["remaining_tokens"],
        max(0, space["monthly_token_budget"] - space_usage["total_tokens"]),
    )
    initial = build_preflight(
        space,
        message,
        mode,
        remaining,
        settings.ai_model,
    )
    cached = None
    if mode == "lean":
        cached = database.find_cached_space_run(
            space["id"],
            user["id"],
            initial["fingerprint"],
        )
    preflight = build_preflight(
        space,
        message,
        mode,
        remaining,
        settings.ai_model,
        cache_hit=bool(cached),
        cached_tokens=(cached or {}).get("usage", {}).get("total_tokens", 0),
    )
    if cached:
        preflight["cached_from_run_id"] = cached["id"]
    return preflight, cached


def execute_space_request(
    space: dict,
    request: SpaceExecutionRequest,
    user: dict,
) -> dict:
    preflight, cached = prepare_space_execution(
        space,
        request.message,
        request.mode,
        user,
    )
    if not preflight["allowed"]:
        raise HTTPException(
            status_code=429,
            detail=(
                "This AI Space does not have enough remaining Tokens for the "
                "estimated input and maximum output."
            ),
        )

    zero_usage = {"input_tokens": 0, "output_tokens": 0, "total_tokens": 0}
    if request.mode == "local":
        artifact = build_local_capsule(space, request.message)
        reply = render_local_capsule(artifact)
        usage = zero_usage
        run = database.create_space_run(
            user["id"],
            space["id"],
            preflight["fingerprint"],
            request.mode,
            "local",
            request.message,
            artifact,
            reply,
            saved_tokens=0,
        )
    elif cached:
        artifact = cached["artifact"]
        reply = cached["reply"]
        usage = zero_usage
        cached_usage = cached.get("usage", {}).get("total_tokens", 0)
        run = database.create_space_run(
            user["id"],
            space["id"],
            preflight["fingerprint"],
            request.mode,
            "cache",
            request.message,
            artifact,
            reply,
            saved_tokens=cached_usage,
            cached_from_run_id=cached["id"],
        )
    else:
        enforce_model_request_rate(user["id"], 1)
        try:
            reply, usage = run_space(
                space["system_prompt"],
                request.message,
                max_output_tokens=preflight["max_output_tokens"],
                mode=request.mode,
            )
        except Exception as exc:
            database.create_space_run(
                user["id"],
                space["id"],
                preflight["fingerprint"],
                request.mode,
                request.mode,
                request.message,
                {},
                "",
                estimated_input_tokens=preflight["estimated_input_tokens"],
                max_output_tokens=preflight["max_output_tokens"],
                status="failed",
            )
            logger.exception("AI Space request failed")
            raise HTTPException(
                status_code=502,
                detail="OpenAI API request failed.",
            ) from exc
        database.record_token_usage(
            user["id"],
            space["id"],
            usage["input_tokens"],
            usage["output_tokens"],
            usage["total_tokens"],
        )
        artifact = build_model_capsule(
            space,
            request.message,
            reply,
            request.mode,
        )
        run = database.create_space_run(
            user["id"],
            space["id"],
            preflight["fingerprint"],
            request.mode,
            request.mode,
            request.message,
            artifact,
            reply,
            estimated_input_tokens=preflight["estimated_input_tokens"],
            max_output_tokens=preflight["max_output_tokens"],
            actual_input_tokens=usage["input_tokens"],
            actual_output_tokens=usage["output_tokens"],
            actual_total_tokens=usage["total_tokens"],
        )

    return {
        "run_id": run["id"],
        "space": {
            key: space[key]
            for key in ("id", "name", "icon", "theme", "template_id")
        },
        "mode": request.mode,
        "execution_path": run["execution_path"],
        "cache_hit": run["execution_path"] == "cache",
        "cached_from_run_id": run.get("cached_from_run_id"),
        "artifact": artifact,
        "reply": reply,
        "usage": usage,
        "saved_tokens": run["saved_tokens"],
        "estimated_tokens_saved": preflight["estimated_tokens_saved"],
        "tokens_saved_kind": preflight["tokens_saved_kind"],
        "preflight": preflight,
        "billing": billing_status(user),
    }


@app.post("/api/spaces/{space_id}/preflight")
def preflight_created_space(
    space_id: str,
    request: SpaceExecutionRequest,
    user: ConsentedUser,
) -> dict:
    space = database.get_space(space_id, user["id"])
    if not space:
        raise HTTPException(status_code=404, detail="AI Space not found.")
    preflight, _ = prepare_space_execution(
        space,
        request.message,
        request.mode,
        user,
    )
    return preflight


@app.post("/api/spaces/{space_id}/runs", status_code=status.HTTP_201_CREATED)
def run_space_v2(
    space_id: str,
    request: SpaceExecutionRequest,
    user: ConsentedUser,
) -> dict:
    space = database.get_space(space_id, user["id"])
    if not space:
        raise HTTPException(status_code=404, detail="AI Space not found.")
    with space_execution_lock(user["id"], space_id):
        fresh_space = database.get_space(space_id, user["id"])
        if not fresh_space:
            raise HTTPException(status_code=404, detail="AI Space not found.")
        return execute_space_request(fresh_space, request, user)


@app.get("/api/spaces/{space_id}/runs")
def space_run_history(
    space_id: str,
    user: User,
    limit: int = Query(default=20, ge=1, le=100),
) -> list[dict]:
    if not database.get_space(space_id, user["id"]):
        raise HTTPException(status_code=404, detail="AI Space not found.")
    return database.list_space_runs(space_id, user["id"], limit)


@app.get("/api/spaces/{space_id}/runs/{run_id}")
def space_run_detail(space_id: str, run_id: str, user: User) -> dict:
    if not database.get_space(space_id, user["id"]):
        raise HTTPException(status_code=404, detail="AI Space not found.")
    run = database.get_space_run(run_id, space_id, user["id"])
    if not run:
        raise HTTPException(status_code=404, detail="AI Space run not found.")
    return run


@app.post("/api/spaces/{space_id}/run")
def run_created_space(
    space_id: str,
    request: SpaceExecutionRequest,
    user: ConsentedUser,
) -> dict:
    """Execute a Space; omitted mode remains backward-compatible with lean."""
    space = database.get_space(space_id, user["id"])
    if not space:
        raise HTTPException(status_code=404, detail="AI Space not found.")
    with space_execution_lock(user["id"], space_id):
        fresh_space = database.get_space(space_id, user["id"])
        if not fresh_space:
            raise HTTPException(status_code=404, detail="AI Space not found.")
        return execute_space_request(fresh_space, request, user)


def cross_exam_source(
    source_id: str,
    workspace: str,
    item: dict,
) -> dict:
    return {
        "source_id": source_id,
        "workspace": workspace,
        "document_id": item["document_id"],
        "name": item["name"],
        "page": item.get("page"),
        "score": item["score"],
        "excerpt": item["content"],
    }


@app.post("/api/cross-exam")
def cross_exam(request: CrossExamRequest, user: ConsentedUser) -> dict:
    legal_documents = database.list_documents(user["id"], "legal")
    finance_documents = database.list_documents(user["id"], "finance")
    if not legal_documents or not finance_documents:
        raise HTTPException(
            status_code=409,
            detail=(
                "Cross-examination requires at least one document in both the "
                "legal and finance workspaces."
            ),
        )

    try:
        enforce_model_request_rate(user["id"], 3)
        legal_context = retrieve_context(
            user["id"], request.focus, "legal", 6, 0.0
        )
        finance_context = retrieve_context(
            user["id"], request.focus, "finance", 6, 0.0
        )
        if not legal_context or not finance_context:
            raise HTTPException(
                status_code=422,
                detail="No readable evidence chunks were found in one of the workspaces.",
            )
        result = run_cross_exam(request.focus, legal_context, finance_context)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Cross-examination request failed")
        raise HTTPException(
            status_code=502,
            detail="OpenAI API could not complete the cross-examination.",
        ) from exc

    sources = [
        *[
            cross_exam_source(f"L{index}", "legal", item)
            for index, item in enumerate(legal_context, start=1)
        ],
        *[
            cross_exam_source(f"F{index}", "finance", item)
            for index, item in enumerate(finance_context, start=1)
        ],
    ]
    source_map = {source["source_id"]: source for source in sources}
    collisions: list[dict] = []
    for collision in result.get("collisions", []):
        requested_ids = [
            *collision.get("legal_source_ids", []),
            *collision.get("finance_source_ids", []),
        ]
        collisions.append(
            {
                **collision,
                "evidence": [
                    source_map[source_id]
                    for source_id in dict.fromkeys(requested_ids)
                    if source_id in source_map
                ],
            }
        )

    fingerprint_input = json.dumps(
        {
            "version": 1,
            "focus": request.focus,
            "documents": sorted(
                document["id"]
                for document in [*legal_documents, *finance_documents]
            ),
        },
        ensure_ascii=False,
        sort_keys=True,
    )
    fingerprint = hashlib.sha256(fingerprint_input.encode("utf-8")).hexdigest()[:16]
    return {
        "analysis_id": f"FF-{fingerprint.upper()}",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "focus": request.focus,
        "headline": result.get("headline", "冰焰交叉审查"),
        "executive_summary": result.get("executive_summary", ""),
        "collisions": collisions,
        "stress_scenarios": result.get("stress_scenarios", []),
        "blind_spots": result.get("blind_spots", []),
        "sources": sources,
        "document_counts": {
            "legal": len(legal_documents),
            "finance": len(finance_documents),
        },
        "method": {
            "name": "Clause-to-Cashflow Cross-Examination",
            "version": 1,
            "confidence_definition": "Evidence coverage, not factual certainty.",
            "professional_boundary": (
                "Document and research assistance only; not legal or investment advice."
            ),
        },
    }


@app.post("/api/chat")
def chat(request: ChatRequest, user: ConsentedUser) -> dict:
    try:
        enforce_model_request_rate(user["id"], 4)
        session, messages, sources = prepare_chat(
            user["id"],
            request,
            include_context=not request.creative_single_pass,
        )
        agent_result = (
            run_agent(messages, session["workspace"], tools_enabled=False)
            if request.creative_single_pass
            else run_agent(messages, session["workspace"])
        )
        reply, tools_used = agent_result[:2]
        usage = (
            agent_result[2]
            if len(agent_result) > 2
            else {"input_tokens": 0, "output_tokens": 0, "total_tokens": 0}
        )
        if usage.get("total_tokens", 0):
            database.record_token_usage(
                user["id"],
                None,
                int(usage.get("input_tokens", 0)),
                int(usage.get("output_tokens", 0)),
                int(usage.get("total_tokens", 0)),
            )
        database.append_message(session["id"], "assistant", reply)
        return {
            "reply": reply,
            "session_id": session["id"],
            "workspace": session["workspace"],
            "sources": sources,
            "tools_used": tools_used,
            "usage": usage,
        }
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Chat request failed")
        raise HTTPException(status_code=502, detail="OpenAI API request failed.") from exc


def sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@app.post("/api/chat/stream")
def chat_stream(request: ChatRequest, user: ConsentedUser) -> StreamingResponse:
    try:
        enforce_model_request_rate(user["id"], 4)
        session, messages, sources = prepare_chat(user["id"], request)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Chat preparation failed")
        raise HTTPException(status_code=502, detail="OpenAI API request failed.") from exc

    def event_stream():
        reply_parts: list[str] = []
        try:
            yield sse(
                "meta",
                {
                    "session_id": session["id"],
                    "workspace": session["workspace"],
                    "sources": sources,
                },
            )
            for event in stream_agent(messages, session["workspace"]):
                if event["type"] == "token":
                    reply_parts.append(event["content"])
                    yield sse("token", {"content": event["content"]})
                elif event["type"] == "tool":
                    yield sse("tool", {"name": event["name"]})
                elif event["type"] == "done":
                    reply = event["reply"] or "".join(reply_parts)
                    usage = event.get("usage") or {}
                    if usage.get("total_tokens", 0):
                        database.record_token_usage(
                            user["id"],
                            None,
                            int(usage.get("input_tokens", 0)),
                            int(usage.get("output_tokens", 0)),
                            int(usage.get("total_tokens", 0)),
                        )
                    database.append_message(session["id"], "assistant", reply)
                    yield sse(
                        "done",
                        {
                            "session_id": session["id"],
                            "tools_used": event["tools_used"],
                        },
                    )
        except Exception:
            logger.exception("Streaming chat failed")
            yield sse("error", {"detail": "OpenAI API request failed."})

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


FRONTEND_DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"
if settings.enable_future_radar_mcp:
    app.mount("/mcp", future_radar_mcp_app, name="future-radar-mcp")
if FRONTEND_DIST.is_dir():
    app.mount(
        "/",
        StaticFiles(directory=FRONTEND_DIST, html=True),
        name="frontend",
    )
