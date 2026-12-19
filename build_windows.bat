@echo off
setlocal
cd /d "%~dp0"
set "MODE=%~1"
if not defined MODE set "MODE=installer"
if /i "%MODE%"=="incremental" goto :env
if /i "%MODE%"=="full" goto :env
if /i "%MODE%"=="installer" goto :env
if /i "%MODE%"=="portable" goto :env
if /i "%MODE%"=="test" goto :env
if /i "%MODE%"=="dev" goto :env
echo Usage: build_windows.bat [incremental^|full^|installer^|portable^|test^|dev]
exit /b 2

:env
where node >nul 2>nul || (echo Node.js 24 LTS required. & exit /b 1)
where npm >nul 2>nul || (echo npm required. & exit /b 1)
where rustc >nul 2>nul || (echo Rust stable MSVC toolchain required. & exit /b 1)
where cargo >nul 2>nul || (echo Rust stable MSVC toolchain required. & exit /b 1)
where git >nul 2>nul || (echo Git required. & exit /b 1)
echo === Node / Rust versions ===
node --version
call npm --version
rustc --version
rustc -vV | findstr /c:"host: x86_64-pc-windows-msvc" >nul || (echo Use rustup default stable-x86_64-pc-windows-msvc & exit /b 1)

REM Keep the native x64 project target path, even if a global target-dir is set.
REM Do not set --target: this preserves the target/release output layout.
set "CARGO_TARGET_DIR=%CD%\src-tauri\target"
set "CARGO_BUILD_TARGET="
set "STATIC_VCRUNTIME=true"
if /i "%MODE%"=="full" goto :full_deps

echo === INCREMENTAL: reuse npm dependencies and Rust build cache ===
set "CARGO_NET_OFFLINE=true"
node scripts/check-build-deps.cjs
if errorlevel 1 goto :repair_deps
if not exist "node_modules\.bin\tauri.cmd" goto :repair_deps
echo === Refreshing local vendor resources without downloading ===
node scripts/ensure-vendor.mjs
if errorlevel 1 goto :repair_deps
goto :check

:repair_deps
echo === Local npm dependencies missing or changed: restoring from locked cache ===
call npm ci --prefer-offline --no-audit --no-fund --include=dev --include=optional
if errorlevel 1 goto :failed
goto :check

:full_deps
echo === FULL: reinstall locked npm dependencies and rebuild all Rust targets ===
REM Full build may access the network for missing cache entries; do not purge global caches.
set "CARGO_NET_OFFLINE=false"
call npm ci --prefer-offline --no-audit --no-fund --include=dev --include=optional
if errorlevel 1 goto :failed
echo === Cleaning only this project's Rust build output ===
cargo clean --manifest-path "src-tauri\Cargo.toml" --target-dir "%CARGO_TARGET_DIR%"
if errorlevel 1 goto :failed

:check
echo === Checking source wiring ===
call npm run check
if errorlevel 1 goto :failed
if /i "%MODE%"=="test" (
  call npm test -- mermaid file-types editor-session-viewmode file-search file-tree-filter app-fileops update-preview format-toolbar shortcut-default-registration slash external-link-browser installer document-navigation build-deps
  if errorlevel 1 goto :failed
  goto :done
)
if /i "%MODE%"=="dev" (
  call npm run dev
  if errorlevel 1 goto :failed
  goto :done
)
if /i "%MODE%"=="portable" (
  echo === Building portable EXE ===
  call npm run build -- --no-bundle -- --locked
  if errorlevel 1 goto :failed
  echo === Output: src-tauri\target\release\tizumark.exe ===
  goto :done
)

echo === Building x64 NSIS offline setup with WebView2 Runtime ===
call npm run build -- --bundles nsis -- --locked
if errorlevel 1 goto :failed
echo === Portable EXE: src-tauri\target\release ===
dir /b "src-tauri\target\release\TizuMark_*_x64.exe"
if errorlevel 1 goto :failed
echo === Offline installer: src-tauri\target\release\bundle\nsis ===
dir /b "src-tauri\target\release\bundle\nsis\*-setup.exe"
if errorlevel 1 goto :failed
:done
echo BUILD OR TEST SUCCEEDED.
exit /b 0

:failed
echo BUILD OR TEST FAILED. Review the first error above.
if not /i "%MODE%"=="full" echo If Cargo reports missing offline dependencies, close this window and double-click build_full.bat.
exit /b 1
