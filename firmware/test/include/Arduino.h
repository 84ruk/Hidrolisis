#pragma once
// Stub mínimo de Arduino.h para tests nativos (pio test -e native)
// Solo provee los tipos y funciones usados en el código bajo test.

#include <cstdint>
#include <cstdio>
#include <cstdarg>
#include <cstring>
#include <string>
#include <map>
#include <vector>
#include <utility>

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

// ─── GPIO mínimo (SafeIoBootstrap / native) ──────────────────────────────────
#ifndef HIGH
#define HIGH 0x1
#endif
#ifndef LOW
#define LOW  0x0
#endif
#ifndef OUTPUT
#define OUTPUT 0x1
#endif
#ifndef INPUT
#define INPUT 0x0
#endif

namespace _gpio_mock {
inline std::map<uint8_t, uint8_t>& levels() {
    static std::map<uint8_t, uint8_t> s;
    return s;
}
inline std::map<uint8_t, uint8_t>& modes() {
    static std::map<uint8_t, uint8_t> s;
    return s;
}
inline std::map<uint8_t, bool>& highZ() {
    static std::map<uint8_t, bool> s;
    return s;
}
inline unsigned& resetCount() {
    static unsigned n = 0;
    return n;
}
/** Historial de niveles escritos (detectar transición a ON). */
inline std::vector<std::pair<uint8_t, uint8_t>>& writeLog() {
    static std::vector<std::pair<uint8_t, uint8_t>> s;
    return s;
}
}  // namespace _gpio_mock

inline void gpio_mock_reset() {
    _gpio_mock::levels().clear();
    _gpio_mock::modes().clear();
    _gpio_mock::highZ().clear();
    _gpio_mock::resetCount() = 0;
    _gpio_mock::writeLog().clear();
}

inline void pinMode(uint8_t pin, uint8_t mode) {
    _gpio_mock::modes()[pin] = mode;
    if (mode == OUTPUT) {
        _gpio_mock::highZ()[pin] = false;
    }
}

inline void digitalWrite(uint8_t pin, uint8_t val) {
    const uint8_t level = val ? HIGH : LOW;
    _gpio_mock::levels()[pin] = level;
    _gpio_mock::writeLog().push_back({pin, level});
    // Escribir implica drive; no alta-Z.
    _gpio_mock::highZ()[pin] = false;
}

inline int digitalRead(uint8_t pin) {
    if (_gpio_mock::highZ()[pin]) {
        return -1;  // alta impedancia modelada
    }
    auto it = _gpio_mock::levels().find(pin);
    return it == _gpio_mock::levels().end() ? 0 : static_cast<int>(it->second);
}

/** Modelo de gpio_reset_pin: alta-Z / INPUT (glitch de relé). */
inline void gpio_reset_pin(int pin) {
    _gpio_mock::resetCount()++;
    _gpio_mock::modes()[static_cast<uint8_t>(pin)] = INPUT;
    _gpio_mock::highZ()[static_cast<uint8_t>(pin)] = true;
    _gpio_mock::levels().erase(static_cast<uint8_t>(pin));
}

inline void delay(unsigned long) {}

inline unsigned long millis() { return 0; }

// ─── Tipos Arduino usados en headers ─────────────────────────────────────────
using byte = uint8_t;
