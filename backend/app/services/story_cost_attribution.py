"""Opt-in, content-free reservation attribution. Never grants spending approval.

References are HMACs, not raw project/user IDs. The numeric usage log and the
financial ledger retain their existing formats. This sidecar is append-only.
"""

from contextlib import contextmanager
from contextvars import ContextVar
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
from uuid import UUID

from app.core.errors import APIError
from app.services.ai_controls import SUPPORTED_AI_OPERATIONS, _SAFE_MODEL, _unique_object
from app.services.ai_usage import UsageObserver, MAX_LOG_BYTES, MAX_LINE_BYTES

_HEX = re.compile(r"[a-f0-9]{64}\Z")
_FIELDS = {"version", "namespace", "reservation_id", "story_ref", "workflow_ref",
           "operation", "model", "ceiling_microusd"}
# Populated only after the gateway has verified project/session ownership and
# claimed an operation. Neither an HTTP header nor a body user_id can set it.
_story_scope: ContextVar[tuple[str, str] | None] = ContextVar("memy_story_cost_scope", default=None)


def unavailable():
    return APIError(503, "AI_USAGE_UNAVAILABLE", "Story cost evidence is unavailable.")


@contextmanager
def story_cost_scope(project_id, operation_id):
    scope = (str(UUID(str(project_id))), str(UUID(str(operation_id))))
    token = _story_scope.set(scope)
    try:
        yield
    finally:
        _story_scope.reset(token)


def _validate(row):
    if (not isinstance(row, dict) or set(row) != _FIELDS
        or type(row["version"]) is not int or row["version"] != 1
        or not isinstance(row["namespace"], str) or not _HEX.fullmatch(row["namespace"])
        or not isinstance(row["reservation_id"], str)
        or str(UUID(row["reservation_id"])) != row["reservation_id"]
        or not isinstance(row["operation"], str) or row["operation"] not in SUPPORTED_AI_OPERATIONS
        or not isinstance(row["model"], str) or not _SAFE_MODEL.fullmatch(row["model"])
        or type(row["ceiling_microusd"]) is not int or not 1 <= row["ceiling_microusd"] < 2**53):
        raise ValueError
    for field in ("story_ref", "workflow_ref"):
        if row[field] is not None and (not isinstance(row[field], str) or not _HEX.fullmatch(row[field])):
            raise ValueError
    if (row["story_ref"] is None) != (row["workflow_ref"] is None):
        raise ValueError
    return row


def parse_attribution_bytes(raw: bytes) -> list[dict]:
    """Validate copied bytes without creating a file, key or observer."""
    if type(raw) is not bytes or len(raw) > MAX_LOG_BYTES or (raw and not raw.endswith(b"\n")):
        raise ValueError
    rows = []
    for line in raw.splitlines():
        if len(line) > MAX_LINE_BYTES:
            raise ValueError
        rows.append(_validate(json.loads(line, object_pairs_hook=_unique_object)))
    if (len({row["namespace"] for row in rows}) > 1
        or len({row["reservation_id"] for row in rows}) != len(rows)):
        raise ValueError
    return rows


class StoryCostAttribution(UsageObserver):
    """Reuse the hardened private-file/lock controls; use a separate schema/file."""

    def __init__(self, path: Path, key: str):
        try:
            if not isinstance(key, str) or not _HEX.fullmatch(key):
                raise ValueError
            self._key = bytes.fromhex(key)
            self.namespace = hashlib.sha256(self._key).hexdigest()
            self._minimum_length = 0
            super().__init__(path)
            if self.path.exists():
                rows = self.observations()
                if rows and rows[0]["namespace"] != self.namespace:
                    raise ValueError
        except (ValueError, TypeError, APIError):
            raise unavailable() from None

    def _check_file(self, info):
        super()._check_file(info)
        if info.st_size < self._minimum_length:
            raise ValueError
        self._minimum_length = info.st_size

    def reference(self, kind, value):
        if kind not in {"story", "workflow"}:
            raise ValueError("Unsupported reference kind")
        canonical = str(UUID(str(value)))
        return hmac.new(self._key, ("memy-m2/" + kind + "/" + canonical).encode(), hashlib.sha256).hexdigest()

    @staticmethod
    def _read(descriptor, length):
        raw = os.pread(descriptor, MAX_LOG_BYTES + 1, 0)
        if len(raw) != length or len(raw) > MAX_LOG_BYTES or (raw and not raw.endswith(b"\n")):
            raise ValueError
        return parse_attribution_bytes(raw)

    def record_reservation(self, reservation_id, operation, model, ceiling_microusd):
        descriptor = None
        try:
            scope = _story_scope.get()
            row = _validate({"version": 1, "namespace": self.namespace,
                "reservation_id": str(UUID(str(reservation_id))),
                "story_ref": self.reference("story", scope[0]) if scope else None,
                "workflow_ref": self.reference("workflow", scope[1]) if scope else None,
                "operation": operation, "model": model, "ceiling_microusd": ceiling_microusd})
            encoded = (json.dumps(row, sort_keys=True, separators=(",", ":")) + "\n").encode()
            if len(encoded) > MAX_LINE_BYTES:
                raise ValueError
            descriptor, info = self._open(create=True)
            rows = self._read(descriptor, info.st_size)
            if rows and rows[0]["namespace"] != self.namespace:
                raise ValueError  # Never silently rotate a key within one log.
            for old in rows:
                if old["reservation_id"] == row["reservation_id"]:
                    if old != row:
                        raise ValueError
                    return
            if info.st_size + len(encoded) > MAX_LOG_BYTES:
                raise ValueError
            pending = memoryview(encoded)
            while pending:
                count = os.write(descriptor, pending)
                if not count:
                    raise OSError
                pending = pending[count:]
            os.fsync(descriptor)
            self._minimum_length = info.st_size + len(encoded)
        except (OSError, ValueError, TypeError, KeyError, UnicodeError, OverflowError, APIError):
            raise unavailable() from None
        finally:
            if descriptor is not None:
                os.close(descriptor)


def read_attribution_snapshot(path: Path):
    """Read a copied private snapshot without needing or disclosing its HMAC key."""
    # No constructor key is needed to validate already pseudonymous evidence.
    reader = UsageObserver(Path(path))
    descriptor = None
    try:
        descriptor, info = reader._open(readonly=True)
        return StoryCostAttribution._read(descriptor, info.st_size)
    except (OSError, ValueError, TypeError, KeyError, UnicodeError, OverflowError, APIError):
        raise unavailable() from None
    finally:
        if descriptor is not None:
            os.close(descriptor)
