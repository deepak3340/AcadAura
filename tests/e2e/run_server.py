#!/usr/bin/env python3
"""E2E test server launcher for AcadAura Flask backend on 127.0.0.1:5055."""

import os
from pathlib import Path
import sys

ROOT_DIR = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT_DIR))

from backend.app import create_app  # noqa: E402


if __name__ == "__main__":
    os.environ.setdefault("APP_ENV", "testing")
    port = int(os.getenv("E2E_PORT") or "5055")
    app = create_app()
    app.run(host="127.0.0.1", port=port, use_reloader=False)
