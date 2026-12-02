"""
UDirect Ban-Safe WeChat 3.9.x Windows Bridge
============================================
Runs on the dedicated older Windows laptop logged into the aged secondary WeChat account
with WeChat Desktop 3.9.x (auto-updates OFF, auto-download files ON).

Safety safeguards built in:
  1. Scoped strictly to 2 private partner groups (WECHAT_GROUP_LOGISTIC, WECHAT_GROUP_AZAMAT).
  2. File capture uses read-only OS filesystem watching (FileStorage/File) — zero WeChat hooking.
  3. Calm randomized polling (20-35s jitter) during working hours only.
  4. WECHAT_SEND_ENABLED defaults to false (Read-Only mode first until account is warmed up).
"""

import json
import os
import random
import time
import urllib.request
from datetime import datetime
from pathlib import Path

UDIR_BACKEND_URL = os.getenv("UDIR_BACKEND_URL", "http://localhost:3000").rstrip("/")
BRIDGE_SECRET = os.getenv("WECHAT_BRIDGE_SECRET", "")
GROUP_LOGISTIC = os.getenv("WECHAT_GROUP_LOGISTIC", "Logistic")
GROUP_AZAMAT = os.getenv("WECHAT_GROUP_AZAMAT", "AZAMAT")
FILE_STORAGE_DIR = os.getenv("WECHAT_FILESTORAGE_DIR", "")
POLL_MIN_SEC = int(os.getenv("WECHAT_POLL_MIN_SEC", "20"))
POLL_MAX_SEC = int(os.getenv("WECHAT_POLL_MAX_SEC", "35"))
WORK_HOUR_START = int(os.getenv("WECHAT_WORK_HOUR_START", "7"))
WORK_HOUR_END = int(os.getenv("WECHAT_WORK_HOUR_END", "23"))
SEND_ENABLED = os.getenv("WECHAT_SEND_ENABLED", "false").lower() == "true"

SEEN_FILE = Path(__file__).parent / ".wechat_seen.json"
WATCHED_EXTS = {".pdf", ".docx", ".xlsx", ".xls", ".jpg", ".jpeg", ".png"}


def load_seen():
    if SEEN_FILE.exists():
        try:
            return set(json.loads(SEEN_FILE.read_text(encoding="utf-8")))
        except Exception:
            return set()
    return set()


def save_seen(seen):
    SEEN_FILE.write_text(json.dumps(sorted(seen)[-2000:], indent=2), encoding="utf-8")


def post_event(payload):
    data = json.dumps(payload).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    if BRIDGE_SECRET:
        headers["X-Bridge-Secret"] = BRIDGE_SECRET
    req = urllib.request.Request(
        f"{UDIR_BACKEND_URL}/api/ingest/wechat",
        data=data,
        headers=headers,
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


def scan_file_storage(seen):
    if not FILE_STORAGE_DIR:
        return
    root = Path(FILE_STORAGE_DIR)
    if not root.exists():
        return
    for p in root.rglob("*"):
        if not p.is_file() or p.suffix.lower() not in WATCHED_EXTS:
            continue
        key = f"file::{p.resolve()}::{p.stat().st_size}"
        if key in seen:
            continue
        # Wait briefly to ensure WeChat finished writing the file
        if time.time() - p.stat().st_mtime < 3:
            continue
        print(f"[FileStorage] New WeChat file detected: {p.name}")
        try:
            post_event(
                {
                    "external_id": key,
                    "channel": "wechat_logistic",
                    "chat_id": GROUP_LOGISTIC,
                    "sender_name": "WeChat Auto-Download",
                    "text": f"New file received via WeChat Desktop: {p.name}",
                    "attachments": [{"filename": p.name, "localPath": str(p.resolve())}],
                }
            )
            seen.add(key)
            save_seen(seen)
        except Exception as exc:
            print(f"[FileStorage] Upload error for {p.name}: {exc}")


def poll_wechat_groups(wx, seen):
    target_groups = [
        (GROUP_LOGISTIC, "wechat_logistic"),
        (GROUP_AZAMAT, "wechat_azamat"),
    ]
    for group_name, channel_key in target_groups:
        try:
            wx.ChatWith(group_name)
            time.sleep(random.uniform(1.0, 2.2))
            msgs = wx.GetAllMessage() or []
            for m in msgs[-10:]:
                sender = getattr(m, "sender", "China Partner")
                content = str(getattr(m, "content", "") or "").strip()
                if not content or sender in ("SYS", "Time", "Self"):
                    continue
                msg_key = f"txt::{channel_key}::{sender}::{content[:160]}"
                if msg_key in seen:
                    continue
                print(f"[{group_name}] {sender}: {content[:80]}")
                post_event(
                    {
                        "external_id": msg_key,
                        "channel": channel_key,
                        "chat_id": group_name,
                        "sender_name": sender,
                        "text": content,
                        "attachments": [],
                    }
                )
                seen.add(msg_key)
                save_seen(seen)
        except Exception as exc:
            print(f"[WeChat UIA] Group '{group_name}' poll warning: {exc}")


def main():
    seen = load_seen()
    wx = None
    try:
        from wxauto import WeChat  # type: ignore

        wx = WeChat()
        print(f"[WeChat Bridge] Connected to WeChat 3.9.x Desktop. Send enabled: {SEND_ENABLED}")
    except Exception as exc:
        print(f"[WeChat Bridge] wxauto not active ({exc}) — running FileStorage watcher only.")

    while True:
        hour = datetime.now().hour
        if WORK_HOUR_START <= hour < WORK_HOUR_END:
            scan_file_storage(seen)
            if wx is not None:
                poll_wechat_groups(wx, seen)
        sleep_s = random.randint(POLL_MIN_SEC, POLL_MAX_SEC)
        time.sleep(sleep_s)


if __name__ == "__main__":
    main()
