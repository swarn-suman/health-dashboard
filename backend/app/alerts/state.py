"""De-duplication: decide which findings are worth an email right now."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Iterable

from app.alerts.engine import LEVEL_RANK, Finding

COOLDOWN = {"attention": timedelta(hours=12), "urgent": timedelta(hours=3)}
MAX_SEEN_EVENTS = 60


@dataclass
class Decision:
    finding: Finding
    reason: str  # new | escalated | reminder


def _iso(dt: datetime) -> str:
    return dt.isoformat()


def _parse(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None


def decide(
    state: dict[str, Any],
    findings: Iterable[Finding],
    evaluated: set[str],
    now: datetime,
    *,
    min_level: str = "attention",
) -> list[Decision]:
    """Update ``state`` in place and return the findings to notify about.

    ``evaluated`` holds the rule groups that actually ran this cycle. A rule that was
    evaluated and is no longer firing is cleared; live rules linger for their hold time so a
    reading that hovers around a limit does not send an email every few minutes.
    """
    rules: dict[str, dict[str, Any]] = state.setdefault("rules", {})
    seen: list[str] = state.setdefault("seen_events", [])
    findings = list(findings)
    firing = {f.key for f in findings}
    decisions: list[Decision] = []
    floor = LEVEL_RANK.get(min_level, 1)

    for f in findings:
        if f.one_shot:
            if f.key in seen:
                continue
            seen.append(f.key)
            if LEVEL_RANK[f.level] >= floor:
                decisions.append(Decision(f, "new"))
            continue

        entry = rules.get(f.key)
        prev_level = entry.get("level") if entry else None
        last_sent = _parse(entry.get("last_notified_at")) if entry else None
        rules[f.key] = {
            "level": f.level,
            "group": f.group,
            "metric": f.metric,
            "first_seen_at": (entry or {}).get("first_seen_at") or _iso(now),
            "last_seen_at": _iso(now),
            "hold_minutes": f.hold_minutes,
            "last_notified_at": (entry or {}).get("last_notified_at"),
        }
        if LEVEL_RANK[f.level] < floor:
            continue
        reason: str | None = None
        if entry is None:
            reason = "new"
        elif LEVEL_RANK[f.level] > LEVEL_RANK.get(str(prev_level), 0):
            reason = "escalated"
        elif last_sent is None or now - last_sent >= COOLDOWN[f.level]:
            reason = "reminder"
        if reason:
            rules[f.key]["last_notified_at"] = _iso(now)
            decisions.append(Decision(f, reason))

    for key in list(rules):
        if key in firing:
            continue
        entry = rules[key]
        group = entry.get("group")
        if group not in evaluated:
            continue
        if group == "live":
            seen_at = _parse(entry.get("last_seen_at"))
            hold = timedelta(minutes=int(entry.get("hold_minutes") or 45))
            if seen_at is not None and now - seen_at <= hold:
                continue
        del rules[key]

    del seen[:-MAX_SEEN_EVENTS]
    return decisions
