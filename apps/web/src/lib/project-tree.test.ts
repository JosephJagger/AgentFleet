import { expect, it } from 'vitest';
import { sessionLocation } from './project-tree';
import type { FleetSession } from './types';

it('session locations distinguish main directories, worktrees and legacy metadata without inventing a branch', () => {
  const session = { projectAlias: 'DemoStore', projectPath: '/opt/DemoStore' } as FleetSession;
  expect(sessionLocation(session)).toBe('DemoStore › 主目录');
  expect(sessionLocation({ ...session, projectRepoRoot: session.projectPath })).toBe('DemoStore › 主目录');
  const lane = { ...session, projectAlias: 'DemoStore-seo-da3f', projectPath: '/opt/.DemoStore.worktrees/seo-da3f', projectRepoRoot: '/opt/DemoStore', projectRootAlias: 'DemoStore', projectBranch: 'feat/seo' };
  expect(sessionLocation(lane)).toBe('DemoStore › 工作树 seo-da3f · feat/seo');
  expect(sessionLocation({ ...lane, projectBranch: null })).toBe('DemoStore › 工作树 seo-da3f');
  expect(sessionLocation({ ...session, projectPath: undefined })).toBe('DemoStore');
});
