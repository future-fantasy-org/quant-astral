import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 开发代理：/pandaApi → 本地 API（默认 8001，可用 QA_API_TARGET 覆盖）
const apiTarget = process.env.QA_API_TARGET || 'http://127.0.0.1:8001';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/pandaApi': {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
});
