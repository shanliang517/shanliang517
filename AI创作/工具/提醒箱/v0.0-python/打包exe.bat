@echo off
setlocal
rem Keep this Chinese-named entry point, but delegate to the ASCII script
rem so every Windows code page can parse the build commands correctly.
call "%~dp0build_exe.bat" %*
