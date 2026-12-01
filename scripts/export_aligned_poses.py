"""Export three high-resolution, transparent poses on the same 1024px canvas."""

from pathlib import Path
from PIL import Image


ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "src/assets"
OUTPUT = ROOT / "design/character/aligned"
OUTPUT.mkdir(parents=True, exist_ok=True)

CANVAS_SIDE = 1024
WINDOW = (1008, 1080)  # The 168 x 180 pet window at 6x scale.
IMAGE_BOX = (888, 960)  # The 148 x 160 character element at 6x scale.
IDLE_SIDE = round(312 / 384 * IMAGE_BOX[0])


def clean_alpha(source: Image.Image) -> Image.Image:
    source = source.convert("RGBA")
    source.putalpha(source.getchannel("A").point(lambda value: 0 if value < 12 else value))
    return source


def in_window(image: Image.Image) -> Image.Image:
    canvas = Image.new("RGBA", (CANVAS_SIDE, CANVAS_SIDE))
    x = (CANVAS_SIDE - WINDOW[0]) // 2 + (WINDOW[0] - image.width) // 2
    y = (CANVAS_SIDE - WINDOW[1]) // 2 + (WINDOW[1] - image.height) // 2
    canvas.alpha_composite(image, (x, y))
    return canvas


def standing() -> Image.Image:
    source = clean_alpha(Image.open(ASSETS / "pet-idle.png"))
    source.thumbnail(IMAGE_BOX, Image.Resampling.LANCZOS)
    return in_window(source)


def costume(name: str) -> Image.Image:
    source = clean_alpha(Image.open(ASSETS / "idle/sources" / f"{name}.png"))
    bounds = source.getchannel("A").getbbox()
    assert bounds
    source = source.crop(bounds)
    source.thumbnail((IDLE_SIDE, IDLE_SIDE), Image.Resampling.LANCZOS)
    sprite = Image.new("RGBA", (IMAGE_BOX[0], IMAGE_BOX[0]))
    sprite.alpha_composite(source, ((sprite.width - source.width) // 2, (sprite.height - source.height) // 2))
    return in_window(sprite)


poses = {"standing": standing(), "sunglasses": costume("sunglasses"), "sleep": costume("sleep")}
reference = poses["standing"].getchannel("A").getbbox()
assert reference
for name, pose in poses.items():
    bounds = pose.getchannel("A").getbbox()
    assert bounds
    x_shift = round((reference[0] + reference[2] - bounds[0] - bounds[2]) / 2)
    y_shift = reference[3] - bounds[3]
    aligned = Image.new("RGBA", pose.size)
    aligned.alpha_composite(pose, (x_shift, y_shift))
    aligned.save(OUTPUT / f"{name}.png", optimize=True)
    print(f"{name}: {aligned.getchannel('A').getbbox()}")
