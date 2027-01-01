import {execFile, spawn, type ChildProcess, type SpawnOptions} from 'node:child_process';
import {promisify} from 'node:util';

/**
 * The only place that starts other programs (programs.test.ts makes sure of that). A program gets
 * the few settings it needs to run, and none of the library's own.
 */

const BASICS = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LANGUAGE', 'TZ',
  'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'LD_LIBRARY_PATH', 'DYLD_LIBRARY_PATH', 'DYLD_FALLBACK_LIBRARY_PATH',
  // Windows programs don't start, or don't find their files, without these.
  'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'USERNAME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
  // Some download their models, which can go through a proxy with its own certificate.
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NIX_SSL_CERT_FILE',
  'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE',
]);

/** What else a program reads: how it uses the graphics card, and where it keeps models. */
const MORE = {
  unpacking: /^$/,
  speech: /^(GGML|WHISPER|FFMPEG|CUDA|HSA|HIP|ROCR|OMP|VK)_/,
  // HF_TOKEN is among them: some models can only be downloaded with it.
  localAi: /^((HF|HUGGINGFACE|HUGGING_FACE|TRANSFORMERS|MODELSCOPE|MLX|MLXLM|MLX_LM|METAL|OMP)_|PYTHON(PATH|HOME|USERBASE)$|VIRTUAL_ENV$|CONDA_PREFIX$|PYENV_(ROOT|VERSION)$|ASDF_(DIR|DATA_DIR|PYTHON_VERSION)$|MISE_DATA_DIR$)/,
};
export type ProgramKind = keyof typeof MORE;

/** The runtime handles these itself, and doesn't always list them with the others (Bun on Windows). */
const PROXIES = ['http_proxy', 'https_proxy', 'all_proxy', 'no_proxy'];

/** Names are compared as Windows does, and as proxies are often set: in any case. */
export function programEnv(kind: ProgramKind, from: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env = Object.fromEntries(Object.entries(from).filter((one): one is [string, string] => {
    const name = one[0].toUpperCase();
    return one[1] !== undefined && (BASICS.has(name) || name.startsWith('LC_') || MORE[kind].test(name));
  }));
  const listed = new Set(Object.keys(env).map((name) => name.toUpperCase()));
  for (const name of PROXIES) {
    const value = listed.has(name.toUpperCase()) ? undefined : from[name] ?? from[name.toUpperCase()];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

export const startProgram = (kind: ProgramKind, command: string, args: string[], options: Omit<SpawnOptions, 'env' | 'shell'> = {}): ChildProcess =>
  spawn(command, args, {...options, shell: false, env: programEnv(kind)});

const exec = promisify(execFile);
export const runProgram = (kind: ProgramKind, command: string, args: string[], signal?: AbortSignal): Promise<unknown> =>
  exec(command, args, {signal, env: programEnv(kind)});
