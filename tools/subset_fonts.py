"""把 TTF 裁剪成只含 GB2312 常用字 + 拉丁/标点的 woff2，用于离线打包。"""
import os
import sys
import zipfile

ROOT = r"D:\tools\lyriclab"
SRC = os.path.join(ROOT, "data", "fontsrc")
OUT = os.path.join(ROOT, "public", "fonts")


def gb2312_chars():
    """常见字符集：ASCII + GB2312 汉字与标点 + 全角符号"""
    out = set()
    for c in range(0x20, 0x7F):
        out.add(chr(c))
    for c in range(0xA0, 0x100):
        out.add(chr(c))
    for hi in range(0xB0, 0xF8):
        for lo in range(0xA1, 0xFF):
            try:
                out.add(bytes([hi, lo]).decode("gb2312"))
            except UnicodeDecodeError:
                pass
    # 中文标点、全角
    for c in range(0x3000, 0x3040):
        out.add(chr(c))
    for c in range(0xFF00, 0xFFF0):
        out.add(chr(c))
    # 常用符号
    for c in range(0x2000, 0x2070):
        out.add(chr(c))
    return "".join(sorted(out))


def extract_from_zip(zip_path, member):
    target = os.path.join(SRC, os.path.basename(member))
    if os.path.exists(target):
        return target
    with zipfile.ZipFile(zip_path) as z:
        data = z.read(member)
    with open(target, "wb") as f:
        f.write(data)
    return target


def subset(src_ttf, dst_woff2, text):
    from fontTools import subset as ftsubset
    args = [
        src_ttf,
        "--output-file=" + dst_woff2,
        "--flavor=woff2",
        "--layout-features=*",
        "--no-hinting",
        "--desubroutinize",
        "--name-IDs=*",
        "--drop-tables+=DSIG",
    ]
    text_file = os.path.join(SRC, "charset.txt")
    with open(text_file, "w", encoding="utf-8") as f:
        f.write(text)
    args.append("--text-file=" + text_file)
    ftsubset.main(args)
    return os.path.getsize(dst_woff2)


def main():
    os.makedirs(OUT, exist_ok=True)
    text = gb2312_chars()
    print("字符数:", len(text))

    zip_path = os.path.join(SRC, "HarmonyOS-Sans.zip")
    harmony = extract_from_zip(
        zip_path, "HarmonyOS Sans/HarmonyOS_Sans_SC/HarmonyOS_Sans_SC_Black.ttf"
    )
    # 顺便保存授权说明
    lic = os.path.join(OUT, "LICENSE-HarmonyOS-Sans.txt")
    if not os.path.exists(lic):
        with zipfile.ZipFile(zip_path) as z:
            with open(lic, "wb") as f:
                f.write(z.read("HarmonyOS Sans/HarmonyOS_Sans_SC/LICENSE.txt"))

    jobs = [
        (harmony, os.path.join(OUT, "HarmonyOSSansSC-Black.woff2")),
        (os.path.join(SRC, "PuHuiTi-Black.ttf"), os.path.join(OUT, "AlibabaPuHuiTi3-Black.woff2")),
    ]
    for src, dst in jobs:
        if not os.path.exists(src):
            print("跳过（缺文件）:", src)
            continue
        size = subset(src, dst, text)
        print("生成:", os.path.basename(dst), round(size / 1024), "KB")


if __name__ == "__main__":
    main()
