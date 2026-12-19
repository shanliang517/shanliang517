@echo off
setlocal
cd /d "%~dp0"

where javac >nul 2>&1
if errorlevel 1 (
  echo [ERROR] javac was not found. Please install JDK 8 or newer.
  exit /b 1
)
where jar >nul 2>&1
if errorlevel 1 (
  echo [ERROR] jar was not found. Please install a full JDK, not only a JRE.
  exit /b 1
)

if exist build\classes rmdir /s /q build\classes
if not exist build mkdir build
mkdir build\classes
if errorlevel 1 exit /b 1
(for /r "src\main\java" %%F in (*.java) do @echo "%%F") > build\sources.txt

rem JDK 9+ uses --release 8, which also validates Java 8 APIs.
rem JDK 8 itself does not know --release, so use -source/-target there.
set "JAVAC_VER="
for /f "tokens=2" %%v in ('javac -version 2^>^&1') do set "JAVAC_VER=%%v"
echo %JAVAC_VER% | findstr /b "1.8" >nul
if errorlevel 1 (
  javac --release 8 -Xlint:-options -encoding UTF-8 -d build\classes @build\sources.txt
) else (
  javac -source 1.8 -target 1.8 -Xlint:-options -encoding UTF-8 -d build\classes @build\sources.txt
)
if errorlevel 1 exit /b 1
rem Java 8 jar uses the traditional cfe options, not --create/--main-class.
jar cfe build\ReminderBox.jar com.reminderbox.Main -C build\classes . -C . web
if errorlevel 1 exit /b 1

echo Built build\ReminderBox.jar
exit /b 0
