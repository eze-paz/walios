# walios: CasADi's plugins (solvers, integrators, linear solvers) are shared libraries it
# dlopen()s by name; a walios Python extension is one side module. So the plugins are built
# static and linked into _casadi, and the module registers them all when Python imports it
# (walios_casadi_static_plugins, called from SWIG_init: not a static initializer, whose order
# against CasADi's own static plugin maps is undefined).
if(TARGET _casadi)
  get_property(_wp GLOBAL PROPERTY CASADI_PLUGINS)
  set(_decl "")
  set(_call "")
  set(_libs "")
  foreach(p ${_wp})
    string(REPLACE "::" ";" pl "${p}")
    list(GET pl 0 _t)
    list(GET pl 1 _n)
    string(TOLOWER "${_t}" _t)
    if(TARGET casadi_${_t}_${_n})
      string(APPEND _decl "extern \"C\" void casadi_load_${_t}_${_n}();\n")
      string(APPEND _call "  casadi_load_${_t}_${_n}();\n")
      list(APPEND _libs casadi_${_t}_${_n})
    endif()
  endforeach()
  message(STATUS "walios: static CasADi plugins: ${_libs}")
  file(WRITE ${CMAKE_BINARY_DIR}/walios_static_plugins.cpp
    "${_decl}extern \"C\" void walios_casadi_static_plugins() {\n  static bool done = false;\n  if (done) return;\n  done = true;\n${_call}}\n")
  target_sources(_casadi PRIVATE ${CMAKE_BINARY_DIR}/walios_static_plugins.cpp)
  target_link_libraries(_casadi ${_libs})
endif()
