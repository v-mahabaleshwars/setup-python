import * as core from '@actions/core';
import * as fs from 'fs';
import * as path from 'path';
import {cacheDependencies} from '../src/setup-python';
import {getCacheDistributor} from '../src/cache-distributions/cache-factory';

jest.mock('fs', () => {
  const actualFs = jest.requireActual('fs');
  return {
    ...actualFs,
    promises: {
      access: jest.fn(),
      mkdir: jest.fn(),
      copyFile: jest.fn(),
      writeFile: jest.fn(),
      appendFile: jest.fn()
    }
  };
});
jest.mock('@actions/core');
jest.mock('../src/cache-distributions/cache-factory');

const mockedFsPromises = fs.promises as jest.Mocked<typeof fs.promises>;
const mockedCore = core as jest.Mocked<typeof core>;
const mockedGetCacheDistributor = getCacheDistributor as jest.Mock;

describe('windows-debug-build input', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function runSetup(versions: string[], debugBuild: boolean) {
    const actionCore = jest.mocked(await import('@actions/core'));
    const cpython = await import('../src/find-python');
    const pypy = await import('../src/find-pypy');
    const graalpy = await import('../src/find-graalpy');
    const utils = await import('../src/utils');
    const cacheFactory = await import(
      '../src/cache-distributions/cache-factory'
    );
    const restoreCache = jest.fn().mockResolvedValue(undefined);
    const getDistributor = cacheFactory.getCacheDistributor as jest.Mock;
    getDistributor.mockReturnValue({restoreCache});

    actionCore.getMultilineInput.mockReturnValue(versions);
    actionCore.getInput.mockImplementation(name => {
      if (name === 'architecture') return 'x64';
      if (name === 'cache') return 'pip';
      return '';
    });
    actionCore.getBooleanInput.mockImplementation(name =>
      name === 'windows-debug-build'
        ? debugBuild
        : name === 'update-environment'
    );
    const installCPython = jest
      .spyOn(cpython, 'useCpythonVersion')
      .mockResolvedValue({
        impl: 'CPython',
        version: '3.13.1'
      });
    const installPyPy = jest.spyOn(pypy, 'findPyPyVersion');
    const installGraalPy = jest.spyOn(graalpy, 'findGraalPyVersion');
    jest.spyOn(utils, 'isCacheFeatureAvailable').mockReturnValue(true);
    jest
      .spyOn((await import('fs')).default, 'existsSync')
      .mockReturnValue(false);

    const completed = new Promise<void>(resolve => {
      actionCore.setFailed.mockImplementation(() => resolve());
      actionCore.info.mockImplementation(message => {
        if (message.startsWith('##[add-matcher]')) resolve();
      });
    });
    await import('../src/setup-python');
    await completed;

    return {
      actionCore,
      installCPython,
      installPyPy,
      installGraalPy,
      getDistributor,
      restoreCache
    };
  }

  it.each([
    [true, '3.13.1-windows-debug'],
    [false, '3.13.1']
  ])(
    'uses the dependency cache identity for debug mode %s',
    async (debugBuild, identity) => {
      await jest.isolateModulesAsync(async () => {
        const {actionCore, installCPython, getDistributor, restoreCache} =
          await runSetup(['3.13'], debugBuild);
        expect(actionCore.setFailed).not.toHaveBeenCalled();
        expect(installCPython).toHaveBeenCalledWith(
          '3.13',
          'x64',
          true,
          false,
          false,
          false,
          debugBuild
        );
        expect(getDistributor).toHaveBeenCalledWith('pip', identity, undefined);
        expect(restoreCache).toHaveBeenCalledTimes(1);
      });
    }
  );

  it.each([
    {versions: []},
    {versions: ['3.13', 'pypy3.10']},
    {versions: ['3.13', 'graalpy-24.1']}
  ])(
    'rejects $versions before installing anything in debug mode',
    async ({versions}) => {
      await jest.isolateModulesAsync(async () => {
        const {
          actionCore,
          installCPython,
          installPyPy,
          installGraalPy,
          getDistributor
        } = await runSetup(versions, true);
        expect(actionCore.setFailed).toHaveBeenCalledWith(
          expect.stringContaining(
            'windows-debug-build requires at least one CPython version'
          )
        );
        expect(installCPython).not.toHaveBeenCalled();
        expect(installPyPy).not.toHaveBeenCalled();
        expect(installGraalPy).not.toHaveBeenCalled();
        expect(getDistributor).not.toHaveBeenCalled();
      });
    }
  );
});

describe('cacheDependencies', () => {
  const mockRestoreCache = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.GITHUB_ACTION_PATH = '/github/action';
    process.env.GITHUB_WORKSPACE = '/github/workspace';

    mockedCore.getInput.mockReturnValue('nested/deps.lock');

    // Simulate file exists by resolving access without error
    mockedFsPromises.access.mockImplementation(async p => {
      const pathStr = typeof p === 'string' ? p : p.toString();
      if (pathStr === '/github/action/nested/deps.lock') {
        return Promise.resolve();
      }
      // Simulate directory doesn't exist to test mkdir
      if (pathStr === path.dirname('/github/workspace/nested/deps.lock')) {
        return Promise.reject(new Error('no dir'));
      }
      return Promise.resolve();
    });

    // Simulate mkdir success
    mockedFsPromises.mkdir.mockResolvedValue(undefined);

    // Simulate copyFile success
    mockedFsPromises.copyFile.mockResolvedValue(undefined);

    mockedGetCacheDistributor.mockReturnValue({restoreCache: mockRestoreCache});
  });

  it('copies the dependency file and resolves the path with directory structure', async () => {
    await cacheDependencies('pip', '3.12');

    const sourcePath = path.resolve('/github/action', 'nested/deps.lock');
    const targetPath = path.resolve('/github/workspace', 'nested/deps.lock');

    expect(mockedFsPromises.access).toHaveBeenCalledWith(
      sourcePath,
      fs.constants.F_OK
    );
    expect(mockedFsPromises.mkdir).toHaveBeenCalledWith(
      path.dirname(targetPath),
      {
        recursive: true
      }
    );
    expect(mockedFsPromises.copyFile).toHaveBeenCalledWith(
      sourcePath,
      targetPath
    );
    expect(mockedCore.info).toHaveBeenCalledWith(
      `Copied ${sourcePath} to ${targetPath}`
    );
    expect(mockedCore.info).toHaveBeenCalledWith(
      `Resolved cache-dependency-path: nested/deps.lock`
    );
    expect(mockRestoreCache).toHaveBeenCalled();
  });

  it('warns if the dependency file does not exist', async () => {
    // Simulate file does not exist by rejecting access
    mockedFsPromises.access.mockRejectedValue(new Error('file not found'));

    await cacheDependencies('pip', '3.12');

    expect(mockedCore.warning).toHaveBeenCalledWith(
      expect.stringContaining('does not exist')
    );
    expect(mockedFsPromises.copyFile).not.toHaveBeenCalled();
    expect(mockRestoreCache).toHaveBeenCalled();
  });

  it('warns if file copy fails', async () => {
    // Simulate copyFile failure
    mockedFsPromises.copyFile.mockRejectedValue(new Error('copy failed'));

    await cacheDependencies('pip', '3.12');

    expect(mockedCore.warning).toHaveBeenCalledWith(
      expect.stringContaining('Failed to copy file')
    );
    expect(mockRestoreCache).toHaveBeenCalled();
  });

  it('skips path logic if no input is provided', async () => {
    mockedCore.getInput.mockReturnValue('');

    await cacheDependencies('pip', '3.12');

    expect(mockedFsPromises.copyFile).not.toHaveBeenCalled();
    expect(mockedCore.warning).not.toHaveBeenCalled();
    expect(mockRestoreCache).toHaveBeenCalled();
  });

  it('does not copy if dependency file is already inside the workspace but still sets resolved path', async () => {
    // Simulate cacheDependencyPath inside workspace
    mockedCore.getInput.mockReturnValue('deps.lock');

    // Override sourcePath and targetPath to be equal
    const actionPath = '/github/workspace'; // same path for action and workspace
    process.env.GITHUB_ACTION_PATH = actionPath;
    process.env.GITHUB_WORKSPACE = actionPath;

    // access resolves to simulate file exists
    mockedFsPromises.access.mockResolvedValue();

    await cacheDependencies('pip', '3.12');

    const sourcePath = path.resolve(actionPath, 'deps.lock');
    const targetPath = sourcePath; // same path

    expect(mockedFsPromises.copyFile).not.toHaveBeenCalled();
    expect(mockedCore.info).toHaveBeenCalledWith(
      `Dependency file is already inside the workspace: ${sourcePath}`
    );
    expect(mockedCore.info).toHaveBeenCalledWith(
      `Resolved cache-dependency-path: deps.lock`
    );
    expect(mockRestoreCache).toHaveBeenCalled();
  });
});
