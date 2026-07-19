/**
 * 023-B1a — orden de boot-confirmation (sin OTA download/flash).
 * Health local → confirm local → remote attempt. Red no es prerequisito de confirm.
 */
#include <unity.h>

#include "../../src/ota/OtaBootConfirmOrder.h"

void test_cannot_confirm_before_health() {
  OtaBootConfirmOrder order;
  TEST_ASSERT_FALSE(order.canConfirmLocalBoot());
  TEST_ASSERT_FALSE(order.confirmLocalBoot());
  TEST_ASSERT_EQUAL_INT(
      static_cast<int>(OtaBootConfirmOrder::Phase::kAwaitingLocalHealth),
      static_cast<int>(order.phase()));
}

void test_health_then_local_confirm_without_network() {
  OtaBootConfirmOrder order;
  TEST_ASSERT_TRUE(order.noteLocalHealthPassed());
  TEST_ASSERT_TRUE(order.canConfirmLocalBoot());
  TEST_ASSERT_TRUE(order.confirmLocalBoot());
  TEST_ASSERT_TRUE(order.isLocalBootConfirmed());
  TEST_ASSERT_FALSE(order.canConfirmLocalBoot());  // ya confirmado
}

void test_remote_before_local_forbidden() {
  OtaBootConfirmOrder order;
  TEST_ASSERT_FALSE(order.noteRemotePublishAttempted());
  TEST_ASSERT_TRUE(order.noteLocalHealthPassed());
  TEST_ASSERT_FALSE(order.noteRemotePublishAttempted());  // aún sin confirm local
  TEST_ASSERT_TRUE(order.confirmLocalBoot());
  TEST_ASSERT_TRUE(order.noteRemotePublishAttempted());
}

void test_remote_failure_does_not_undo_local_confirm() {
  OtaBootConfirmOrder order;
  TEST_ASSERT_TRUE(order.noteLocalHealthPassed());
  TEST_ASSERT_TRUE(order.confirmLocalBoot());
  // Simula “intento remoto fallido”: aún así el estado local permanece confirmado.
  TEST_ASSERT_TRUE(order.isLocalBootConfirmed());
  TEST_ASSERT_TRUE(order.noteRemotePublishAttempted());
  TEST_ASSERT_TRUE(order.isLocalBootConfirmed());
}

void test_double_health_rejected() {
  OtaBootConfirmOrder order;
  TEST_ASSERT_TRUE(order.noteLocalHealthPassed());
  TEST_ASSERT_FALSE(order.noteLocalHealthPassed());
}

int main(int argc, char** argv) {
  UNITY_BEGIN();
  RUN_TEST(test_cannot_confirm_before_health);
  RUN_TEST(test_health_then_local_confirm_without_network);
  RUN_TEST(test_remote_before_local_forbidden);
  RUN_TEST(test_remote_failure_does_not_undo_local_confirm);
  RUN_TEST(test_double_health_rejected);
  return UNITY_END();
}
