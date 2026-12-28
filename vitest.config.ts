import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/global-setup.ts'],
    // Os arquivos dividem o mesmo banco, que é esvaziado entre os testes.
    fileParallelism: false,
  },
});
