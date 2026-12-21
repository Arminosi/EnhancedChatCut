"""File-only transactions for plaintext 5.9, encrypted 12.0 copies, and Blueprint XML."""

import json
import os
import sqlite3
import sys
import tempfile
import time
import uuid
from contextlib import closing, contextmanager
from pathlib import Path

from . import blueprint, plain
from .native import inspect_native, versions
from .state import HOME, config, stable
from .vision import digest, require


def adapter(c):
    return plain if c["format"] in ("plain", "native") else blueprint


def _check_regular(base, path):
    require(
        not path.is_symlink()
        and path.resolve().is_relative_to(base)
        and (not path.exists() or path.is_file() and path.stat().st_nlink == 1),
        "PERMISSION_DENIED",
        "Links or invalid workspace files",
    )


def paths(c):
    base = Path(c["project"])
    require(base.resolve() == base, "STALE_REVISION", "Workspace moved")
    target = base / "target_draft.xml"
    current = base / "current_draft.xml"
    resources = base / "resource_map.json"
    if c["format"] == "plain":
        target = base / "draft_content.json"
        current = base / "draft_meta_info.json"
        resources = base / ".locked"
    elif c["format"] == "native":
        target = plain.primary_draft_file(base)
        current = base / "draft_meta_info.json"
        resources = base / ".locked"
    for path in (target, current, resources):
        _check_regular(base, path)
    return target, current, resources


def mirror_paths(c):
    if c["format"] != "native":
        return []
    base = Path(c["project"])
    target = paths(c)[0]
    tl_id = plain.active_timeline_id(base)
    candidates = [
        base / "draft_content.json",
        base / "draft_info.json",
        base / "template-2.tmp",
    ]
    if tl_id:
        tl_dir = base / "Timelines" / tl_id
        if tl_dir.is_dir():
            candidates.append(tl_dir / "draft_content.json")
            candidates.append(tl_dir / "draft_info.json")
            candidates.append(tl_dir / "template-2.tmp")
    out = []
    seen = {target.resolve()}
    for cand in candidates:
        if not cand.exists():
            continue
        _check_regular(base, cand)
        resolved = cand.resolve()
        if resolved not in seen:
            seen.add(resolved)
            out.append(cand)
    return out


def version(c):
    if c["format"] == "plain":
        return (
            c["version"] == plain.PROFILE
            and versions()[plain.PROFILE]["adapter"] == "plain"
        )
    if c["format"] == "native":
        return (
            c["version"] in (plain.PROFILE_V12, plain.PROFILE_MACOS)
            and versions().get(c["version"], {}).get("adapter") == "encrypted_draft"
        )
    from .desktop import discover

    active = {w["version"] for w in discover()}
    return (
        c["version"] in versions()
        and versions()[c["version"]].get("blueprint") == "offline_candidate"
        and (not active or active == {c["version"]})
    )


def revision(c):
    target, current, resources = paths(c)
    raw = stable(target)
    extra = [digest(stable(f)) if f.exists() else None for f in (current, resources)]
    if c["format"] == "blueprint":
        index = target.with_name("id_map.json")
        require(not index.is_symlink(), "PERMISSION_DENIED", "Unexpected mapping link")
        extra.append(digest(stable(index)) if index.exists() else None)
    elif c["format"] == "native":
        base = Path(c["project"])
        for rel in ("timeline_layout.json", "Timelines/project.json"):
            p = base / rel
            _check_regular(base, p)
            extra.append(digest(stable(p)) if p.is_file() else None)
    rev = digest(
        json.dumps(
            [c["session_id"], target.stat().st_mtime_ns, digest(raw), *extra]
        ).encode()
    )
    return rev, raw, extra


def observe(c):
    if c["format"] == "native":
        state = inspect_native(Path(c["project"]))
        require(
            not c.get("project_id") or state.get("project_id") == c["project_id"],
            "STALE_REVISION",
            "Bound project identity changed",
        )
        if c["access"] == "edit":
            rev, raw, _ = revision(c)
            plain.parse(raw)
            state["revision"] = rev
        state.setdefault("revision_kind", "observed")
        state["session_id"] = c["session_id"]
        return state
    if c["format"] == "snapshot":
        base = Path(c["project"])
        path = base / "current_draft.xml"
        require(
            base.resolve() == base
            and path.resolve().parent == base
            and not path.is_symlink()
            and path.stat().st_nlink == 1,
            "PERMISSION_DENIED",
            "Invalid snapshot path",
        )
        raw = stable(path)
        result = blueprint.summary(raw)
        result.update(
            source="current_draft.xml",
            revision=digest(c["session_id"].encode() + raw),
            revision_kind="observed",
            session_id=c["session_id"],
        )
        return result
    rev, raw, _ = revision(c)
    return dict(
        **adapter(c).summary(raw),
        revision=rev,
        revision_kind="observed",
        session_id=c["session_id"],
    )


def writable(c):
    native_editable = c["format"] == "native" and c["version"] in (
        plain.PROFILE_V12,
        plain.PROFILE_MACOS,
    )
    require(
        (c["format"] in ("blueprint", "plain") or native_editable)
        and c["access"] == "edit",
        "READ_ONLY",
        "Bind a writable copy locally",
    )
    require(
        c == config() and not (HOME / "PAUSE").exists(),
        "USER_OVERRIDE",
        "Session revoked, changed or paused",
    )
    if c["format"] in ("plain", "native"):
        plain.check_copy(
            Path(c["project"]), allow_timelines=(c["format"] == "native")
        )
    require(version(c), "UNSUPPORTED_VERSION", "No tested profile")


@contextmanager
def journal():
    HOME.mkdir(exist_ok=True, parents=True)
    with closing(
        sqlite3.connect(HOME / "operations.db", timeout=3, isolation_level=None)
    ) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA synchronous=FULL")
        db.execute(
            "CREATE TABLE IF NOT EXISTS edits(id TEXT PRIMARY KEY,session TEXT,status TEXT,rev TEXT,before_hash TEXT,after_hash TEXT,context TEXT,actions TEXT,created REAL,detail TEXT)"
        )
        yield db


def workspace_id(c):
    # Keep recovery available across a local rebind, while revisions still use the session nonce.
    return digest(json.dumps([c["project"], c["format"], c["version"]]).encode())


def plan(c, expected_revision, actions):
    writable(c)
    rev, before, context = revision(c)
    require(rev == expected_revision, "STALE_REVISION", "Refresh project.summary")
    after, detail = adapter(c).patch(before, actions)
    require(after != before, "NO_CHANGE", "No file change")
    key = uuid.uuid4().hex
    with journal() as db:
        db.execute(
            "INSERT INTO edits VALUES(?,?,?,?,?,?,?,?,?,?)",
            (
                key,
                workspace_id(c),
                "planned",
                rev,
                digest(before),
                digest(after),
                json.dumps(context),
                json.dumps(actions),
                time.time(),
                json.dumps(detail),
            ),
        )
    return dict(
        plan_id=key,
        expires_in_s=180,
        expected_revision=rev,
        **detail,
        scope=paths(c)[0].name,
        mirrors=[m.name for m in mirror_paths(c)],
        native_applied=False,
    )


def persist(path, data, expected=None):
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".jy-", suffix=".tmp")
    tmp = Path(tmp)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        require(
            digest(tmp.read_bytes()) == digest(data), "IO_ERROR", "Staged hash mismatch"
        )
        if expected is not None:
            if sys.platform == "win32":
                import win32file

                # Reject in-place writers during the last hash check. Windows requires closing before replacement.
                handle = win32file.CreateFile(str(path), 0x80000000, 5, None, 3, 0, None)
                try:
                    require(
                        digest(path.read_bytes()) == expected,
                        "STALE_REVISION",
                        "Late external write",
                    )
                finally:
                    handle.Close()
            else:
                require(
                    digest(path.read_bytes()) == expected,
                    "STALE_REVISION",
                    "Late external write",
                )
            tmp.replace(path)
        else:
            tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def lookup(db, c, key):
    row = db.execute(
        "SELECT * FROM edits WHERE id=? AND session=?", (key, workspace_id(c))
    ).fetchone()
    require(row, "UNKNOWN_TRANSACTION", "Unknown transaction in this workspace")
    return row


def backup(key):
    return HOME / (key + ".before")


def apply(c, key, rollback=False):
    lock_key = digest(str(paths(c)[0].resolve()).casefold().encode())
    if sys.platform == "win32":
        import win32event

        guard = win32event.CreateMutex(
            None,
            False,
            r"Local\JianyingBridgeFileWrite-" + lock_key,
        )
        try:
            require(
                win32event.WaitForSingleObject(guard, 0) in (0, 128),
                "DRAFT_BUSY",
                "Another operation in progress",
            )
            try:
                return commit(c, key, rollback)
            finally:
                win32event.ReleaseMutex(guard)
        finally:
            guard.Close()

    import fcntl

    HOME.mkdir(exist_ok=True, parents=True)
    lock_path = HOME / (lock_key + ".lock")
    with lock_path.open("a+b") as lock_file:
        try:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            require(False, "DRAFT_BUSY", "Another operation in progress")
        try:
            return commit(c, key, rollback)
        finally:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)


def commit(c, key, rollback=False):
    writable(c)
    target = paths(c)[0]
    mirrors = mirror_paths(c)
    with journal() as db:
        db.execute("BEGIN IMMEDIATE")
        r = lookup(db, c, key)
        require(
            r["status"] == ("applied" if rollback else "planned"),
            "REPLAY_DENIED",
            "Plan already consumed or not applied",
        )
        require(
            not db.execute(
                "SELECT 1 FROM edits WHERE session=? AND status IN ('applying','reverting')",
                (workspace_id(c),),
            ).fetchone(),
            "DRAFT_BUSY",
            "Inspect interrupted operation",
        )
        rev, raw, ctx = revision(c)
        require(
            json.dumps(ctx) == r["context"],
            "STALE_REVISION",
            "Baseline or resource bindings changed",
        )
        if rollback:
            require(
                digest(raw) == r["after_hash"],
                "STALE_REVISION",
                "Target changed after apply",
            )
            after = stable(backup(key))
            desired = r["before_hash"]
        else:
            require(
                rev == r["rev"] and 0 <= time.time() - r["created"] < 180,
                "STALE_REVISION",
                "Plan expired or project changed",
            )
            after, _ = adapter(c).patch(raw, json.loads(r["actions"]))
            desired = r["after_hash"]
        require(digest(after) == desired, "STALE_REVISION", "Patch or backup changed")
        db.execute(
            "UPDATE edits SET status=? WHERE id=?",
            ("reverting" if rollback else "applying", key),
        )
        db.commit()
        if not rollback:
            persist(backup(key), raw)
        writable(c)
        require(revision(c)[0] == rev, "STALE_REVISION", "Changed before commit")
        persist(target, after, digest(raw))
        for mirror in mirrors:
            persist(mirror, after)
        newrev, check, extra = revision(c)
        require(
            digest(check) == desired
            and extra == ctx
            and all(digest(stable(m)) == desired for m in mirrors),
            "PARTIAL_EXECUTION",
            "Inspect target and backup before recovery",
        )
        state = "reverted" if rollback else "applied"
        db.execute("UPDATE edits SET status=? WHERE id=?", (state, key))
        return dict(
            transaction_id=key,
            status=state,
            revision=newrev,
            native_applied=False,
            verified="file_sha256",
            synced_files=1 + len(mirrors),
            **json.loads(r["detail"]),
        )


def recover(c, key):
    writable(c)
    with journal() as db:
        db.execute("BEGIN IMMEDIATE")
        r = lookup(db, c, key)
        require(
            r["status"] in ("applying", "reverting")
            and time.time() - r["created"] > 190,
            "DRAFT_BUSY",
            "Recovery only for abandoned operations",
        )
        _, raw, ctx = revision(c)
        require(
            json.dumps(ctx) == r["context"]
            and digest(raw) in (r["before_hash"], r["after_hash"]),
            "CONFLICT",
            "Preserve external changes and inspect backup",
        )
        status = (
            "applied"
            if digest(raw) == r["after_hash"]
            else "reverted"
            if r["status"] == "reverting"
            else "aborted"
        )
        db.execute("UPDATE edits SET status=? WHERE id=?", (status, key))
        db.commit()
        return dict(status=status, file_modified=False)


def history(c):
    with journal() as db:
        return [
            dict(row)
            for row in db.execute(
                "SELECT id,status,created,before_hash,after_hash FROM edits WHERE session=? ORDER BY created DESC LIMIT 50",
                (workspace_id(c),),
            )
        ]
