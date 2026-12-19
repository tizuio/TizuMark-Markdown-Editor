@echo off
setlocal
call "%~dp0build_windows.bat" incremental
set "BUILD_RESULT=%errorlevel%"
echo.
if not "%BUILD_RESULT%"=="0" echo Build failed with exit code %BUILD_RESULT%.
pause
exit /b %BUILD_RESULT%
