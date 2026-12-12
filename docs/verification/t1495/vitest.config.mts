import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import base from '../../../frontend/vitest.config.ts';
const path = (value: string) => fileURLToPath(new URL(value, import.meta.url));
const resolve = createRequire(path('../../../frontend/package.json')).resolve;
export default {
  ...base,
  resolve: {
    ...base.resolve,
    alias: [
      { find: '@', replacement: path('../../../frontend/src') },
      ...[
        'react',
        'react/jsx-dev-runtime',
        'react/jsx-runtime',
        'react-dom/server',
        'next/navigation',
        '@testing-library/react',
      ].map((id) => ({ find: new RegExp('^' + id + '$'), replacement: resolve(id) })),
    ],
  },
  test: { ...base.test, include: ['../docs/verification/t1495/*.test.tsx'], retry: 0, maxWorkers: 1 },
};
