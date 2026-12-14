# Combined story preview

Use Python 3.13 and Node.js on macOS or Linux. On Windows, run the same commands in WSL. From the repository root, install the pinned development dependencies and start the loopback preview.

```sh
python3 -m venv backend/.venv
backend/.venv/bin/python -m pip install --only-binary=av -r backend/requirements-dev.txt
npm --prefix supabase/tests ci --ignore-scripts
backend/.venv/bin/python backend/scripts/m2_offline/combined_story_preview/server.py
```

Open `http://127.0.0.1:8787/?lang=en` or `http://127.0.0.1:8787/?lang=sv`. Use `--port 8788` if port 8787 is in use.

Choose four or five chapters, adjust their order, create a combined story, and download its PDF. Reload the page to reopen your most recent result while the server is running.

All chapters are fictional. The preview uses temporary local PostgreSQL fixtures and a scripted editor. Its settings ignore environment variables and `.env` files, and network access is limited to loopback. No hosted login, database or AI provider is used. Restarting the server starts with fresh fixtures.
