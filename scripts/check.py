#!/usr/bin/env python3
"""Tip denetiminin yakalayamadığı proje kuralları. `npm run check` ve CI çalıştırır.

Her kural geçmişte yaşanmış bir hatadan gelir; yenisini eklerken nedenini yaz.
"""
import hashlib, json, pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
MOBILE = ROOT / "mobile"
SRC = MOBILE / "src"
MANIFEST = ROOT / "scripts/core-manifest.json"
DESKTOP = pathlib.Path.home() / "Desktop/ben/Resonance"

# Arka planda JS zamanlayıcıları yalnız `awake.ts` görevi açıkken çalışır. Ses
# klasöründeki her zamanlayıcı burada GEREKÇESİYLE durur; yenisi önce "ekran kilitliyken
# çalışmazsa ne olur?" sorusunu cevaplamalı.
AUDIO_TIMERS = {
    "gain.ts": (1, "ölçüm bekleme sınırı; çalma istenirken görev açık"),
    "keepAlive.ts": (2, "takılma bekçisi (çalma istenirken görev açık) ve ekrandaki pil önerisi"),
    "player.ts": (1, "adres çözümü zaman aşımı; çalma istenirken görev açık"),
    "presence.ts": (1, "kuyruk kaydını toplama; arka plana geçişte ayrıca hemen yazılır"),
    "useLiveProgress.ts": (1, "yalnız ekrandaki ilerleme"),
}

errors: list[str] = []
warnings: list[str] = []


def sources():
    for base in (MOBILE / "app", SRC):
        yield from (p for p in sorted(base.rglob("*")) if p.suffix in (".ts", ".tsx"))


def check_core():
    """Kopya dosya elle düzenlenirse bir sonraki eşitleme değişikliği sessizce siler."""
    manifest = json.loads(MANIFEST.read_text())
    for rel, digest in manifest["files"].items():
        path = SRC / rel
        if not path.exists():
            errors.append(f"kopya dosya yok: {rel}")
        elif hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            errors.append(f"kopya dosya elle değişmiş: {rel} (masaüstünde düzelt, sonra sync-core.py)")
    for rel, digest in manifest.get("verbatim", {}).items():
        path = ROOT / rel
        if not path.exists() or hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            errors.append(f"ortak öğrenme dosyası eksik ya da değişmiş: {rel}")
    if not (DESKTOP / "src").exists():
        return
    # Masaüstü önde olabilir; mobil commit'i bu yüzden DURMAZ.
    sys.path.insert(0, str(ROOT / "scripts"))
    from importlib import import_module
    behind = import_module("sync-core").drifted(DESKTOP)
    if behind:
        warnings.append(f"masaüstü çekirdeği farklı ({len(behind)} dosya): {', '.join(behind)}")


def check_volume():
    """Ses düzeyini ikinci bir yer yazarsa eşitleme ve geçişler birbirini ezer."""
    for p in sources():
        if re.search(r"\.setVolume\(", p.read_text()):
            errors.append(f"setVolume çağrısı: {p.relative_to(MOBILE)} (kazanç parçayla, geçişler yerelde verilir)")


def check_audio_timers():
    for p in sorted((SRC / "audio").glob("*.ts*")):
        n = len(re.findall(r"\bset(?:Timeout|Interval)\(", p.read_text()))
        allowed = AUDIO_TIMERS.get(p.name, (0, ""))[0]
        if n > allowed:
            errors.append(f"src/audio/{p.name}: {n} zamanlayıcı, izin {allowed} (check.py → AUDIO_TIMERS'a gerekçe yaz)")


def check_keys():
    """Kullanılmayan `m.` metni: kaldırılan ekranın artığı."""
    table = SRC / "lib/i18n.mobile.ts"
    keys = set(re.findall(r'^\s*"(m\.[\w.]+)":', table.read_text(), re.M))
    code = "\n".join(p.read_text() for p in sources() if p != table)
    prefixes = tuple(re.findall(r"`(m\.[\w.]*)\$\{", code))
    unused = [k for k in sorted(keys) if f'"{k}"' not in code and not (prefixes and k.startswith(prefixes))]
    if unused:
        errors.append(f"kullanılmayan metin anahtarı: {', '.join(unused)}")


def check_patches():
    """patch-package, yerel derlemeden kalan binlerce satır çıktıyı da yamaya koyuyor."""
    for p in (MOBILE / "patches").glob("*.patch"):
        if b"/android/build/" in p.read_bytes():
            errors.append(f"{p.name}: derleme çıktısı içeriyor (android/build bölümlerini çıkar)")


for step in (check_core, check_volume, check_audio_timers, check_keys, check_patches):
    step()
for w in warnings:
    print(f"uyarı: {w}")
for e in errors:
    print(f"HATA: {e}")
if not errors:
    print("proje kuralları tamam")
sys.exit(1 if errors else 0)
