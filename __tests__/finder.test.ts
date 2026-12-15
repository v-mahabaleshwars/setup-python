import * as io from '@actions/io';
import os from 'os';
import fs from 'fs';
import path from 'path';

const toolDir = path.join(
  __dirname,
  'runner',
  path.join(Math.random().toString(36).substring(7)),
  'tools'
);
const tempDir = path.join(
  __dirname,
  'runner',
  path.join(Math.random().toString(36).substring(7)),
  'temp'
);

process.env['RUNNER_TOOL_CACHE'] = toolDir;
process.env['RUNNER_TEMP'] = tempDir;

import * as tc from '@actions/tool-cache';
import * as core from '@actions/core';
import * as finder from '../src/find-python';
import * as installer from '../src/install-python';
import * as utils from '../src/utils';

import manifestData from './data/versions-manifest.json';

describe('Windows x64 CPython debug builds', () => {
  const version = '3.13.1';
  const releaseFile = {
    arch: 'x64',
    platform: 'win32',
    filename: 'python-release.zip',
    download_url: 'https://example.com/python-release.zip'
  };
  const debugFile = {
    ...releaseFile,
    arch: 'x64-debug',
    filename: 'python-debug.zip',
    download_url: 'https://example.com/python-debug.zip'
  };
  const release = {
    version,
    stable: true,
    release_url: 'https://example.com/python',
    files: [releaseFile, debugFile]
  };
  const previousToolCache = process.env.RUNNER_TOOL_CACHE;
  let cacheDir: string;

  function cachePython(arch: string, executable = 'python.exe') {
    const installDir = path.join(cacheDir, 'Python', version, arch);
    fs.mkdirSync(installDir, {recursive: true});
    fs.writeFileSync(`${installDir}.complete`, '');
    fs.writeFileSync(path.join(installDir, executable), '');
    return installDir;
  }

  beforeEach(() => {
    cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-python-debug-'));
    process.env.RUNNER_TOOL_CACHE = cacheDir;
    jest.replaceProperty(utils, 'IS_WINDOWS', true);
    jest.replaceProperty(utils, 'IS_LINUX', false);
    jest.spyOn(os, 'platform').mockReturnValue('win32');
    jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    jest.spyOn(core, 'getInput').mockReturnValue('');
    jest.spyOn(core, 'setOutput').mockImplementation(() => {});
    jest.spyOn(core, 'addPath').mockImplementation(() => {});
    jest.spyOn(core, 'exportVariable').mockImplementation(() => {});
    jest
      .spyOn(tc, 'getManifestFromRepo')
      .mockResolvedValue([
        {...release, version: '3.13.2', files: [releaseFile]},
        release
      ]);
    jest
      .spyOn(installer, 'installCpythonFromRelease')
      .mockImplementation(async ({files}) => {
        cachePython(files[0].arch);
      });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env.RUNNER_TOOL_CACHE = previousToolCache;
    fs.rmSync(cacheDir, {recursive: true});
  });

  it.each([
    ['release then debug', [false, true]],
    ['debug then release', [true, false]]
  ])('selects separate packages and caches: %s', async (_order, modes) => {
    for (const debug of modes) {
      const file = debug ? debugFile : releaseFile;
      const installDir = path.join(cacheDir, 'Python', version, file.arch);
      await expect(
        finder.useCpythonVersion(
          debug ? '3.13' : version,
          'x64',
          true,
          true,
          false,
          false,
          debug
        )
      ).resolves.toEqual({impl: 'CPython', version});
      expect(installer.installCpythonFromRelease).toHaveBeenLastCalledWith({
        ...release,
        files: [file]
      });
      expect(core.setOutput).toHaveBeenCalledWith(
        'python-path',
        path.join(installDir, 'python.exe')
      );
      expect(core.setOutput).toHaveBeenCalledWith('python-version', version);
      expect(core.addPath).toHaveBeenCalledWith(installDir);
      jest.mocked(core.setOutput).mockClear();
      jest.mocked(core.addPath).mockClear();
    }
    expect(installer.installCpythonFromRelease).toHaveBeenCalledTimes(2);
  });

  it('uses a warm debug cache without a download or environment updates', async () => {
    cachePython('x64');
    const installDir = cachePython('x64-debug');
    await finder.useCpythonVersion(
      version,
      'x64',
      false,
      false,
      false,
      false,
      true
    );

    expect(tc.getManifestFromRepo).not.toHaveBeenCalled();
    expect(installer.installCpythonFromRelease).not.toHaveBeenCalled();
    expect(core.setOutput).toHaveBeenCalledWith(
      'python-path',
      path.join(installDir, 'python.exe')
    );
    expect(core.addPath).not.toHaveBeenCalled();
    expect(core.exportVariable).not.toHaveBeenCalled();
  });

  it('does not fall back to a release package or a warm release cache', async () => {
    cachePython('x64');
    jest
      .mocked(tc.getManifestFromRepo)
      .mockResolvedValue([{...release, files: [releaseFile]}]);
    await expect(
      finder.useCpythonVersion(version, 'x64', true, true, false, false, true)
    ).rejects.toThrow('No Windows x64 CPython debug build matched');
    expect(installer.installCpythonFromRelease).not.toHaveBeenCalled();
    expect(core.setOutput).not.toHaveBeenCalled();
    expect(core.addPath).not.toHaveBeenCalled();
  });

  it('rejects a debug cache entry without python.exe before changing the environment or publishing outputs', async () => {
    cachePython('x64-debug', 'python_d.exe');
    await expect(
      finder.useCpythonVersion(version, 'x64', true, false, false, false, true)
    ).rejects.toThrow(/debug build is missing .*python\.exe/);
    expect(core.addPath).not.toHaveBeenCalled();
    expect(core.exportVariable).not.toHaveBeenCalled();
    expect(core.setOutput).not.toHaveBeenCalled();
  });

  it.each([
    [false, 'x64', version, false, true, 'requires Windows'],
    [true, 'arm64', version, false, true, 'architecture x64'],
    [true, 'x64', version, true, true, 'does not support free-threaded'],
    [true, 'x64', '3.13t', false, true, 'does not support free-threaded'],
    [true, 'x64-debug', version, false, false, 'windows-debug-build: true']
  ])(
    'rejects unsupported requests (%s, %s, %s, %s, %s)',
    async (windows, arch, spec, freethreaded, debug, message) => {
      jest.replaceProperty(utils, 'IS_WINDOWS', windows);
      await expect(
        finder.useCpythonVersion(
          spec,
          arch,
          true,
          true,
          false,
          freethreaded,
          debug
        )
      ).rejects.toThrow(message);
      expect(tc.getManifestFromRepo).not.toHaveBeenCalled();
    }
  );
});

describe('Finder tests', () => {
  let writeSpy: jest.SpyInstance;
  let spyCoreAddPath: jest.SpyInstance;
  let spyCoreExportVariable: jest.SpyInstance;
  const env = process.env;

  beforeEach(() => {
    writeSpy = jest.spyOn(process.stdout, 'write');
    writeSpy.mockImplementation(() => {});
    jest.resetModules();
    process.env = {...env};
    spyCoreAddPath = jest.spyOn(core, 'addPath');
    spyCoreExportVariable = jest.spyOn(core, 'exportVariable');
  });

  afterEach(() => {
    jest.resetAllMocks();
    jest.clearAllMocks();
    jest.restoreAllMocks();
    process.env = env;
  });

  it('Finds Python if it is installed', async () => {
    const getBooleanInputSpy = jest.spyOn(core, 'getBooleanInput');
    getBooleanInputSpy.mockImplementation(input => false);

    const pythonDir: string = path.join(toolDir, 'Python', '3.0.0', 'x64');
    await io.mkdirP(pythonDir);
    fs.writeFileSync(`${pythonDir}.complete`, 'hello');
    // This will throw if it doesn't find it in the cache and in the manifest (because no such version exists)
    await finder.useCpythonVersion('3.x', 'x64', true, false, false, false);
    expect(spyCoreAddPath).toHaveBeenCalled();
    expect(spyCoreExportVariable).toHaveBeenCalledWith(
      'pythonLocation',
      expect.anything()
    );
    expect(spyCoreExportVariable).toHaveBeenCalledWith(
      'PKG_CONFIG_PATH',
      expect.anything()
    );
  });

  it('Finds Python if it is installed without environment update', async () => {
    const pythonDir: string = path.join(toolDir, 'Python', '3.0.0', 'x64');
    await io.mkdirP(pythonDir);
    fs.writeFileSync(`${pythonDir}.complete`, 'hello');
    // This will throw if it doesn't find it in the cache and in the manifest (because no such version exists)
    await finder.useCpythonVersion('3.x', 'x64', false, false, false, false);
    expect(spyCoreAddPath).not.toHaveBeenCalled();
    expect(spyCoreExportVariable).not.toHaveBeenCalled();
  });

  it('Finds stable Python version if it is not installed, but exists in the manifest', async () => {
    const findSpy: jest.SpyInstance = jest.spyOn(tc, 'getManifestFromRepo');
    findSpy.mockImplementation(() => <tc.IToolRelease[]>manifestData);

    const getBooleanInputSpy = jest.spyOn(core, 'getBooleanInput');
    getBooleanInputSpy.mockImplementation(input => false);

    const installSpy: jest.SpyInstance = jest.spyOn(
      installer,
      'installCpythonFromRelease'
    );
    installSpy.mockImplementation(async () => {
      const pythonDir: string = path.join(toolDir, 'Python', '1.2.3', 'x64');
      await io.mkdirP(pythonDir);
      fs.writeFileSync(`${pythonDir}.complete`, 'hello');
    });
    // This will throw if it doesn't find it in the cache and in the manifest (because no such version exists)
    await expect(
      finder.useCpythonVersion('1.2.3', 'x64', true, false, false, false)
    ).resolves.toEqual({
      impl: 'CPython',
      version: '1.2.3'
    });
    expect(spyCoreAddPath).toHaveBeenCalled();
    expect(spyCoreExportVariable).toHaveBeenCalledWith(
      'pythonLocation',
      expect.anything()
    );
    expect(spyCoreExportVariable).toHaveBeenCalledWith(
      'PKG_CONFIG_PATH',
      expect.anything()
    );
  });

  it('Finds pre-release Python version in the manifest', async () => {
    const findSpy: jest.SpyInstance = jest.spyOn(tc, 'getManifestFromRepo');
    findSpy.mockImplementation(() => <tc.IToolRelease[]>manifestData);

    const getBooleanInputSpy = jest.spyOn(core, 'getBooleanInput');
    getBooleanInputSpy.mockImplementation(input => false);

    const installSpy: jest.SpyInstance = jest.spyOn(
      installer,
      'installCpythonFromRelease'
    );
    installSpy.mockImplementation(async () => {
      const pythonDir: string = path.join(
        toolDir,
        'Python',
        '1.2.4-beta.2',
        'x64'
      );
      await io.mkdirP(pythonDir);
      fs.writeFileSync(`${pythonDir}.complete`, 'hello');
    });
    // This will throw if it doesn't find it in the manifest (because no such version exists)
    await expect(
      finder.useCpythonVersion(
        '1.2.4-beta.2',
        'x64',
        false,
        false,
        false,
        false
      )
    ).resolves.toEqual({
      impl: 'CPython',
      version: '1.2.4-beta.2'
    });
  });

  it('Check-latest true, finds the latest version in the manifest', async () => {
    const findSpy: jest.SpyInstance = jest.spyOn(tc, 'getManifestFromRepo');
    findSpy.mockImplementation(() => <tc.IToolRelease[]>manifestData);

    const getBooleanInputSpy = jest.spyOn(core, 'getBooleanInput');
    getBooleanInputSpy.mockImplementation(input => true);

    const cnSpy: jest.SpyInstance = jest.spyOn(process.stdout, 'write');
    cnSpy.mockImplementation(line => {
      // uncomment to debug
      // process.stderr.write('write:' + line + '\n');
    });

    const addPathSpy: jest.SpyInstance = jest.spyOn(core, 'addPath');
    addPathSpy.mockImplementation(() => null);

    const infoSpy: jest.SpyInstance = jest.spyOn(core, 'info');
    infoSpy.mockImplementation(() => {});

    const debugSpy: jest.SpyInstance = jest.spyOn(core, 'debug');
    debugSpy.mockImplementation(() => {});

    const pythonDir: string = path.join(toolDir, 'Python', '1.2.2', 'x64');
    const expPath: string = path.join(toolDir, 'Python', '1.2.3', 'x64');

    const installSpy: jest.SpyInstance = jest.spyOn(
      installer,
      'installCpythonFromRelease'
    );
    installSpy.mockImplementation(async () => {
      await io.mkdirP(expPath);
      fs.writeFileSync(`${expPath}.complete`, 'hello');
    });

    const tcFindSpy: jest.SpyInstance = jest.spyOn(tc, 'find');
    tcFindSpy
      .mockImplementationOnce(() => '')
      .mockImplementationOnce(() => expPath);

    await io.mkdirP(pythonDir);
    await io.rmRF(path.join(toolDir, 'Python', '1.2.3'));

    fs.writeFileSync(`${pythonDir}.complete`, 'hello');
    // This will throw if it doesn't find it in the cache and in the manifest (because no such version exists)
    await finder.useCpythonVersion('1.2', 'x64', true, true, false, false);

    expect(infoSpy).toHaveBeenCalledWith("Resolved as '1.2.3'");
    expect(infoSpy).toHaveBeenCalledWith(
      'Version 1.2.3 was not found in the local cache'
    );
    expect(infoSpy).toHaveBeenCalledWith(
      'Version 1.2.3 is available for downloading'
    );
    expect(installSpy).toHaveBeenCalled();
    expect(addPathSpy).toHaveBeenCalledWith(expPath);
    await finder.useCpythonVersion(
      '1.2.4-beta.2',
      'x64',
      false,
      true,
      false,
      false
    );
    expect(spyCoreAddPath).toHaveBeenCalled();
    expect(spyCoreExportVariable).toHaveBeenCalledWith(
      'pythonLocation',
      expect.anything()
    );
    expect(spyCoreExportVariable).toHaveBeenCalledWith(
      'PKG_CONFIG_PATH',
      expect.anything()
    );
  });

  it('Finds stable Python version if it is not installed, but exists in the manifest, skipping newer pre-release', async () => {
    const findSpy: jest.SpyInstance = jest.spyOn(tc, 'getManifestFromRepo');
    findSpy.mockImplementation(() => <tc.IToolRelease[]>manifestData);

    const installSpy: jest.SpyInstance = jest.spyOn(
      installer,
      'installCpythonFromRelease'
    );
    installSpy.mockImplementation(async () => {
      const pythonDir: string = path.join(toolDir, 'Python', '1.2.3', 'x64');
      await io.mkdirP(pythonDir);
      fs.writeFileSync(`${pythonDir}.complete`, 'hello');
    });
    // This will throw if it doesn't find it in the cache and in the manifest (because no such version exists)
    await expect(
      finder.useCpythonVersion('1.2', 'x64', false, false, false, false)
    ).resolves.toEqual({
      impl: 'CPython',
      version: '1.2.3'
    });
  });

  it('Finds Python version if it is not installed, but exists in the manifest, pre-release fallback', async () => {
    const findSpy: jest.SpyInstance = jest.spyOn(tc, 'getManifestFromRepo');
    findSpy.mockImplementation(() => <tc.IToolRelease[]>manifestData);

    const installSpy: jest.SpyInstance = jest.spyOn(
      installer,
      'installCpythonFromRelease'
    );
    installSpy.mockImplementation(async () => {
      const pythonDir: string = path.join(
        toolDir,
        'Python',
        '1.1.0-beta.2',
        'x64'
      );
      await io.mkdirP(pythonDir);
      fs.writeFileSync(`${pythonDir}.complete`, 'hello');
    });
    // This will throw if it doesn't find it in the cache and in the manifest (because no such version exists)
    await expect(
      finder.useCpythonVersion('1.1', 'x64', false, false, false, false)
    ).rejects.toThrow();
    await expect(
      finder.useCpythonVersion('1.1', 'x64', false, false, true, false)
    ).resolves.toEqual({
      impl: 'CPython',
      version: '1.1.0-beta.2'
    });
    // Check 1.1.0 version specifier does not fallback to '1.1.0-beta.2'
    await expect(
      finder.useCpythonVersion('1.1.0', 'x64', false, false, true, false)
    ).rejects.toThrow();
  });

  it('Errors if Python is not installed', async () => {
    // This will throw if it doesn't find it in the cache and in the manifest (because no such version exists)
    let thrown = false;
    try {
      await finder.useCpythonVersion(
        '3.300000',
        'x64',
        true,
        false,
        false,
        false
      );
    } catch {
      thrown = true;
    }
    expect(thrown).toBeTruthy();
    expect(spyCoreAddPath).not.toHaveBeenCalled();
    expect(spyCoreExportVariable).not.toHaveBeenCalled();
  });
});
