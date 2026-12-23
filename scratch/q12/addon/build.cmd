@echo off
rem Q12 probe: build the N-API addon with the VS 18 build tools and the repo's portable CMake/Ninja. Usage: build.cmd <source.cpp>
call "C:\Program Files (x86)\Microsoft Visual Studio\18\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul || exit /b 1
set T=%~dp0..\..\..\native\.deps\tools\cmake-3.31.6-windows-x86_64\bin
set PATH=%T%;%PATH%
cmake -S "%~dp0." -B "%~dp0build" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_MAKE_PROGRAM=%T%\ninja.exe -DSRC=%1 >nul || exit /b 1
cmake --build "%~dp0build"
