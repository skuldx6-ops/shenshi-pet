"""Convert the supplied gray-background MP4 poses into aligned transparent WebP transitions.

Requires Pillow, NumPy, imageio, and imageio-ffmpeg. Run with:
  python3 scripts/build_idle_transitions.py
"""

from __future__ import annotations

import argparse
from pathlib import Path

import imageio.v2 as imageio
import numpy as np
from PIL import Image, ImageDraw, ImageFilter


SIZE = 384
SCALED_SIZE = 446
SOURCE_CROP = (34, 24, 418, 408)
ASSETS = Path(__file__).resolve().parents[1] / "src" / "assets"


def transparent_frame(frame: np.ndarray, keep_pillow: bool) -> Image.Image:
    source = np.asarray(frame, dtype=np.float32)
    width = source.shape[1]
    left = np.median(source[:, 5:45], axis=1)
    right = np.median(source[:, width - 45 : width - 5], axis=1)
    if keep_pillow:
        # The falling pillow can cover the left edge used to sample the backdrop.
        left = right
    across = np.linspace(0, 1, width, dtype=np.float32)[None, :, None]
    background = left[:, None, :] * (1 - across) + right[:, None, :] * across
    difference = np.sqrt(np.sum((source - background) ** 2, axis=2))
    blue = source[:, :, 2] - source[:, :, 0]
    red_over_green = source[:, :, 0] - source[:, :, 1]
    dark = source.mean(axis=2) < 115
    lavender = (red_over_green > 7) & (blue + red_over_green > 22)

    subject = (((blue > 14) | lavender) & (difference > 16)) | (dark & (difference > 45))
    # Ignore the source watermarks and the studio backdrop beyond the character.
    subject[:85] = False
    subject[610:] = False
    subject[:, :25] = False
    subject[:, 695:] = False

    # The gray-blue floor shadow is much less saturated than the feet, and
    # lacks the red-green separation of the lavender pillow.
    floor = 550
    subject[floor:610] = ((blue > 76) & (red_over_green < -25))[floor:610]
    if keep_pillow:
        pillow = (red_over_green > 4) & (blue + red_over_green > 19)
        subject[floor:610, 25:275] |= pillow[floor:610, 25:275]
    mask = Image.fromarray((subject * 255).astype(np.uint8), "L")
    # Close tiny compression gaps, then remove thin slivers of ground shadow.
    mask = mask.filter(ImageFilter.MedianFilter(3)).filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.MinFilter(5)).filter(ImageFilter.MaxFilter(3))
    ImageDraw.floodfill(mask, (350, 480), 128)
    silhouette = np.asarray(mask) == 128
    if keep_pillow:
        # Keep a detached pillow on its way out, but discard small specks.
        for x, y in ((120, 540), (90, 555)):
            if mask.getpixel((x, y)) == 255:
                ImageDraw.floodfill(mask, (x, y), 64)
                component = np.asarray(mask) == 64
                if np.count_nonzero(component) >= 1500:
                    silhouette |= component
    mask = Image.fromarray((silhouette * 255).astype(np.uint8), "L").copy()
    ImageDraw.floodfill(mask, (0, 0), 128)
    mask = Image.fromarray(np.where(np.asarray(mask) == 128, 0, 255).astype(np.uint8), "L")
    alpha = mask.filter(ImageFilter.GaussianBlur(0.55))

    # Unmix the gray backdrop from antialiased edge pixels.
    opacity = np.asarray(alpha, dtype=np.float32) / 255
    foreground = np.clip(
        (source - (1 - opacity[..., None]) * background) / np.maximum(opacity, 0.08)[..., None],
        0,
        255,
    ).astype(np.uint8)
    rgba = Image.fromarray(np.dstack((foreground, np.asarray(alpha))), "RGBA")
    aligned = rgba.resize((SCALED_SIZE, SCALED_SIZE), Image.Resampling.LANCZOS).crop(SOURCE_CROP)
    output_alpha = np.asarray(aligned.getchannel("A"), dtype=np.float32).copy()
    # Ease the pillow out at the left of the crop as it leaves the frame.
    output_alpha *= np.clip(np.arange(SIZE, dtype=np.float32) / 7, 0, 1)[None, :]
    aligned.putalpha(Image.fromarray(output_alpha.astype(np.uint8), "L"))
    # The MP4 character is a few percent larger than the existing static poses.
    aligned = aligned.resize((371, 378), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", (SIZE, SIZE))
    canvas.alpha_composite(aligned, (7, 3))
    sharp_rgb = canvas.convert("RGB").filter(ImageFilter.UnsharpMask(radius=0.7, percent=90, threshold=3))
    return Image.merge("RGBA", (*sharp_rgb.split(), canvas.getchannel("A")))


def displayed_standing() -> Image.Image:
    """Place the rectangular default art as object-fit: contain does in the pet window."""
    standing = Image.open(ASSETS / "pet-idle.png").convert("RGBA")
    height = round(SIZE * standing.height / standing.width)
    canvas = Image.new("RGBA", (SIZE, SIZE))
    canvas.alpha_composite(standing.resize((SIZE, height), Image.Resampling.LANCZOS), (0, (SIZE - height) // 2))
    return canvas


def blend_alpha(first: Image.Image, second: Image.Image, weight: float) -> Image.Image:
    """Crossfade transparent images without darkening their antialiased outlines."""
    a = np.asarray(first, dtype=np.float32) / 255
    b = np.asarray(second, dtype=np.float32) / 255
    alpha = a[:, :, 3] * (1 - weight) + b[:, :, 3] * weight
    rgb = (
        a[:, :, :3] * a[:, :, 3, None] * (1 - weight)
        + b[:, :, :3] * b[:, :, 3, None] * weight
    ) / np.maximum(alpha[:, :, None], 1 / 255)
    return Image.fromarray(np.clip(np.dstack((rgb, alpha)) * 255, 0, 255).astype(np.uint8), "RGBA")


def align_endpoints(
    frames: list[Image.Image], start: Image.Image, end: Image.Image,
    start_offset: tuple[int, int], end_offset: tuple[int, int],
) -> list[Image.Image]:
    aligned: list[Image.Image] = []
    last = len(frames) - 1
    for index, frame in enumerate(frames):
        progress = index / last
        x = round(start_offset[0] * (1 - progress) + end_offset[0] * progress)
        y = round(start_offset[1] * (1 - progress) + end_offset[1] * progress)
        canvas = Image.new("RGBA", (SIZE, SIZE))
        canvas.alpha_composite(frame, (x, y))
        # The video and stills are separate renders. Fade the first and last
        # four frames into the exact displayed poses to remove the cut.
        if index < 4:
            canvas = blend_alpha(start, canvas, index / 4)
        if last - index < 4:
            canvas = blend_alpha(canvas, end, 1 - (last - index) / 4)
        aligned.append(canvas)
    return aligned


def convert(
    video: Path, output: Path, start: Image.Image, end: Image.Image,
    start_offset: tuple[int, int], end_offset: tuple[int, int],
    reverse_output: Path | None = None,
    keep_pillow: bool = False,
) -> None:
    reader = imageio.get_reader(str(video), format="ffmpeg")
    source_duration = float(reader.get_meta_data()["duration"])
    frames = [transparent_frame(frame, keep_pillow) for index, frame in enumerate(reader) if index % 2 == 0]
    reader.close()
    if not frames:
        raise ValueError(f"No video frames found: {video}")
    frames = align_endpoints(frames, start, end, start_offset, end_offset)
    duration_ms = round(source_duration * 1000 / len(frames))
    output.parent.mkdir(parents=True, exist_ok=True)
    frames[0].save(
        output, save_all=True, append_images=frames[1:], duration=duration_ms,
        loop=1, quality=88, method=5,
    )
    if reverse_output:
        reversed_frames = list(reversed(frames))
        reversed_frames[0].save(
            reverse_output, save_all=True, append_images=reversed_frames[1:],
            duration=duration_ms, loop=1, quality=88, method=5,
        )
    print(f"{video.name}: {len(frames)} frames, {duration_ms} ms/frame → {output.name}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    source_videos = Path(__file__).resolve().parents[1] / "design" / "character" / "source-video"
    parser.add_argument("--glasses", type=Path, default=source_videos / "戴眼镜.mp4")
    parser.add_argument("--sleep", type=Path, default=source_videos / "睡帽.mp4")
    args = parser.parse_args()
    assets = ASSETS / "idle"
    standing = displayed_standing()
    sunglasses = Image.open(assets / "sunglasses.webp").convert("RGBA")
    sleep = Image.open(assets / "sleep.webp").convert("RGBA")
    convert(
        args.glasses, assets / "sunglasses-on.webp", standing, sunglasses,
        (2, -8), (3, -1), assets / "sunglasses-off.webp",
    )
    convert(args.sleep, assets / "sleep-off.webp", sleep, standing, (4, -4), (2, -8), keep_pillow=True)
