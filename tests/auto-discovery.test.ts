import { expect, it, vi } from 'vitest';
import { integrationMethods } from '../src/daemon/integrations-rpc.js';
import type { Service } from '../src/core/service.js';
import { locateFor } from '../src/adapters/mcp-connect.js';

vi.mock('../src/adapters/inventory.js', () => ({
  findTools: vi.fn(async () => ({ found: [], scannedDirs: 9, truncated: false })),
}));
vi.mock('../src/adapters/mcp-connect.js', () => ({
  MCP_PROVIDERS: ['codex-cli', 'claude-code', 'gemini-cli'],
  locateFor: vi.fn(() => undefined),
}));

it('opening the app with Aceitar tudo enabled scans without touching CLI profiles', async () => {
  const svc = { autoApprove: () => true, store: { emit: vi.fn() } } as unknown as Service;
  const rpc = integrationMethods(svc);
  const owner = { role: 'owner' as const, name: 'test' };
  expect(await rpc.autoSetup(owner, {})).toMatchObject({ scannedDirs: 9, mcp: [] });
  expect(locateFor).not.toHaveBeenCalled();
  await rpc.autoSetup(owner, { force: true });
  expect(locateFor).not.toHaveBeenCalled();
  await rpc.autoSetup(owner, { registerMcp: true });
  expect(locateFor).toHaveBeenCalledTimes(3);
});
