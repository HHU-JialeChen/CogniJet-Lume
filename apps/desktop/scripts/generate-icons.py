d"""根据 web/public/icons/logo.png 生成桌面应用图标（ico / icns / png）。

用法: python scripts/generate-icons.py
输出: assets/icon.ico  assets/icon.icns  assets/icon.png
"""
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT.parent / "web" / "public" / "icons" / "logo.png"
OUT = ROOT / "assets"


def main() -> None:
    img = Image.open(SRC).convert("RGBA")
    # 以短边为基准裁成正方形，避免 991x943 非正方导致变形
    side = min(img.size)
    img = img.crop(((img.width - side) // 2, (img.height - side) // 2, (img.width + side) // 2, (img.height + side) // 2))

    OUT.mkdir(exist_ok=True)

    # Windows .ico：多尺寸，兼容高分屏与资源管理器各缩放级别
    ico_sizes = [16, 24, 32, 48, 64, 128, 256]
    img.save(OUT / "icon.ico", format="ICO", sizes=[(s, s) for s in ico_sizes])

    # macOS .icns：PIL 自动生成所需尺寸集
    img.save(OUT / "icon.icns", format="ICNS")

    # Linux / 通用 .png：512x512
    img.resize((512, 512), Image.LANCZOS).save(OUT / "icon.png", format="PNG")

    # 同时输出 256x256 给 Windows BrowserWindow 运行时窗口图标使用
    img.resize((256, 256), Image.LANCZOS).save(OUT / "logo.png", format="PNG")

    print("生成完成:")
    for f in ("icon.ico", "icon.icns", "icon.png", "logo.png"):
        p = OUT / f
        print(f"  {p}  ({p.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
