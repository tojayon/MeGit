import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { commitFile, fixture } from '../tests/fixtures';
import { expect, test } from './test';

test('whiteboard resources reach the managed process and CLI summaries omit credentials', async ({
  page,
  request,
}) => {
  test.skip(process.platform !== 'win32');
  const example = await fixture();
  const probes: { url?: string; signed: boolean }[] = [];
  const s3 = createServer((req, res) => {
    probes.push({
      url: req.url,
      signed: req.headers.authorization?.includes('Credential=fixture-access/') ?? false,
    });
    res.setHeader('Content-Type', 'application/xml');
    res.end(
      '<ListBucketResult><IsTruncated>false</IsTruncated><KeyCount>0</KeyCount></ListBucketResult>',
    );
  });
  s3.listen(0, '127.0.0.1');
  await once(s3, 'listening');
  const endpoint = `http://127.0.0.1:${(s3.address() as AddressInfo).port}`;
  const { token } = await (await request.get('/api/session')).json();
  const headers = { 'X-MeGit-Token': token };
  const serviceUrl = '/api/repositories/resource-fixture/local-service';
  let revision: string | undefined;

  try {
    await commitFile(example.repo);
    await writeFile(
      path.join(example.repo, 'run.ps1'),
      [
        'Write-Output "$env:MEWIKI_SERVER_S3_BUCKET|$env:MEWIKI_SERVER_S3_PREFIX"',
        'Write-Output $env:MEWIKI_SERVER_S3_SECRET_ACCESS_KEY',
        'Start-Sleep -Seconds 90',
      ].join('\n'),
    );
    const workspace = await (await request.get('/api/workspace', { headers })).json();
    workspace.repositories = [{ id: 'resource-fixture', name: '资源示例', path: example.repo }];
    workspace.boards[0].nodes = [
      { id: 'resource-card', repoId: 'resource-fixture', position: { x: 150, y: 200 } },
    ];
    expect((await request.put('/api/workspace', { headers, data: workspace })).ok()).toBe(true);
    await page.addInitScript(() => {
      let text = '';
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          readText: async () => text,
          writeText: async (value: string) => {
            text = value;
          },
        },
      });
    });
    await page.clock.install();
    await page.goto('/');
    await page.getByRole('button', { name: '我的资源', exact: true }).click();
    const dialog = page.getByRole('region', { name: '存储', exact: true });
    await page.getByRole('button', { name: '凭据', exact: true }).click();
    const credentials = page.getByRole('region', { name: '凭据', exact: true });
    await credentials.getByRole('button', { name: '添加凭据' }).click();
    const copyHelp = credentials.getByRole('button', { name: '允许复制说明', exact: true });
    await copyHelp.focus();
    await expect(page.getByRole('tooltip').filter({ hasText: '剪贴板历史' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('tooltip').filter({ hasText: '剪贴板历史' })).toHaveCount(0);
    await expect(copyHelp).toBeFocused();
    await credentials.getByLabel('凭据名称', { exact: true }).fill('Local S3 credential');
    await credentials.getByLabel('服务商或用途', { exact: true }).fill('S3');
    const firstCredentialField = credentials.locator('.credential-field-editor').nth(0);
    await firstCredentialField.getByLabel('字段键', { exact: true }).fill('accessKeyId');
    await firstCredentialField.getByLabel('显示名称', { exact: true }).fill('Access key ID');
    await firstCredentialField.getByLabel('字段值', { exact: true }).fill('fixture-access');
    await firstCredentialField.getByLabel('允许复制', { exact: true }).check();
    await credentials.getByRole('button', { name: '添加字段' }).click();
    const secondCredentialField = credentials.locator('.credential-field-editor').nth(1);
    await secondCredentialField.getByLabel('字段键', { exact: true }).fill('secretAccessKey');
    await secondCredentialField.getByLabel('显示名称', { exact: true }).fill('Secret access key');
    await secondCredentialField.getByLabel('字段值', { exact: true }).fill('fixture-secret');
    await credentials.getByRole('button', { name: '保存', exact: true }).click();
    await expect(credentials.getByText('Local S3 credential', { exact: true })).toBeVisible();
    await expect(credentials.getByRole('button', { name: '复制 Secret access key' })).toHaveCount(
      0,
    );
    await expect(credentials.getByText('fixture-secret', { exact: true })).toHaveCount(0);
    await credentials.getByRole('button', { name: '复制 Access key ID' }).click();
    await expect(credentials.getByRole('status')).toContainText('30 秒后尝试清理');
    await expect(credentials.getByText('fixture-access', { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('fixture-access');
    await page.clock.fastForward(30_000);
    await expect(credentials.getByRole('status')).toContainText('已从当前剪贴板清理');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('');
    await credentials.getByRole('button', { name: '查看 Secret access key' }).click();
    await expect(credentials.getByText('fixture-secret', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '存储', exact: true }).click();
    await page.getByRole('button', { name: '凭据', exact: true }).click();
    await expect(credentials.getByText('fixture-secret', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '存储', exact: true }).click();
    await dialog.getByRole('button', { name: '添加存储桶' }).click();
    await dialog.getByLabel('资源名称', { exact: true }).fill('Local S3 fixture');
    await dialog.getByRole('heading', { name: '存储', exact: true }).click();
    const workflow = page
      .locator('#workspace-navigation')
      .getByRole('button', { name: /^开发流程/ });
    await workflow.click();
    await page.getByRole('button', { name: '存储', exact: true }).click();
    await expect(dialog.getByLabel('资源名称', { exact: true })).toHaveValue('Local S3 fixture');
    await dialog.getByLabel('S3 端点', { exact: true }).fill(endpoint);
    await dialog.getByLabel('桶名', { exact: true }).fill('dev-attachments');
    await dialog
      .getByLabel('凭据来源', { exact: true })
      .selectOption({ label: 'Local S3 credential' });
    const pathHelp = dialog.getByRole('button', { name: '使用路径式地址说明', exact: true });
    await pathHelp.click();
    await expect(page.getByRole('tooltip').filter({ hasText: '腾讯云 COS' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(
      dialog.getByRole('checkbox', { name: '使用路径式地址', exact: true }),
    ).toBeVisible();
    await dialog.getByRole('button', { name: '保存', exact: true }).click();
    await dialog.getByRole('button', { name: '测试 Local S3 fixture 连接' }).click();
    await expect(dialog.getByRole('status')).toContainText('连接检查通过');
    expect(probes).toHaveLength(1);
    expect(probes[0]).toMatchObject({
      signed: true,
      url: expect.stringContaining('/dev-attachments/?list-type=2'),
    });
    await workflow.click();
    const add = page.getByRole('button', { name: '添加仓库', exact: true });
    await add.click();
    await page.getByRole('button', { name: '添加资源', exact: true }).click();
    await page
      .getByRole('dialog', { name: '添加资源' })
      .getByRole('button', { name: 'Local S3 fixture', exact: true })
      .click();
    const cards = page.getByTestId('development-resource-node');
    await expect(
      cards.getByRole('button', { name: 'Local S3 fixture', exact: true }),
    ).toHaveAttribute('aria-expanded', 'false');
    await page.getByRole('button', { name: '凭据', exact: true }).click();
    await credentials.getByRole('button', { name: '将 Local S3 credential 添加到白板' }).click();
    await expect(cards).toHaveCount(2);
    await expect(cards.getByText('fixture-secret', { exact: true })).toHaveCount(0);
    await expect
      .poll(async () => {
        const saved = await (await request.get('/api/workspace', { headers })).json();
        return saved.boards[0].resourceCards?.length;
      })
      .toBe(2);
    await page.reload();
    await expect(cards).toHaveCount(2);
    const trigger = page.getByRole('button', { name: 'Local S3 credential', exact: true });
    const credentialCard = cards.filter({ has: trigger });
    const resourceNode = page.getByRole('group', { name: 'Local S3 credential', exact: true });
    const previousPosition = await resourceNode.getAttribute('style');
    await resourceNode.press('ArrowRight');
    await expect(resourceNode).not.toHaveAttribute('style', previousPosition!);
    await resourceNode.click();
    await page.getByRole('button', { name: '移除所选元素', exact: true }).click();
    await expect(cards).toHaveCount(1);
    await page.getByRole('button', { name: '撤销工作流编辑', exact: true }).click();
    await expect(cards).toHaveCount(2);
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    const iconBounds = await trigger.boundingBox();
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(await trigger.boundingBox()).toEqual(iconBounds);
    await expect(credentialCard.getByText('Access key ID', { exact: true })).toBeVisible();
    await expect(credentialCard.getByText('fixture-access', { exact: true })).toHaveCount(0);
    await credentialCard.getByRole('button', { name: '复制 Access key ID' }).click();
    await expect(credentialCard.getByRole('status')).toContainText('已复制');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('fixture-access');
    await expect(
      credentialCard.getByRole('button', { name: '复制 Secret access key' }),
    ).toHaveCount(0);
    await credentialCard.getByRole('button', { name: '查看 Secret access key' }).click();
    await expect(credentialCard.getByText('fixture-secret', { exact: true })).toBeVisible();
    await page.locator('.react-flow__pane').click({ position: { x: 120, y: 160 } });
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await trigger.click();
    await expect(credentialCard.getByText('fixture-secret', { exact: true })).toHaveCount(0);
    await credentialCard.getByRole('button', { name: '打开资源 Local S3 credential' }).click();
    await expect(credentials.getByText('Local S3 credential', { exact: true })).toBeInViewport();
    await workflow.click();
    await page.getByTestId('repository-node').getByRole('button', { name: '开发资源' }).click();
    const repositoryPage = page.locator('.development-resource-page:not([hidden])');
    await repositoryPage.getByRole('button', { name: '添加绑定' }).click();
    await repositoryPage.getByLabel('用途', { exact: true }).fill('开发附件');
    await repositoryPage
      .getByLabel('存储桶资源', { exact: true })
      .selectOption({ label: 'Local S3 fixture · dev-attachments' });
    await repositoryPage.getByRole('button', { name: '保存', exact: true }).click();
    await expect(repositoryPage.getByText('开发附件', { exact: true })).toBeVisible();

    const directory = process.env.MEGIT_E2E_DATA_DIR ?? '.megit/e2e-state';
    const summary = await promisify(execFile)(
      process.execPath,
      [
        'dist-server/server/resources-cli.js',
        'resources',
        'describe',
        '--repo',
        example.repo,
        '--data-dir',
        directory,
        '--json',
      ],
      { windowsHide: true },
    );
    expect(JSON.parse(summary.stdout)).toMatchObject({
      bindings: [
        { purpose: '开发附件', variables: expect.arrayContaining(['MEWIKI_SERVER_S3_BUCKET']) },
      ],
      resources: [{ hasCredentials: true, check: { ok: true } }],
      credentials: [
        {
          name: 'Local S3 credential',
          fields: expect.arrayContaining([
            expect.objectContaining({ key: 'secretAccessKey', copyAllowed: false }),
          ]),
        },
      ],
    });
    expect(summary.stdout).not.toMatch(/fixture-access|fixture-secret|encrypted/);
    expect(await readFile(path.join(directory, 'development-resources.json'), 'utf8')).not.toMatch(
      /fixture-access|fixture-secret/,
    );

    const saved = await request.put(serviceUrl, {
      headers,
      data: {
        kind: 'powershell',
        entry: 'run.ps1',
        directory: '.',
        port: null,
        revision: null,
        trusted: true,
      },
    });
    expect(saved.ok()).toBe(true);
    revision = (await saved.json()).config.revision;
    expect(
      (await request.post(serviceUrl, { headers, data: { revision, action: 'start' } })).ok(),
    ).toBe(true);
    const log = async () => (await (await request.get(serviceUrl, { headers })).json()).log;
    await expect.poll(log).toContain('dev-attachments|mewiki/attachments');
    await expect.poll(log).toContain('[redacted]');
    expect(await log()).not.toContain('fixture-secret');
  } finally {
    if (revision) await request.post(serviceUrl, { headers, data: { revision, action: 'stop' } });
    s3.close();
    await example.cleanup();
  }
});

test('the resource panel fits a narrow light-theme viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 850 });
  await page.addInitScript(() =>
    localStorage.setItem(
      'megit.preferences',
      JSON.stringify({ version: 1, theme: 'light', language: 'en' }),
    ),
  );
  await page.goto('/design-system');
  const button = page
    .getByTestId('repository-node')
    .getByRole('button', { name: 'Development resources' });
  await button.press('Enter');
  const dialog = page.getByRole('region', { name: 'Storage', exact: true });
  await expect(
    dialog.getByText('dev-attachments · https://storage.example.test', { exact: true }),
  ).toBeVisible();
  const storageHelp = dialog.getByRole('button', { name: 'About Storage', exact: true });
  await storageHelp.hover();
  const tooltip = page.getByRole('tooltip').filter({ hasText: 'list permission' });
  await expect(tooltip).toBeVisible();
  const bounds = await tooltip.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  await page.keyboard.press('Escape');
  await expect(tooltip).toHaveCount(0);
  await expect
    .poll(() => dialog.evaluate((element) => element.scrollWidth - element.clientWidth))
    .toBe(0);
  await dialog.getByRole('button', { name: 'Back to workflow', exact: true }).click();
  await expect(button).toBeFocused();
});
