# The Node-API binding of OCCT (ADR 1006). Built by build.mjs, which generates ${OUT}/gen.cpp first.
cmake_minimum_required(VERSION 3.20)
project(occt_napi CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_MSVC_RUNTIME_LIBRARY MultiThreadedDLL)
# the import library for node.exe's Node-API exports
add_custom_command(OUTPUT ${CMAKE_BINARY_DIR}/node_api.lib
  COMMAND ${CMAKE_AR} /def:${NODE_API_HEADERS}/def/node_api.def /out:${CMAKE_BINARY_DIR}/node_api.lib /machine:x64 /name:node.exe
  DEPENDS ${NODE_API_HEADERS}/def/node_api.def)
add_custom_target(node_api_lib DEPENDS ${CMAKE_BINARY_DIR}/node_api.lib)
file(GLOB OCCT_LIBS ${OCCT_SDK}/lib/TK*.lib)
if(NOT OCCT_LIBS)
  message(FATAL_ERROR "no OCCT libraries in ${OCCT_SDK}/lib")
endif()
add_library(occt_napi SHARED ${OUT}/gen.cpp)
add_dependencies(occt_napi node_api_lib)
set_target_properties(occt_napi PROPERTIES SUFFIX ".node" PREFIX "" RUNTIME_OUTPUT_DIRECTORY ${OUT})
target_include_directories(occt_napi PRIVATE ${CMAKE_CURRENT_SOURCE_DIR} ${NODE_API_HEADERS}/include ${OCCT_SDK}/include/opencascade)
target_compile_definitions(occt_napi PRIVATE NAPI_VERSION=8 NDEBUG)
target_compile_options(occt_napi PRIVATE /EHsc /utf-8 /bigobj /fp:precise /O2 /W1)
target_link_libraries(occt_napi PRIVATE ${CMAKE_BINARY_DIR}/node_api.lib ${OCCT_LIBS})
