"""Read-only operator reporting. Estimates, holds and invoices are distinct.

Only use consistent, quiescent backup snapshots. This is not an allowance or
OpenAI-credit calculator and never settles, releases or edits a reservation.
"""

from collections import defaultdict
from decimal import Decimal
from pathlib import Path
import sqlite3
from uuid import UUID

from app.services.ai_controls import _private_parent, _private_file, SUPPORTED_AI_OPERATIONS, _SAFE_MODEL
from app.services.ai_usage import UsageObserver, _validate_event
from app.services.story_cost_attribution import _validate, unavailable


def read_ledger_snapshot(path: Path):
    """SQLite immutable/read-only mode: no schema creation, WAL or reconciliation."""
    connection = None
    try:
        path = Path(path)
        _private_parent(path)
        info = path.lstat()
        _private_file(info)
        if any(Path(str(path) + suffix).exists() for suffix in ("-wal", "-shm", "-journal")):
            raise ValueError  # Require a finished SQLite backup, never a copied live WAL DB.
        connection = sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)
        connection.execute("PRAGMA query_only=ON")
        connection.execute("BEGIN")
        if connection.execute("PRAGMA application_id").fetchone()[0] != 0x4D454D59:
            raise ValueError
        if connection.execute("PRAGMA user_version").fetchone()[0] != 1:
            raise ValueError
        if connection.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
            raise ValueError
        rows = connection.execute("SELECT reservation_id,operation,model,ceiling_microusd FROM reservations").fetchall()
        tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        settlements = (connection.execute("SELECT reservation_id,accounted_microusd FROM usage_settlements").fetchall()
                       if "usage_settlements" in tables else [])
        current = path.lstat()
        if (current.st_dev, current.st_ino, current.st_size, current.st_mtime_ns) != (
            info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns):
            raise ValueError
        return rows, settlements
    except (OSError, ValueError, TypeError, sqlite3.Error):
        raise unavailable() from None
    finally:
        if connection is not None:
            connection.close()


def _estimate(row):
    # Existing reviewed rate card only. Never invent pricing for new models or
    # non-default audio tiers. Failed calls can still carry billable usage.
    if (row["model"] in {"gpt-transcribe", "gpt-live-1", "gpt-realtime-2.1-mini"}
        and row["service_tier"] not in {None, "default"}):
        return None
    usage = row["usage"]
    for field, total in (("cached_input_tokens", "input_tokens"), ("input_audio_tokens", "input_tokens"),
                         ("input_text_tokens", "input_tokens"), ("output_audio_tokens", "output_tokens"),
                         ("output_text_tokens", "output_tokens"), ("reasoning_tokens", "output_tokens")):
        if field in usage and (total not in usage or usage[field] > usage[total]):
            return None
    return UsageObserver._estimate(row)


def _usd(microusd):
    return format(Decimal(microusd) / 1_000_000, ".6f")


def build_story_cost_report(attributions, observations, reservations, settlements):
    """Join by immutable reservation ID; unknown historic attribution stays unknown."""
    try:
        attrs, usage, ledger, settled = {}, {}, {}, {}
        namespaces = set()
        for raw in attributions:
            row = _validate(raw)
            if row["reservation_id"] in attrs:
                raise ValueError
            attrs[row["reservation_id"]] = row
            namespaces.add(row["namespace"])
        if len(namespaces) > 1:
            raise ValueError
        for rid, operation, model, ceiling in reservations:
            if (not isinstance(rid, str) or str(UUID(rid)) != rid or rid in ledger
                or not isinstance(operation, str) or operation not in SUPPORTED_AI_OPERATIONS
                or not isinstance(model, str) or not _SAFE_MODEL.fullmatch(model)
                or type(ceiling) is not int or not 1 <= ceiling < 2**53):
                raise ValueError
            ledger[rid] = (operation, model, ceiling)
        for rid, amount in settlements:
            if rid in settled or rid not in ledger or type(amount) is not int or not 0 <= amount < 2**53:
                raise ValueError
            settled[rid] = amount
        unlinked = []
        for raw in observations:
            row = _validate_event(raw)
            rid = row["reservation_id"]
            if rid is None:
                unlinked.append(row)
            elif rid in usage or rid not in ledger or ledger[rid][:2] != (row["operation"], row["model"]):
                raise ValueError
            else:
                usage[rid] = row
        for rid, row in attrs.items():
            if rid not in ledger or ledger[rid] != (row["operation"], row["model"], row["ceiling_microusd"]):
                raise ValueError

        groups = defaultdict(list)
        for rid in ledger:
            groups[attrs[rid]["story_ref"] if rid in attrs else None].append(rid)

        def summarize(ids):
            estimated, unknown, failed, workflows = Decimal(0), 0, 0, set()
            components = defaultdict(lambda: {"attempts": 0, "known_estimate": Decimal(0), "unknown": 0})
            for rid in ids:
                operation = ledger[rid][0]
                part = components[operation]
                part["attempts"] += 1
                row = usage.get(rid)
                estimate = _estimate(row) if row else None
                if row and row["status"] == "failed":
                    failed += 1
                if estimate is None:
                    unknown += 1
                    part["unknown"] += 1
                else:
                    estimated += estimate
                    part["known_estimate"] += estimate
                if rid in attrs and attrs[rid]["workflow_ref"]:
                    workflows.add(attrs[rid]["workflow_ref"])
            settlement_total = sum(settled[rid] for rid in ids if rid in settled)
            held_total = sum(ledger[rid][2] for rid in ids if rid not in settled)
            def numeric_totals(selected):
                totals = {}
                for rid in selected:
                    for field, value in usage.get(rid, {}).get("usage", {}).items():
                        number = Decimal(str(value)) if field == "seconds" else value
                        totals[field] = totals.get(field, 0) + number
                return {field: format(value, "f") if field == "seconds" else value
                        for field, value in sorted(totals.items())}
            return {"reservation_attempts": len(ids), "workflows": len(workflows),
                "observed_attempts": sum(rid in usage for rid in ids), "failed_observations": failed,
                "reported_usage_totals": numeric_totals(ids),
                "unknown_estimate_attempts": unknown, "estimate_complete": unknown == 0,
                "usage_derived_estimate_usd": format(estimated, "f"), "provider_invoice_usd": None,
                "reserved_ceiling_usd": _usd(sum(ledger[rid][2] for rid in ids)),
                "recorded_settlements_usd": _usd(settlement_total),
                "unsettled_holds_usd": _usd(held_total),
                "recorded_local_exposure_usd": _usd(settlement_total + held_total),
                "over_ceiling_attempts": sum(settled.get(rid, 0) > ledger[rid][2] for rid in ids),
                "components": {name: {"attempts": part["attempts"],
                    "reported_usage_totals": numeric_totals([rid for rid in ids if ledger[rid][0] == name]),
                    "usage_derived_estimate_usd": format(part["known_estimate"], "f"),
                    "unknown_estimate_attempts": part["unknown"]} for name, part in sorted(components.items())}}

        unlinked_estimates = [_estimate(row) for row in unlinked]
        return {"version": 1, "currency": "USD", "namespace": next(iter(namespaces), None),
            "rate_card_revision": "m1-4805d34",
            "billing_basis": "Usage-derived estimate using the existing pinned rate card; not a provider invoice.",
            "coverage": "Local snapshot only; excludes policy baseline adjustments, remote holds, hosting, storage, VAT and FX. Not a remaining-allowance or credit calculation.",
            "total": summarize(list(ledger)),
            "stories": [{"story_ref": ref, **summarize(ids)}
                        for ref, ids in sorted(groups.items(), key=lambda pair: pair[0] or "")],
            "unlinked_observations": {"count": len(unlinked),
                "unknown_estimates": sum(value is None for value in unlinked_estimates),
                "usage_derived_estimate_usd": format(sum((v for v in unlinked_estimates if v is not None), Decimal(0)), "f")},
            "attribution_complete": not unlinked and None not in groups,
            "snapshot_is_not_a_cross_file_transaction": True}
    except (OSError, ValueError, TypeError, KeyError, OverflowError, ArithmeticError):
        raise unavailable() from None
