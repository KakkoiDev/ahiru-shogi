#!/bin/sh
# Builds Fairy-Stockfish (GPL-3.0) from its official release tag into bin/. No Apple Silicon binary is published.
set -eu
TAG=fairy_sf_14_0_1_xq
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git clone -q --depth 1 --branch "$TAG" https://github.com/fairy-stockfish/Fairy-Stockfish.git "$work/src"
cd "$work/src/src"
# Current clang no longer knows this old flag (its default behaviour now).
sed -i.bak "s/-fexperimental-new-pass-manager//" Makefile
make -j8 build ARCH=apple-silicon COMP=clang largeboards=yes
mkdir -p "$here/bin"
cp stockfish "$here/bin/fairy-stockfish"
echo "Built $TAG ($(git rev-parse --short HEAD))"
