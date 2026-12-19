cmake_minimum_required(VERSION 3.15)
if(POLICY CMP0091)
  cmake_policy(SET CMP0091 NEW)
endif()
if(POLICY CMP0141)
  cmake_policy(SET CMP0141 NEW)
  set(CMAKE_MSVC_DEBUG_INFORMATION_FORMAT "Embedded")
endif()
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreadedDLL")
project(craft_occt_facade LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT DEFINED OCCT_ROOT OR "${OCCT_ROOT}" STREQUAL "")
  message(FATAL_ERROR "OCCT_ROOT must point to the pinned OCCT 8.0.1 SDK directory.")
endif()

# Enforce dynamic Release CRT (/MD) and deterministic IEEE-754 floating point (/fp:precise)
# across ALL configurations (including when Cargo invokes CMake during `cargo test`).
if(MSVC)
  cmake_policy(SET CMP0091 NEW)
  if(POLICY CMP0141)
    cmake_policy(SET CMP0141 NEW)
    set(CMAKE_MSVC_DEBUG_INFORMATION_FORMAT "Embedded")
  endif()
  set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreadedDLL")
endif()

add_library(craft_occt_facade STATIC
  src/occt_facade.cpp
)

target_include_directories(craft_occt_facade
  PUBLIC
    "${CMAKE_CURRENT_SOURCE_DIR}/include"
  PRIVATE
    "${OCCT_ROOT}/include/opencascade"
    "${OCCT_ROOT}/include"
    "${CXXBRIDGE_INCLUDE_DIR}"
)

if(MSVC)
  target_compile_options(craft_occt_facade PRIVATE
    /MD
    /fp:precise
    /EHsc
    /O2
    /Z7
    /utf-8
    /wd26812
    /wd4996
  )
  target_compile_definitions(craft_occt_facade PRIVATE
    NDEBUG
    UNICODE
    _UNICODE
    OCCT_NO_DUMP
    __TBB_NO_IMPLICIT_LINKAGE
    __TBBMALLOC_NO_IMPLICIT_LINKAGE
  )
else()
  target_compile_options(craft_occt_facade PRIVATE
    -O2
    -g
    -fPIC
    -fexceptions
    -fno-fast-math
    -ffp-contract=off
  )
  target_compile_definitions(craft_occt_facade PRIVATE
    NDEBUG
    OCCT_NO_DUMP
  )
endif()

install(TARGETS craft_occt_facade
  ARCHIVE DESTINATION lib
  LIBRARY DESTINATION lib
)
