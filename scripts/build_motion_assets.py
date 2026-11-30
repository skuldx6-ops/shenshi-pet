"""Build compact desktop-sized WebP animations from the retained source artwork."""

from math import pi, sin
from pathlib import Path
from PIL import Image, ImageDraw, ImageEnhance, ImageOps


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


def prepared_idle(name: str) -> Image.Image:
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
    # Hat and sunglasses artwork is drawn closer to camera than the default
    # character. A 312px silhouette matches the base pet in its 148px window.
    side = 342 if name == "music" else 312
    source.thumbnail((side, side), Image.Resampling.LANCZOS)
    return source


def still(name: str) -> None:
    source = prepared_idle(name)
    canvas = Image.new("RGBA", (384, 384))
    canvas.alpha_composite(source, ((384 - source.width) // 2, (384 - source.height) // 2))
    canvas.save(IDLE / f"{name}.webp", quality=84, method=5)


def sunglasses_motion() -> None:
    """Move only the glasses; keep the original clock still and the hold long."""
    base = Image.open(ROOT / "pet-idle.png").convert("RGBA")
    base = ImageOps.contain(base, (384, 384), Image.Resampling.LANCZOS)
    background = Image.new("RGBA", (384, 384))
    background.alpha_composite(base, ((384 - base.width) // 2, (384 - base.height) // 2))

    pose = prepared_idle("sunglasses")
    pose_canvas = Image.new("RGBA", (384, 384))
    pose_canvas.alpha_composite(pose, ((384 - pose.width) // 2, (384 - pose.height) // 2))

    # These three masks trace the two lenses and their bridge in the supplied
    # sunglasses artwork. The white lettering stays inside the lens shapes.
    mask = Image.new("L", (384, 384))
    draw = ImageDraw.Draw(mask)
    draw.polygon([(70, 150), (80, 145), (106, 142), (143, 143), (171, 147),
                  (186, 154), (187, 173), (181, 191), (168, 207), (147, 216),
                  (122, 219), (98, 214), (83, 202), (75, 185), (70, 164)], fill=255)
    draw.polygon([(197, 155), (213, 147), (242, 143), (281, 142), (307, 146),
                  (315, 154), (313, 170), (307, 187), (296, 203), (278, 214),
                  (253, 219), (229, 215), (213, 204), (202, 188), (197, 169)], fill=255)
    draw.polygon([(178, 149), (188, 153), (196, 153), (205, 149),
                  (203, 166), (196, 171), (188, 165), (181, 168)], fill=255)
    glasses = pose_canvas.copy()
    glasses.putalpha(Image.composite(pose_canvas.getchannel("A"), Image.new("L", mask.size), mask))

    frames = []
    delays = []
    # 0.72s to put them on, 14s worn, 0.72s to take them off.
    for step in range(9):
        progress = step / 8
        layer = glasses.copy()
        layer.putalpha(layer.getchannel("A").point(lambda alpha: round(alpha * progress)))
        frame = background.copy()
        frame.alpha_composite(layer, (0, round(-28 * (1 - progress))))
        frames.append(frame)
        delays.append(90)
    delays[-1] = 14_000
    for step in range(1, 9):
        progress = step / 8
        layer = glasses.copy()
        layer.putalpha(layer.getchannel("A").point(lambda alpha: round(alpha * (1 - progress))))
        frame = background.copy()
        frame.alpha_composite(layer, (0, round(-28 * progress)))
        frames.append(frame)
        delays.append(90)
    frames[0].save(
        IDLE / "sunglasses.webp", save_all=True, append_images=frames[1:],
        duration=delays, loop=1, quality=82, method=5,
    )


def motion(name: str, count: int, duration: int) -> None:
    source = prepared_idle(name)
    frames = []
    for index in range(count):
        phase = 2 * pi * index / count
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


still("sleep")
sunglasses_motion()
motion("music", 20, 100)
