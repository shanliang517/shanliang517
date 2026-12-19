@echo off
setlocal
cd /d "%~dp0"

where javac >nul 2>&1
if errorlevel 1 (
  echo [ERROR] javac was not found. Please install JDK 11 or newer.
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

javac --release 11 -encoding UTF-8 -d build\classes @build\sources.txt
if errorlevel 1 exit /b 1
jar --create --file build\ReminderBox.jar --main-class com.reminderbox.Main -C build\classes . -C . web
if errorlevel 1 exit /b 1

echo Built build\ReminderBox.jar
exit /b 0
