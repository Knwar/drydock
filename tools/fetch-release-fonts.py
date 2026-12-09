"""Fetch the fonts the Release package's screenshot designs use (packages/release/src/ported/story-designs.ts)
into packages/release/fonts/, so rendering never reaches the internet. Latin only, woff2, each family's OFL
licence beside it. Run again to update: python3 -I tools/fetch-release-fonts.py
All the families are under the SIL Open Font License 1.1 (checked when written: Dec 2026)."""
import json, re, sys, urllib.request
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "packages" / "release" / "fonts"
# family (as in the designs), its google/fonts folder, the axes asked for
FAMILIES = [
    ("Instrument Serif", "instrumentserif", "ital@0;1"),
    ("Inter", "inter", "wght@400;500;600"),
    ("Plus Jakarta Sans", "plusjakartasans", "wght@500;800"),
    ("Archivo", "archivo", "wght@600;800"),
    ("Caveat", "caveat", "wght@600;700"),
    ("Outfit", "outfit", "wght@700"),
    ("Figtree", "figtree", "wght@800"),
    ("Sora", "sora", "wght@600"),
    ("Hanken Grotesk", "hankengrotesk", "wght@800"),
    ("Nunito", "nunito", "wght@700;800;900"),
]
# a browser that gets woff2
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"


def get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as r:
        if r.status != 200:
            raise RuntimeError(f"{url}: HTTP {r.status}")
        return r.read()


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    faces = []
    for family, folder, axes in FAMILIES:
        css = get(f"https://fonts.googleapis.com/css2?family={family.replace(' ', '+')}:{axes}&display=block").decode()
        # each @font-face is preceded by a /* subset */ comment: keep latin
        for subset, block in re.findall(r"/\*\s*([\w-]+)\s*\*/\s*@font-face\s*\{([^}]*)\}", css):
            if subset != "latin":
                continue
            style = re.search(r"font-style:\s*(\w+)", block).group(1)
            weight = re.search(r"font-weight:\s*(\d+)", block).group(1)
            url = re.search(r"url\((https://fonts\.gstatic\.com/[^)]+\.woff2)\)", block).group(1)
            rng = re.search(r"unicode-range:\s*([^;]+);", block).group(1).strip()
            name = f"{folder}-{style}-{weight}.woff2"
            data = get(url)
            if data[:4] != b"wOF2":
                raise RuntimeError(f"{url} is not woff2")
            (OUT / name).write_bytes(data)
            faces.append({"family": family, "style": style, "weight": int(weight), "file": name, "unicodeRange": rng})
        lic = get(f"https://raw.githubusercontent.com/google/fonts/main/ofl/{folder}/OFL.txt")
        if b"SIL OPEN FONT LICENSE" not in lic.upper():
            raise RuntimeError(f"{family}: its licence is not the OFL")
        (OUT / f"{folder}-OFL.txt").write_bytes(lic)
        print(family, "ok", file=sys.stderr)
    (OUT / "fonts.json").write_text(json.dumps(faces, indent=1) + "\n")
    print(f"{len(faces)} faces", file=sys.stderr)


if __name__ == "__main__":
    main()
