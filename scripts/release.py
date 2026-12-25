#!/usr/bin/env python3
"""Sürüm APK'sı hazırlar: sürüm numarası, denetim, derleme, imza kontrolü.

Kullanım:  python3 scripts/release.py 1.0.7
Etiketlemez, göndermez, yayınlamaz; o adımları sonda yazar ve sana bırakır.
"""
import json, os, pathlib, re, shutil, subprocess, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
MOBILE = ROOT / "mobile"
# Kurulu uygulamanın güncellenebilmesi için imza HEP bu sertifika olmalı (docs/kilavuz/genel.md).
CERT_PREFIX, CERT_SUFFIX = "c8fbe188", "bdf15a"
ENV = {
    **os.environ,
    "JAVA_HOME": os.environ.get("JAVA_HOME", "/Applications/Android Studio.app/Contents/jbr/Contents/Home"),
    "ANDROID_HOME": os.environ.get("ANDROID_HOME", str(pathlib.Path.home() / "Library/Android/sdk")),
}


def run(*cmd: str, cwd: pathlib.Path = MOBILE) -> str:
    return subprocess.run(cmd, cwd=cwd, env=ENV, check=True, text=True, stdout=subprocess.PIPE).stdout


def verify_signature(apk: pathlib.Path) -> None:
    tools = sorted((pathlib.Path(ENV["ANDROID_HOME"]) / "build-tools").iterdir())[-1]
    out = run(str(tools / "apksigner"), "verify", "--print-certs", str(apk))
    digest = re.search(r"SHA-256 digest: ([0-9a-f]{64})", out).group(1)
    if not (digest.startswith(CERT_PREFIX) and digest.endswith(CERT_SUFFIX)):
        sys.exit(f"⛔ yanlış imza ({digest[:8]}…): kurulu uygulama bununla güncellenemez")


def main() -> None:
    if len(sys.argv) != 2 or not re.fullmatch(r"\d+\.\d+\.\d+", sys.argv[1]):
        sys.exit(__doc__)
    version = sys.argv[1]
    if run("git", "status", "--porcelain", "--untracked-files=no", cwd=ROOT).strip():
        sys.exit("⛔ commit'lenmemiş değişiklik var")
    print("denetim…")
    run("npm", "run", "check")

    config = MOBILE / "app.json"
    data = json.loads(config.read_text())
    android = data["expo"]["android"]
    if data["expo"]["version"] != version:
        data["expo"]["version"] = version
        android["versionCode"] += 1
        config.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
    print(f"derleniyor: {version} ({android['versionCode']})")
    run("npx", "expo", "prebuild", "--platform", "android")
    run("./gradlew", "app:assembleRelease", "-PreactNativeArchitectures=arm64-v8a", "--quiet", cwd=MOBILE / "android")

    built = MOBILE / "android/app/build/outputs/apk/release/app-release.apk"
    verify_signature(built)
    target = ROOT / "dist" / f"resonance-{version}.apk"
    target.parent.mkdir(exist_ok=True)
    shutil.copy2(built, target)
    print(f"hazır: {target}\nsırada (elle): app.json commit'i, `git tag v{version}`, push, GitHub sürümü")


if __name__ == "__main__":
    main()
