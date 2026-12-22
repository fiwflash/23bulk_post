@echo off
rem 23BULK POST - standalone bulk posting form (local server, default port 8793)
rem Uses portable Node runtime in runtime\node\node.exe when present.
setlocal
set "DIR=%~dp0"
set "APP_SERVER=%DIR%server.cjs"
set "NODE=%DIR%runtime\node\node.exe"

if exist "%NODE%" goto run_portable
where node >nul 2>nul
if errorlevel 1 goto no_node
node "%APP_SERVER%" %*
goto finish

:run_portable
"%NODE%" "%APP_SERVER%" %*
goto finish

:finish
set "RC=%errorlevel%"
if "%RC%"=="0" exit /b 0
echo.
echo [23BULK POST] Server exited with error code %RC%. Read the message above.
pause
exit /b %RC%

:no_node
echo [23BULK POST] runtime\node\node.exe not found and Node.js is not installed.
echo Please keep the complete 23bulk_post folder (with runtime\node).
pause
exit /b 1
