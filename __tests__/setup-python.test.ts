import {afterEach, describe, expect, it, jest} from '@jest/globals';

const core = {
  debug: jest.fn(),
  warning: jest.fn(),
  info: jest.fn<(message: string) => void>(),
  setFailed: jest.fn<(message: string) => void>(),
  getInput: jest.fn<(name: string) => string>(),
  getBooleanInput: jest.fn<(name: string) => boolean>(),
  getMultilineInput: jest.fn<() => string[]>(),
  startGroup: jest.fn(),
  endGroup: jest.fn()
};
const useCpythonVersion = jest.fn(async () => ({
  impl: 'CPython',
  version: '3.13.1'
}));
const findPyPyVersion = jest.fn();
const findGraalPyVersion = jest.fn();
const restoreCache = jest.fn(async () => {});
const getCacheDistributor = jest.fn(() => ({restoreCache}));

jest.unstable_mockModule('@actions/core', () => core);
jest.unstable_mockModule('../src/find-python.js', () => ({useCpythonVersion}));
jest.unstable_mockModule('../src/find-pypy.js', () => ({findPyPyVersion}));
jest.unstable_mockModule('../src/find-graalpy.js', () => ({
  findGraalPyVersion
}));
jest.unstable_mockModule('../src/install-python.js', () => ({
  isMirrorCustomized: () => false
}));
jest.unstable_mockModule('../src/cache-distributions/cache-factory.js', () => ({
  getCacheDistributor
}));
jest.unstable_mockModule('../src/utils.js', () => ({
  IS_MAC: false,
  isCacheFeatureAvailable: () => true,
  logWarning: jest.fn(),
  getVersionInputFromFile: () => [],
  getVersionsInputFromPlainFile: () => []
}));

async function runSetup(versions: string[], debugBuild: boolean) {
  core.getMultilineInput.mockReturnValue(versions);
  core.getInput.mockImplementation(name => {
    if (name === 'architecture') return 'x64';
    if (name === 'cache') return 'pip';
    return '';
  });
  core.getBooleanInput.mockImplementation(
    name => name === 'windows-debug-build' && debugBuild
  );
  const completed = new Promise<void>(resolve => {
    core.setFailed.mockImplementation(() => resolve());
    core.info.mockImplementation(message => {
      if (message.startsWith('##[add-matcher]')) resolve();
    });
  });
  await jest.isolateModulesAsync(async () => {
    await import('../src/setup-python.js');
    await completed;
  });
}

describe('windows-debug-build input', () => {
  const toolCache = process.env.RUNNER_TOOL_CACHE;

  afterEach(() => {
    if (toolCache === undefined) delete process.env.RUNNER_TOOL_CACHE;
    else process.env.RUNNER_TOOL_CACHE = toolCache;
  });

  it.each([
    [true, '3.13.1-windows-debug'],
    [false, '3.13.1']
  ])(
    'uses the dependency cache identity for debug mode %s',
    async (debugBuild, identity) => {
      await runSetup(['3.13'], debugBuild);
      expect(core.setFailed).not.toHaveBeenCalled();
      expect(useCpythonVersion).toHaveBeenCalledWith(
        '3.13',
        'x64',
        false,
        false,
        false,
        false,
        debugBuild
      );
      expect(getCacheDistributor).toHaveBeenCalledWith(
        'pip',
        identity,
        undefined
      );
      expect(restoreCache).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    {versions: []},
    {versions: ['3.13', 'pypy3.10']},
    {versions: ['3.13', 'graalpy-24.1']}
  ])(
    'rejects $versions before installing anything in debug mode',
    async ({versions}) => {
      await runSetup(versions, true);
      expect(core.setFailed).toHaveBeenCalledWith(
        expect.stringContaining(
          'windows-debug-build requires at least one CPython version'
        )
      );
      expect(useCpythonVersion).not.toHaveBeenCalled();
      expect(findPyPyVersion).not.toHaveBeenCalled();
      expect(findGraalPyVersion).not.toHaveBeenCalled();
      expect(getCacheDistributor).not.toHaveBeenCalled();
    }
  );
});
