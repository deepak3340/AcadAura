# UI smoke test (optional)

Loads the real Vanilla-JS frontend in jsdom against a real Flask server on a throw-away SQLite DB and clicks
through every screen (login by email/mobile/UID, all principal and teacher modules).

```bash
python tests/e2e/run_server.py &      # terminal 1 (serves on :5055)
cd tests/e2e && npm install && npm test   # terminal 2
```
