cmake_minimum_required(VERSION 3.20)
project(occt_napi CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_MSVC_RUNTIME_LIBRARY MultiThreadedDLL)
set(DEPS ${CMAKE_CURRENT_SOURCE_DIR}/../../q12/deps/node_modules)
set(OCCT_ROOT ${CMAKE_CURRENT_SOURCE_DIR}/../../../native/.deps/occt-8.0.1)
# the import library for node.exe's Node-API exports
add_custom_command(OUTPUT ${CMAKE_BINARY_DIR}/node_api.lib
  COMMAND ${CMAKE_AR} /def:${DEPS}/node-api-headers/def/node_api.def /out:${CMAKE_BINARY_DIR}/node_api.lib /machine:x64 /name:node.exe
  DEPENDS ${DEPS}/node-api-headers/def/node_api.def)
add_custom_target(node_api_lib DEPENDS ${CMAKE_BINARY_DIR}/node_api.lib)
file(GLOB OCCT_LIBS ${OCCT_ROOT}/lib/TK*.lib)
add_library(occt_napi SHARED ${SRC})
add_dependencies(occt_napi node_api_lib)
set_target_properties(occt_napi PROPERTIES SUFFIX ".node" PREFIX "")
target_include_directories(occt_napi PRIVATE ${DEPS}/node-api-headers/include ${DEPS}/node-addon-api ${OCCT_ROOT}/include/opencascade)
target_compile_definitions(occt_napi PRIVATE NAPI_VERSION=8 NAPI_DISABLE_CPP_EXCEPTIONS=0 NODE_ADDON_API_ENABLE_TYPE_CHECK_ON_AS NDEBUG)
target_compile_options(occt_napi PRIVATE /EHsc /utf-8 /bigobj /fp:precise /O2 /W1)
target_link_libraries(occt_napi PRIVATE ${CMAKE_BINARY_DIR}/node_api.lib ${OCCT_LIBS})
