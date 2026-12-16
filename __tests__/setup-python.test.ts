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
const validateWindowsPrecompileRequest = jest.fn();
const prepared = {
  installDir: 'C:/Python/3.13.1/x64',
  pythonPath: 'C:/Python/3.13.1/x64/python.exe',
  architecture: 'x64',
  freethreaded: false
};
const prepareCpythonVersion = jest
  .fn<typeof import('../src/find-python.js').prepareCpythonVersion>()
  .mockResolvedValue(prepared);
const configureCpythonVersion = jest.fn(async () => ({
  impl: 'CPython',
  version: '3.13.1'
}));

jest.unstable_mockModule('@actions/core', () => core);
jest.unstable_mockModule('../src/find-python.js', () => ({
  useCpythonVersion,
  validateWindowsPrecompileRequest,
  prepareCpythonVersion,
  configureCpythonVersion
}));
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

async function runSetup(
  versions: string[],
  debugBuild: boolean,
  precompileStdlib?: boolean
) {
  core.getMultilineInput.mockReturnValue(versions);
  core.getInput.mockImplementation(name => {
    if (name === 'architecture') return 'x64';
    if (name === 'cache') return 'pip';
    return '';
  });
  core.getBooleanInput.mockImplementation(name => {
    if (name === 'windows-debug-build') return debugBuild;
    if (name === 'windows-precompile-stdlib') return precompileStdlib ?? false;
    return false;
  });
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

describe('Windows CPython inputs', () => {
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
      expect(prepareCpythonVersion).not.toHaveBeenCalled();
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

  it('does not precompile when explicitly disabled', async () => {
    await runSetup(['3.13'], false, false);
    expect(useCpythonVersion).toHaveBeenCalledTimes(1);
    expect(prepareCpythonVersion).not.toHaveBeenCalled();
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it.each([
    [false, '3.13.1'],
    [true, '3.13.1-windows-debug']
  ])(
    'precompiles independently of debug mode %s',
    async (debug, cacheVersion) => {
      await runSetup(['3.13'], debug, true);
      expect(prepareCpythonVersion).toHaveBeenCalledWith(
        '3.13',
        'x64',
        false,
        false,
        false,
        debug,
        true
      );
      expect(configureCpythonVersion).toHaveBeenCalledWith(prepared, false);
      expect(getCacheDistributor).toHaveBeenCalledWith(
        'pip',
        cacheVersion,
        undefined
      );
      expect(core.setFailed).not.toHaveBeenCalled();
    }
  );

  it.each([
    {versions: []},
    {versions: ['3.14', 'pypy3.10']},
    {versions: ['3.14', 'graalpy-24.1']}
  ])(
    'rejects precompilation for $versions before installing',
    async ({versions}) => {
      await runSetup(versions, false, true);
      expect(core.setFailed).toHaveBeenCalledWith(
        expect.stringContaining(
          'windows-precompile-stdlib requires at least one CPython version'
        )
      );
      expect(prepareCpythonVersion).not.toHaveBeenCalled();
      expect(useCpythonVersion).not.toHaveBeenCalled();
      expect(findPyPyVersion).not.toHaveBeenCalled();
      expect(findGraalPyVersion).not.toHaveBeenCalled();
    }
  );

  it('prepares all requested versions before publishing outputs', async () => {
    const versions = ['3.13', '3.14'];
    await runSetup(versions, false, true);
    expect(validateWindowsPrecompileRequest).toHaveBeenCalledWith(
      versions,
      'x64',
      false,
      false
    );
    expect(
      prepareCpythonVersion.mock.calls.map(([version]) => version)
    ).toEqual(versions);
    expect(configureCpythonVersion).toHaveBeenCalledTimes(2);
    expect(prepareCpythonVersion.mock.invocationCallOrder[1]).toBeLessThan(
      configureCpythonVersion.mock.invocationCallOrder[0]
    );
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('does not report success, publish outputs, or cache dependencies when a later compilation fails', async () => {
    prepareCpythonVersion
      .mockResolvedValueOnce(prepared)
      .mockRejectedValueOnce(
        new Error('Could not generate requested bytecode')
      );
    await runSetup(['3.13', '3.14'], false, true);

    expect(core.setFailed).toHaveBeenCalledWith(
      'Could not generate requested bytecode'
    );
    expect(configureCpythonVersion).not.toHaveBeenCalled();
    expect(getCacheDistributor).not.toHaveBeenCalled();
    expect(core.info).not.toHaveBeenCalledWith(
      expect.stringMatching(/success/i)
    );
  });
});
