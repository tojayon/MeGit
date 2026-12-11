import { spawn } from 'node:child_process';
import path from 'node:path';
import { AppError } from './errors.js';
import type { ErrorCode } from '../shared/messages.js';

export function protectWindowsData(
  value: string,
  decrypt: boolean,
  errorCode: ErrorCode,
): Promise<string> {
  if (process.platform !== 'win32') throw new AppError(errorCode, 503);
  const operation = decrypt ? 'Unprotect' : 'Protect';
  const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $result=[System.Security.Cryptography.ProtectedData]::${operation}($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($result))`;
  const executable = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32/WindowsPowerShell/v1.0/powershell.exe',
  );
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 10000,
    });
    let output = '';
    const fail = () => reject(new AppError(errorCode, 503));
    child.on('error', fail);
    child.stdin.on('error', fail);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
    });
    child.on('close', (code) => (code === 0 && output ? resolve(output) : fail()));
    child.stdin.end(value);
  });
}
