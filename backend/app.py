import gzip
from io import BytesIO
import os
from pathlib import Path
import secrets
from typing import Any

from dotenv import load_dotenv
from flask import Blueprint, Flask, jsonify, request, send_from_directory
from werkzeug.exceptions import HTTPException
from werkzeug.middleware.proxy_fix import ProxyFix

from .blueprints.attendance_bp import attendance_bp
from .blueprints.auth_bp import auth_bp, principal_pw_bp
from .blueprints.management_bp import management_bp
from .blueprints.reports_settings_bp import reports_settings_bp
from .db import DatabaseNotConfiguredError, check_db_connection, get_supabase_url, is_db_configured

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"
STATIC_DIR = FRONTEND_DIR / "static"
VENDOR_DIR = STATIC_DIR / "vendor"


def create_app() -> Flask:
    load_dotenv(BASE_DIR / ".env")

    app = Flask(
        __name__,
        static_folder=str(STATIC_DIR),
        static_url_path="/static",
    )

    secret_key = (os.getenv("FLASK_SECRET_KEY") or "").strip()
    if not secret_key:
        secret_key = secrets.token_hex(32)
    app.secret_key = secret_key
    app.config["MAX_CONTENT_LENGTH"] = 1 * 1024 * 1024  # 1 MB request cap

    # Comma-separated exact origins, e.g. https://your-app.vercel.app.
    cors_allowed_origins = {
        origin.strip().rstrip("/")
        for origin in (os.getenv("CORS_ALLOWED_ORIGINS") or "").split(",")
        if origin.strip()
    }

    proxy_count = max(0, int(os.getenv("TRUSTED_PROXY_COUNT") or "1"))
    if proxy_count > 0:
        app.wsgi_app = ProxyFix(  # type: ignore[method-assign]
            app.wsgi_app,
            x_for=proxy_count,
            x_proto=proxy_count,
            x_host=proxy_count,
        )

    api = Blueprint("api", __name__, url_prefix="/api")

    @api.route("/health", methods=["GET"])
    def health() -> Any:
        db_configured = is_db_configured()
        supa_url = get_supabase_url()
        if not db_configured:
            return jsonify(
                {
                    "success": False,
                    "status": "unconfigured",
                    "databaseConfigured": False,
                    "dbReachable": False,
                    "supabaseConfigured": bool(supa_url),
                    "error": "DATABASE_URL is not configured for Supabase PostgreSQL.",
                }
            ), 503

        ok, err = check_db_connection()
        if not ok:
            return (
                jsonify(
                    {
                        "success": False,
                        "status": "error",
                        "databaseConfigured": True,
                        "dbReachable": False,
                        "supabaseConfigured": bool(supa_url),
                        "error": err or "Unable to reach Supabase PostgreSQL.",
                    }
                ),
                503,
            )

        return jsonify(
            {
                "success": True,
                "status": "ok",
                "databaseConfigured": True,
                "dbReachable": True,
                "supabaseConfigured": bool(supa_url),
            }
        )

    api.register_blueprint(auth_bp)
    api.register_blueprint(principal_pw_bp)
    api.register_blueprint(management_bp)
    api.register_blueprint(attendance_bp)
    api.register_blueprint(reports_settings_bp)
    app.register_blueprint(api)

    @app.route("/static/vendor/<path:filename>")
    def serve_vendor(filename: str) -> Any:
        resp = send_from_directory(str(VENDOR_DIR), filename, max_age=31536000)
        resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return resp

    @app.route("/")
    def index() -> Any:
        return send_from_directory(str(FRONTEND_DIR), "index.html")

    @app.errorhandler(DatabaseNotConfiguredError)
    def handle_db_unconfigured(err: DatabaseNotConfiguredError) -> Any:
        return (
            jsonify(
                {
                    "success": False,
                    "error": str(err),
                }
            ),
            503,
        )

    @app.errorhandler(HTTPException)
    def handle_http_exception(err: HTTPException) -> Any:
        if request.path.startswith("/api/"):
            return (
                jsonify(
                    {
                        "success": False,
                        "error": err.description or f"HTTP {err.code}",
                    }
                ),
                err.code or 500,
            )
        if err.code == 404 and FRONTEND_DIR.joinpath("index.html").exists():
            return send_from_directory(str(FRONTEND_DIR), "index.html")
        return err

    @app.errorhandler(Exception)
    def handle_unexpected(err: Exception) -> Any:
        if isinstance(err, HTTPException):
            return handle_http_exception(err)
        app.logger.exception("Unhandled AcadAura backend error")
        return (
            jsonify(
                {
                    "success": False,
                    "error": "Internal server error. Please try again.",
                }
            ),
            500,
        )

    @app.after_request
    def add_security_and_compression(resp: Any) -> Any:
        origin = (request.headers.get("Origin") or "").strip().rstrip("/")
        if origin:
            resp.headers.add("Vary", "Origin")
        if origin and origin in cors_allowed_origins:
            resp.headers["Access-Control-Allow-Origin"] = origin
            resp.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, DELETE, OPTIONS"
            resp.headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type"
            resp.headers["Access-Control-Expose-Headers"] = "Content-Disposition"
            resp.headers["Access-Control-Max-Age"] = "600"

        resp.headers.setdefault("X-Content-Type-Options", "nosniff")
        resp.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        resp.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'",
        )
        is_prod = os.getenv("APP_ENV", "").strip().lower() == "production"
        if request.is_secure or is_prod:
            resp.headers.setdefault(
                "Strict-Transport-Security", "max-age=31536000; includeSubDomains"
            )
        if request.path.startswith("/api/"):
            resp.headers["Cache-Control"] = "no-store"
        elif request.path.startswith("/static/") and not request.path.startswith("/static/vendor/"):
            resp.headers["Cache-Control"] = "public, max-age=3600"

        # Gzip compress eligible text/json payloads >= 1 KB if client accepts gzip
        if (
            resp.status_code >= 200
            and resp.status_code < 300
            and not resp.direct_passthrough
            and "Content-Encoding" not in resp.headers
            and "gzip" in (request.headers.get("Accept-Encoding") or "").lower()
        ):
            ctype = (resp.headers.get("Content-Type") or "").lower()
            if any(
                t in ctype
                for t in (
                    "application/json",
                    "text/html",
                    "text/css",
                    "application/javascript",
                    "text/javascript",
                )
            ):
                data = resp.get_data()
                if len(data) >= 1024:
                    buf = BytesIO()
                    with gzip.GzipFile(fileobj=buf, mode="wb", compresslevel=6) as gz:
                        gz.write(data)
                    compressed = buf.getvalue()
                    resp.set_data(compressed)
                    resp.headers["Content-Encoding"] = "gzip"
                    resp.headers["Content-Length"] = str(len(compressed))
                    resp.headers.add("Vary", "Accept-Encoding")
        return resp

    return app


app = create_app()


if __name__ == "__main__":
    port = int(os.getenv("PORT") or "3000")
    app.run(host="0.0.0.0", port=port, debug=os.getenv("APP_ENV") == "development")
