@echo off
call "C:\Program Files (x86)\Microsoft Visual Studio\18\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul
set PATH=%~dp0..\..\..\native\.deps\tools\cmake-3.31.6-windows-x86_64\bin;%PATH%
cd /d "%~dp0build" && ninja -k 0
