import {jest, describe, it, expect, beforeEach, afterEach} from '@jest/globals';
import {fileURLToPath} from 'url';
import * as io from '@actions/io';
import os from 'os';
import fs from 'fs';
import path from 'path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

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

// Mock @actions modules
jest.unstable_mockModule('@actions/core', () => ({
  info: jest.fn(),
  warning: jest.fn(),
  debug: jest.fn(),
  error: jest.fn(),
  notice: jest.fn(),
  setFailed: jest.fn(),
  setOutput: jest.fn(),
  getInput: jest.fn(),
  getBooleanInput: jest.fn(),
  getMultilineInput: jest.fn(),
  addPath: jest.fn(),
  exportVariable: jest.fn(),
  saveState: jest.fn(),
  getState: jest.fn(),
  setSecret: jest.fn(),
  isDebug: jest.fn(() => false),
  startGroup: jest.fn(),
  endGroup: jest.fn(),
  group: jest.fn((_name: string, fn: () => Promise<unknown>) => fn()),
  toPlatformPath: jest.fn((p: string) => p),
  toWin32Path: jest.fn((p: string) => p),
  toPosixPath: jest.fn((p: string) => p)
}));

const osModule = await import('os');
jest.unstable_mockModule('os', () => ({
  ...osModule,
  platform: () => os.platform()
}));

// Pre-import real @actions/tool-cache before any mocks
const realTc = await import('@actions/tool-cache');

jest.unstable_mockModule('@actions/tool-cache', () => ({
  ...realTc,
  find: jest.fn(realTc.find),
  getManifestFromRepo: jest.fn()
}));

const realExec = await import('@actions/exec');
jest.unstable_mockModule('@actions/exec', () => ({
  exec: jest.fn(),
  getExecOutput: jest.fn()
}));

// Pre-import real install-python AFTER all its dependency mocks are registered
// so it captures the mocked @actions/tool-cache, @actions/core, @actions/exec
const realInstaller = await import('../src/install-python.js');

// Mock local install-python module - keep real getManifest/findReleaseFromManifest
jest.unstable_mockModule('../src/install-python.js', () => ({
  ...realInstaller,
  installCpythonFromRelease: jest.fn()
}));

// Dynamic imports after mocking
const core = await import('@actions/core');
const exec = await import('@actions/exec');
const tc = await import('@actions/tool-cache');
const finder = await import('../src/find-python.js');
const installer = await import('../src/install-python.js');

import manifestData from './data/versions-manifest.json' with {type: 'json'};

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
  let platformFinder: typeof finder;
  let useCpythonVersion: typeof finder.useCpythonVersion;

  async function loadFinder(platform: NodeJS.Platform) {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', {
      ...descriptor,
      value: platform
    });
    try {
      await jest.isolateModulesAsync(async () => {
        platformFinder = await import('../src/find-python.js');
        ({useCpythonVersion} = platformFinder);
      });
    } finally {
      Object.defineProperty(process, 'platform', descriptor);
    }
  }

  function cachePython(arch: string, executable = 'python.exe') {
    const installDir = path.join(cacheDir, 'Python', version, arch);
    fs.mkdirSync(installDir, {recursive: true});
    fs.writeFileSync(`${installDir}.complete`, '');
    fs.writeFileSync(path.join(installDir, executable), '');
    return installDir;
  }

  beforeEach(async () => {
    cacheDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'setup-python badsyntax ')
    );
    process.env.RUNNER_TOOL_CACHE = cacheDir;
    await loadFinder('win32');
    jest.spyOn(os, 'platform').mockReturnValue('win32');
    jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    jest.mocked(core.getInput).mockReturnValue('');
    jest
      .mocked(tc.getManifestFromRepo)
      .mockResolvedValue([
        {...release, version: '3.13.2', files: [releaseFile]},
        release
      ]);
    jest
      .mocked(installer.installCpythonFromRelease)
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
        useCpythonVersion(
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
    await useCpythonVersion(version, 'x64', false, false, false, false, true);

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
      useCpythonVersion(version, 'x64', true, true, false, false, true)
    ).rejects.toThrow('No Windows x64 CPython debug build matched');
    expect(installer.installCpythonFromRelease).not.toHaveBeenCalled();
    expect(core.setOutput).not.toHaveBeenCalled();
    expect(core.addPath).not.toHaveBeenCalled();
  });

  it('rejects a debug cache entry without python.exe before changing the environment or publishing outputs', async () => {
    cachePython('x64-debug', 'python_d.exe');
    await expect(
      useCpythonVersion(version, 'x64', true, false, false, false, true)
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
      if (!windows) await loadFinder('linux');
      await expect(
        useCpythonVersion(spec, arch, true, true, false, freethreaded, debug)
      ).rejects.toThrow(message);
      expect(tc.getManifestFromRepo).not.toHaveBeenCalled();
    }
  );

  describe('standard-library precompilation', () => {
    const compiler = jest.mocked(exec.getExecOutput);

    function addStdlib(installDir: string) {
      const libDir = path.join(installDir, 'Lib');
      fs.mkdirSync(libDir);
      fs.writeFileSync(path.join(libDir, 'compileall.py'), '');
      return libDir;
    }

    function prepare(debug = false, precompile = true, checkLatest = false) {
      return platformFinder.prepareCpythonVersion(
        version,
        'x64',
        checkLatest,
        false,
        false,
        debug,
        precompile
      );
    }

    beforeEach(() => {
      compiler.mockResolvedValue({exitCode: 0, stdout: '', stderr: ''});
    });

    it.each([
      ['x64', false],
      ['x64-debug', true]
    ])(
      'precompiles a fresh %s installation with check-latest',
      async (arch, debug) => {
        jest
          .mocked(installer.installCpythonFromRelease)
          .mockImplementation(async ({files}) => {
            addStdlib(cachePython(files[0].arch));
          });
        const prepared = await prepare(debug, true, true);
        const installDir = path.join(cacheDir, 'Python', version, arch);
        const executable = path.join(installDir, 'python.exe');
        expect(tc.getManifestFromRepo).toHaveBeenCalled();
        expect(installer.installCpythonFromRelease).toHaveBeenCalledTimes(1);
        expect(compiler).toHaveBeenCalledWith(
          `"${executable}"`,
          [
            '-I',
            '-S',
            '-B',
            '-X',
            'utf8',
            '-c',
            expect.any(String),
            path.join(installDir, 'Lib')
          ],
          expect.objectContaining({cwd: installDir})
        );
        expect(core.setOutput).not.toHaveBeenCalled();

        await platformFinder.configureCpythonVersion(prepared, false);
        expect(core.setOutput).toHaveBeenCalledWith('python-path', executable);
        expect(core.setOutput).toHaveBeenCalledWith('python-version', version);
        expect(core.addPath).not.toHaveBeenCalled();
        expect(core.exportVariable).not.toHaveBeenCalled();
      }
    );

    it('can enable and then disable precompilation on a cached installation', async () => {
      const libDir = addStdlib(cachePython('x64'));
      const bytecode = path.join(
        libDir,
        '__pycache__',
        'compileall.cpython-313.opt-2.pyc'
      );
      compiler.mockImplementation(async () => {
        fs.mkdirSync(path.dirname(bytecode));
        fs.writeFileSync(bytecode, 'compiled bytecode');
        return {exitCode: 0, stdout: '', stderr: ''};
      });

      await prepare(false, false);
      expect(compiler).not.toHaveBeenCalled();
      expect(fs.existsSync(bytecode)).toBe(false);
      await prepare();
      await prepare(false, false);

      expect(compiler).toHaveBeenCalledTimes(1);
      expect(fs.readFileSync(bytecode, 'utf8')).toBe('compiled bytecode');
      expect(installer.installCpythonFromRelease).not.toHaveBeenCalled();
    });

    it.each([
      ['missing Lib', 'standard-library directory'],
      ['empty Lib', 'does not provide compileall.py'],
      ['linked Lib', 'standard-library directory'],
      ['missing python.exe', 'regular Python executable']
    ])('fails before running Python for %s', async (fixture, message) => {
      const installDir = cachePython(
        'x64',
        fixture === 'missing python.exe' ? 'python_d.exe' : 'python.exe'
      );
      if (fixture === 'empty Lib') {
        fs.mkdirSync(path.join(installDir, 'Lib'));
      } else if (fixture === 'linked Lib') {
        const target = addStdlib(cachePython('x64-debug'));
        fs.symlinkSync(target, path.join(installDir, 'Lib'), 'junction');
      }

      await expect(prepare()).rejects.toThrow(message);
      expect(compiler).not.toHaveBeenCalled();
      expect(core.setOutput).not.toHaveBeenCalled();
    });

    it('preserves compiler diagnostics and the installation on failure', async () => {
      const installDir = cachePython('x64');
      addStdlib(installDir);
      compiler.mockResolvedValue({
        exitCode: 1,
        stdout: 'Could not precompile compileall.py.',
        stderr: 'PermissionError: Access is denied'
      });

      await expect(prepare()).rejects.toThrow(
        /exit code 1[\s\S]+Could not precompile compileall\.py[\s\S]+PermissionError: Access is denied/
      );
      expect(core.setOutput).not.toHaveBeenCalled();
      expect(core.addPath).not.toHaveBeenCalled();
      expect(fs.existsSync(`${installDir}.complete`)).toBe(true);
    });

    describe('compiler fixture exclusions', () => {
      const python = process.platform === 'win32' ? 'python' : 'python3';
      let libDir: string;

      function writeSource(relativePath: string, source: string) {
        const file = path.join(libDir, relativePath);
        fs.mkdirSync(path.dirname(file), {recursive: true});
        fs.writeFileSync(file, source);
        return file;
      }

      function linkOutside(link: string) {
        const outside = path.join(cacheDir, 'outside');
        fs.mkdirSync(outside);
        fs.symlinkSync(outside, link, 'junction');
        return outside;
      }

      beforeEach(() => {
        libDir = addStdlib(cachePython('x64'));
        compiler.mockImplementation((_, args = [], options) => {
          const [script, selectedLib] = args.slice(-2);
          // Give the embedded compiler a disposable Lib tree and real compileall.
          const fixture = `
import shutil
import sys
import sysconfig
from pathlib import Path

lib = Path(sys.argv[1])
stdlib = Path(sysconfig.get_path("stdlib"))
shutil.copyfile(stdlib / "compileall.py", lib / "compileall.py")
(lib / "encodings").mkdir()
shutil.copyfile(stdlib / "encodings" / "__init__.py", lib / "encodings" / "__init__.py")
sys.path.insert(0, str(lib))
get_path = sysconfig.get_path
sysconfig.get_path = lambda name: str(lib) if name == "stdlib" else get_path(name)
`;
          return realExec.getExecOutput(
            python,
            [...args.slice(0, -2), fixture + script, selectedLib],
            options
          );
        });
      });

      it('skips nested invalid fixtures and compiles neighboring modules at all levels', async () => {
        const data = 'test/test_lazy_import/data';
        const excluded = [
          writeSource(
            `${data}/badsyntax/lazy_class_body.py`,
            'class Fixture:\n    lazy import json\n'
          ),
          ...[
            `${data}/Bad_Coding/invalid.py`,
            `${data}/PY2_fixtures/invalid.py`,
            'test/BAD_CODING_fixture.py',
            'test/BadSyntax_fixture.py',
            'test/PY2_fixture.py',
            'Site-Packages/dependency.py',
            'venv/Scripts/template.py',
            '__pycache__/invalid.py'
          ].map(file => writeSource(file, 'invalid = (\n'))
        ];
        const outside = linkOutside(path.join(libDir, 'linked_sources'));
        fs.writeFileSync(path.join(outside, 'invalid.py'), 'invalid = (\n');
        const valid = writeSource(
          `${data}/valid/neighbor.py`,
          '"""docstring marker"""\nassert False, "assert marker"\n'
        );

        await prepare();

        for (const file of excluded) {
          expect(
            fs.existsSync(path.join(path.dirname(file), '__pycache__'))
          ).toBe(false);
        }
        expect(fs.readdirSync(outside)).toEqual(['invalid.py']);
        const verifyBytecode = `
from importlib.machinery import SourcelessFileLoader
from importlib.util import cache_from_source
import sys

for level in (0, 1, 2):
    cache = cache_from_source(sys.argv[1], optimization=level or "")
    code = SourcelessFileLoader("neighbor", cache).get_code("neighbor")
    assert ("assert marker" in code.co_consts) == (level == 0)
    assert ("docstring marker" in code.co_consts) == (level < 2)
`;
        const {exitCode, stderr} = await realExec.getExecOutput(
          python,
          ['-I', '-S', '-B', '-c', verifyBytecode, valid],
          {silent: true, ignoreReturnCode: true}
        );
        expect({exitCode, stderr}).toEqual({exitCode: 0, stderr: ''});
      });

      it('still reports a syntax error outside the excluded locations', async () => {
        writeSource('test/ordinary/broken_module.py', 'invalid = (\n');

        await expect(prepare()).rejects.toThrow(
          /Error compiling .*broken_module\.py[\s\S]+SyntaxError[\s\S]+Could not precompile .*broken_module\.py at optimization level 0/
        );
      });

      it('still rejects a linked bytecode destination', async () => {
        const source = writeSource('test/ordinary/module.py', 'value = 1\n');
        const destination = path.join(path.dirname(source), '__pycache__');
        const outside = linkOutside(destination);

        await expect(prepare()).rejects.toThrow(
          /Unsafe bytecode directory: .*ordinary[/\\]__pycache__/
        );
        expect(fs.readdirSync(outside)).toEqual([]);
      });
    });

    it.each([
      ['linux', 'x64', [version], false, 'requires Windows'],
      ['win32', 'arm64', [version], false, 'architecture x64'],
      ['win32', 'x64', [version], true, 'free-threaded'],
      ['win32', 'x64', [version, '3.14t'], false, 'free-threaded'],
      ['win32', 'x64', [version, '3.8'], false, 'CPython 3.9 or later']
    ] as const)(
      'rejects unsupported precompilation requests (%s, %s, %s, %s)',
      async (platform, arch, versions, freethreaded, message) => {
        if (platform !== 'win32') await loadFinder(platform);
        expect(() =>
          platformFinder.validateWindowsPrecompileRequest(
            [...versions],
            arch,
            freethreaded,
            false
          )
        ).toThrow(message);
        expect(installer.installCpythonFromRelease).not.toHaveBeenCalled();
      }
    );

    it('does not install an unsupported manifest match for a broad version range', async () => {
      jest
        .mocked(tc.getManifestFromRepo)
        .mockResolvedValue([{...release, version: '3.8.20'}]);
      await expect(
        platformFinder.prepareCpythonVersion(
          '3',
          'x64',
          true,
          false,
          false,
          false,
          true
        )
      ).rejects.toThrow("requires CPython 3.9 or later; resolved '3.8.20'");
      expect(installer.installCpythonFromRelease).not.toHaveBeenCalled();
    });
  });
});

describe('Finder tests', () => {
  let writeSpy: jest.SpiedFunction<typeof process.stdout.write>;
  let spyCoreAddPath: jest.Mock;
  let spyCoreExportVariable: jest.Mock;
  const env = process.env;

  beforeEach(() => {
    writeSpy = jest.spyOn(process.stdout, 'write');
    writeSpy.mockImplementation(() => true);
    process.env = {...env};
    spyCoreAddPath = core.addPath as jest.Mock;
    spyCoreExportVariable = core.exportVariable as jest.Mock;
    // Restore real tc.find default (cleared by jest.resetAllMocks)
    (tc.find as jest.Mock).mockImplementation(realTc.find as any);
  });

  afterEach(() => {
    jest.resetAllMocks();
    jest.clearAllMocks();
    jest.restoreAllMocks();
    process.env = env;
  });

  it('Finds Python if it is installed', async () => {
    const getBooleanInputSpy = core.getBooleanInput as jest.Mock;
    getBooleanInputSpy.mockImplementation(() => false);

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
    const findSpy = tc.getManifestFromRepo as jest.Mock;
    findSpy.mockImplementation(() => manifestData);

    const getBooleanInputSpy = core.getBooleanInput as jest.Mock;
    getBooleanInputSpy.mockImplementation(() => false);

    const installSpy = installer.installCpythonFromRelease as jest.Mock;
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
    const findSpy = tc.getManifestFromRepo as jest.Mock;
    findSpy.mockImplementation(() => manifestData);

    const getBooleanInputSpy = core.getBooleanInput as jest.Mock;
    getBooleanInputSpy.mockImplementation(() => false);

    const installSpy = installer.installCpythonFromRelease as jest.Mock;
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
    const findSpy = tc.getManifestFromRepo as jest.Mock;
    findSpy.mockImplementation(() => manifestData);

    const getBooleanInputSpy = core.getBooleanInput as jest.Mock;
    getBooleanInputSpy.mockImplementation(() => true);

    const cnSpy = jest.spyOn(process.stdout, 'write');
    cnSpy.mockImplementation(() => true);

    const addPathSpy = core.addPath as jest.Mock;
    addPathSpy.mockImplementation(() => null);

    const infoSpy = core.info as jest.Mock;
    infoSpy.mockImplementation(() => {});

    const debugSpy = core.debug as jest.Mock;
    debugSpy.mockImplementation(() => {});

    const pythonDir: string = path.join(toolDir, 'Python', '1.2.2', 'x64');
    const expPath: string = path.join(toolDir, 'Python', '1.2.3', 'x64');

    const installSpy = installer.installCpythonFromRelease as jest.Mock;
    installSpy.mockImplementation(async () => {
      await io.mkdirP(expPath);
      fs.writeFileSync(`${expPath}.complete`, 'hello');
    });

    const tcFindSpy = tc.find as jest.Mock;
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
    const findSpy = tc.getManifestFromRepo as jest.Mock;
    findSpy.mockImplementation(() => manifestData);

    const installSpy = installer.installCpythonFromRelease as jest.Mock;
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
    const findSpy = tc.getManifestFromRepo as jest.Mock;
    findSpy.mockImplementation(() => manifestData);

    const installSpy = installer.installCpythonFromRelease as jest.Mock;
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
