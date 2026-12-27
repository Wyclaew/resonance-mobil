#!/usr/bin/env python3
"""Masaüstündeki PLATFORMDAN BAĞIMSIZ TS dosyalarını mobile kopyalar.

Neden kopya (monorepo değil): mobil ayrı bir depo. Sapmayı görebilmek için
kopyalar BİREBİR aynı kalır — mobil tarafta düzenleme YAPMA, masaüstünde düzelt
ve bu betiği yeniden çalıştır.

Numara: mobil, masaüstüyle AYNI modül yollarını (`./db`, `./device`,
`../store/useSettingsStore`, `@tauri-apps/api/core`) kendi uygulamalarıyla
sağlar → kopyalanan dosyalar TEK SATIR değişmeden çalışır.

Kullanım:  python3 scripts/sync-core.py [--check] [--ref <commit>] [/yol/Resonance]
"""
import hashlib, json, pathlib, sys

import desktop_source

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
    "lib/tasteParams.ts", "lib/tasteCore.ts", "lib/look.ts", "lib/shuffle.ts",
    # ⭐ Ortak öğrenme çekirdeği (docs/LEARNING.md). Yeni dosya eklenirse aşağıda da denetlenir.
    *(f"lib/learning/{n}.ts" for n in (
        "identity", "index", "listen", "listTaste", "mood", "order", "rank", "repeat", "signals")),
    "lib/recBlocks.ts", "lib/skipStreak.ts",
    # Liste zevki ve liste radyosu: iki cihaz aynı dinlemeden aynı şeyi öğrensin.
    "lib/playlistProfile.ts", "lib/playlistRadio.ts", "lib/styleGate.ts", "lib/features.ts",
    "lib/vote.ts", "lib/lyrics.ts", "lib/loudness.ts",
    "lib/backup.ts",
    "store/useSettingsStore.ts", "store/useToastStore.ts", "store/usePlaylistStore.ts",
]

# Başlık eklenmeden, bayt bayt kopyalananlar: masaüstü yolu → bu depodaki yol.
LEARNING_FIXTURES = "tests/fixtures/learning"


def verbatim(desktop: pathlib.Path) -> "dict[str, str]":
    """Öğrenme tanımı ve ortak örnekler: iki depo AYNI dosyayı koşar."""
    out = {"docs/LEARNING.md": "docs/LEARNING.md"}
    for p in sorted((desktop / LEARNING_FIXTURES).glob("*")):
        out[f"{LEARNING_FIXTURES}/{p.name}"] = f"mobile/test/fixtures/learning/{p.name}"
    return out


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
    ] + [
        dst for src, dst in verbatim(desktop).items()
        if not (desktop / src).exists() or not (ROOT / dst).exists()
        or (ROOT / dst).read_bytes() != (desktop / src).read_bytes()
    ]


def unlisted_learning(desktop: pathlib.Path) -> "list[str]":
    """Çekirdeğe eklenen ama FILES'a yazılmayan dosya: kopya eksik kalırdı."""
    return [
        rel for p in sorted((desktop / "src/lib/learning").glob("*.ts"))
        if (rel := f"lib/learning/{p.name}") not in FILES
    ]


def write_manifest(commit: "str | None", shared: "list[str]") -> None:
    """`check.py` kopyaların elle değişmediğini buradan anlar (masaüstü deposu olmadan da)."""
    files = [*FILES, "db/migrations.ts"]
    MANIFEST.write_text(json.dumps({
        "desktopCommit": commit,
        "files": {rel: hashlib.sha256((TARGET / rel).read_bytes()).hexdigest() for rel in files},
        "verbatim": {rel: hashlib.sha256((ROOT / rel).read_bytes()).hexdigest() for rel in shared},
    }, indent=2) + "\n")


def main() -> int:
    root, commit, flags = desktop_source.resolve(sys.argv[1:])
    check = "--check" in flags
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

    shared = verbatim(root)
    for src, dst in shared.items():
        if not (root / src).exists():
            print(f"⚠️  kaynak yok: {src}")
            missing.append(src)
            continue
        body = (root / src).read_bytes()
        target_file = ROOT / dst
        if target_file.exists() and target_file.read_bytes() == body:
            continue
        if check:
            drift.append(dst)
        else:
            target_file.parent.mkdir(parents=True, exist_ok=True)
            target_file.write_bytes(body)
            copied += 1
    for rel in unlisted_learning(root):
        print(f"⚠️  FILES listesinde yok: {rel}")
        missing.append(rel)

    if missing:
        print(f"⛔ {len(missing)} kaynak dosya bulunamadı — masaüstü yolu doğru mu? ({desktop})")
        return 1
    if check:
        if drift:
            print("SAPMA VAR:\n  " + "\n  ".join(drift))
            return 1
        print("çekirdek dosyalar masaüstüyle aynı ✅")
        return 0
    write_manifest(commit, list(shared.values()))
    print(f"{copied} dosya kopyalandı ({len(FILES) + len(shared)} izleniyor)")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
