from __future__ import annotations

import argparse
import shutil
from datetime import datetime
from pathlib import Path
from typing import Iterable, List, Tuple


def _timestamp(name: str) -> datetime | None:
    try:
        return datetime.strptime(name, "%Y%m%d_%H%M%S")
    except ValueError:
        return None


def _sorted_timestamp_dirs(parent: Path) -> List[Path]:
    if not parent.exists() or not parent.is_dir():
        return []

    pairs: List[Tuple[datetime, Path]] = []
    for item in parent.iterdir():
        if not item.is_dir():
            continue
        ts = _timestamp(item.name)
        if ts is None:
            continue
        pairs.append((ts, item))

    pairs.sort(key=lambda p: p[0], reverse=True)
    return [p[1] for p in pairs]


def _cleanup_timestamp_parent(parent: Path, keep: int, apply_changes: bool) -> Tuple[int, int]:
    dirs = _sorted_timestamp_dirs(parent)
    if not dirs:
        return 0, 0

    to_remove = dirs[max(0, keep) :]
    removed_count = 0

    for item in to_remove:
        if apply_changes:
            shutil.rmtree(item, ignore_errors=True)
            print(f"[REMOVE] {item}")
        else:
            print(f"[DRY-RUN] would remove {item}")
        removed_count += 1

    return len(dirs), removed_count


def _remove_empty_dirs(root: Path, apply_changes: bool) -> int:
    if not root.exists() or not root.is_dir():
        return 0

    removed = 0
    for path in sorted(root.rglob("*"), key=lambda p: len(p.parts), reverse=True):
        if path.is_dir() and not any(path.iterdir()):
            if apply_changes:
                path.rmdir()
                print(f"[REMOVE] empty {path}")
            else:
                print(f"[DRY-RUN] would remove empty {path}")
            removed += 1
    return removed


def _targets(project_root: Path) -> Iterable[Path]:
    yield project_root / "results"
    yield project_root / "downloads" / "audio"


def main() -> int:
    parser = argparse.ArgumentParser(description="Cleanup timestamped output folders.")
    parser.add_argument("--project-root", default=".", help="Project root path")
    parser.add_argument("--keep", type=int, default=8, help="Keep latest N timestamp folders")
    parser.add_argument("--apply", action="store_true", help="Actually delete folders")
    args = parser.parse_args()

    project_root = Path(args.project_root).resolve()
    keep = max(0, int(args.keep))
    apply_changes = bool(args.apply)

    print(f"Project: {project_root}")
    print(f"Mode: {'APPLY' if apply_changes else 'DRY-RUN'}")
    print(f"Keep latest: {keep}")

    total_found = 0
    total_removed = 0

    for parent in _targets(project_root):
        found, removed = _cleanup_timestamp_parent(parent, keep=keep, apply_changes=apply_changes)
        total_found += found
        total_removed += removed

    empty_removed = _remove_empty_dirs(project_root / "downloads", apply_changes=apply_changes)

    print("---")
    print(f"Timestamp folders found: {total_found}")
    print(f"Timestamp folders {'removed' if apply_changes else 'to remove'}: {total_removed}")
    print(f"Empty folders {'removed' if apply_changes else 'to remove'}: {empty_removed}")

    if not apply_changes:
        print("\nDry-run only. Re-run with --apply to perform cleanup.")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
