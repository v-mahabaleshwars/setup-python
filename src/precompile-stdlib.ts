import * as core from '@actions/core';
import * as exec from '@actions/exec';
import * as fs from 'fs';
import * as path from 'path';

// Walk the tree ourselves: compileall's recursive walk can descend into
// Windows junctions. -B prevents imports by this program from writing bytecode.
const compiler = String.raw`
import stat
import struct
import sys
import sysconfig
from importlib.util import MAGIC_NUMBER, cache_from_source, source_hash
from pathlib import Path

def is_link(entry):
    return stat.S_ISLNK(entry.st_mode) or (
        getattr(entry, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )

def entry_at(path):
    try:
        return path.lstat()
    except FileNotFoundError:
        return None

def is_current(cache, source, source_entry):
    entry = entry_at(cache)
    if entry is None:
        return False
    if is_link(entry) or not stat.S_ISREG(entry.st_mode):
        raise SystemExit(f"Unsafe bytecode file: {cache}")
    with cache.open("rb") as file:
        header = file.read(17)
    if len(header) < 17 or header[:4] != MAGIC_NUMBER:
        return False
    flags = int.from_bytes(header[4:8], "little")
    if flags == 0:
        return header[8:16] == struct.pack(
            "<II", int(source_entry.st_mtime) & 0xFFFFFFFF, source_entry.st_size & 0xFFFFFFFF
        )
    return flags in (1, 3) and header[8:16] == source_hash(source.read_bytes())

lib = Path(sys.argv[1])
if is_link(lib.lstat()) or is_link(lib.parent.lstat()):
    raise SystemExit(f"The standard library must not be a link or junction: {lib}")
lib = lib.resolve(strict=True)
if sys.implementation.name != "cpython" or sys.version_info[:2] < (3, 9):
    raise SystemExit("Standard-library precompilation requires CPython 3.9 or later.")
if sysconfig.get_config_var("Py_GIL_DISABLED"):
    raise SystemExit("Standard-library precompilation does not support free-threaded CPython.")
if Path(sysconfig.get_path("stdlib")).resolve() != lib or sys.pycache_prefix is not None:
    raise SystemExit(f"The selected interpreter does not use {lib} for its standard library and bytecode.")

import compileall

if Path(compileall.__file__).resolve() != lib / "compileall.py":
    raise SystemExit(f"The selected standard library does not provide compileall.py: {lib}")

samples = {lib / "compileall.py", lib / "encodings" / "__init__.py"}
pending = [lib]
while pending:
    directory = pending.pop()
    cache_dir = directory / "__pycache__"
    for source in directory.iterdir():
        name = source.name.lower()
        if (
            name in ("site-packages", "__pycache__")
            or (name == "scripts" and directory.name.lower() == "venv")
            or any(pattern in name for pattern in ("bad_coding", "badsyntax", "py2_"))
        ):
            continue
        source_entry = source.lstat()
        if is_link(source_entry):
            continue
        if stat.S_ISDIR(source_entry.st_mode):
            pending.append(source)
            continue
        if not stat.S_ISREG(source_entry.st_mode) or source.suffix != ".py":
            continue
        cache_entry = entry_at(cache_dir)
        if cache_entry is not None and (is_link(cache_entry) or not stat.S_ISDIR(cache_entry.st_mode)):
            raise SystemExit(f"Unsafe bytecode directory: {cache_dir}")
        for level in (0, 1, 2):
            cache = Path(cache_from_source(source, optimization=level or ""))
            if not is_current(cache, source, source_entry):
                if not compileall.compile_file(source, optimize=level, quiet=1, force=True):
                    raise SystemExit(f"Could not precompile {source} at optimization level {level}.")
                if not is_current(cache, source, source_entry):
                    raise SystemExit(f"Missing or invalid bytecode: {cache}")
        samples.discard(source)

if samples:
    raise SystemExit("Could not verify standard-library bytecode for: " + ", ".join(map(str, sorted(samples))))
`;

export async function precompileWindowsStdlib(pythonPath: string) {
  const executable = path.resolve(pythonPath);
  const installDir = path.dirname(executable);
  const libDir = path.join(installDir, 'Lib');
  if (!fs.lstatSync(executable, {throwIfNoEntry: false})?.isFile()) {
    throw new Error(
      `windows-precompile-stdlib requires a regular Python executable: ${executable}`
    );
  }
  if (
    !fs.lstatSync(installDir).isDirectory() ||
    !fs.lstatSync(libDir, {throwIfNoEntry: false})?.isDirectory()
  ) {
    throw new Error(
      `windows-precompile-stdlib requires a standard-library directory inside the installation: ${libDir}`
    );
  }
  if (
    !fs
      .lstatSync(path.join(libDir, 'compileall.py'), {throwIfNoEntry: false})
      ?.isFile()
  ) {
    throw new Error(
      `The selected Python standard library does not provide compileall.py: ${libDir}`
    );
  }

  core.info(`Precompiling Python standard library: ${libDir}`);
  core.info('Optimization levels: 0, 1, 2');
  const {exitCode, stdout, stderr} = await exec.getExecOutput(
    `"${executable}"`,
    ['-I', '-S', '-B', '-X', 'utf8', '-c', compiler, libDir],
    {cwd: installDir, silent: true, ignoreReturnCode: true}
  );
  if (exitCode !== 0) {
    const diagnostics = [stdout.trim(), stderr.trim()].filter(Boolean);
    throw new Error(
      [
        `Standard-library precompilation failed for ${executable} (exit code ${exitCode}).`,
        ...diagnostics
      ].join('\n')
    );
  }
}
