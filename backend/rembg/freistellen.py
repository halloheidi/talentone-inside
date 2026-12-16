"""Lokaler Personen-Freisteller mit rembg (Open Source, läuft im Backend-Container).

Aufruf:
  python3 freistellen.py <modell>             Bild auf stdin -> PNG mit Alpha auf stdout
  python3 freistellen.py --download <m> ...   Modelle beim Docker-Build ins Image laden

Es entsteht nur eine Maske; die Bildpixel (Gesichter, Personen) bleiben unverändert.
Alpine/musl: pymatting (numba) und scikit-image gibt es dort nicht. Der Ordner shim/
ersetzt sie: Alpha-Matting ist abgeschaltet, opening/disk sind über scipy nachgebaut.
"""
import io
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "shim"))

from rembg import new_session, remove  # noqa: E402
from PIL import Image, ImageOps  # noqa: E402


def main():
    args = sys.argv[1:]
    if args and args[0] == "--download":
        for m in args[1:]:
            new_session(m)
            print(f"Modell bereit: {m}", file=sys.stderr)
        return
    modell = args[0] if args else "isnet-general-use"
    roh = sys.stdin.buffer.read()
    bild = ImageOps.exif_transpose(Image.open(io.BytesIO(roh))).convert("RGB")
    erg = remove(bild, session=new_session(modell), post_process_mask=True)
    out = io.BytesIO()
    erg.save(out, format="PNG")
    sys.stdout.buffer.write(out.getvalue())


if __name__ == "__main__":
    main()
