#!/usr/bin/env bash
# Reproducible build for the Rust core sidecar prototype.
# Everything lives under ./toolchain (no sudo, no system installs):
#   toolchain/rustup + toolchain/cargo   rustup-managed stable toolchain
#   toolchain/llvm-mingw-*/              mingw-w64 linker/import libs
#   toolchain/stub-libs/libgcc.a         empty archive (llvm-mingw has no libgcc)
#   toolchain/stub-libs/libgcc_eh.a      copy of llvm-mingw libunwind.a
#                                        (provides _Unwind_DeleteException)
set -euo pipefail
cd "$(dirname "$0")"
export RUSTUP_HOME="$PWD/toolchain/rustup"
export CARGO_HOME="$PWD/toolchain/cargo"
MINGW_BIN="$(echo "$PWD"/toolchain/llvm-mingw-*/bin)"
export PATH="$MINGW_BIN:$CARGO_HOME/bin:$PATH"

cargo test --release
cargo build --release                                  # Linux binary
RUSTFLAGS="-L native=$PWD/toolchain/stub-libs" \
  cargo build --release --target x86_64-pc-windows-gnu # Windows PE exe
ls -la target/release/pdf-editor-rust-core \
       target/x86_64-pc-windows-gnu/release/pdf-editor-rust-core.exe

# Electron build:win 需要 rust-core/dist/pdf-editor-rust-core.exe
mkdir -p dist
cp target/x86_64-pc-windows-gnu/release/pdf-editor-rust-core.exe dist/
ls -la dist/pdf-editor-rust-core.exe
