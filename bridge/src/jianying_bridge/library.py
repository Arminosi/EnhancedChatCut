"""Publish only verified working-copy revisions. Never edit an imported original."""
import json
import re
import tempfile
import time
from pathlib import Path

from . import plain
from .state import HOME, stable
from .transaction import mirror_paths, paths, persist, revision, writable
from .vision import digest, require


def _files(c):
    base = Path(c["project"])
    return {str(p.relative_to(base)): stable(p) for p in [paths(c)[0], *mirror_paths(c)]}


def _replace(c, folder, previous, files):
    # Reject a renamed/replaced project, a locked draft or any timeline edits in Jianying.
    require(folder.resolve() == folder and not folder.is_symlink(), "STALE_REVISION", "副本路径已变化")
    plain.check_copy(folder, allow_timelines=True)
    dest = dict(c, project=str(folder))
    old = _files(dest)
    require(old.keys() == files.keys() and {k: digest(v) for k, v in old.items()} == previous,
            "STALE_REVISION", "剪映中的副本已修改，请重新导入该副本，或将它改名后重试")
    changed = []
    try:
        for name, raw in files.items():
            if raw == old[name]:
                continue
            require(not (folder / ".locked").exists(), "DRAFT_BUSY", "请先关闭剪映中的副本")
            persist(folder / name, raw, digest(old[name]))
            changed.append(name)
        require(_files(dest) == files, "IO_ERROR", "草稿库副本回读不一致")
    except Exception:
        for name in reversed(changed):
            persist(folder / name, old[name], digest(files[name]))
        raise


def publish_copy(c, library, name, expected):
    writable(c)
    current, raw, _ = revision(c)
    require(c["format"] in ("plain", "native") and current == expected,
            "STALE_REVISION", "工作副本已变化")
    directory = Path(library).resolve(strict=True)
    require(directory.is_dir() and directory.name == "com.lveditor.draft",
            "INVALID_ARGUMENT", "请选择剪映草稿库")
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', name).strip('. ')[:60] or '草稿'
    stem = name + " · EnhancedChatCut"
    receipt = HOME / "publication.json"
    previous = json.loads(stable(receipt)) if receipt.exists() else {}
    files = _files(c)
    folder = directory / previous.get("name", "")
    if previous.get("library") == str(directory) and previous.get("name") and folder.exists():
        require(folder.parent == directory, "INVALID_ARGUMENT", "副本路径异常")
        _replace(c, folder, previous["files"], files)
    else:
        folder = directory / stem
        n = 1
        index = directory / "root_meta_info.json"
        reserved = set()
        if index.exists():
            require(not index.is_symlink(), "INVALID_PROJECT", "草稿库索引路径异常")
            rows = json.loads(stable(index).decode("utf-8-sig")).get("all_draft_store")
            require(isinstance(rows, list), "INVALID_PROJECT", "未识别的草稿库索引格式")
            reserved = {d.get("draft_fold_path") for d in rows}
        while folder.exists() or folder.is_symlink() or str(folder) in reserved:
            n += 1
            folder = directory / f"{stem} ({n})"
        # Assemble outside the scanned library. The final rename exposes all resources at once.
        with tempfile.TemporaryDirectory(dir=directory.parent, prefix=".ecc-") as temp:
            stage = plain.safe_copy(c["project"], Path(temp) / "draft", library_target=folder)
            require(_files(dict(c, project=str(stage))) == files and revision(c)[0] == expected,
                    "STALE_REVISION", "发布时副本发生变化")
            require(not folder.exists() and not folder.is_symlink(), "DRAFT_BUSY", "草稿名已被占用")
            stage.rename(folder)
    state = dict(library=str(directory), name=folder.name, revision=expected,
                 files={k: digest(v) for k, v in files.items()})
    persist(receipt, json.dumps(state, ensure_ascii=False).encode())
    _register(directory, folder, plain.summary(raw)["duration_us"])
    return dict(name=folder.name, revision=expected)


def _register(directory, folder, duration):
    # Keep all other catalog entries, including 64-bit cloud IDs, lossless.
    # Never replace an unknown catalog format or silently overwrite a concurrent edit.
    index = directory / "root_meta_info.json"
    require(not index.is_symlink() and (not index.exists() or index.is_file() and index.stat().st_nlink == 1),
            "INVALID_PROJECT", "草稿库索引路径异常")
    raw = stable(index) if index.exists() else None
    catalog = json.loads(raw.decode("utf-8-sig")) if raw is not None else dict(
        all_draft_store=[], draft_ids=0, root_path=str(directory)
    )
    entries = catalog.get("all_draft_store")
    require(isinstance(entries, list), "INVALID_PROJECT", "未识别的草稿库索引格式")
    ident = plain.ticket(folder).read_text(encoding="ascii")
    now = time.time_ns() // 1000
    entry = next((d for d in entries if d.get("draft_id") == ident), None)
    require(all(d is entry or d.get("draft_fold_path") != str(folder) for d in entries)
            and (not entry or entry.get("draft_fold_path") == str(folder)),
            "STALE_REVISION", "剪映草稿库名称或编号冲突")
    if entry is None:
        entry = dict(draft_id=ident, tm_draft_create=now, draft_cloud_sync=False, cloud_draft_sync=False,
                     cloud_draft_cover=False, draft_is_cloud_temp_draft=False, draft_type="",
                     draft_new_version="", draft_timeline_materials_size=0)
        entries.insert(0, entry)
    # The editor reads the active timeline. The home screen expects the root mirror.
    content = next((folder / filename for filename in ("draft_info.json", "draft_content.json")
                    if (folder / filename).is_file()), None)
    require(content is not None, "INVALID_PROJECT", "草稿库副本缺少工程文件")
    entry.update(draft_name=folder.name, draft_fold_path=str(folder), draft_root_path=str(directory),
                 draft_cover=str(folder / "draft_cover.jpg"),
                 draft_json_file=str(content), tm_draft_modified=now,
                 tm_draft_removed=0, draft_is_invisible=False, streaming_edit_draft_ready=True,
                 tm_duration=duration)
    encoded = json.dumps(catalog, ensure_ascii=False, separators=(",", ":")).encode()
    if raw is not None:
        persist(HOME / "library-index.before", raw)
        persist(index, encoded, digest(raw))
    else:
        with index.open("xb") as f:
            f.write(encoded)
    check = json.loads(stable(index).decode("utf-8-sig"))
    require(any(d.get("draft_id") == ident and d.get("draft_fold_path") == str(folder)
                for d in check["all_draft_store"]), "STALE_REVISION", "草稿库已变化，请重试同步")
