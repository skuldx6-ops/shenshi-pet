"""Build compact desktop-sized WebP animations from the retained source artwork."""

from math import pi, sin
from pathlib import Path
from PIL import Image, ImageEnhance


ROOT = Path(__file__).resolve().parents[1] / "src/assets"
ANIMATIONS = ROOT / "animations"
RUNTIME = ANIMATIONS / "runtime"
IDLE = ROOT / "idle"
RUNTIME.mkdir(exist_ok=True)


def frame_durations(path: Path) -> list[int]:
    data = path.read_bytes()
    durations = []
    offset = 12
    while offset + 8 <= len(data):
        length = int.from_bytes(data[offset + 4:offset + 8], "little")
        if data[offset:offset + 4] == b"ANMF":
            durations.append(int.from_bytes(data[offset + 20:offset + 23], "little"))
        offset += 8 + length + (length & 1)
    return durations


for name in ("eye", "drink", "lunch", "daka", "custom"):
    source = ANIMATIONS / "material" / f"{name}.webp" if name in ("eye", "drink") else ANIMATIONS / f"{name}.webp"
    image = Image.open(source)
    durations = frame_durations(source)
    frames = []
    for index in range(image.n_frames):
        image.seek(index)
        frames.append(image.convert("RGBA").resize((384, 384), Image.Resampling.LANCZOS))
    assert len(frames) == len(durations)
    frames[0].save(
        RUNTIME / f"{name}.webp", save_all=True, append_images=frames[1:],
        duration=durations, loop=0, quality=82, method=5,
    )


def motion(name: str, count: int, duration: int) -> None:
    source = Image.open(IDLE / "sources" / f"{name}.png").convert("RGBA")
    alpha = source.getchannel("A")
    # Remove barely visible matte left around the original white background.
    alpha = alpha.point(lambda value: 0 if value < 12 else value)
    source.putalpha(alpha)
    bounds = source.getbbox()
    assert bounds
    source = source.crop(bounds)
    if name == "music":
        source = ImageEnhance.Color(source).enhance(1.08)
    source.thumbnail((342, 342), Image.Resampling.LANCZOS)
    frames = []
    for index in range(count):
        phase = 2 * pi * index / count
        if name == "sleep":
            angle, dy, scale = 1.2 * sin(phase), 2 * sin(phase), 1 + .008 * sin(phase)
        elif name == "sunglasses":
            angle, dy, scale = 2 * sin(phase), 2 * sin(phase), 1
        else:
            angle, dy, scale = 2.5 * sin(phase), 5 * sin(phase), 1 + .012 * sin(phase)
        moving = source.resize((round(source.width * scale), round(source.height * scale)), Image.Resampling.LANCZOS)
        moving = moving.rotate(angle, Image.Resampling.BICUBIC, expand=True)
        canvas = Image.new("RGBA", (384, 384))
        canvas.alpha_composite(moving, ((384 - moving.width) // 2, (384 - moving.height) // 2 + round(dy)))
        frames.append(canvas)
    frames[0].save(
        IDLE / f"{name}.webp", save_all=True, append_images=frames[1:],
        duration=duration, loop=0, quality=82, method=5,
    )


motion("sleep", 20, 140)
motion("sunglasses", 16, 110)
motion("music", 20, 100)
