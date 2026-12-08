"""FastAPI application factory and process-lifetime local model initialization."""

import asyncio
import logging
import os
import time
from contextlib import asynccontextmanager
from pathlib import Path
from collections.abc import Callable
from typing import Any

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["HF_DATASETS_OFFLINE"] = "1"

from app.api.chat_routes import router as chat_router
from app.api.pdf_routes import router as pdf_router
from app.api.voice_routes import router as voice_router
from app.config import Settings, get_settings
from app.database import Database
from app.logging_config import configure_logging
from app.services.container import Services, load_services
from app.services.network_guard import assert_no_outbound_network_code

logger = logging.getLogger(__name__)


def create_app(
    settings: Settings | None = None,
    services_override: Services | Callable[[Database], Services] | None = None,
) -> FastAPI:
    """Create the API and load local database/models once in the lifespan."""
    runtime = settings or get_settings()
    configure_logging(runtime.log_level)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        assert_no_outbound_network_code(Path(__file__).parent)
        runtime.validate_local_paths()
        runtime.upload_dir.mkdir(parents=True, exist_ok=True)
        runtime.index_dir.mkdir(parents=True, exist_ok=True)
        db = Database(runtime.database_path)
        db.create_tables()
        app.state.db = db
        try:
            if isinstance(services_override, Services):
                app.state.services = services_override
            elif services_override is not None:
                app.state.services = services_override(db)
            else:
                app.state.services = load_services(runtime, db.sessions)
            logger.info("Offline models initialized from %s", runtime.model_dir)
            yield
        finally:
            db.close()
            logger.info("Offline backend resources released")

    app = FastAPI(title=runtime.app_name, lifespan=lifespan)
    app.state.settings = runtime
    app.state.chat_memory = {}
    app.state.chat_lock = asyncio.Lock()
    app.state.chat_locks = [asyncio.Lock() for _ in range(32)]
    app.add_middleware(
        CORSMiddleware,
        allow_origins=runtime.cors_origins,
        allow_credentials=False,
        allow_methods=["GET", "POST"],
        allow_headers=["Authorization", "Content-Type"],
    )
    app.include_router(pdf_router)
    app.include_router(chat_router)
    app.include_router(voice_router)
    app.mount("/static", StaticFiles(directory=Path(__file__).resolve().parents[1] / "static"), name="static")

    request_times: dict[str, list[float]] = {}

    @app.middleware("http")
    async def local_rate_limit(request: Request, call_next: Any) -> JSONResponse:
        client = request.client.host if request.client else "unknown"
        now = time.monotonic()
        recent = [item for item in request_times.get(client, []) if now - item < 60]
        if len(recent) >= runtime.rate_limit_per_minute:
            return JSONResponse(
                status_code=429,
                content={"detail": "Too many requests; retry in one minute"},
            )
        recent.append(now)
        request_times[client] = recent
        if len(request_times) > 4096:
            for address in tuple(request_times):
                if not any(now - item < 60 for item in request_times[address]):
                    request_times.pop(address, None)
        return await call_next(request)

    @app.exception_handler(Exception)
    async def internal_error(_: Request, error: Exception) -> JSONResponse:
        logger.error(
            "Unhandled API error",
            exc_info=(type(error), error, error.__traceback__),
        )
        return JSONResponse(status_code=500, content={"detail": "Internal server error"})

    @app.get("/healthz")
    async def health() -> dict[str, object]:
        return {"status": "ready", "offline": True}

    return app


app = create_app()
