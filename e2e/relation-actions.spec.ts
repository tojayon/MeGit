import { test, expect } from './test';
import { fixture, commitFile, git } from '../tests/fixtures';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

test('在合并面板编辑冲突、暂存结果并显式提交合并', async ({ page, request }) => {
  test.setTimeout(90000);
  const { root, repo, cleanup } = await fixture();
  const pendingAiCalls: string[] = [];
  const provider = createServer(async (incoming, response) => {
    let body = '';
    for await (const chunk of incoming) body += chunk;
    pendingAiCalls.push(body);
    const responseContent = pendingAiCalls.length === 1
      ? { status: 'resolved', value: 'target other\nsource other\n' }
      : { status: 'approved' };
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(responseContent) } }] }));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  try {
    await commitFile(repo, 'shared.txt', 'base\n');
    await commitFile(repo, 'other.txt', 'base other\n');
    const target = path.join(root, 'merge target');
    await git(root, 'clone', '--', repo, target);
    await git(target, 'remote', 'remove', 'origin');
    await git(target, 'config', 'user.name', 'MeGit Test');
    await git(target, 'config', 'user.email', 'test@example.invalid');
    await git(target, 'config', 'commit.gpgsign', 'false');
    await commitFile(repo, 'shared.txt', 'source version\n');
    const sourceHead = await commitFile(repo, 'other.txt', 'source other\n');
    await commitFile(target, 'shared.txt', 'target version\n');
    const targetHead = await commitFile(target, 'other.txt', 'target other\n');
    const { token } = await (await request.get('/api/session')).json();
    const headers = { 'X-MeGit-Token': token };
    const workspace = await (await request.get('/api/workspace', { headers })).json();
    workspace.repositories = [{ id: 'repo-a', name: 'A', path: repo }, { id: 'repo-b', name: 'B', path: target }];
    Object.assign(workspace.boards[0], {
      nodes: [
        { id: 'a', repoId: 'repo-a', ref: 'refs/heads/main', position: { x: 0, y: 0 } },
        { id: 'b', repoId: 'repo-b', ref: 'refs/heads/main', position: { x: 620, y: 0 } },
      ],
      edges: [{ id: 'merge', source: 'a', target: 'b', kind: 'integration', label: '', localMerge: true, localIntegration: true }],
    });
    expect((await request.put('/api/workspace', { headers, data: workspace })).ok()).toBe(true);
    expect((await request.put('/api/ai/settings', { headers, data: {
      endpoint: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`,
      model: 'conflict-fixture',
    } })).ok()).toBe(true);
    const aiRequests: Array<{ kind: string; approved: boolean; reviewKey: string }> = [];
    await page.route('**/api/ai/assist', async (route) => {
      const task = route.request().postDataJSON();
      if (task.kind === 'resolvePending') return route.continue();
      aiRequests.push(task);
      await route.fulfill({ json: { kind: 'mergeReview', text: '建议核对 shared.txt 的内容。', message: '合并两版文档' } });
    });
    await page.goto('/');
    const bridge = page.locator('.repository-relation-label');
    const shortcut = page.getByRole('button', { name: '审阅并合并: A · main → B · main', exact: true });
    const dialog = page.getByRole('dialog', { name: '审阅并合并', exact: true });
    await expect(shortcut).toBeAttached();
    await bridge.hover();
    const fastForward = page.getByRole('button', { name: '整合到目标: A · main → B · main', exact: true });
    await expect(fastForward).toBeVisible();
    expect((await shortcut.boundingBox())!.x).toBeLessThan((await fastForward.boundingBox())!.x);
    await shortcut.click();
    await expect(dialog.getByRole('heading', { name: '来源独有 2' })).toBeVisible();
    await expect(dialog.getByRole('heading', { name: '目标独有 2' })).toBeVisible();
    await dialog.getByText('查看来源改动', { exact: true }).click();
    await expect(dialog.locator('pre')).toContainText('+source version');
    const ai = dialog.getByRole('region', { name: 'AI 审阅' });
    const generate = ai.getByRole('button', { name: 'AI 审阅并生成提交消息', exact: true });
    await generate.click();
    await expect(ai.getByText(/会发送到你配置的 AI 服务/)).toBeVisible();
    expect(aiRequests).toHaveLength(0);
    await ai.getByRole('button', { name: '取消', exact: true }).click();
    await expect(generate).toBeFocused();
    await generate.click();
    await ai.getByRole('button', { name: '确认发送', exact: true }).click();
    await expect(ai.getByRole('status')).toHaveText('建议核对 shared.txt 的内容。');
    await expect(ai.getByText('合并两版文档', { exact: true })).toBeVisible();
    await expect(ai.getByRole('button', { name: '使用此消息' })).toHaveCount(0);
    expect(aiRequests).toEqual([{ kind: 'mergeReview', approved: true, reviewKey: expect.stringMatching(/^[a-f0-9]{64}$/),
      boardId: workspace.boards[0].id, edgeId: 'merge', selection: expect.any(Object), language: 'zh-CN' }]);
    expect(await git(target, 'status', '--porcelain')).toBe('');
    await dialog.getByRole('button', { name: '准备合并', exact: true }).click();
    await expect(dialog.getByRole('heading', { name: '冲突文件' })).toBeVisible();
    await expect(ai.getByText('建议核对 shared.txt 的内容。')).toHaveCount(0);
    await expect(dialog.getByText('shared.txt', { exact: true })).toBeVisible();
    expect(await git(target, 'rev-parse', 'HEAD')).toBe(targetHead);
    await dialog.getByRole('button', { name: '关闭窗口', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await git(target, 'rev-parse', 'MERGE_HEAD')).toBe(sourceHead);
    await commitFile(repo, 'later.txt', 'This commit was made after the merge was prepared.\n');
    await page.reload();
    await expect(shortcut).toBeAttached();
    await bridge.hover();
    await shortcut.click();
    await dialog.getByRole('button', { name: 'shared.txt', exact: true }).click();
    await expect(dialog.getByRole('region', { name: '目标版本', exact: true })).toContainText('target version');
    await expect(dialog.getByRole('region', { name: '来源版本', exact: true })).toContainText('source version');
    const saveResolution = dialog.getByRole('button', { name: '保存并暂存', exact: true });
    await expect(saveResolution).toBeDisabled();
    await dialog.getByRole('textbox', { name: '合并结果', exact: true }).fill('resolved\n');
    await saveResolution.click();
    await expect(dialog.locator('.relation-merge-patch')).toContainText('+resolved');
    expect(await git(target, 'show', ':shared.txt')).toBe('resolved');
    await dialog.getByRole('button', { name: 'AI 解决剩余冲突' }).click();
    expect(pendingAiCalls).toHaveLength(0);
    await dialog.getByRole('button', { name: '授权处理并暂存' }).click();
    await expect(dialog.getByText('AI 已解决并暂存 1 个文件。')).toBeVisible();
    expect(pendingAiCalls).toHaveLength(2);
    expect(pendingAiCalls.every((body) => body.includes('other.txt') && !body.includes('source version'))).toBe(true);
    expect(await git(target, 'show', ':other.txt')).toBe('target other\nsource other');
    expect(await git(target, 'rev-parse', 'HEAD')).toBe(targetHead);
    const message = dialog.getByLabel('合并提交消息');
    await message.fill('手写草稿');
    await generate.click();
    await ai.getByRole('button', { name: '确认发送', exact: true }).click();
    await expect(ai.getByText('合并两版文档', { exact: true })).toBeVisible();
    await expect(message).toHaveValue('手写草稿');
    expect(aiRequests).toHaveLength(2);
    await ai.getByRole('button', { name: '替换当前消息', exact: true }).click();
    await expect(message).toHaveValue('合并两版文档');
    await message.fill('合并两版文档并解决冲突');
    await dialog.getByRole('button', { name: '提交合并', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await git(target, 'show', '-s', '--format=%P', 'HEAD')).toBe(`${targetHead} ${sourceHead}`);
    expect(await git(target, 'show', '-s', '--format=%s', 'HEAD')).toBe('合并两版文档并解决冲突');
    expect(await git(target, 'show', 'HEAD:shared.txt')).toBe('resolved');
    expect(await git(target, 'remote')).toBe('');
  } finally {
    provider.close();
    await once(provider, 'close');
    await cleanup();
  }
});

test('AI 合并一次授权，遇到歧义可补充要求并完成本地提交', async ({ page, request }) => {
  test.setTimeout(90000);
  const { root, repo, cleanup } = await fixture();
  const calls: string[] = [];
  const provider = createServer(async (incoming, response) => {
    let body = '';
    for await (const chunk of incoming) body += chunk;
    calls.push(body);
    const output = calls.length === 1
      ? { status: 'paused', detail: '需要确认是否保留双方说明。' }
      : calls.length === 2
        ? { status: 'resolved', files: [{ path: 'shared.txt', content: 'target\nsource\n' }] }
        : { status: 'approved', summary: '保留双方说明。', message: '合并双方说明' };
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(output) } }] }));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  try {
    await commitFile(repo, 'shared.txt', 'base\n');
    const target = path.join(root, 'auto merge target');
    await git(root, 'clone', '--', repo, target);
    await git(target, 'remote', 'remove', 'origin');
    await git(target, 'config', 'user.name', 'MeGit Test');
    await git(target, 'config', 'user.email', 'test@example.invalid');
    const sourceHead = await commitFile(repo, 'shared.txt', 'source\n');
    const targetHead = await commitFile(target, 'shared.txt', 'target\n');
    const { token } = await (await request.get('/api/session')).json();
    const headers = { 'X-MeGit-Token': token };
    const workspace = await (await request.get('/api/workspace', { headers })).json();
    workspace.repositories = [
      { id: 'auto-source', name: 'A', path: repo },
      { id: 'auto-target', name: 'B', path: target },
    ];
    Object.assign(workspace.boards[0], {
      nodes: [
        { id: 'a', repoId: 'auto-source', ref: 'refs/heads/main', position: { x: 0, y: 0 } },
        { id: 'b', repoId: 'auto-target', ref: 'refs/heads/main', position: { x: 620, y: 0 } },
      ],
      edges: [{ id: 'auto', source: 'a', target: 'b', kind: 'integration', label: '', localMerge: true }],
    });
    expect((await request.put('/api/workspace', { headers, data: workspace })).ok()).toBe(true);
    expect((await request.put('/api/ai/settings', { headers, data: {
      endpoint: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`,
      model: 'merge-fixture',
    } })).ok()).toBe(true);
    await page.goto('/');
    await page.getByRole('button', { name: '审阅并合并: A · main → B · main', exact: true }).press('Enter');
    const dialog = page.getByRole('dialog', { name: '审阅并合并', exact: true });
    const auto = dialog.getByRole('region', { name: 'AI 自动合并' });
    await auto.getByRole('button', { name: '交给 AI 合并' }).click();
    await expect(auto.getByText(/将发送给你配置的 AI 服务/)).toBeVisible();
    expect(calls).toHaveLength(0);
    await auto.getByRole('button', { name: '授权并开始' }).click();
    await expect(auto.getByRole('alert')).toContainText('需要确认是否保留双方说明');
    expect(await git(target, 'rev-parse', 'HEAD')).toBe(targetHead);
    expect(await git(target, 'status', '--porcelain')).toBe('');
    await auto.getByRole('textbox', { name: '告诉 AI 应保留的行为' }).fill('保留双方说明');
    await auto.getByRole('button', { name: '重新交给 AI' }).click();
    await auto.getByRole('button', { name: '授权并开始' }).click();
    await expect(dialog.getByText('已完成本地合并，未推送。', { exact: true })).toBeVisible();
    await dialog.screenshot({ path: test.info().outputPath('auto-merge-complete.png') });
    expect(calls).toHaveLength(3);
    expect(calls[1]).toContain('保留双方说明');
    expect(await git(target, 'show', '-s', '--format=%P', 'HEAD')).toBe(`${targetHead} ${sourceHead}`);
    expect(await git(target, 'show', 'HEAD:shared.txt')).toBe('target\nsource');
    expect(await git(target, 'remote')).toBe('');
  } finally {
    provider.close();
    await once(provider, 'close');
    await cleanup();
  }
});

test('明亮英文窄屏的合并规范示例不请求真实 AI', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('megit.preferences', JSON.stringify({
    version: 1, theme: 'light', language: 'en',
  })));
  let providerRequests = 0;
  await page.route('**/api/ai/assist', async (route) => {
    providerRequests++;
    await route.abort();
  });
  await page.goto('/design-system');
  const card = page.locator('.design-card').filter({ has: page.getByRole('heading', { name: 'Repository status bridge', exact: true }) });
  await card.getByLabel('Connection shortcuts').selectOption('merge');
  await card.locator('.repository-relation-label').focus();
  await card.getByRole('button', { name: /^Review and merge:/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Review and merge', exact: true });
  await expect(dialog.getByText('MeWiki-Server', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Review and draft with AI' }).click();
  await expect(dialog.getByText(/No data will be sent/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Confirm and send' }).click();
  await expect(dialog.getByRole('status')).toContainText('does not contact an AI service');
  await expect(dialog.getByText('Merge release notes update')).toBeVisible();
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await dialog.getByRole('button', { name: 'Prepare merge', exact: true }).click();
  await dialog.getByRole('button', { name: 'notes.md' }).click();
  const result = dialog.getByRole('textbox', { name: 'Merge result' });
  await expect(result).toContainText('<<<<<<< HEAD');
  await dialog.getByRole('button', { name: 'Use source file', exact: true }).click();
  await expect(result).toContainText('Shared release notes');
  await dialog.getByRole('button', { name: 'Save and stage', exact: true }).click();
  await expect(dialog.locator('.relation-merge-patch')).toContainText('Shared release notes');
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(providerRequests).toBe(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('待推送拖动和保存视角期间保持亮蓝色，确认后才推送', async ({ page, request }) => {
  const { root, repo, cleanup } = await fixture();
  try {
    const remote = path.join(root, 'release.git');
    await mkdir(remote);
    await git(remote, 'init', '--bare');
    const initial = await commitFile(repo);
    await git(repo, 'remote', 'add', 'origin', remote);
    await git(repo, 'push', '-u', 'origin', 'main');
    const head = await commitFile(repo, 'release.txt', 'release');
    const { token } = await (await request.get('/api/session')).json();
    const headers = { 'X-MeGit-Token': token };
    const workspace = await (await request.get('/api/workspace', { headers })).json();
    workspace.repositories = [{ id: 'repo', name: 'MeWiki', path: repo }];
    Object.assign(workspace.boards[0], {
      nodes: [
        { id: 'a', repoId: 'repo', displayName: '开发', ref: 'refs/heads/main', position: { x: 0, y: 0 } },
        { id: 'b', repoId: 'repo', displayName: '发布', ref: 'refs/remotes/origin/main', position: { x: 620, y: 0 } },
      ],
      edges: [{ id: 'sync', source: 'a', target: 'b', kind: 'integration', label: '' }],
    });
    expect((await request.put('/api/workspace', { headers, data: workspace })).ok()).toBe(true);
    await page.goto('/');
    const bridge = page.locator('.repository-relation-label');
    await expect(bridge).toHaveText('目标落后 1');
    const push = page.getByRole('button', { name: '推送: 开发 · main → 发布 · origin/main', exact: true });
    const pull = page.getByRole('button', { name: '拉取: 发布 · origin/main → 开发 · main', exact: true });
    const pushSlot = page.locator('.repository-relation-shortcut[data-action="push"]');
    const pullSlot = page.locator('.repository-relation-shortcut[data-action="pull"]');
    await expect(pushSlot).toHaveCSS('opacity', '1');
    await expect(pullSlot).toHaveCSS('opacity', '0');
    await expect(push).toHaveCSS('background-color', 'rgb(0, 169, 243)');
    const saveState = page.locator('.save-state');
    await expect(saveState).toHaveText('已保存');
    let releaseViewportSave = () => {};
    const viewportSave = new Promise<void>((resolve) => { releaseViewportSave = resolve; });
    let viewportSaveStarted = false;
    await page.route('**/api/workspace', async (route) => {
      if (route.request().method() === 'PUT') {
        viewportSaveStarted = true;
        await viewportSave;
      }
      await route.continue();
    });
    const tools = page.getByRole('group', { name: '画布工具', exact: true });
    const pan = tools.getByRole('button', { name: '平移', exact: true });
    const extraTools = tools.locator('.canvas-hover-tools');
    await pan.click();
    const anchor = (await bridge.boundingBox())!;
    await page.mouse.move(anchor.x + anchor.width / 2, anchor.y - 40);
    await page.mouse.down();
    try {
      try {
        await expect(page.locator('.react-flow__pane')).toHaveClass(/\bdragging\b/);
        await page.mouse.move(anchor.x + anchor.width / 2, anchor.y + anchor.height / 2);
        await expect(pullSlot).toHaveCSS('opacity', '0');
        await expect(pushSlot).toHaveCSS('opacity', '1');
        await expect(push).toHaveCSS('background-color', 'rgb(0, 169, 243)');
        const switchBox = (await pan.boundingBox())!;
        await page.mouse.move(switchBox.x + switchBox.width / 2, switchBox.y + switchBox.height / 2);
        await expect(extraTools).toHaveCSS('opacity', '0');
        await page.mouse.move(anchor.x + anchor.width / 2 + 30, anchor.y - 20);
      } finally {
        await page.mouse.up();
      }
      await expect(saveState).toHaveText('保存中');
      await expect.poll(() => viewportSaveStarted).toBe(true);
      await expect(pushSlot).toHaveCSS('opacity', '1', { timeout: 2000 });
      await expect(push).toHaveCSS('background-color', 'rgb(0, 169, 243)');
      await expect(push).toBeEnabled();
      await push.click();
      const pendingDialog = page.getByRole('dialog', { name: '推送' });
      await expect(pendingDialog).toBeVisible();
      await pendingDialog.getByRole('button', { name: '取消', exact: true }).click();
    } finally {
      releaseViewportSave();
    }
    await expect(saveState).toHaveText('已保存');
    const persisted = await (await request.get('/api/workspace', { headers })).json();
    expect(persisted.boards[0].viewport).toBeDefined();
    await pan.hover();
    await expect(extraTools).toHaveCSS('opacity', '1');
    await bridge.focus();
    await expect(pullSlot).toHaveCSS('opacity', '1');
    await expect(pull).toBeDisabled();
    expect((await pull.boundingBox())!.x).toBeLessThan((await bridge.boundingBox())!.x);
    expect((await push.boundingBox())!.x).toBeGreaterThan((await bridge.boundingBox())!.x);
    await push.click();
    const dialog = page.getByRole('dialog', { name: '推送' });
    await expect(dialog).toContainText('开发 · main → 发布 · origin/main');
    expect(await git(remote, 'rev-parse', 'refs/heads/main')).toBe(initial);
    const confirm = dialog.getByRole('button', { name: '推送', exact: true });
    await expect(push.locator('svg.lucide-upload')).toHaveCount(1);
    await expect(confirm.locator('svg.lucide-upload')).toBeVisible();
    await expect(confirm).toHaveCSS('background-color', 'rgb(0, 169, 243)');
    await confirm.click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => git(remote, 'rev-parse', 'refs/heads/main')).toBe(head);
    await page.mouse.move(2, 2);
    await push.evaluate((button) => button.blur());
    await expect(pushSlot).toHaveCSS('opacity', '0');
    await expect(pullSlot).toHaveCSS('opacity', '0');
    await bridge.hover();
    for (const button of [pull, push]) {
      await expect(button).toBeDisabled();
      await button.hover();
      await expect(button).toHaveCSS('color', 'rgb(154, 164, 180)');
      await expect(button).toHaveCSS('background-color', 'rgb(36, 40, 46)');
      await button.click({ force: true });
      await button.press('Enter');
      await expect(dialog).toHaveCount(0);
    }
  } finally {
    await cleanup();
  }
});

test('待拉取默认亮绿色，明亮英文触屏可操作且确认按钮显示同款图标', async ({ browser, request, baseURL }) => {
  const { root, repo, cleanup } = await fixture();
  const context = await browser.newContext({ baseURL, hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  try {
    const initial = await commitFile(repo);
    const upstream = path.join(root, 'upstream');
    await git(root, 'clone', '--', repo, upstream);
    const head = await commitFile(upstream, 'incoming.txt', 'incoming');
    await git(repo, 'remote', 'add', 'origin', upstream);
    await git(repo, 'fetch', 'origin');
    await git(repo, 'branch', '--set-upstream-to=origin/main', 'main');
    const { token } = await (await request.get('/api/session')).json();
    const headers = { 'X-MeGit-Token': token };
    const workspace = await (await request.get('/api/workspace', { headers })).json();
    workspace.repositories = [{ id: 'repo', name: 'Project', path: repo }];
    Object.assign(workspace.boards[0], {
      nodes: [
        { id: 'a', repoId: 'repo', ref: 'refs/heads/main', position: { x: 0, y: 0 } },
        { id: 'b', repoId: 'repo', ref: 'refs/remotes/origin/main', position: { x: 620, y: 0 } },
      ],
      edges: [{ id: 'sync', source: 'a', target: 'b', kind: 'integration', label: '' }],
    });
    expect((await request.put('/api/workspace', { headers, data: workspace })).ok()).toBe(true);
    const page = await context.newPage();
    await page.addInitScript(() => localStorage.setItem('megit.preferences', JSON.stringify({
      version: 1, theme: 'light', language: 'en',
    })));
    await page.goto('/');
    await page.getByRole('button', { name: 'Fit to canvas', exact: true }).tap();
    const pull = page.getByRole('button', { name: 'Pull: Project · origin/main → Project · main', exact: true });
    const push = page.getByRole('button', { name: 'Push: Project · main → Project · origin/main', exact: true });
    const pullSlot = page.locator('.repository-relation-shortcut[data-action="pull"]');
    const pushSlot = page.locator('.repository-relation-shortcut[data-action="push"]');
    await expect(pullSlot).toHaveCSS('opacity', '1');
    await expect(pull).toHaveCSS('background-color', 'rgb(170, 224, 98)');
    await expect(pull).toHaveCSS('color', 'rgb(0, 13, 31)');
    await expect(pull.locator('svg.lucide-download')).toBeVisible();
    await expect(pushSlot).toHaveCSS('opacity', '1');
    await expect(push).toBeDisabled();
    await pull.tap({ timeout: 5000 });
    const confirm = page.getByRole('dialog', { name: 'Pull' }).getByRole('button', { name: 'Pull', exact: true });
    await expect(confirm.locator('svg.lucide-download')).toBeVisible();
    await expect(confirm).toHaveCSS('background-color', 'rgb(170, 224, 98)');
    expect(await git(repo, 'rev-parse', 'HEAD')).toBe(initial);
    await confirm.tap();
    await expect(confirm).toBeHidden();
    expect(await git(repo, 'rev-parse', 'HEAD')).toBe(head);
    await expect(pull).toBeDisabled();
    await expect(pullSlot).toHaveCSS('opacity', '1');
  } finally {
    await context.close();
    await cleanup();
  }
});

test('本地整合在关系中启用后可用，刷新仍保留且不添加远端', async ({ page, request }) => {
  const { root, repo, cleanup } = await fixture();
  try {
    const initial = await commitFile(repo);
    const target = path.join(root, 'target');
    await git(root, 'clone', '--', repo, target);
    await git(target, 'remote', 'remove', 'origin');
    const head = await commitFile(repo, 'incoming.txt', 'incoming');
    const { token } = await (await request.get('/api/session')).json();
    const headers = { 'X-MeGit-Token': token };
    const workspace = await (await request.get('/api/workspace', { headers })).json();
    workspace.repositories = [{ id: 'a', name: 'A', path: repo }, { id: 'b', name: 'B', path: target }];
    Object.assign(workspace.boards[0], {
      nodes: [
        { id: 'a', repoId: 'a', position: { x: 0, y: 0 } },
        { id: 'b', repoId: 'b', position: { x: 620, y: 0 } },
      ],
      edges: [{ id: 'local', source: 'a', target: 'b', kind: 'integration', label: '' }],
    });
    expect((await request.put('/api/workspace', { headers, data: workspace })).ok()).toBe(true);
    await page.addInitScript(() => localStorage.setItem('megit.preferences', JSON.stringify({
      version: 1, theme: 'light', language: 'en',
    })));
    await page.goto('/');
    const bridge = page.locator('.repository-relation-label');
    await bridge.hover();
    const integrate = page.getByRole('button', { name: 'Integrate into target: A · main → B · main', exact: true });
    await expect(integrate).toHaveCount(0);
    await bridge.click();
    await page.getByRole('button', { name: 'Edit relation', exact: true }).first().click();
    await page.getByRole('checkbox', { name: 'Enable fast-forward integration on this connection' }).check();
    let releaseRelationSave = () => {};
    const relationSave = new Promise<void>((resolve) => { releaseRelationSave = resolve; });
    await page.route('**/api/workspace', async (route) => {
      if (route.request().method() === 'PUT') await relationSave;
      await route.continue();
    });
    try {
      await page.getByRole('dialog').getByRole('button', { name: 'Save relation', exact: true }).click();
      await expect(page.locator('.save-state')).toHaveClass(/\bsaving\b/);
      await bridge.hover();
      await expect(integrate).toHaveCount(0);
    } finally {
      releaseRelationSave();
    }
    await expect(integrate).toBeAttached();
    await page.reload();
    await page.getByRole('button', { name: 'Close relation details' }).click();
    await bridge.hover();
    await expect(page.locator('.repository-relation-shortcut[data-action="integrate"]')).toHaveCSS('opacity', '1');
    await integrate.click();
    const dialog = page.getByRole('dialog', { name: 'Integrate into target' });
    await expect(dialog).toContainText('A · main → B · main');
    expect(await git(target, 'rev-parse', 'HEAD')).toBe(initial);
    await dialog.getByRole('button', { name: 'Integrate into target', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(bridge).toHaveText('Integrated');
    expect(await git(target, 'rev-parse', 'HEAD')).toBe(head);
    expect(await git(target, 'remote')).toBe('');
  } finally {
    await cleanup();
  }
});
