import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { DevelopmentResources } from './development-resources.js';
import { errorInfo, AppError } from './errors.js';
import { resolveRepository } from './git.js';
import { WorkspaceStore } from './workspace.js';

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      repo: { type: 'string', default: '.' },
      'data-dir': { type: 'string' },
      json: { type: 'boolean' },
    },
  });
  if (positionals.length !== 2 || positionals[0] !== 'resources' || positionals[1] !== 'describe') {
    console.error('Usage: resources describe --repo <path> [--data-dir <path>] [--json]');
    process.exitCode = 2;
  } else {
    const desktopData = path.join(process.env.LOCALAPPDATA ?? '', 'app.megit.desktop', 'data');
    const sourceData = fileURLToPath(new URL('../../.megit/', import.meta.url));
    const directory = path.resolve(
      values['data-dir'] ??
        process.env.MEGIT_DATA_DIR ??
        (process.platform === 'win32' && process.env.LOCALAPPDATA ? desktopData : sourceData),
    );
    const root = await resolveRepository(path.resolve(values.repo));
    const workspace = await new WorkspaceStore(directory).read();
    const repo = workspace.repositories.find(
      (item) => !item.archived && item.path.toLowerCase() === root.toLowerCase(),
    );
    if (!repo) throw new AppError('repositoryMissing', 404);
    const view = await new DevelopmentResources(directory).describe(repo.path, true);
    console.log(
      JSON.stringify(
        {
          repository: repo.name,
          environment: 'local-development',
          bindings: view.bindings.map((binding) => ({
            ...binding,
            variables: [
              'ENDPOINT',
              'REGION',
              'BUCKET',
              'PREFIX',
              'FORCE_PATH_STYLE',
              'ACCESS_KEY_ID',
              'SECRET_ACCESS_KEY',
            ].map((suffix) => `${binding.variablePrefix}_${suffix}`),
          })),
          resources: view.resources,
          credentials: view.credentials,
        },
        null,
        values.json ? undefined : 2,
      ),
    );
  }
} catch (error) {
  console.error(JSON.stringify({ code: errorInfo(error).code }));
  process.exitCode = 1;
}
