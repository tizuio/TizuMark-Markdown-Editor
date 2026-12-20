@echo off
call "%~dp0build_windows.bat" incremental
exit /b %errorlevel%
