#include <unity.h>
#include <string.h>

// Mirrors SoftApServer TOKEN_MAX / v1 length (F3A) without Arduino deps.
static constexpr size_t TOKEN_MAX = 40;
static constexpr size_t TOKEN_V1_LEN = 34;  // "v1."(3) + RAW8(8) + "."(1) + SIG22(22)

static bool fitsClaimBuffer(const char* wire, size_t bufLen) {
    return strlen(wire) < bufLen && strlen(wire) <= TOKEN_MAX;
}

void test_claim_v1_fits_in_40_buffer() {
    // v1.RAW8.SIG22 = 34 chars ("v1" is 2 letters; prefix "v1." is 3)
    const char* sample =
        "v1.ABCD2345.ABCDEFGHIJKLMNOPQRSTUV"; // 3+8+1+22 = 34
    TEST_ASSERT_EQUAL_UINT(TOKEN_V1_LEN, (unsigned)strlen(sample));
    char buf[41];
    TEST_ASSERT_TRUE(fitsClaimBuffer(sample, sizeof(buf)));
    strncpy(buf, sample, sizeof(buf) - 1);
    buf[sizeof(buf) - 1] = '\0';
    TEST_ASSERT_EQUAL_STRING(sample, buf);
}

void test_claim_rejects_over_40() {
    char over[42];
    memset(over, 'A', 41);
    over[41] = '\0';
    TEST_ASSERT_FALSE(fitsClaimBuffer(over, 41));
}

int main(int argc, char** argv) {
    UNITY_BEGIN();
    RUN_TEST(test_claim_v1_fits_in_40_buffer);
    RUN_TEST(test_claim_rejects_over_40);
    return UNITY_END();
}
