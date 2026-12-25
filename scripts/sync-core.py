#!/usr/bin/env python3
"""Masaüstündeki PLATFORMDAN BAĞIMSIZ TS dosyalarını mobile kopyalar.

Neden kopya (monorepo değil): mobil ayrı bir depo. Sapmayı görebilmek için
kopyalar BİREBİR aynı kalır — mobil tarafta düzenleme YAPMA, masaüstünde düzelt
ve bu betiği yeniden çalıştır.

Numara: mobil, masaüstüyle AYNI modül yollarını (`./db`, `./device`,
`../store/useSettingsStore`, `@tauri-apps/api/core`) kendi uygulamalarıyla
sağlar → kopyalanan dosyalar TEK SATIR değişmeden çalışır.

Kullanım:  python3 scripts/sync-core.py [--check] [/yol/Resonance]
"""
import hashlib, json, pathlib, subprocess, sys

FILES = [
    "types.ts",
    "lib/karma.ts", "lib/share.ts", "lib/filters.ts", "lib/mood.ts",
    "lib/taste.ts", "lib/acceptance.ts", "lib/smartLists.ts",
    "lib/prefs.ts", "lib/blocked.ts", "lib/graph.ts", "lib/tags.ts",
    "lib/nowPlaying.ts", "lib/deviceQueue.ts", "lib/recommender.ts",
    "lib/discoverWeek.ts",
    "lib/i18n.ts",
    "lib/sync/engine.ts", "lib/sync/client.ts", "lib/sync/resilientFetch.ts",
    "lib/settings.ts", "lib/playlists.ts", "lib/history.ts", "lib/format.ts",
    "lib/tasteParams.ts",
    "lib/vote.ts", "lib/lyrics.ts", "lib/loudness.ts",
    "lib/backup.ts",
    "store/useSettingsStore.ts", "store/useToastStore.ts", "store/usePlaylistStore.ts",
]

BANNER = (
    "// ⚠️ MASAÜSTÜNDEN KOPYALANDI — mobil tarafta DÜZENLEME.\n"
    "// Kaynak: Resonance/src/{rel}  ·  Yeniden kopyala: python3 scripts/sync-core.py\n"
)

ROOT = pathlib.Path(__file__).resolve().parent.parent
TARGET = ROOT / "mobile/src"
MANIFEST = ROOT / "scripts/core-manifest.json"


def body_of(desktop: pathlib.Path, rel: str) -> str:
    return BANNER.format(rel=rel) + (desktop / "src" / rel).read_text()


def drifted(desktop: pathlib.Path) -> list[str]:
    """Masaüstünden farklı kopyalar (masaüstünde silinen dosya da farklıdır)."""
    return [
        rel for rel in FILES
        if not (desktop / "src" / rel).exists()
        or not (TARGET / rel).exists()
        or (TARGET / rel).read_text() != body_of(desktop, rel)
    ]


def write_manifest(desktop: pathlib.Path) -> None:
    """`check.py` kopyaların elle değişmediğini buradan anlar (masaüstü deposu olmadan da)."""
    git = subprocess.run(["git", "-C", str(desktop), "rev-parse", "HEAD"], capture_output=True, text=True)
    files = [*FILES, "db/migrations.ts"]
    MANIFEST.write_text(json.dumps({
        "desktopCommit": git.stdout.strip() or None,
        "files": {rel: hashlib.sha256((TARGET / rel).read_bytes()).hexdigest() for rel in files},
    }, indent=2) + "\n")


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    check = "--check" in sys.argv
    root = pathlib.Path(args[0] if args else pathlib.Path.home() / "Desktop/ben/Resonance")
    desktop, target = root / "src", TARGET

    # ⛔ Kaynak yoksa "aynı ✅" DEME (2026-10: depo taşınınca hiçbir dosya
    # karşılaştırılmadan "aynı" yazıyordu).
    drift, missing, copied = [], [], 0
    for rel in FILES:
        src = desktop / rel
        if not src.exists():
            print(f"⚠️  kaynak yok: {src}")
            missing.append(rel)
            continue
        body = body_of(root, rel)
        dst = target / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        if dst.exists() and hashlib.sha1(dst.read_bytes()).digest() == hashlib.sha1(body.encode()).digest():
            continue
        if check:
            drift.append(rel)
        else:
            dst.write_text(body)
            copied += 1

    if missing:
        print(f"⛔ {len(missing)} kaynak dosya bulunamadı — masaüstü yolu doğru mu? ({desktop})")
        return 1
    if check:
        if drift:
            print("SAPMA VAR:\n  " + "\n  ".join(drift))
            return 1
        print("çekirdek dosyalar masaüstüyle aynı ✅")
        return 0
    write_manifest(root)
    print(f"{copied} dosya kopyalandı ({len(FILES)} izleniyor)")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
