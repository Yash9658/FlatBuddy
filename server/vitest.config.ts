import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/__tests__/**/*.test.ts"],
    clearMocks: true,
    restoreMocks: true,
    env: {
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/flatbuddy_test?schema=public",
      DIRECT_URL: "postgresql://postgres:postgres@localhost:5432/flatbuddy_test?schema=public",
      REDIS_URL: "",
      JWT_ACCESS_SECRET: "vitest-access-secret-key-123456",
      JWT_REFRESH_SECRET: "vitest-refresh-secret-key-123456",
      STRIPE_SECRET_KEY: "sk_test_vitest_placeholder_key",
      STRIPE_WEBHOOK_SECRET: "whsec_vitest_placeholder_secret",
      CLIENT_URL: "http://localhost:5173",
    },
  },
});
