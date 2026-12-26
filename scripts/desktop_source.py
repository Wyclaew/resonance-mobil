"""Masaüstü deposunun okunacağı yer: çalışma klasörü ya da `--ref <commit>` ile tek bir commit.

⭐ Eşitlemede `--ref` kullan: başka bir oturum masaüstünde çalışırken klasörde yarım iş
durabilir; commit'ten okununca mobil yalnız doğrulanmış sürümü alır.
"""
import atexit, io, pathlib, shutil, subprocess, tarfile, tempfile

PATHS = ["src", "src-tauri/src/lib.rs", "docs/LEARNING.md", "tests/fixtures/learning"]
DEFAULT = pathlib.Path.home() / "Desktop/ben/Resonance"


def _git(repo: pathlib.Path, *args: str) -> bytes:
    return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True).stdout


def resolve(argv: list[str]) -> tuple[pathlib.Path, "str | None", list[str]]:
    """(okunacak klasör, commit kimliği, kalan argümanlar) döndürür."""
    args, ref = list(argv), None
    if "--ref" in args:
        i = args.index("--ref")
        if i + 1 >= len(args):
            raise SystemExit("⛔ --ref bir commit ister")
        ref = args[i + 1]
        del args[i:i + 2]
    paths = [a for a in args if not a.startswith("--")]
    repo = pathlib.Path(paths[0]) if paths else DEFAULT
    rest = [a for a in args if a.startswith("--")]
    try:
        commit = _git(repo, "rev-parse", "--verify", f"{ref or 'HEAD'}^{{commit}}").decode().strip()
    except (subprocess.CalledProcessError, FileNotFoundError):
        if ref:
            raise SystemExit(f"⛔ masaüstünde böyle bir commit yok: {ref} ({repo})")
        return repo, None, rest
    if not ref:
        return repo, commit, rest
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="resonance-core-"))
    atexit.register(shutil.rmtree, tmp, ignore_errors=True)
    # Eski bir commit'te öğrenme dosyaları olmayabilir; `git archive` olmayan yolda durur.
    present = _git(repo, "ls-tree", "--name-only", commit, *PATHS).decode().split()
    data = _git(repo, "archive", commit, *present)
    with tarfile.open(fileobj=io.BytesIO(data)) as tar:
        tar.extractall(tmp, filter="data") if hasattr(tarfile, "data_filter") else tar.extractall(tmp)
    return tmp, commit, rest
