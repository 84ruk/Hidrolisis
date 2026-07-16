#pragma once
// Stub mínimo de Arduino.h para tests nativos (pio test -e native)
// Solo provee los tipos y funciones usados en el código bajo test.

#include <cstdint>
#include <cstdio>
#include <cstdarg>
#include <cstring>
#include <string>

// ─── String ──────────────────────────────────────────────────────────────────
// Stub de Arduino String que delega en std::string.
// Cubre los usos en ConfigValidator: concatenación, isEmpty().

class String {
public:
    std::string _s;

    String() {}
    explicit String(const char* s)  : _s(s ? s : "") {}
    explicit String(float v)        : _s(std::to_string(v)) {}
    explicit String(double v)       : _s(std::to_string(v)) {}
    explicit String(int v)          : _s(std::to_string(v)) {}
    explicit String(unsigned v)     : _s(std::to_string(v)) {}
    explicit String(long v)         : _s(std::to_string(v)) {}
    explicit String(unsigned long v): _s(std::to_string(v)) {}

    bool isEmpty() const { return _s.empty(); }
    size_t length() const { return _s.size(); }

    const char* c_str() const { return _s.c_str(); }

    String& operator+=(const String& o)  { _s += o._s; return *this; }
    String& operator+=(const char* o)    { if (o) _s += o; return *this; }
    String& operator+=(char c)           { _s += c; return *this; }
    String& operator+=(float v)          { _s += std::to_string(v); return *this; }
    String& operator+=(int v)            { _s += std::to_string(v); return *this; }

    String operator+(const String& o) const {
        String r; r._s = _s + o._s; return r;
    }
    String operator+(const char* o) const {
        String r; r._s = _s + (o ? o : ""); return r;
    }
    String operator+(float v) const {
        String r; r._s = _s + std::to_string(v); return r;
    }
    String operator+(int v) const {
        String r; r._s = _s + std::to_string(v); return r;
    }

    bool operator==(const String& o) const { return _s == o._s; }
    bool operator==(const char* o)   const { return _s == (o ? o : ""); }
    bool operator!=(const String& o) const { return _s != o._s; }

    bool startsWith(const char* prefix) const {
        return _s.find(prefix) == 0;
    }
    bool contains(const char* sub) const {
        return _s.find(sub) != std::string::npos;
    }

    int indexOf(char c) const {
        auto pos = _s.find(c);
        return pos == std::string::npos ? -1 : (int)pos;
    }
};

inline String operator+(const char* lhs, const String& rhs) {
    String r(lhs); r._s += rhs._s; return r;
}

// ─── Serial ──────────────────────────────────────────────────────────────────

struct _SerialStub {
    void printf(const char* fmt, ...) {
        va_list args;
        va_start(args, fmt);
        vprintf(fmt, args);
        va_end(args);
    }
    void println(const char* s = "") { puts(s); }
    void print(const char* s)        { fputs(s, stdout); }
};

extern _SerialStub Serial;

// ─── Tipos Arduino usados en headers ─────────────────────────────────────────
using byte = uint8_t;
