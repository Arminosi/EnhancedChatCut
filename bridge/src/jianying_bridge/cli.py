import argparse
import json
import platform
import shutil
import sys
import time
from pathlib import Path

from .capture import BridgeError
from .desktop import discover
from .native import host_check, native_plan, versions
from .service import bind, capabilities
from .state import HOME, config
from .transaction import apply, history, observe, plan, recover


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser(
        "bind",
        help="Bind local project and media folders. Capture disabled unless HWND supplied.",
    )
    b.add_argument("--project", type=Path, required=True)
    b.add_argument("--media", type=Path, required=True)
    b.add_argument("--edit", action="store_true")
    b.add_argument("--profile", default="12.0.0.15020")
    b.add_argument("--hwnd", type=int)
    b.add_argument(
        "--snapshot",
        action="store_true",
        help="Read the supplied Blueprint current_draft.xml only",
    )
    w = sub.add_parser("watch")
    w.add_argument("--preview", action="store_true")
    w.add_argument("--count", type=int, default=0)
    fork = sub.add_parser("fork")
    fork.add_argument("source", type=Path)
    fork.add_argument("destination", type=Path)
    fork.add_argument("--media", type=Path, required=True)
    publish = sub.add_parser("publish-copy")
    publish.add_argument("library", type=Path)
    publish.add_argument("name")
    publish.add_argument("revision")
    sub.add_parser("plan").add_argument("request", type=Path)
    for cmd in ("apply", "rollback", "recover"):
        sub.add_parser(cmd).add_argument("id")
    for name in (
        "editor-manifest",
        "doctor",
        "pause",
        "resume",
        "revoke",
        "status",
        "serve",
        "capabilities",
        "host-check",
        "host-plan",
        "history",
        "cleanup",
    ):
        sub.add_parser(name)
    args = parser.parse_args()
    HOME.mkdir(parents=True, exist_ok=True)
    try:
        if args.cmd == "bind":
            data = bind(**{k: v for k, v in vars(args).items() if k != "cmd"})
        elif args.cmd == "watch":
            from .live import watch

            try:
                watch(config(), args.preview, args.count)
            except (KeyboardInterrupt, BrokenPipeError):
                pass
            return
        elif args.cmd == "fork":
            from .plain import safe_copy

            data = bind(safe_copy(args.source, args.destination), args.media, True)
        elif args.cmd == "doctor":
            data = dict(
                os=platform.platform(),
                windows=discover(),
                profiles=versions(),
                ffmpeg=shutil.which("ffmpeg"),
                ffprobe=shutil.which("ffprobe"),
                home=str(HOME),
            )
        elif args.cmd == "pause":
            (HOME / "PAUSE").touch()
            return
        elif args.cmd == "resume":
            (HOME / "PAUSE").unlink(missing_ok=True)
            return
        elif args.cmd == "revoke":
            (HOME / "session.json").unlink(missing_ok=True)
            return
        elif args.cmd == "cleanup":
            import re

            n = 0
            for p in HOME.iterdir():
                if (
                    re.fullmatch(r"[0-9a-f]{64}-\d+-\d+\.(jpg|json)", p.name)
                    and time.time() - p.stat().st_mtime > 7 * 86400
                ):
                    p.unlink()
                    n += 1
            data = {"expired_previews": n}
        elif args.cmd == "serve":
            from .mcp_server import main as serve

            return serve()
        elif args.cmd == "host-check":
            data = host_check()
        else:
            c = config()
            if args.cmd == "publish-copy":
                from .library import publish_copy

                data = publish_copy(c, args.library, args.name, args.revision)
            elif args.cmd == "editor-manifest":
                from .editor_manifest import editor_manifest

                data = editor_manifest(c)
            elif args.cmd == "host-plan":
                if c["format"] != "blueprint":
                    raise BridgeError(
                        "INVALID_PROJECT", "Requires vendor Blueprint workspace"
                    )
                data = native_plan(Path(c["project"]))
            elif args.cmd == "plan":
                data = plan(
                    c, **json.loads(args.request.read_text(encoding="utf-8-sig"))
                )
            elif args.cmd in ("apply", "rollback"):
                data = apply(c, args.id, args.cmd == "rollback")
            elif args.cmd == "recover":
                data = recover(c, args.id)
            elif args.cmd == "history":
                data = history(c)
            elif args.cmd == "capabilities":
                data = capabilities(c)
            else:
                data = observe(c)
        print(json.dumps(data, ensure_ascii=False, indent=2))
    except Exception as e:
        print(
            json.dumps(
                dict(error=getattr(e, "code", "INVALID_INPUT_OR_IO"), reason=str(e)),
                ensure_ascii=False,
            ),
            file=sys.stderr,
        )
        raise SystemExit(2) from e


if __name__ == "__main__":
    main()
