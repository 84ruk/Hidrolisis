#pragma once
// Mock de la librería Preferences del ESP32 para tests nativos.
// Almacena todos los valores como pares (type, raw bytes) en un std::map.

#include <cstdint>
#include <cstring>
#include <string>
#include <map>

namespace _prefs_impl {
    enum ValType { T_BOOL, T_U8, T_U16, T_U32, T_I32, T_FLOAT, T_STR };
    struct Entry {
        ValType type;
        union {
            bool     b;
            uint8_t  u8;
            uint16_t u16;
            uint32_t u32;
            int32_t  i32;
            float    f;
        } num;
        std::string str;
    };
    // store[namespace][key] = Entry
    inline std::map<std::string, std::map<std::string, Entry>>& store() {
        static std::map<std::string, std::map<std::string, Entry>> s;
        return s;
    }
}

/** Si true, Preferences::begin() retorna false (simula NVS inaccesible). */
inline bool& prefs_mock_fail_begin() {
    static bool fail = false;
    return fail;
}

/** Limpia todo el almacenamiento mock — llamar en setUp() de los tests. */
inline void prefs_mock_reset() {
    _prefs_impl::store().clear();
    prefs_mock_fail_begin() = false;
}

class Preferences {
    std::string _ns;
    bool        _readOnly = false;

    const _prefs_impl::Entry* _find(const char* key) const {
        auto ns = _prefs_impl::store().find(_ns);
        if (ns == _prefs_impl::store().end()) return nullptr;
        auto k = ns->second.find(key);
        if (k == ns->second.end()) return nullptr;
        return &k->second;
    }

    _prefs_impl::Entry& _entry(const char* key, _prefs_impl::ValType t) {
        auto& e = _prefs_impl::store()[_ns][key];
        e.type = t;
        return e;
    }

public:
    bool begin(const char* name, bool readOnly = false) {
        if (prefs_mock_fail_begin()) {
            return false;
        }
        _ns = name ? name : "";
        _readOnly = readOnly;
        return true;
    }
    void end() {}

    // ── Escritura ─────────────────────────────────────────────────────────────
    size_t putBool(const char* key, bool v)      { if (_readOnly) return 0; _entry(key, _prefs_impl::T_BOOL).num.b   = v; return 1; }
    size_t putUChar(const char* key, uint8_t v)  { if (_readOnly) return 0; _entry(key, _prefs_impl::T_U8).num.u8    = v; return 1; }
    size_t putUShort(const char* key, uint16_t v){ if (_readOnly) return 0; _entry(key, _prefs_impl::T_U16).num.u16  = v; return 1; }
    size_t putUInt(const char* key, uint32_t v)  { if (_readOnly) return 0; _entry(key, _prefs_impl::T_U32).num.u32  = v; return 1; }
    size_t putInt(const char* key, int32_t v)    { if (_readOnly) return 0; _entry(key, _prefs_impl::T_I32).num.i32  = v; return 1; }
    size_t putFloat(const char* key, float v)    { if (_readOnly) return 0; _entry(key, _prefs_impl::T_FLOAT).num.f  = v; return 1; }
    size_t putString(const char* key, const char* v) {
        if (_readOnly) return 0;
        auto& e = _entry(key, _prefs_impl::T_STR);
        e.str = v ? v : "";
        return e.str.size();
    }

    // ── Lectura con default ───────────────────────────────────────────────────
    bool     getBool  (const char* key, bool     def = false) const { auto* e = _find(key); return (e && e->type == _prefs_impl::T_BOOL)  ? e->num.b   : def; }
    uint8_t  getUChar (const char* key, uint8_t  def = 0)    const { auto* e = _find(key); return (e && e->type == _prefs_impl::T_U8)    ? e->num.u8  : def; }
    uint16_t getUShort(const char* key, uint16_t def = 0)    const { auto* e = _find(key); return (e && e->type == _prefs_impl::T_U16)   ? e->num.u16 : def; }
    uint32_t getUInt  (const char* key, uint32_t def = 0)    const { auto* e = _find(key); return (e && e->type == _prefs_impl::T_U32)   ? e->num.u32 : def; }
    int32_t  getInt   (const char* key, int32_t  def = 0)    const { auto* e = _find(key); return (e && e->type == _prefs_impl::T_I32)   ? e->num.i32 : def; }
    float    getFloat (const char* key, float    def = 0.0f) const { auto* e = _find(key); return (e && e->type == _prefs_impl::T_FLOAT) ? e->num.f   : def; }

    size_t getString(const char* key, char* buf, size_t maxLen) const {
        auto* e = _find(key);
        if (!buf || maxLen == 0) return 0;
        if (!e || e->type != _prefs_impl::T_STR) { buf[0] = '\0'; return 0; }
        strncpy(buf, e->str.c_str(), maxLen - 1);
        buf[maxLen - 1] = '\0';
        return e->str.size();
    }

    bool isKey(const char* key) const { return _find(key) != nullptr; }

    void clear() {
        if (_readOnly) return;
        _prefs_impl::store().erase(_ns);
    }
};
