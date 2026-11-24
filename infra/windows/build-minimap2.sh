#!/bin/bash
# 在开发机（macOS）上交叉编译 Windows 版 minimap2.exe（纳米孔方法版本 9 的读段比对器），输出到 dist/minimap2/。
# minimap2 官方不发 Windows 版；这里用 Homebrew 的 mingw-w64 静态链接（zlib、winpthreads 都编进去），
# 得到单个 exe，不依赖任何 dll。build-bundle.sh 会把它放进 app.zip 的 r-engine/bin/，run-r.ps1 设 EDITR_MINIMAP2 指向它。
# 版本与开发机 Homebrew 上的 minimap2 一致（2.31），Mac 与 windows-wg 算出的数才可比。
# 前置：brew install mingw-w64
# 用法：bash infra/windows/build-minimap2.sh（已编好则跳过；要重编先删 dist/minimap2/）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$ROOT/dist/minimap2"
MM2_VER=2.31
ZLIB_VER=1.3.1
# 源码包摘要：首次下载时从官方 GitHub 发布页取得后固定在这里，之后每次都核对
MM2_SHA256=bff334a0e4512644e2f3e29944aeec408f49450f4f74dc39fe89e5273869255b
ZLIB_SHA256=9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23
CC=x86_64-w64-mingw32-gcc
AR=x86_64-w64-mingw32-ar

[ -s "$OUT/minimap2.exe" ] && { echo "已存在：$OUT/minimap2.exe（要重编先删除）"; exit 0; }
command -v "$CC" >/dev/null || { echo "缺 $CC，先 brew install mingw-w64" >&2; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
fetch() { # url 文件名 期望摘要
  curl -fsSL --retry 3 -o "$WORK/$2" "$1"
  echo "$3  $WORK/$2" | shasum -a 256 -c - >/dev/null || { echo "$2 摘要不符，停止" >&2; exit 1; }
}
fetch "https://github.com/madler/zlib/releases/download/v$ZLIB_VER/zlib-$ZLIB_VER.tar.gz" zlib.tar.gz "$ZLIB_SHA256"
fetch "https://github.com/lh3/minimap2/archive/refs/tags/v$MM2_VER.tar.gz" minimap2.tar.gz "$MM2_SHA256"
tar -xzf "$WORK/zlib.tar.gz" -C "$WORK"
tar -xzf "$WORK/minimap2.tar.gz" -C "$WORK"

echo "== zlib $ZLIB_VER（静态库）"
ZDIR="$WORK/zlib-$ZLIB_VER"
make -s -C "$ZDIR" -f win32/Makefile.gcc PREFIX=x86_64-w64-mingw32- libz.a >/dev/null

echo "== minimap2 $MM2_VER"
MDIR="$WORK/minimap2-$MM2_VER"
make -s -C "$MDIR" CC="$CC" AR="$AR" CFLAGS="-O2 -I$ZDIR" \
  LIBS="-static -L$ZDIR -lm -lz -lpthread" minimap2 >/dev/null
mkdir -p "$OUT"
cp "$MDIR/minimap2" "$OUT/minimap2.exe" 2>/dev/null || cp "$MDIR/minimap2.exe" "$OUT/minimap2.exe"
cp "$MDIR/LICENSE.txt" "$OUT/LICENSE-minimap2.txt"
echo "完成：$OUT/minimap2.exe（$(du -h "$OUT/minimap2.exe" | cut -f1)）"
